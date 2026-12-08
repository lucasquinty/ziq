// everything that talks to the yt-dlp binary, and the processes it leaves behind.
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');
const { AUDIO_DIR, FFMPEG_LOCATION, STALL_MS, YTDLP, COOKIES_BROWSER } = require('./config');

const COOKIE_ARGS = COOKIES_BROWSER ? ['--cookies-from-browser', COOKIES_BROWSER] : [];

// running yt-dlp processes by job id, so a cancel or a shutdown can reach them.
const children = new Map();

// each download works in a folder of its own and only the finished file is moved next to the library.
// Working in the library folder itself let a failure clean up "videoId.*", which took the WAV of the same
// video with it, and let yt-dlp's intermediate videoId.m4a land on top of an existing Source track.
const WORK_PREFIX = '.work-';

// a server killed mid-download leaves partial files behind, and nothing will ever claim them.
function sweepPartials() {
  let files;
  try { files = fs.readdirSync(AUDIO_DIR); } catch { return 0; }
  let removed = 0;
  for (const name of files) {
    if (name.startsWith(WORK_PREFIX)) {
      try { fs.rmSync(path.join(AUDIO_DIR, name), { recursive: true, force: true }); removed++; } catch {}
      continue;
    }
    if (!/\.(part|ytdl|temp)$/i.test(name) && !/\.part-Frag\d+$/i.test(name)) continue;
    try { fs.unlinkSync(path.join(AUDIO_DIR, name)); removed++; } catch {}
  }
  return removed;
}

function orphanFiles(known) {
  let files;
  try { files = fs.readdirSync(AUDIO_DIR); } catch { return []; }
  return files.filter(name => !known.has(name) && !name.startsWith(WORK_PREFIX) && !/\.(part|ytdl|temp)$/i.test(name));
}

function lastErrorLine(stderr) {
  const lines = String(stderr).split(/\r?\n/).filter(l => l.trim());
  const errors = lines.filter(l => /error/i.test(l));
  const line = (errors.length ? errors[errors.length - 1] : lines[lines.length - 1]) || '';
  return line.replace(/^ERROR:\s*/i, '').slice(0, 300);
}

// yt-dlp called with an array of args and no shell, so a pasted URL is never interpreted by a shell.
// the trailing '--' makes sure a URL starting with a dash is read as a URL and not as an option.
function ytdlpJson(args) {
  return new Promise((resolve, reject) => {
    execFile(YTDLP, [...COOKIE_ARGS, ...args], { maxBuffer: 128 * 1024 * 1024, timeout: 120000, killSignal: 'SIGKILL' }, (err, stdout, stderr) => {
      if (err && !stdout) {
        if (err.code === 'ENOENT') return reject(new Error('yt-dlp introuvable, vérifie YTDLP_PATH'));
        if (err.killed) return reject(new Error('yt-dlp ne répond plus, arrêté après 120 secondes'));
        return reject(new Error(lastErrorLine(stderr) || err.message));
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error('réponse de yt-dlp illisible'));
      }
    });
  });
}

// Windows has no process groups: killing yt-dlp alone left its ffmpeg child converting to the end.
function killTree(child) {
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).on('error', () => child.kill());
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

function runDownload(url, base, job) {
  const work = path.join(AUDIO_DIR, WORK_PREFIX + job.id);
  const cleanup = () => fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  return new Promise((resolve, reject) => {
    // YouTube hands out passing 403s and throttles: retried here rather than counted as a dead track.
    const args = ['--no-playlist', '--newline', '--no-warnings', '--no-mtime',
      '--retries', '5', '--fragment-retries', '5', '--extractor-retries', '3', ...COOKIE_ARGS,
      '-o', path.join(work, base + '.%(ext)s')];

    if (job.format === 'source') {
      // le selecteur est la piece essentielle : sans lui yt-dlp prendrait l'Opus, et --audio-format m4a
      // le transcoderait en AAC, donc une perte ajoutee au lieu d'une simple copie.
      args.push('-f', 'bestaudio[acodec^=mp4a]/bestaudio');
      args.push('--extract-audio', '--audio-format', 'm4a', '--audio-quality', '160K');
      // remuxage sans perte, juste pour que le fichier porte son titre une fois exporte
      args.push('--embed-metadata');
    } else {
      // fixed on purpose, no bitrate setting: the source is already lossy, so the best encoder setting is the only sensible one.
      args.push('--extract-audio', '--audio-format', job.format, '--audio-quality', '0');
    }
    // mp3 carries tags and a cover, wav has no tag container so there is nothing to embed.
    if (job.format === 'mp3') args.push('--embed-metadata', '--embed-thumbnail');
    if (FFMPEG_LOCATION) args.push('--ffmpeg-location', FFMPEG_LOCATION);
    args.push('--', url);

    // detached gives the child its own process group on Unix, so killTree can reach ffmpeg too.
    const child = spawn(YTDLP, args, { detached: process.platform !== 'win32' });
    children.set(job.id, child);
    let stderr = '';
    let stalled = false;

    // the watchdog is pushed back on every line yt-dlp writes, so a slow but live download is never killed.
    let watchdog;
    const bump = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => { stalled = true; killTree(child); }, STALL_MS);
    };
    bump();

    child.stdout.on('data', (chunk) => {
      bump();
      for (const line of String(chunk).split(/\r?\n/)) {
        const percent = /\[download\]\s+([\d.]+)%/.exec(line);
        if (percent) {
          job.percent = Number(percent[1]);
          job.phase = 'téléchargement';
        } else if (line.includes('[ExtractAudio]')) {
          job.percent = 100;
          job.phase = 'conversion en ' + job.format;
        }
      }
    });
    child.stderr.on('data', (chunk) => { bump(); stderr += chunk; });

    child.on('error', (err) => {
      clearTimeout(watchdog);
      children.delete(job.id);
      cleanup();
      reject(new Error(err.code === 'ENOENT' ? 'yt-dlp introuvable, vérifie YTDLP_PATH' : err.message));
    });
    child.on('close', (code) => {
      clearTimeout(watchdog);
      children.delete(job.id);
      if (stalled) {
        cleanup();
        return reject(new Error('aucune progression pendant 2 minutes, yt-dlp a été arrêté'));
      }
      if (job.cancelled) {
        cleanup();
        return reject(new Error('annulé'));
      }
      if (code === 0) {
        try {
          fs.renameSync(path.join(work, base + '.' + job.stored), path.join(AUDIO_DIR, base + '.' + job.stored));
        } catch {
          cleanup();
          return reject(new Error('fichier audio introuvable après conversion'));
        }
        cleanup();
        return resolve();
      }
      cleanup();
      const err = new Error(lastErrorLine(stderr) || ('yt-dlp a quitté avec le code ' + code));
      err.log = stderr;
      reject(err);
    });
  });
}

// pure: the integrated loudness from the ebur128 summary, the last "I:" line, which comes after the
// per-frame lines. null when ffmpeg printed no summary, a silent or unreadable file.
function parseLoudness(stderr) {
  const all = [...String(stderr).matchAll(/I:\s+(-?\d+(?:\.\d+)?) LUFS/g)];
  if (!all.length) return null;
  const value = Number(all[all.length - 1][1]);
  return Number.isFinite(value) && value > -70 ? value : null;
}

// about a second per track: ffmpeg decodes the whole file without writing anything.
function measureLoudness(file) {
  const ffmpeg = FFMPEG_LOCATION ? path.join(FFMPEG_LOCATION, 'ffmpeg') : 'ffmpeg';
  return new Promise((resolve) => {
    execFile(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=framelog=quiet', '-f', 'null', '-'],
      { maxBuffer: 64 * 1024 * 1024, timeout: 120000, killSignal: 'SIGKILL' },
      (err, stdout, stderr) => resolve(parseLoudness(stderr)));
  });
}

module.exports = {
  children, sweepPartials, orphanFiles, lastErrorLine, ytdlpJson, killTree,
  runDownload, parseLoudness, measureLoudness,
};
