const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');
const {
  PORT, HOST, LOOPBACK, PASSWORD, YTDLP, FFMPEG_LOCATION, AUDIO_DIR, THUMB_DIR, DB_FILE, SPOTIFY_ID,
  SPOTIFY_SECRET, SPOTIFY_API, DEEZER_API, PODCAST_MIN_SECONDS, JOB_LOG_MAX, MAX_ENTRIES,
  LOGIN_MAX_TRIES, LOGIN_BLOCK_MS, SESSION_MS, OPEN_PATHS, SAFE_ID, KINDS, FORMATS, MIME,
  resolveFormat, configProblems,
} = require('./lib/config');
const {
  db, columnsOf, MIGRATIONS, migrate, verifySchema,
} = require('./lib/db');
const {
  assetVersion, tidyMeta, idList, cleanName, reorderSlots, parseDestination, samePassword, marks, insideAudioDir,
  safeFileName,
} = require('./lib/util');
const {
  children, sweepPartials, orphanFiles, lastErrorLine, ytdlpJson, killTree, runDownload,
  measureLoudness, parseLoudness,
} = require('./lib/ytdlp');
const {
  fetchWithTimeout, classifySource, namesOneVideo, spotifyAccessToken, probeSource, capped,
} = require('./lib/sources');

async function linkCollection(trackId, name) {
  if (!trackId || !name) return;
  await db.execute({ sql: 'INSERT OR IGNORE INTO track_collections (trackId, name) VALUES (?, ?)', args: [trackId, name] });
}

// jobs live in memory only: they are progress bars, not data worth keeping across restarts.
// status: queued | probing | downloading | done | error. a cancelled job is dropped from the map at once.
const jobs = new Map();
const MIN_FREE_BYTES = 500 * 1024 * 1024;

function cookieValue(req, name) {
  const match = new RegExp('(?:^|;\\s*)' + name + '=([^;]*)').exec(req.headers.cookie || '');
  return match ? decodeURIComponent(match[1]) : '';
}

// the cookie used to hold the password itself: a stolen cookie was a stolen password, and no session
// could be revoked without changing it for everyone. It now holds a random token kept server side.
async function openSession() {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  await db.execute({
    sql: 'INSERT INTO sessions (token, createdAt, expiresAt) VALUES (?, ?, ?)',
    args: [token, new Date(now).toISOString(), new Date(now + SESSION_MS).toISOString()],
  });
  return token;
}

async function sessionUser(req) {
  const token = cookieValue(req, 'ziq_session');
  if (!token) return '';
  const { rows } = await db.execute({ sql: 'SELECT userId, expiresAt FROM sessions WHERE token = ?', args: [token] });
  if (!rows.length || new Date(rows[0].expiresAt).getTime() < Date.now()) return '';
  return String(rows[0].userId || '');
}

async function isAuthed(req) {
  if (!PASSWORD) return true;
  const token = cookieValue(req, 'ziq_session');
  if (!token) return false;

  const { rows } = await db.execute({ sql: 'SELECT expiresAt FROM sessions WHERE token = ?', args: [token] });
  if (!rows.length) return false;
  if (new Date(rows[0].expiresAt).getTime() < Date.now()) {
    await db.execute({ sql: 'DELETE FROM sessions WHERE token = ?', args: [token] });
    return false;
  }
  return true;
}

// called for a freshly added track and for one that was already there: asking for a link to be filed
// somewhere must file it, whether or not the audio had to be downloaded again.
async function applyDestination(trackId, job) {
  if (!trackId || !job.destination || job.destination.type === 'none') return;

  if (job.destination.type === 'liked') {
    await db.execute({ sql: 'UPDATE tracks SET liked = 1 WHERE id = ?', args: [trackId] });
    return;
  }
  if (job.destination.type === 'podcast') {
    await db.execute({ sql: "UPDATE tracks SET kind = 'podcast' WHERE id = ?", args: [trackId] });
    return;
  }
  if (job.destination.playlistId) {
    job.destinationPosition++;
    await db.execute({
      sql: 'INSERT OR IGNORE INTO playlist_tracks (playlistId, trackId, position) VALUES (?, ?, ?)',
      args: [job.destination.playlistId, trackId, job.destinationPosition],
    });
  }
}

async function downloadEntry(given, job) {
  let entry = given;
  // an imported entry carries a search instead of a url: ytsearch1 keeps only the first result.
  if (!entry.url && entry.query) {
    job.current = entry.title || entry.query;
    // three results instead of one, and the closest duration wins: when the exact track is missing, the
    // first hit is often a cover, a live version or a one hour loop.
    const found = await ytdlpJson(['-J', '--no-warnings', '--', 'ytsearch3:' + entry.query]);
    const candidates = (found.entries || []).filter(e => e && e.id);
    if (!candidates.length) throw new Error('introuvable sur YouTube : ' + entry.query);

    let best = candidates[0];
    if (entry.expected) {
      let bestGap = Infinity;
      for (const candidate of candidates) {
        const gap = Math.abs(Math.round(candidate.duration || 0) - entry.expected);
        if (gap < bestGap) { bestGap = gap; best = candidate; }
      }
      // kept anyway, but counted: a rough match is still more useful than nothing, as long as it is said.
      if (bestGap > Math.max(45, entry.expected * 0.2)) job.loose++;
    }
    entry = {
      id: best.id,
      title: best.title || entry.title || '',
      url: best.webpage_url || ('https://www.youtube.com/watch?v=' + best.id),
    };
  }

  if (entry.id) {
    const known = await db.execute({
      sql: 'SELECT id FROM tracks WHERE videoId = ? AND format = ? AND userId = ?',
      args: [entry.id, job.stored, job.userId],
    });
    // the track is already there, but this list is new for it: that link is exactly what used to be lost.
    if (known.rows.length) {
      await linkCollection(known.rows[0].id, job.collection);
      await applyDestination(known.rows[0].id, job);
      return 'skipped';
    }
  }

  // le fichier peut deja etre sur le disque parce que l'autre personne l'a telecharge : une fiche de
  // plus, le meme fichier, et aucun second passage par YouTube.
  if (entry.id) {
    const shared = await db.execute({
      sql: 'SELECT * FROM tracks WHERE videoId = ? AND format = ? LIMIT 1',
      args: [entry.id, job.stored],
    });
    const source = shared.rows[0];
    if (source && insideAudioDir(source.filename) && fs.existsSync(path.join(AUDIO_DIR, source.filename))) {
      const place = await db.execute({ sql: 'SELECT MIN(position) AS minPos FROM tracks WHERE userId = ?', args: [job.userId] });
      const copie = crypto.randomUUID();
      await db.execute({
        sql: `INSERT OR IGNORE INTO tracks (id, videoId, title, artist, duration, format, filename,
              filesize, thumbnail, sourceUrl, addedAt, kind, position, userId)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [copie, source.videoId, source.title, source.artist, source.duration, source.format,
          source.filename, source.filesize, source.thumbnail, source.sourceUrl,
          new Date().toISOString(), source.kind, Number(place.rows[0].minPos || 0) - 1, job.userId],
      });
      await linkCollection(copie, job.collection);
      await applyDestination(copie, job);
      return 'added';
    }
  }

  const meta = await ytdlpJson(['-J', '--no-playlist', '--no-warnings', '--', entry.url]);
  if (!SAFE_ID.test(String(meta.id || ''))) throw new Error('identifiant de vidéo inattendu, téléchargement refusé');
  // -o is fixed to this base and --audio-format forces the extension, so the file name is predictable.
  const base = meta.id;

  job.current = meta.title || entry.title || '';
  job.percent = 0;
  // a full disk breaks far more than downloads: the database writes to the same disk.
  const disk = await fs.promises.statfs(AUDIO_DIR).catch(() => null);
  if (disk && disk.bavail * disk.bsize < MIN_FREE_BYTES) {
    throw new Error('moins de ' + Math.round(MIN_FREE_BYTES / 1048576) + ' Mo libres sur le disque, téléchargement refusé');
  }
  await runDownload(entry.url, base, job);

  const filename = base + '.' + job.stored;
  const file = path.join(AUDIO_DIR, filename);
  if (!fs.existsSync(file)) throw new Error('fichier audio introuvable après conversion');

  // OR IGNORE rather than a named conflict target: the unique index may be missing on an older library.
  const duration = Math.round(meta.duration || 0);
  // one slot above the current first row, so a fresh download still lands on top of the library.
  const first = await db.execute({ sql: 'SELECT MIN(position) AS minPos FROM tracks WHERE userId = ?', args: [job.userId] });
  const position = Number(first.rows[0].minPos || 0) - 1;
  const tidy = tidyMeta(meta);
  await db.execute({
    sql: `INSERT OR IGNORE INTO tracks (id, videoId, title, artist, duration, format, filename, filesize, thumbnail, sourceUrl, addedAt, kind, position, userId)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      crypto.randomUUID(), meta.id, tidy.title, tidy.artist,
      duration, job.stored, filename, fs.statSync(file).size, meta.thumbnail || '',
      entry.url, new Date().toISOString(),
      duration >= PODCAST_MIN_SECONDS ? 'podcast' : 'music', position, job.userId,
    ],
  });
  // the row is read back rather than trusting the generated id, since the insert may have been ignored.
  const inserted = await db.execute({ sql: 'SELECT id FROM tracks WHERE videoId = ? AND format = ? AND userId = ?', args: [meta.id, job.stored, job.userId] });
  const trackId = inserted.rows.length ? inserted.rows[0].id : '';
  await linkCollection(trackId, job.collection);
  await applyDestination(trackId, job);
  return 'added';
}

async function processJob(job) {
  job.status = 'probing';
  // a retry already knows its entries: probing the link again would bring the whole playlist back.
  const info = job.retry
    ? { label: job.label, collection: job.collection, entries: job.retry }
    : await probeSource(job);
  if (!info.entries.length) throw new Error('aucune vidéo trouvée à cette adresse');

  job.label = info.label;
  job.collection = info.collection;
  job.total = info.entries.length;
  job.status = 'downloading';

  for (const entry of info.entries) {
    if (job.cancelled) return;
    try {
      const result = await downloadEntry(entry, job);
      if (result === 'added') job.added++;
      else job.skipped++;
    } catch (err) {
      // one dead video in a playlist of fifty should not kill the other forty-nine.
      if (job.cancelled) return;
      job.failed++;
      job.lastError = err.message;
      job.failures.push({ title: entry.title || entry.query || entry.url || '', error: err.message, entry });
      // the whole stderr, not just its last line, so a failure can be understood after the fact.
      // Capped because every poll sends the job back.
      job.log = (job.log + '\n--- ' + (entry.title || entry.query || entry.url || '') + '\n'
        + (err.log || err.message)).slice(-JOB_LOG_MAX);
    }
    job.done++;
  }

  job.status = job.failed && !job.added ? 'error' : 'done';
  if (job.status === 'error') job.error = job.lastError || 'échec du téléchargement';
  job.percent = 100;
  job.current = '';
  job.finishedAt = Date.now();
}

const queue = [];
let working = false;

async function runQueue() {
  working = true;
  while (queue.length) {
    const job = queue.shift();
    if (job.cancelled) continue;
    try {
      await processJob(job);
    } catch (err) {
      if (job.cancelled) continue;
      job.status = 'error';
      job.error = err.message;
      job.log = (job.log + '\n' + (err.log || err.message)).slice(-JOB_LOG_MAX);
      job.finishedAt = Date.now();
    }
  }
  working = false;
  measurePending();
}

// the audio can be downloaded again, the playlists, likes and corrected titles cannot. One copy a day,
// the last seven kept. VACUUM INTO writes a consistent copy even while the server is using the base.
async function backupDatabase() {
  if (process.env.TURSO_DATABASE_URL) return;
  const dir = path.join(path.dirname(DB_FILE), 'backups');
  const target = path.join(dir, 'local-' + new Date().toISOString().slice(0, 10) + '.db');
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(target)) await db.execute({ sql: 'VACUUM INTO ?', args: [target] });
    const old = fs.readdirSync(dir).filter(n => /^local-\d{4}-\d{2}-\d{2}\.db$/.test(n)).sort().slice(0, -7);
    for (const name of old) fs.rmSync(path.join(dir, name), { force: true });
  } catch (err) {
    console.error('[ziq] sauvegarde de la base :', err.message);
  }
}

// loudness is measured in the background, file by file, so a download never waits on it. Covers new tracks
// and, on the first start after the migration, the whole existing library. A shared file is measured once
// and serves both rows. A file ffmpeg cannot read is remembered and skipped until the next restart.
const unmeasurable = new Set();
let measuring = false;
let measureAgain = false;

async function measurePending() {
  if (measuring) { measureAgain = true; return; }
  measuring = true;
  try {
    do {
      measureAgain = false;
      const { rows } = await db.execute('SELECT DISTINCT filename FROM tracks WHERE loudness IS NULL');
      for (const { filename } of rows) {
        if (unmeasurable.has(filename) || !insideAudioDir(filename)) continue;
        const lufs = await measureLoudness(path.join(AUDIO_DIR, filename));
        if (lufs === null) { unmeasurable.add(filename); continue; }
        await db.execute({ sql: 'UPDATE tracks SET loudness = ? WHERE filename = ?', args: [lufs, filename] });
      }
    } while (measureAgain);
  } catch (err) {
    console.error('[ziq] mesure du niveau sonore :', err.message);
  } finally {
    measuring = false;
  }
}

// Express 4 does not catch a rejected promise: without this wrapper the request hangs until the browser
// gives up, and the user sees a dead button instead of an error. Every async route goes through it.
function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

process.on('unhandledRejection', (reason) => {
  console.error('[ziq] promesse rejetée sans gestionnaire :', reason);
});

const app = express();
// no third-party script and no eval: a strict policy costs nothing and closes the injection families at once.
// Google Fonts is the only outside origin left.
app.disable('x-powered-by');
// DNS rebinding: without a password, a hostile page could point its own domain at 127.0.0.1 and talk
// to this server as if it were the app, choose a user, then delete the library. The browser still sends
// that domain as Host, so anything other than this machine's own names is refused. With a password the
// check is not needed, and the LAN address a phone uses would not be in the list anyway.
const LOCAL_NAMES = ['localhost', '127.0.0.1', '[::1]', '::1'];
app.use((req, res, next) => {
  if (PASSWORD || LOCAL_NAMES.includes(req.hostname) || req.hostname === HOST) return next();
  res.status(403).type('text').send('hôte refusé : ouvre http://localhost:' + PORT);
});
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; "
    + "style-src 'self'; font-src 'self'; "
    + "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; "
    + "base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  next();
});
app.use(express.json());
// the page and the service worker carry __V__ where the front version goes, filled in here once at start.
const PUBLIC_DIR = path.join(__dirname, 'public');
const ASSET_VERSION = assetVersion(PUBLIC_DIR);
const versioned = {};
for (const name of ['index.html', 'sw.js']) {
  versioned[name] = fs.readFileSync(path.join(PUBLIC_DIR, name), 'utf8').replaceAll('__V__', ASSET_VERSION);
}
app.get(['/', '/index.html', '/sw.js'], (req, res) => {
  const name = req.path === '/sw.js' ? 'sw.js' : 'index.html';
  res.setHeader('Cache-Control', 'no-cache');
  res.type(name).send(versioned[name]);
});
app.use(express.static(PUBLIC_DIR));

app.get('/api/session', asyncRoute(async (req, res) => {
  const { rows } = await db.execute('SELECT * FROM users ORDER BY name');
  res.json({
    required: !!PASSWORD,
    ok: await isAuthed(req),
    userId: await sessionUser(req),
    users: rows,
  });
}));

app.get('/api/users', asyncRoute(async (req, res) => {
  const { rows } = await db.execute('SELECT * FROM users ORDER BY name');
  res.json(rows);
}));

// qui es tu : le choix vit dans la session cote serveur et non dans le navigateur, pour que le
// filtrage ne depende pas d'une valeur que la page pourrait changer. Un nom vide rouvre le choix.
app.post('/api/session/user', asyncRoute(async (req, res) => {
  if (PASSWORD && !(await isAuthed(req))) return res.status(401).json({ error: 'unauthorized' });

  const userId = String(req.body.userId || '');
  if (userId) {
    const known = await db.execute({ sql: 'SELECT id FROM users WHERE id = ?', args: [userId] });
    if (!known.rows.length) return res.status(404).json({ error: 'utilisateur inconnu' });
  }

  let token = cookieValue(req, 'ziq_session');
  if (!token) {
    // sans mot de passe il n'y avait pas de session du tout, il en faut une pour porter l'identite
    token = await openSession();
    const secure = req.secure || req.get('x-forwarded-proto') === 'https' ? ' Secure;' : '';
    res.setHeader('Set-Cookie',
      `ziq_session=${token}; Path=/; Max-Age=${Math.floor(SESSION_MS / 1000)}; HttpOnly;${secure} SameSite=Lax`);
  }
  await db.execute({ sql: 'UPDATE sessions SET userId = ? WHERE token = ?', args: [userId, token] });
  res.json({ ok: true, userId });
}));

// cookie rather than the X-Auth header of the calendar app: the <audio> element cannot send custom headers,
// so the stream requests have to carry the credential by themselves.
// a shared password with no brake is brute forceable the day the app is exposed.
const loginTries = new Map();

app.post('/api/login', asyncRoute(async (req, res) => {
  if (!PASSWORD) return res.json({ ok: true });

  const ip = req.ip || 'inconnu';
  const entry = loginTries.get(ip) || { count: 0, until: 0 };
  if (entry.until && Date.now() < entry.until) {
    return res.status(429).json({ error: 'trop de tentatives, réessaie dans quelques minutes' });
  }

  if (!samePassword(req.body.password, PASSWORD)) {
    entry.count++;
    if (entry.count >= LOGIN_MAX_TRIES) {
      entry.count = 0;
      entry.until = Date.now() + LOGIN_BLOCK_MS;
    }
    loginTries.set(ip, entry);
    return res.status(401).json({ error: 'mot de passe incorrect' });
  }

  loginTries.delete(ip);
  const token = await openSession();
  // Secure dès que la requête arrive en HTTPS, ce qui sera le cas derrière un hébergeur
  const secure = req.secure || req.get('x-forwarded-proto') === 'https' ? ' Secure;' : '';
  res.setHeader('Set-Cookie',
    `ziq_session=${token}; Path=/; Max-Age=${Math.floor(SESSION_MS / 1000)}; HttpOnly;${secure} SameSite=Lax`);
  res.json({ ok: true });
}));

// se deconnecter ferme la session cote serveur, ce que l'ancien cookie ne permettait pas.
app.post('/api/logout', asyncRoute(async (req, res) => {
  const token = cookieValue(req, 'ziq_session');
  if (token) await db.execute({ sql: 'DELETE FROM sessions WHERE token = ?', args: [token] });
  res.setHeader('Set-Cookie', 'ziq_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
  res.json({ ok: true });
}));

app.use('/api', asyncRoute(async (req, res, next) => {
  if (!(await isAuthed(req))) return res.status(401).json({ error: 'unauthorized' });
  if (OPEN_PATHS.some(open => req.path === open || req.path.startsWith(open + '/'))) return next();

  // toute route de donnees travaille pour une personne precise, jamais pour la maison
  req.userId = await sessionUser(req);
  if (!req.userId) return res.status(403).json({ error: 'utilisateur non choisi' });
  next();
}));

app.get('/api/health', (req, res) => {
  const ffmpeg = FFMPEG_LOCATION ? path.join(FFMPEG_LOCATION, 'ffmpeg') : 'ffmpeg';
  const version = (cmd, args) => new Promise((resolve) => {
    execFile(cmd, args, (err, stdout) => resolve(err ? null : String(stdout).split(/\r?\n/)[0].trim()));
  });
  Promise.all([version(YTDLP, ['--version']), version(ffmpeg, ['-version']), latestYtdlp()])
    .then(([ytdlp, ff, latest]) => res.json({
      ytdlp, ffmpeg: ff, latest, audioDir: AUDIO_DIR, spotify: !!(SPOTIFY_ID && SPOTIFY_SECRET),
    }));
});

// yt-dlp breaks whenever YouTube changes, and updating is the only fix: knowing a newer one exists
// saves wondering why every download suddenly fails. Asked at most once an hour, and never blocking.
let latestCache = { value: null, at: 0 };
async function latestYtdlp() {
  if (Date.now() - latestCache.at < 60 * 60 * 1000) return latestCache.value;
  try {
    const res = await fetchWithTimeout('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest',
      { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ziq' } }, 'GitHub');
    latestCache = { value: res.ok ? String((await res.json()).tag_name || '') || null : null, at: Date.now() };
  } catch {
    latestCache = { value: null, at: Date.now() };
  }
  return latestCache.value;
}

// -U replaces the binary in place, which Windows refuses while a download is using it.
app.post('/api/ytdlp/update', asyncRoute(async (req, res) => {
  if (working) return res.status(409).json({ error: 'un téléchargement est en cours, réessaie quand la file est vide' });
  const output = await new Promise((resolve) => {
    execFile(YTDLP, ['-U'], { timeout: 180000, killSignal: 'SIGKILL' }, (err, stdout, stderr) => {
      resolve({ ok: !err, text: (String(stdout) + String(stderr)).trim().split(/\r?\n/).pop() || '' });
    });
  });
  latestCache.at = 0;
  if (!output.ok) return res.status(500).json({ error: 'mise à jour impossible : ' + output.text });
  res.json({ message: output.text });
}));

// read before downloading anything, so the form can offer a new playlist already named after the
// source. Deliberately cheap: one playlist item is enough to get the title, the entries are not needed.
app.get('/api/source', asyncRoute(async (req, res) => {
  const target = classifySource(req.query.url);
  if (!target) return res.status(400).json({ error: 'adresse non reconnue' });

  try {
    if (target.source === 'youtube') {
      if (namesOneVideo(req.query.url)) return res.json({ source: 'youtube', kind: 'video', name: '' });
      const info = await ytdlpJson(['-J', '--flat-playlist', '--playlist-items', '1', '--no-warnings', '--', String(req.query.url).trim()]);
      if (info._type !== 'playlist') return res.json({ source: 'youtube', kind: 'video', name: '' });
      return res.json({ source: 'youtube', kind: 'playlist', name: info.title || '' });
    }

    if (target.source === 'spotify') {
      const headers = { Authorization: 'Bearer ' + (await spotifyAccessToken()) };
      const head = await fetchWithTimeout(`${SPOTIFY_API}/${target.kind}s/${target.id}`, { headers }, 'Spotify');
      if (!head.ok) return res.status(502).json({ error: 'Spotify a répondu ' + head.status });
      const info = await head.json();
      return res.json({ source: 'spotify', kind: target.kind, name: info.name || '' });
    }

    const head = await fetchWithTimeout(`${DEEZER_API}/${target.kind}/${target.id}`, {}, 'Deezer');
    const info = await head.json().catch(() => ({}));
    if (!head.ok || info.error) return res.status(502).json({ error: 'Deezer : ' + ((info.error && info.error.message) || head.status) });
    return res.json({ source: 'deezer', kind: target.kind, name: info.title || '' });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

app.get('/api/tracks', asyncRoute(async (req, res) => {
  const [tracks, links] = await Promise.all([
    db.execute({ sql: 'SELECT * FROM tracks WHERE userId = ? ORDER BY position ASC, addedAt DESC', args: [req.userId] }),
    db.execute({
      sql: 'SELECT * FROM track_collections WHERE trackId IN (SELECT id FROM tracks WHERE userId = ?)',
      args: [req.userId],
    }),
  ]);
  res.json(tracks.rows.map(track => ({
    ...track,
    collections: links.rows.filter(l => l.trackId === track.id).map(l => l.name).sort(),
  })));
}));

// what sits in the audio folder without a row in the library: leftovers from a deleted database.
app.get('/api/orphans', asyncRoute(async (req, res) => {
  const { rows } = await db.execute('SELECT filename FROM tracks');
  const known = new Set(rows.map(r => r.filename));
  let bytes = 0;
  const files = orphanFiles(known);
  for (const name of files) {
    try { bytes += fs.statSync(path.join(AUDIO_DIR, name)).size; } catch {}
  }
  res.json({ count: files.length, bytes });
}));

app.post('/api/orphans/delete', asyncRoute(async (req, res) => {
  const { rows } = await db.execute('SELECT filename FROM tracks');
  const known = new Set(rows.map(r => r.filename));
  let deleted = 0;
  for (const name of orphanFiles(known)) {
    try { fs.unlinkSync(path.join(AUDIO_DIR, name)); deleted++; } catch {}
  }
  res.json({ deleted });
}));

// the other direction of the orphan check: rows whose file is gone. They answered 410 on play without
// ever saying so in the list. Plus what the library weighs, and how much of it is WAV.
app.get('/api/maintenance', asyncRoute(async (req, res) => {
  const { rows } = await db.execute({
    sql: 'SELECT id, title, filename, filesize, format FROM tracks WHERE userId = ?',
    args: [req.userId],
  });
  const missing = [];
  let bytes = 0;
  let wavBytes = 0;
  for (const row of rows) {
    const there = insideAudioDir(row.filename)
      && await fs.promises.access(path.join(AUDIO_DIR, row.filename)).then(() => true, () => false);
    if (!there) { missing.push({ id: row.id, title: row.title }); continue; }
    bytes += Number(row.filesize) || 0;
    if (row.format === 'wav') wavBytes += Number(row.filesize) || 0;
  }
  res.json({ tracks: rows.length, bytes, wavBytes, missing });
}));

// tidyMeta applied to what was imported before it existed. On demand only, since it may guess wrong
// on a title that has a dash of its own, and the edit button is there for that case.
app.post('/api/tracks/tidy', asyncRoute(async (req, res) => {
  const { rows } = await db.execute({ sql: 'SELECT id, title, artist FROM tracks WHERE userId = ?', args: [req.userId] });
  const changes = [];
  for (const row of rows) {
    const tidy = tidyMeta({ title: row.title, uploader: row.artist });
    if (tidy.title !== row.title || tidy.artist !== row.artist) changes.push({ id: row.id, ...tidy });
  }
  if (req.body.dryRun) return res.json({ changed: changes.length, sample: changes.slice(0, 5) });
  if (changes.length) {
    await db.batch(changes.map(c => ({
      sql: 'UPDATE tracks SET title = ?, artist = ? WHERE id = ? AND userId = ?',
      args: [c.title, c.artist, c.id, req.userId],
    })), 'write');
  }
  res.json({ changed: changes.length });
}));

// the cover is fetched once and kept here, so the library stops asking YouTube's image server on every
// render and still shows something offline. Fetched on demand, which also covers tracks added before.
app.get('/api/thumb/:videoId', asyncRoute(async (req, res) => {
  const videoId = String(req.params.videoId).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!videoId) return res.status(400).end();

  // 320x180 instead of the 1280x720 yt-dlp points at: covers show at 52 px at most, and a phone decodes
  // every image of the list in full, about 3.7 MB of memory each at full size against 0.2 MB.
  const file = path.join(THUMB_DIR, videoId + '.sm.jpg');
  if (fs.existsSync(file)) {
    res.setHeader('Cache-Control', 'private, max-age=604800');
    return res.sendFile(file);
  }

  // only a video of the library: the route must not fetch whatever id it is handed.
  const { rows } = await db.execute({
    sql: "SELECT thumbnail FROM tracks WHERE videoId = ? AND thumbnail <> '' LIMIT 1",
    args: [videoId],
  });
  if (!rows.length) return res.status(404).end();

  // the url from yt-dlp is the fallback, for a video that has no small version. Still checked: the server
  // only ever fetches YouTube's image hosts.
  const candidates = ['https://i.ytimg.com/vi/' + videoId + '/mqdefault.jpg', rows[0].thumbnail];
  for (const candidate of candidates) {
    try {
      const thumbUrl = new URL(candidate);
      if (thumbUrl.protocol !== 'https:' || !/(^|\.)(ytimg\.com|ggpht\.com|googleusercontent\.com)$/.test(thumbUrl.hostname)) continue;
      const upstream = await fetch(thumbUrl, { signal: AbortSignal.timeout(15000) });
      if (!upstream.ok) continue;
      const bytes = Buffer.from(await upstream.arrayBuffer());
      fs.writeFileSync(file, bytes);
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
      res.setHeader('Cache-Control', 'private, max-age=604800');
      return res.end(bytes);
    } catch {}
  }
  res.status(404).end();
}));

// one route for one track and for fifty: the row button and the selection bar take the same path.
// POST rather than DELETE: a DELETE that carries a body is legal but fragile, several layers drop it.
app.post('/api/tracks/delete', asyncRoute(async (req, res) => {
  const { ids, error } = idList(req.body);
  if (error) return res.status(400).json({ error });

  const { rows } = await db.execute({
    sql: 'SELECT id, filename FROM tracks WHERE userId = ? AND id IN (' + marks(ids) + ')',
    args: [req.userId, ...ids],
  });
  if (!rows.length) return res.json({ deleted: 0 });
  const gone = rows.map(row => row.id);
  const inGone = marks(gone);
  await db.batch([
    { sql: 'DELETE FROM playlist_tracks WHERE trackId IN (' + inGone + ')', args: gone },
    { sql: 'DELETE FROM track_collections WHERE trackId IN (' + inGone + ')', args: gone },
    { sql: 'DELETE FROM tracks WHERE id IN (' + inGone + ')', args: gone },
  ], 'write');

  // la meme video chez les deux, c'est un fichier et deux fiches : il ne part que si plus personne
  // ne le designe, sinon supprimer sa piste effacerait la musique de l'autre. Lu apres la suppression,
  // donc ce qui reste designe est exactement ce qu'il faut garder.
  const files = [...new Set(rows.map(row => row.filename))];
  const kept = await db.execute({
    sql: 'SELECT DISTINCT filename FROM tracks WHERE filename IN (' + marks(files) + ')',
    args: files,
  });
  const keep = new Set(kept.rows.map(row => row.filename));
  for (const name of files) {
    if (!keep.has(name) && insideAudioDir(name)) fs.promises.unlink(path.join(AUDIO_DIR, name)).catch(() => {});
  }
  res.json({ deleted: rows.length });
}));

// both take a list of ids, so the row buttons and the selection bar share one route each.
app.post('/api/tracks/liked', asyncRoute(async (req, res) => {
  const { ids, error } = idList(req.body);
  if (error) return res.status(400).json({ error });
  const liked = req.body.liked ? 1 : 0;
  const result = await db.execute({
    sql: 'UPDATE tracks SET liked = ? WHERE userId = ? AND id IN (' + marks(ids) + ')',
    args: [liked, req.userId, ...ids],
  });
  res.json({ changed: result.rowsAffected, liked: !!liked });
}));

app.post('/api/tracks/kind', asyncRoute(async (req, res) => {
  const { ids, error } = idList(req.body);
  if (error) return res.status(400).json({ error });
  const kind = String(req.body.kind || '');
  if (!KINDS.includes(kind)) return res.status(400).json({ error: 'type inconnu' });
  const result = await db.execute({
    sql: 'UPDATE tracks SET kind = ? WHERE userId = ? AND id IN (' + marks(ids) + ')',
    args: [kind, req.userId, ...ids],
  });
  res.json({ changed: result.rowsAffected, kind });
}));

// a hand correction: tidyMeta guesses, and a guess on "Artiste - Titre" is sometimes wrong.
app.post('/api/tracks/:id/meta', asyncRoute(async (req, res) => {
  const title = cleanName(req.body.title);
  const artist = cleanName(req.body.artist);
  if (!title) return res.status(400).json({ error: 'le titre ne peut pas être vide' });
  const result = await db.execute({
    sql: 'UPDATE tracks SET title = ?, artist = ? WHERE id = ? AND userId = ?',
    args: [title, artist, req.params.id, req.userId],
  });
  if (!result.rowsAffected) return res.status(404).json({ error: 'not found' });
  res.json({ title, artist });
}));

// appelee pendant la lecture, donc volontairement minuscule : un entier, une ligne, rien d'autre.
app.post('/api/tracks/:id/progress', asyncRoute(async (req, res) => {
  const seconds = Math.max(0, Math.round(Number(req.body.seconds) || 0));
  const result = await db.execute({
    sql: 'UPDATE tracks SET resumeAt = ? WHERE id = ? AND userId = ?',
    args: [seconds, req.params.id, req.userId],
  });
  if (result.rowsAffected === 0) return res.status(404).json({ error: 'not found' });
  res.json({ ok: true, resumeAt: seconds });
}));

app.post('/api/tracks/order', asyncRoute(async (req, res) => {
  const { ids, error } = idList(req.body);
  if (error) return res.status(400).json({ error });

  const { rows } = await db.execute({
    sql: 'SELECT id, position FROM tracks WHERE userId = ? AND id IN (' + marks(ids) + ')',
    args: [req.userId, ...ids],
  });
  const moves = reorderSlots(rows, ids);
  if (!moves.length) return res.json({ moved: 0 });

  await db.batch(moves.map(move => ({
    sql: 'UPDATE tracks SET position = ? WHERE id = ? AND userId = ?',
    args: [move.position, move.id, req.userId],
  })), 'write');
  res.json({ moved: moves.length });
}));

app.get('/api/playlists', asyncRoute(async (req, res) => {
  const [lists, links] = await Promise.all([
    db.execute({ sql: 'SELECT * FROM playlists WHERE userId = ? ORDER BY name', args: [req.userId] }),
    db.execute({
      sql: `SELECT * FROM playlist_tracks
            WHERE playlistId IN (SELECT id FROM playlists WHERE userId = ?) ORDER BY position`,
      args: [req.userId],
    }),
  ]);
  res.json(lists.rows.map(list => ({
    id: list.id,
    name: list.name,
    createdAt: list.createdAt,
    trackIds: links.rows.filter(l => l.playlistId === list.id).map(l => l.trackId),
  })));
}));

app.post('/api/playlists', asyncRoute(async (req, res) => {
  const name = cleanName(req.body.name);
  if (!name) return res.status(400).json({ error: 'nom requis' });
  const id = crypto.randomUUID();
  await db.execute({
    sql: 'INSERT INTO playlists (id, name, createdAt, userId) VALUES (?, ?, ?, ?)',
    args: [id, name, new Date().toISOString(), req.userId],
  });
  res.status(201).json({ id, name, trackIds: [] });
}));

app.post('/api/playlists/:id/rename', asyncRoute(async (req, res) => {
  const name = cleanName(req.body.name);
  if (!name) return res.status(400).json({ error: 'nom requis' });
  const result = await db.execute({ sql: 'UPDATE playlists SET name = ? WHERE id = ? AND userId = ?', args: [name, req.params.id, req.userId] });
  if (result.rowsAffected === 0) return res.status(404).json({ error: 'not found' });
  res.json({ id: req.params.id, name });
}));

// a collection is only a name carried by rows, so renaming it is renaming those rows, and deleting it
// cuts the links without touching a single track. Same promise as a playlist, from the user's side.
app.post('/api/collections/rename', asyncRoute(async (req, res) => {
  const from = cleanName(req.body.name);
  const to = cleanName(req.body.newName);
  if (!from || !to) return res.status(400).json({ error: 'nom requis' });
  const result = await db.execute({
    sql: `UPDATE OR IGNORE track_collections SET name = ? WHERE name = ?
          AND trackId IN (SELECT id FROM tracks WHERE userId = ?)`,
    args: [to, from, req.userId],
  });
  if (result.rowsAffected === 0) return res.status(404).json({ error: 'not found' });
  res.json({ name: to, moved: result.rowsAffected });
}));

app.post('/api/collections/delete', asyncRoute(async (req, res) => {
  const name = cleanName(req.body.name);
  if (!name) return res.status(400).json({ error: 'nom requis' });
  const result = await db.execute({
    sql: 'DELETE FROM track_collections WHERE name = ? AND trackId IN (SELECT id FROM tracks WHERE userId = ?)',
    args: [name, req.userId],
  });
  res.json({ removed: result.rowsAffected });
}));

// deleting a playlist drops the list and its links, never the tracks themselves.
app.delete('/api/playlists/:id', asyncRoute(async (req, res) => {
  const result = await db.execute({ sql: 'DELETE FROM playlists WHERE id = ? AND userId = ?', args: [req.params.id, req.userId] });
  if (result.rowsAffected === 0) return res.status(404).json({ error: 'not found' });
  await db.execute({ sql: 'DELETE FROM playlist_tracks WHERE playlistId = ?', args: [req.params.id] });
  res.status(204).end();
}));

app.post('/api/playlists/:id/tracks', asyncRoute(async (req, res) => {
  const { ids, error } = idList(req.body);
  if (error) return res.status(400).json({ error });
  const list = await db.execute({ sql: 'SELECT id FROM playlists WHERE id = ? AND userId = ?', args: [req.params.id, req.userId] });
  if (!list.rows.length) return res.status(404).json({ error: 'not found' });

  const { rows } = await db.execute({ sql: 'SELECT MAX(position) AS maxPos FROM playlist_tracks WHERE playlistId = ?', args: [req.params.id] });
  let position = Number(rows[0].maxPos || 0);
  // only the caller's own tracks: the old check accepted any id, so the other person's track could be filed.
  const known = await db.execute({
    sql: 'SELECT id FROM tracks WHERE userId = ? AND id IN (' + marks(ids) + ')',
    args: [req.userId, ...ids],
  });
  const mine = new Set(known.rows.map(row => row.id));
  const wanted = ids.filter(id => mine.has(id));
  if (!wanted.length) return res.json({ added: 0 });
  const results = await db.batch(wanted.map(trackId => ({
    sql: 'INSERT OR IGNORE INTO playlist_tracks (playlistId, trackId, position) VALUES (?, ?, ?)',
    args: [req.params.id, trackId, ++position],
  })), 'write');
  res.json({ added: results.reduce((sum, r) => sum + r.rowsAffected, 0) });
}));

app.post('/api/playlists/:id/order', asyncRoute(async (req, res) => {
  const { ids, error } = idList(req.body);
  if (error) return res.status(400).json({ error });
  const own = await db.execute({ sql: 'SELECT id FROM playlists WHERE id = ? AND userId = ?', args: [req.params.id, req.userId] });
  if (!own.rows.length) return res.status(404).json({ error: 'not found' });

  const { rows } = await db.execute({
    sql: 'SELECT trackId AS id, position FROM playlist_tracks WHERE playlistId = ? AND trackId IN (' + marks(ids) + ')',
    args: [req.params.id, ...ids],
  });
  const moves = reorderSlots(rows, ids);
  if (!moves.length) return res.json({ moved: 0 });

  await db.batch(moves.map(move => ({
    sql: 'UPDATE playlist_tracks SET position = ? WHERE playlistId = ? AND trackId = ?',
    args: [move.position, req.params.id, move.id],
  })), 'write');
  res.json({ moved: moves.length });
}));

app.post('/api/playlists/:id/tracks/remove', asyncRoute(async (req, res) => {
  const { ids, error } = idList(req.body);
  if (error) return res.status(400).json({ error });
  const own = await db.execute({ sql: 'SELECT id FROM playlists WHERE id = ? AND userId = ?', args: [req.params.id, req.userId] });
  if (!own.rows.length) return res.status(404).json({ error: 'not found' });
  const result = await db.execute({
    sql: 'DELETE FROM playlist_tracks WHERE playlistId = ? AND trackId IN (' + marks(ids) + ')',
    args: [req.params.id, ...ids],
  });
  res.json({ removed: result.rowsAffected });
}));

// the actual file, for when the track has to end up on a phone or in a music folder.
app.get('/api/tracks/:id/file', asyncRoute(async (req, res) => {
  const { rows } = await db.execute({ sql: 'SELECT * FROM tracks WHERE id = ? AND userId = ?', args: [req.params.id, req.userId] });
  if (!rows.length) return res.status(404).json({ error: 'not found' });
  const track = rows[0];
  if (!insideAudioDir(track.filename)) return res.status(400).json({ error: 'chemin de fichier invalide' });
  res.download(path.join(AUDIO_DIR, track.filename), safeFileName(track.title) + '.' + track.format,
    (err) => { if (err && !res.headersSent) res.status(410).json({ error: 'fichier manquant' }); });
}));

// Range support is what makes seeking in a long track instant instead of re-reading the whole file.
app.get('/api/stream/:id', asyncRoute(async (req, res) => {
  const { rows } = await db.execute({ sql: 'SELECT * FROM tracks WHERE id = ? AND userId = ?', args: [req.params.id, req.userId] });
  if (!rows.length) return res.status(404).end();
  const track = rows[0];
  if (!insideAudioDir(track.filename)) return res.status(400).end();
  const file = path.join(AUDIO_DIR, track.filename);

  let stat;
  // async: a seek fires a burst of Range requests, and a sync stat in each one stalled every other request.
  try { stat = await fs.promises.stat(file); } catch { return res.status(410).json({ error: 'fichier manquant' }); }

  const type = MIME[track.format] || 'application/octet-stream';
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (!range) {
    res.writeHead(200, {
      'Content-Type': type, 'Content-Length': stat.size,
      'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=604800',
    });
    return fs.createReadStream(file).pipe(res);
  }

  const start = range[1] ? Number(range[1]) : 0;
  let end = range[2] ? Number(range[2]) : stat.size - 1;
  if (end >= stat.size) end = stat.size - 1;
  if (start >= stat.size || start > end) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size });
    return res.end();
  }
  res.writeHead(206, {
    'Content-Type': type, 'Content-Length': end - start + 1,
    'Content-Range': `bytes ${start}-${end}/${stat.size}`,
    'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=604800',
  });
  fs.createReadStream(file, { start, end }).pipe(res);
}));

// finished jobs used to be dropped only when a browser asked for the list, so they piled up without one.
function pruneJobs() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (job.finishedAt && now - job.finishedAt > 10 * 60 * 1000) jobs.delete(id);
  }
}
// unref: this timer must not be what keeps the process alive, in particular when the tests require this file.
setInterval(pruneJobs, 5 * 60 * 1000).unref();
setInterval(() => {
  db.execute({ sql: 'DELETE FROM sessions WHERE expiresAt < ?', args: [new Date().toISOString()] })
    .catch(err => console.error('[ziq] purge des sessions :', err.message));
}, 60 * 60 * 1000).unref();

app.get('/api/jobs', (req, res) => {
  pruneJobs();
  // per person, like the library: the other one's downloads are none of this page's business.
  const mine = [...jobs.values()].filter(job => job.userId === req.userId);
  res.json(mine.sort((a, b) => b.createdAt - a.createdAt).slice(0, 20).map(({ retry, ...job }) => job));
});

app.post('/api/jobs', asyncRoute(async (req, res) => {
  const { url, format } = req.body;
  const target = classifySource(url);
  if (!target) {
    return res.status(400).json({ error: "adresse non reconnue : colle le lien d'une vidéo ou d'une playlist YouTube, ou d'une playlist ou d'un album Spotify ou Deezer" });
  }
  if (!FORMATS.includes(format)) return res.status(400).json({ error: 'format invalide' });

  const destination = parseDestination(req.body.destination);
  if (destination.error) return res.status(400).json({ error: destination.error });

  if (destination.type === 'playlist') {
    const known = await db.execute({
      sql: 'SELECT id FROM playlists WHERE id = ? AND userId = ?',
      args: [destination.playlistId, req.userId],
    });
    if (!known.rows.length) return res.status(404).json({ error: 'playlist introuvable' });
  }
  // created before the first download, so a job that fails halfway still leaves the list it was filling.
  if (destination.type === 'new') {
    const id = crypto.randomUUID();
    await db.execute({
      sql: 'INSERT INTO playlists (id, name, createdAt, userId) VALUES (?, ?, ?, ?)',
      args: [id, destination.name, new Date().toISOString(), req.userId],
    });
    destination.type = 'playlist';
    destination.playlistId = id;
  }

  let position = 0;
  if (destination.playlistId) {
    const { rows } = await db.execute({
      sql: 'SELECT MAX(position) AS maxPos FROM playlist_tracks WHERE playlistId = ?',
      args: [destination.playlistId],
    });
    position = Number(rows[0].maxPos || 0);
  }

  const job = {
    id: crypto.randomUUID(), url: String(url).trim(), format, stored: resolveFormat(format), status: 'queued',
    userId: req.userId, destination, destinationPosition: position,
    label: '', collection: '', current: '', phase: '', percent: 0,
    total: 0, done: 0, added: 0, skipped: 0, failed: 0,
    loose: 0, error: '', lastError: '', log: '', failures: [], cancelled: false, createdAt: Date.now(), finishedAt: 0,
  };
  jobs.set(job.id, job);
  queue.push(job);
  if (!working) runQueue();
  res.status(201).json(job);
}));

// only the entries that failed, into the same destination: a playlist import with seven dead tracks
// out of sixty should not mean downloading or skipping the other fifty three again.
app.post('/api/jobs/:id/retry', asyncRoute(async (req, res) => {
  const old = jobs.get(req.params.id);
  if (!old || old.userId !== req.userId) return res.status(404).json({ error: 'not found' });
  if (!old.failures.length) return res.status(400).json({ error: 'aucune entrée en échec' });

  let position = 0;
  if (old.destination.playlistId) {
    const { rows } = await db.execute({
      sql: 'SELECT MAX(position) AS maxPos FROM playlist_tracks WHERE playlistId = ?',
      args: [old.destination.playlistId],
    });
    position = Number(rows[0].maxPos || 0);
  }
  const job = {
    ...old, id: crypto.randomUUID(), status: 'queued', destinationPosition: position,
    retry: old.failures.map(f => f.entry), label: old.label.replace(/ \(relance\)$/, '') + ' (relance)',
    current: '', phase: '', percent: 0, total: 0, done: 0, added: 0, skipped: 0, failed: 0,
    loose: 0, error: '', lastError: '', log: '', failures: [], cancelled: false, createdAt: Date.now(), finishedAt: 0,
  };
  jobs.delete(old.id);
  jobs.set(job.id, job);
  queue.push(job);
  if (!working) runQueue();
  res.status(201).json(job);
}));

// one flag for the control flow, and the job leaves the map right away so its card disappears on the next poll.
app.post('/api/jobs/:id/cancel', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job || job.userId !== req.userId) return res.status(404).json({ error: 'not found' });
  job.cancelled = true;
  job.finishedAt = Date.now();
  jobs.delete(job.id);
  const child = children.get(job.id);
  if (child) killTree(child);
  res.json({ ok: true });
});

// last in the chain: whatever a route rejected with lands here and gets a JSON answer.
app.use((err, req, res, next) => {
  console.error('[ziq] erreur de route', req.method, req.originalUrl, err && err.message);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'erreur serveur : ' + ((err && err.message) || 'inconnue') });
});

// behind require.main so the tests can reach the helpers below without opening a socket
// nor running a migration on the real database.
if (require.main === module) {
  const checks = configProblems({
    port: PORT,
    host: HOST,
    loopback: LOOPBACK,
    password: PASSWORD,
    audioDir: AUDIO_DIR,
    thumbDir: THUMB_DIR,
    dbDir: path.dirname(DB_FILE),
    tursoUrl: process.env.TURSO_DATABASE_URL,
    tursoToken: process.env.TURSO_AUTH_TOKEN,
    spotifyId: SPOTIFY_ID,
    spotifySecret: SPOTIFY_SECRET,
    ffmpegLocation: FFMPEG_LOCATION,
    writable: (dir) => {
      try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; }
    },
    exists: (target) => fs.existsSync(target),
  });
  for (const warning of checks.warnings) console.warn('[ziq] ' + warning);
  if (checks.fatal.length) {
    console.error('[ziq] configuration invalide, démarrage annulé :');
    for (const problem of checks.fatal) console.error('  - ' + problem);
    process.exit(1);
  }

  migrate()
    .then(verifySchema)
    .then(() => {
      const swept = sweepPartials();
      // the full size covers kept before the small ones existed: about 3 MB for nothing.
      try {
        for (const name of fs.readdirSync(THUMB_DIR)) {
          if (!name.endsWith('.sm.jpg')) fs.rmSync(path.join(THUMB_DIR, name), { force: true });
        }
      } catch {}
      if (swept) console.log('[ziq] ' + swept + ' fichier(s) partiel(s) nettoyé(s)');
      const server = app.listen(PORT, HOST, () => {
        console.log(`'ziq sur http://${LOOPBACK.includes(HOST) ? 'localhost' : HOST}:${PORT}`);
        console.log('[ziq] yt-dlp : ' + YTDLP);
        measurePending();
        backupDatabase();
        setInterval(backupDatabase, 24 * 60 * 60 * 1000).unref();
        if (!LOOPBACK.includes(HOST)) console.log('[ziq] ouvert sur le réseau, mot de passe actif');
      });
      // Ctrl+C used to leave yt-dlp and ffmpeg running and a partial file on disk. The children are
      // killed here, and the partial files go with the startup sweep, which already handles a crash.
      const shutdown = () => {
        console.log('[ziq] arrêt');
        for (const job of jobs.values()) job.cancelled = true;
        for (const child of children.values()) killTree(child);
        server.close();
        setTimeout(() => { sweepPartials(); process.exit(0); }, 500).unref();
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    })
    .catch((err) => {
      // loud and final: running on a schema the code cannot vouch for is worse than not starting.
      console.error('[ziq] démarrage impossible :', err.message);
      process.exit(1);
    });
}

module.exports = {
  tidyMeta, classifySource, namesOneVideo, safeFileName, lastErrorLine, parseDestination, reorderSlots, cleanName, capped, MAX_ENTRIES,
  resolveFormat, FORMATS, MIME, parseLoudness,
  samePassword, insideAudioDir, SAFE_ID,
  configProblems, migrate, verifySchema, columnsOf, db, MIGRATIONS,
};
