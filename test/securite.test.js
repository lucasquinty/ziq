// Lot securite : comparaison a temps constant, bornes du dossier audio, identifiants de video,
// et refus d'ouvrir sur le reseau sans mot de passe.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ziq-secu-'));
process.env.ZIQ_AUDIO_DIR = path.join(tmp, 'audio');
process.env.ZIQ_THUMB_DIR = path.join(tmp, 'thumbs');
process.env.ZIQ_DB_FILE = path.join(tmp, 'local.db');

const test = require('node:test');
const assert = require('node:assert');
const { samePassword, insideAudioDir, SAFE_ID, configProblems } = require('../server.js');

test('samePassword compare sans laisser fuir la longueur', () => {
  assert.equal(samePassword('secret', 'secret'), true);
  assert.equal(samePassword('secret', 'secrex'), false);
  assert.equal(samePassword('', ''), true);
  assert.equal(samePassword('court', 'un mot de passe beaucoup plus long'), false);
  assert.equal(samePassword(undefined, 'secret'), false);
  assert.equal(samePassword('accentué', 'accentué'), true);
});

test('insideAudioDir accepte un nom simple et refuse toute sortie du dossier', () => {
  assert.equal(insideAudioDir('abc123.mp3'), true);
  assert.equal(insideAudioDir('sous/dossier.mp3'), true);
  assert.equal(insideAudioDir('../ailleurs.mp3'), false);
  assert.equal(insideAudioDir('../../etc/passwd'), false);
  assert.equal(insideAudioDir('/etc/passwd'), false);
  assert.equal(insideAudioDir(''), false);
  assert.equal(insideAudioDir(undefined), false);
});

test('SAFE_ID n\'accepte que ce que YouTube produit vraiment', () => {
  assert.ok(SAFE_ID.test('dQw4w9WgXcQ'));
  assert.ok(SAFE_ID.test('a_b-c123'));
  assert.ok(!SAFE_ID.test('../evasion'));
  assert.ok(!SAFE_ID.test('avec espace'));
  assert.ok(!SAFE_ID.test('point.point'));
  assert.ok(!SAFE_ID.test(''));
  assert.ok(!SAFE_ID.test('x'.repeat(65)));
});

const bonne = {
  port: 3100, host: '127.0.0.1', loopback: ['127.0.0.1', 'localhost', '::1'], password: '',
  audioDir: '/a', thumbDir: '/t', dbDir: '/d', tursoUrl: '', tursoToken: '',
  spotifyId: '', spotifySecret: '', ffmpegLocation: '',
  writable: () => true, exists: () => true,
};

test('en local sans mot de passe, le demarrage est permis', () => {
  assert.deepEqual(configProblems(bonne).fatal, []);
  assert.deepEqual(configProblems({ ...bonne, host: '::1' }).fatal, []);
});

test('ouvrir sur le reseau sans mot de passe est refuse', () => {
  const { fatal } = configProblems({ ...bonne, host: '0.0.0.0' });
  assert.equal(fatal.length, 1);
  assert.match(fatal[0], /ZIQ_PASSWORD/);
});

test('ouvrir sur le reseau avec un mot de passe est permis', () => {
  assert.deepEqual(configProblems({ ...bonne, host: '0.0.0.0', password: 'secret' }).fatal, []);
});
