// small pure helpers shared by the routes and the queue.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { AUDIO_DIR, DESTINATIONS, MAX_IDS } = require('./config');

// returns the error text rather than silently trimming the list: deleting 1000 of 1500 selected tracks
// while reporting a success is worse than refusing the whole thing.
function idList(body) {
  const ids = (body && Array.isArray(body.ids)) ? body.ids.filter(id => typeof id === 'string' && id) : [];
  if (!ids.length) return { ids: [], error: 'aucune piste sélectionnée' };
  if (ids.length > MAX_IDS) return { ids: [], error: 'trop de pistes d\'un coup, maximum ' + MAX_IDS };
  return { ids, error: '' };
}

// pure: one place to normalise a list name, used by creation and by renaming alike.
function cleanName(raw) {
  return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

// brackets that only describe the upload, never the music. Remix, live, acoustic or remaster stay:
// they tell two versions apart, and both are meant to coexist in the library.
const UPLOAD_NOISE = /\s*[([][^)\]]*\b(official|officiel(le)?|video|vid[ée]o|clip|lyrics?|paroles|audio|visuali[sz]er|hd|hq|4k|mv)\b[^)\]]*[)\]]/gi;

function channelName(raw) {
  return cleanName(String(raw || '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, ''));
}

// pure. YouTube Music fills track and artist, plain uploads only have "Artiste - Titre (Official Video)"
// and a channel name. The split on the first dash only happens when the artist is unknown or is just the
// channel: a title with a dash from a real artist channel is left alone.
function tidyMeta(meta) {
  if (meta.track && meta.artist) return { title: cleanName(meta.track), artist: channelName(meta.artist) };
  let title = cleanName(String(meta.title || '').replace(UPLOAD_NOISE, ''));
  const channel = channelName(meta.uploader || meta.channel);
  let artist = channelName(meta.artist) || channel;
  const dash = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title);
  if (dash && (!meta.artist || channelName(meta.artist) === channel)) {
    artist = cleanName(dash[1]);
    title = cleanName(dash[2]);
  }
  return { title: title || cleanName(meta.title) || 'Sans titre', artist };
}

// pure. Maps a new order onto the slots those rows already occupied, so reordering what is on screen
// never disturbs what is filtered out: the five liked tracks swap their own five positions, the other
// twenty two keep theirs.
function reorderSlots(current, orderedIds) {
  const known = new Map(current.map(row => [String(row.id), Number(row.position)]));
  const ids = orderedIds.filter(id => known.has(id));
  const slots = ids.map(id => known.get(id)).sort((a, b) => a - b);
  return ids.map((id, index) => ({ id, position: slots[index] }));
}

// pure: the route still checks that a named playlist exists, which needs the database.
function parseDestination(raw) {
  const value = raw || {};
  const type = DESTINATIONS.includes(value.type) ? value.type : 'none';

  if (type === 'playlist') {
    const playlistId = typeof value.playlistId === 'string' ? value.playlistId.trim() : '';
    if (!playlistId) return { error: 'playlist non précisée' };
    return { type, playlistId, name: '', error: '' };
  }
  if (type === 'new') {
    const name = typeof value.name === 'string' ? value.name.trim().slice(0, 120) : '';
    if (!name) return { error: 'nom de playlist requis' };
    return { type, playlistId: '', name, error: '' };
  }
  return { type, playlistId: '', name: '', error: '' };
}

// pure, et sur des empreintes de meme longueur : comparer les mots de passe eux memes laissait fuir
// leur longueur et leur prefixe par le temps de reponse.
function samePassword(given, expected) {
  const a = crypto.createHash('sha256').update(String(given || '')).digest();
  const b = crypto.createHash('sha256').update(String(expected || '')).digest();
  return crypto.timingSafeEqual(a, b);
}

// placeholders for an IN list. MAX_IDS keeps it far below SQLite's limit on bound parameters.
function marks(list) {
  return list.map(() => '?').join(', ');
}

// every filesystem access goes through this: a filename must stay inside the audio folder.
function insideAudioDir(filename) {
  const root = path.resolve(AUDIO_DIR);
  const full = path.resolve(root, String(filename || ''));
  return full !== root && full.startsWith(root + path.sep);
}

function safeFileName(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'piste';
}

// pure: one version for the whole front, the hash of every file in public/. Editing any of them is enough
// to refresh the cache-busting query strings and the service worker cache, nothing to bump by hand.
function assetVersion(dir) {
  const hash = crypto.createHash('sha1');
  const files = fs.readdirSync(dir, { recursive: true }).map(String).sort();
  for (const name of files) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isFile()) hash.update(name).update(fs.readFileSync(file));
  }
  return hash.digest('hex').slice(0, 10);
}

module.exports = {
  assetVersion, tidyMeta, idList, cleanName, reorderSlots, parseDestination, samePassword, marks, insideAudioDir,
  safeFileName,
};
