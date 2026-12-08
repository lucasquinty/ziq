// La validation de configuration est pure : elle reçoit des valeurs et deux sondes, pas des variables
// d'environnement ni le disque.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ziq-config-'));
process.env.ZIQ_AUDIO_DIR = path.join(tmp, 'audio');
process.env.ZIQ_THUMB_DIR = path.join(tmp, 'thumbs');
process.env.ZIQ_DB_FILE = path.join(tmp, 'local.db');

const test = require('node:test');
const assert = require('node:assert');
const { configProblems } = require('../server.js');

const bonne = {
  port: 3100,
  audioDir: '/a',
  thumbDir: '/t',
  dbDir: '/d',
  tursoUrl: '',
  tursoToken: '',
  spotifyId: '',
  spotifySecret: '',
  ffmpegLocation: '',
  writable: () => true,
  exists: () => true,
};

test('une configuration correcte ne remonte rien', () => {
  const { fatal, warnings } = configProblems(bonne);
  assert.deepEqual(fatal, []);
  assert.deepEqual(warnings, []);
});

test('un port invalide est fatal', () => {
  for (const port of ['abc', 0, 70000, '', 3100.5]) {
    const { fatal } = configProblems({ ...bonne, port });
    assert.equal(fatal.length, 1, 'port ' + port + ' doit être refusé');
    assert.match(fatal[0], /PORT/);
  }
});

test('un dossier non accessible en écriture est fatal, et il est nommé', () => {
  const { fatal } = configProblems({ ...bonne, writable: (dir) => dir !== '/t' });
  assert.equal(fatal.length, 1);
  assert.match(fatal[0], /pochettes/);
});

test('les identifiants Turso vont par deux', () => {
  assert.equal(configProblems({ ...bonne, tursoUrl: 'libsql://x' }).fatal.length, 1);
  assert.equal(configProblems({ ...bonne, tursoToken: 'jeton' }).fatal.length, 1);
  assert.equal(configProblems({ ...bonne, tursoUrl: 'libsql://x', tursoToken: 'jeton' }).fatal.length, 0);
});

test('une moitié de configuration Spotify avertit sans bloquer le démarrage', () => {
  const { fatal, warnings } = configProblems({ ...bonne, spotifyId: 'abc' });
  assert.deepEqual(fatal, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Spotify/);
});

test('un chemin ffmpeg inexistant avertit sans bloquer le démarrage', () => {
  const { fatal, warnings } = configProblems({ ...bonne, ffmpegLocation: 'C:\\bin', exists: () => false });
  assert.deepEqual(fatal, []);
  assert.match(warnings[0], /FFMPEG_LOCATION/);
});
