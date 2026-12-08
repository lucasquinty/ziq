// what a pasted link points at, and how each service turns it into a list of entries to download.
const { YT_HOSTS, SPOTIFY_HOSTS, DEEZER_HOSTS, SPOTIFY_ID, SPOTIFY_SECRET, SPOTIFY_API, SPOTIFY_TOKEN_URL,
  DEEZER_API, EXTERNAL_TIMEOUT_MS, MAX_ENTRIES } = require('./config');
const { ytdlpJson } = require('./ytdlp');

// an unreachable service would otherwise hold the whole queue.
async function fetchWithTimeout(url, options, label) {
  try {
    return await fetch(url, { ...options, signal: AbortSignal.timeout(EXTERNAL_TIMEOUT_MS) });
  } catch {
    throw new Error(label + ' ne répond pas');
  }
}

// returns what a pasted link points at, or null when it is none of the three services.
// Spotify and Deezer paths carry an optional locale segment (/intl-fr/playlist/..., /fr/playlist/...),
// so the id is searched anywhere in the path rather than at a fixed position.
function classifySource(raw) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();

  // only paths that name a video or a playlist: a channel, a search or a feed used to be read as a playlist
  // and turned into hundreds of downloads.
  if (YT_HOSTS.includes(host)) {
    const ok = host.endsWith('youtu.be')
      ? url.pathname.replace(/\/+$/, '').length > 1
      : url.pathname === '/watch' || url.pathname === '/playlist' || /^\/(shorts|live|embed)\/[^/]+/.test(url.pathname);
    return ok ? { source: 'youtube' } : null;
  }
  if (SPOTIFY_HOSTS.includes(host)) {
    const match = /\/(playlist|album)\/([a-zA-Z0-9]+)/.exec(url.pathname);
    if (match) return { source: 'spotify', kind: match[1], id: match[2] };
  }
  if (DEEZER_HOSTS.includes(host)) {
    const match = /\/(playlist|album)\/(\d+)/.exec(url.pathname);
    if (match) return { source: 'deezer', kind: match[1], id: match[2] };
  }
  return null;
}

// a link that names a video gives that video, even when it carries a list. A /watch?v=...&list=... link
// points at one song inside a queue, and a list=RD... is an endless radio built around it: expanding that
// queue downloads dozens of songs nobody asked for. A whole playlist needs a /playlist?list=... link.
function namesOneVideo(raw) {
  try {
    const url = new URL(String(raw).trim());
    if (url.searchParams.get('v')) return true;
    if (url.hostname.toLowerCase().endsWith('youtu.be')) return url.pathname.replace(/\/+$/, '').length > 1;
    return /^\/(shorts|live|embed)\//.test(url.pathname);
  } catch {
    return false;
  }
}

// --flat-playlist reads the playlist index without opening every video: fast, and enough to count the entries.
async function probe(url) {
  const single = namesOneVideo(url);
  const info = await ytdlpJson(single
    ? ['-J', '--no-playlist', '--no-warnings', '--', url]
    : ['-J', '--flat-playlist', '--playlist-end', String(MAX_ENTRIES), '--no-warnings', '--', url]);

  if (!single && info._type === 'playlist') {
    const entries = (info.entries || [])
      .filter(e => e && (e.id || e.url))
      .map(e => ({ id: e.id || '', title: e.title || '', url: e.url || ('https://www.youtube.com/watch?v=' + e.id) }));
    return { label: info.title || 'Playlist', collection: info.title || 'Playlist', entries };
  }
  return { label: info.title || url, collection: '', entries: [{ id: info.id || '', title: info.title || '', url }] };
}

// Spotify and Deezer never hand out their audio, it is protected on their side: their API serves metadata.
// So a link from them is read as a list of titles, and each title is then looked up and downloaded on YouTube.
let spotifyToken = { value: '', expiresAt: 0 };

async function spotifyAccessToken() {
  if (spotifyToken.value && Date.now() < spotifyToken.expiresAt) return spotifyToken.value;
  if (!SPOTIFY_ID || !SPOTIFY_SECRET) {
    throw new Error('Spotify non configuré : renseigne SPOTIFY_CLIENT_ID et SPOTIFY_CLIENT_SECRET dans le .env');
  }
  const res = await fetchWithTimeout(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(SPOTIFY_ID + ':' + SPOTIFY_SECRET).toString('base64'),
    },
    body: 'grant_type=client_credentials',
  }, 'Spotify');
  if (!res.ok) throw new Error('Spotify a refusé les identifiants (' + res.status + ')');
  const body = await res.json();
  spotifyToken = { value: body.access_token, expiresAt: Date.now() + Math.max(60, (body.expires_in || 3600) - 60) * 1000 };
  return spotifyToken.value;
}

async function spotifyList(kind, id) {
  const headers = { Authorization: 'Bearer ' + (await spotifyAccessToken()) };
  const head = await fetchWithTimeout(`${SPOTIFY_API}/${kind}s/${id}`, { headers }, 'Spotify');
  if (head.status === 404) {
    throw new Error('liste Spotify introuvable : seules les listes publiques ou partagées par lien sont lisibles, pas celles générées par Spotify');
  }
  if (!head.ok) throw new Error('Spotify a répondu ' + head.status);
  const info = await head.json();

  const tracks = [];
  let next = `${SPOTIFY_API}/${kind}s/${id}/tracks?limit=100`;
  while (next && tracks.length < 1000) {
    const res = await fetchWithTimeout(next, { headers }, 'Spotify');
    if (!res.ok) throw new Error('Spotify a répondu ' + res.status);
    const page = await res.json();
    for (const item of page.items || []) {
      // a playlist wraps its track in .track and may hold empty slots or podcast episodes, an album does not.
      const track = item.track || item;
      if (!track || !track.name || track.type === 'episode') continue;
      tracks.push({
        title: track.name,
        artist: (track.artists || []).map(a => a.name).join(', '),
        duration: Math.round((track.duration_ms || 0) / 1000),
      });
    }
    next = page.next;
  }
  return { name: info.name || 'Spotify', tracks };
}

async function deezerList(kind, id) {
  const head = await fetchWithTimeout(`${DEEZER_API}/${kind}/${id}`, {}, 'Deezer');
  const info = await head.json().catch(() => ({}));
  if (!head.ok || info.error) throw new Error('Deezer : ' + ((info.error && info.error.message) || head.status));

  const tracks = [];
  let next = `${DEEZER_API}/${kind}/${id}/tracks?limit=100`;
  while (next && tracks.length < 1000) {
    const res = await fetchWithTimeout(next, {}, 'Deezer');
    if (!res.ok) throw new Error('Deezer a répondu ' + res.status);
    const page = await res.json();
    for (const track of page.data || []) {
      if (!track || !track.title) continue;
      tracks.push({
        title: track.title,
        artist: (track.artist && track.artist.name) || '',
        duration: Math.round(track.duration || 0),
      });
    }
    next = page.next;
  }
  return { name: info.title || 'Deezer', tracks };
}

async function probeSource(job) {
  const target = classifySource(job.url);
  if (!target) throw new Error('adresse non reconnue');
  if (target.source === 'youtube') return capped(await probe(job.url));

  const list = target.source === 'spotify'
    ? await spotifyList(target.kind, target.id)
    : await deezerList(target.kind, target.id);
  if (!list.tracks.length) throw new Error('aucun titre dans cette liste');

  return capped({
    label: list.name + ' (' + (target.source === 'spotify' ? 'Spotify' : 'Deezer') + ')',
    collection: list.name,
    // no url yet: each entry is a search to run on YouTube when its turn comes.
    entries: list.tracks.map(track => ({
      query: [track.artist, track.title].filter(Boolean).join(' '),
      title: [track.artist, track.title].filter(Boolean).join(' - '),
      expected: track.duration || 0,
    })),
  });
}

// the list was cut at the ceiling: said on the job card instead of looking like the whole playlist.
function capped(info) {
  if (info.entries.length < MAX_ENTRIES) return info;
  return { ...info, entries: info.entries.slice(0, MAX_ENTRIES), label: info.label + ' (limité aux ' + MAX_ENTRIES + ' premiers titres)' };
}

module.exports = {
  fetchWithTimeout, classifySource, namesOneVideo, probe, spotifyAccessToken, spotifyList,
  deezerList, probeSource, capped,
};
