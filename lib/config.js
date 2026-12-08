// every environment variable is read here and nowhere else, so the whole configuration fits on one screen.
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');

const PORT = process.env.PORT || 3100;
// loopback by default: the previous 0.0.0.0 exposed the whole library, downloads included, to anyone
// on the same Wi-Fi, and the shipped configuration had no password at all.
const HOST = process.env.ZIQ_HOST || '127.0.0.1';
const LOOPBACK = ['127.0.0.1', 'localhost', '::1'];
const PASSWORD = process.env.ZIQ_PASSWORD || '';
// explicit order instead of whatever the PATH happens to hold: the binary shipped next to the server
// used to win or lose depending on how Windows resolved the bare name.
const BUNDLED_YTDLP = path.join(ROOT, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
const YTDLP = process.env.YTDLP_PATH || (fs.existsSync(BUNDLED_YTDLP) ? BUNDLED_YTDLP : 'yt-dlp');
const FFMPEG_LOCATION = process.env.FFMPEG_LOCATION || '';
// for videos that demand a signed in session. Firefox works best: Chrome encrypts its cookies on Windows.
const COOKIES_BROWSER = process.env.ZIQ_COOKIES_BROWSER || '';
const AUDIO_DIR = process.env.ZIQ_AUDIO_DIR || path.join(ROOT, 'data', 'audio');
const THUMB_DIR = process.env.ZIQ_THUMB_DIR || path.join(ROOT, 'data', 'thumbs');
// overridable so a test can work on a throwaway database instead of the real library.
const DB_FILE = process.env.ZIQ_DB_FILE || path.join(ROOT, 'data', 'local.db');

const SPOTIFY_ID = process.env.SPOTIFY_CLIENT_ID || '';
const SPOTIFY_SECRET = process.env.SPOTIFY_CLIENT_SECRET || '';
// these three are overridable only so the import can be tested against a local mock, nothing to set in .env.
const SPOTIFY_API = process.env.SPOTIFY_API_BASE || 'https://api.spotify.com/v1';
const SPOTIFY_TOKEN_URL = process.env.SPOTIFY_TOKEN_URL || 'https://accounts.spotify.com/api/token';
const DEEZER_API = process.env.DEEZER_API_BASE || 'https://api.deezer.com';

// nothing in YouTube metadata says "podcast", so the split rests on length: past twenty minutes a file
// behaves like an episode rather than a song. It is only a first guess, the interface can move a track over.
const PODCAST_MIN_SECONDS = 20 * 60;
// no progress for this long means yt-dlp is stuck: the queue runs one job at a time, so it must be freed.
const STALL_MS = 2 * 60 * 1000;
const EXTERNAL_TIMEOUT_MS = 20 * 1000;
const MAX_IDS = 2000;
const JOB_LOG_MAX = 16 * 1024;
// same ceiling for every source: a YouTube mix or a channel-sized playlist must not fill the queue for days.
const MAX_ENTRIES = 1000;
const LOGIN_MAX_TRIES = 10;
const LOGIN_BLOCK_MS = 10 * 60 * 1000;
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
// same principle as the shared calendar: one password for the household, then each person says who
// they are and only sees their own library. A convenience separation, not a security boundary.
const DEFAULT_USERS = [{ id: 'lucas', name: 'Lucas' }, { id: 'marie-lou', name: 'Marie-Lou' }];
// routes that must stay reachable before a user has been chosen
const OPEN_PATHS = ['/session', '/login', '/logout', '/health', '/users'];
// yt-dlp output is data, not a path: an unexpected id must not be able to write or delete elsewhere.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const KINDS = ['music', 'podcast'];
// where everything a link brings back should land, on top of sitting in the library.
const DESTINATIONS = ['none', 'liked', 'podcast', 'playlist', 'new'];

// 'source' n'est pas un format de fichier mais une consigne : garder le flux d'origine. YouTube sert
// de l'AAC autour de 128 kbit/s et de l'Opus un peu meilleur, mais Safari ne lit pas l'Opus, et le
// convertir ajouterait une seconde compression. On prend donc l'AAC tel quel, et on ne convertit que
// si la video n'en propose pas, cas rare.
// no WAV any more: it was the same lossy stream decoded, ten times bigger and nothing better. Any editor
// opens the Source file directly. MIME keeps wav so a file left from before still plays.
const FORMATS = ['source', 'mp3'];
const MIME = { m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav' };

// pure : ce que l'utilisateur demande, et ce qui finit reellement sur le disque.
function resolveFormat(requested) {
  return requested === 'source' ? 'm4a' : requested;
}
const YT_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtu.be'];
const SPOTIFY_HOSTS = ['open.spotify.com', 'play.spotify.com'];
const DEEZER_HOSTS = ['deezer.com', 'www.deezer.com'];

// pure on purpose: the tests feed it values instead of environment variables.
function configProblems(config) {
  const fatal = [];
  const warnings = [];

  const port = Number(config.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    fatal.push('PORT doit être un entier entre 1 et 65535, reçu : ' + config.port);
  }
  for (const [label, dir] of [['dossier audio', config.audioDir], ['dossier des pochettes', config.thumbDir],
    ['dossier de la base', config.dbDir]]) {
    if (!config.writable(dir)) fatal.push(label + ' non accessible en écriture : ' + dir);
  }
  // ouvrir sur le reseau sans mot de passe donnerait a n'importe qui la bibliotheque et le droit de
  // lancer des telechargements : c'est le seul cas ou l'on refuse de demarrer pour une question d'expo.
  if (config.host && !config.loopback.includes(config.host) && !config.password) {
    fatal.push('ZIQ_HOST=' + config.host + ' expose l\'application sur le réseau : renseigne ZIQ_PASSWORD');
  }
  if (!!config.tursoUrl !== !!config.tursoToken) {
    fatal.push('TURSO_DATABASE_URL et TURSO_AUTH_TOKEN vont ensemble, il en manque un');
  }
  if (!!config.spotifyId !== !!config.spotifySecret) {
    warnings.push('SPOTIFY_CLIENT_ID et SPOTIFY_CLIENT_SECRET vont ensemble, l\'import Spotify restera indisponible');
  }
  if (config.ffmpegLocation && !config.exists(config.ffmpegLocation)) {
    warnings.push('FFMPEG_LOCATION introuvable, la conversion échouera : ' + config.ffmpegLocation);
  }
  return { fatal, warnings };
}

module.exports = {
  COOKIES_BROWSER, PORT, HOST, LOOPBACK, PASSWORD, BUNDLED_YTDLP, YTDLP, FFMPEG_LOCATION, AUDIO_DIR, THUMB_DIR,
  DB_FILE, SPOTIFY_ID, SPOTIFY_SECRET, SPOTIFY_API, SPOTIFY_TOKEN_URL, DEEZER_API,
  PODCAST_MIN_SECONDS, STALL_MS, EXTERNAL_TIMEOUT_MS, MAX_IDS, JOB_LOG_MAX, MAX_ENTRIES,
  LOGIN_MAX_TRIES, LOGIN_BLOCK_MS, SESSION_MS, DEFAULT_USERS, OPEN_PATHS, SAFE_ID, KINDS,
  DESTINATIONS, FORMATS, MIME, resolveFormat, YT_HOSTS, SPOTIFY_HOSTS, DEEZER_HOSTS, configProblems,
};
