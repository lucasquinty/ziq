// classic scripts, not modules: they share one global scope, loaded in the order index.html lists them.
// Each file is one section of what used to be app.js, so nothing had to change in how they talk.
const audio = document.getElementById('audio');
const tracksList = document.getElementById('tracks');
const libraryMain = document.querySelector('main');
const jobsList = document.getElementById('jobs');
const activeJobs = document.getElementById('active-jobs');
const selectionBar = document.getElementById('selection-bar');
const search = document.getElementById('search');
const libraryNav = document.getElementById('library-nav');
const player = document.getElementById('player');
const seek = document.getElementById('seek');
const volume = document.getElementById('volume');
const downloadDialog = document.getElementById('download-dialog');
const playlistDialog = document.getElementById('playlist-dialog');
const settingsDialog = document.getElementById('settings-dialog');
const listDialog = document.getElementById('list-dialog');
const queueDialog = document.getElementById('queue-dialog');
const askDialog = document.getElementById('ask-dialog');
const ICON_PLAY = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2l10 6-10 6z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2h4v12H3zM9 2h4v12H9z"/></svg>';

// alert and confirm froze rendering, could not be styled, and broke the app feel once installed on a phone.
function notify(text, isError) {
  const toast = document.createElement('div');
  toast.className = 'toast' + (isError ? ' error' : '');
  toast.textContent = text;
  document.getElementById('toasts').appendChild(toast);
  setTimeout(() => toast.remove(), isError ? 8000 : 4000);
}

// resolves true only on Confirmer: Escape, the backdrop or Annuler all count as no.
function ask(text) {
  document.getElementById('ask-text').textContent = text;
  askDialog.returnValue = '';
  askDialog.showModal();
  return new Promise((resolve) => {
    askDialog.addEventListener('close', () => resolve(askDialog.returnValue === 'yes'), { once: true });
  });
}

const JOB_LABEL = {
  queued: 'en attente', probing: 'analyse', downloading: 'téléchargement',
  done: 'terminé', error: 'erreur',
};
// a job is treated as running unless it says otherwise: an unknown status must never hide the stop button.
const JOB_FINISHED = ['done', 'error', 'cancelled'];

let tracks = [];
let playlists = [];
let visible = [];
let selected = new Set();
let lastCheckedId = '';
let selectMode = false;
let drag = null;
let listTarget = null;
let sourceTimer = null;
let sourceChecked = '';
let passwordRequired = false;
let users = [];
let currentUserId = '';
let playQueue = [];
let queueIndex = -1;
let resumeTarget = 0;
let lastProgressSave = 0;
let searchTimer = null;
let lastPositionPush = 0;
try {
  const saved = JSON.parse(localStorage.getItem('ziq-queue') || '{}');
  if (Array.isArray(saved.ids)) {
    playQueue = saved.ids.filter(id => typeof id === 'string');
    queueIndex = Math.min(Math.max(0, Number(saved.index) || 0), Math.max(0, playQueue.length - 1));
  }
} catch {}
let currentId = '';
let shuffleOn = localStorage.getItem('ziq-shuffle') === '1';
let repeatMode = localStorage.getItem('ziq-repeat') || 'off'; // off | all | one
const FORMAT_LABELS = { source: 'Source, AAC copié', mp3: 'MP3' };
let defaultFormat = FORMAT_LABELS[localStorage.getItem('ziq-format')] ? localStorage.getItem('ziq-format') : 'source';
// which section of the library is open. music = the songs, podcasts = what runs long, liked = the hearts.
const VIEWS = ['music', 'liked', 'podcasts', 'playlist', 'collection'];
let view = { type: 'music', value: '' };
try {
  const saved = JSON.parse(localStorage.getItem('ziq-view') || '{}');
  if (VIEWS.includes(saved.type)) view = { type: saved.type, value: saved.value || '' };
} catch {}
let seeking = false;
let jobTimer = null;
let lastAddedTotal = 0;

// the slider is what the user chose, audio.volume is that times the track's own correction.
let userVolume = Number(localStorage.getItem('ziq-volume') || '1');
let normalizeOn = localStorage.getItem('ziq-normalize') !== '0';
let sortBy = localStorage.getItem('ziq-sort') || 'manual';
volume.value = Math.round(userVolume * 100);
// a common streaming level. Only loud tracks are brought down to it: audio.volume cannot go above 1, and
// boosting through Web Audio would cut playback on a locked iPhone, which matters more.
const LOUDNESS_TARGET = -14;

function trackGain(track) {
  if (!normalizeOn || !track || track.loudness === null || track.loudness === undefined) return 1;
  return Math.min(1, Math.pow(10, (LOUDNESS_TARGET - Number(track.loudness)) / 20));
}

function applyVolume() {
  audio.volume = userVolume * trackGain(trackById(currentId));
}
applyVolume();

// quiet: true for the calls that display their own error next to their form.
// everything else says out loud what failed, because a refused action that stays silent looks like a dead button.
async function api(path, options = {}) {
  const { quiet, ...fetchOptions } = options;
  let res;
  try {
    res = await fetch('/api' + path, {
      ...fetchOptions,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    });
  } catch {
    // quiet calls stay quiet offline too, or the job poll would stack a toast every 1.5 s.
    if (!quiet) notify('Impossible de joindre le serveur. Vérifie qu\'il tourne toujours.', true);
    throw new Error('network error');
  }
  if (res.status === 401) {
    document.getElementById('app').hidden = true;
    document.getElementById('login-screen').hidden = false;
    throw new Error('unauthorized');
  }
  if (res.status === 403) {
    const body = await res.clone().json().catch(() => ({}));
    if (body.error === 'utilisateur non choisi') {
      showUserScreen();
      throw new Error('no user');
    }
  }
  if (!res.ok && !quiet) {
    const body = await res.clone().json().catch(() => ({}));
    const detail = body.error || ('réponse ' + res.status + ' du serveur');
    notify('Action refusée : ' + detail
      + (res.status === 404 ? '. Cette route est inconnue du serveur, il tourne sûrement dans une ancienne version : relance npm start.' : ''), true);
    console.warn('[ziq]', options.method || 'GET', '/api' + path, res.status, detail);
  }
  return res;
}

function formatTime(seconds) {
  if (!seconds || !isFinite(seconds)) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  return m + ':' + String(s).padStart(2, '0');
}

function trackById(id) {
  return tracks.find(t => t.id === id);
}

function makeButton(label, className, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  if (className) button.className = className;
  button.textContent = label;
  button.addEventListener('click', onClick);
  return button;
}
