// La destination d'une tâche : où va tout ce que le lien ramène, en plus de la bibliothèque.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ziq-dest-'));
process.env.ZIQ_AUDIO_DIR = path.join(tmp, 'audio');
process.env.ZIQ_THUMB_DIR = path.join(tmp, 'thumbs');
process.env.ZIQ_DB_FILE = path.join(tmp, 'local.db');

const test = require('node:test');
const assert = require('node:assert');
const { parseDestination } = require('../server.js');

test('sans destination, rien de plus que la bibliothèque', () => {
  assert.deepEqual(parseDestination(undefined), { type: 'none', playlistId: '', name: '', error: '' });
  assert.deepEqual(parseDestination({}), { type: 'none', playlistId: '', name: '', error: '' });
  // un type inconnu ne doit pas faire échouer la tâche, il retombe sur none
  assert.equal(parseDestination({ type: 'nimporte' }).type, 'none');
});

test('coups de cœur et podcasts sont acceptés tels quels', () => {
  assert.equal(parseDestination({ type: 'liked' }).type, 'liked');
  assert.equal(parseDestination({ type: 'podcast' }).type, 'podcast');
});

test('une playlist existante doit être précisée', () => {
  assert.equal(parseDestination({ type: 'playlist', playlistId: 'abc' }).playlistId, 'abc');
  assert.equal(parseDestination({ type: 'playlist', playlistId: '  abc  ' }).playlistId, 'abc');
  assert.match(parseDestination({ type: 'playlist' }).error, /playlist/);
  assert.match(parseDestination({ type: 'playlist', playlistId: '   ' }).error, /playlist/);
  assert.match(parseDestination({ type: 'playlist', playlistId: 42 }).error, /playlist/);
});

test('une nouvelle playlist exige un nom, coupé à 120 caractères', () => {
  assert.deepEqual(
    parseDestination({ type: 'new', name: '  Soirée  ' }),
    { type: 'new', playlistId: '', name: 'Soirée', error: '' }
  );
  assert.match(parseDestination({ type: 'new' }).error, /nom/);
  assert.match(parseDestination({ type: 'new', name: '   ' }).error, /nom/);
  assert.equal(parseDestination({ type: 'new', name: 'x'.repeat(200) }).name.length, 120);
});
