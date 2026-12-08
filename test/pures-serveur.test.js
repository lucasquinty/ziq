// Pure helpers of server.js. Requiring server.js is only safe because its bootstrap sits behind
// require.main === module: no listening socket, no migration, no real database touched here.
const tmp = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'ziq-test-'));
process.env.ZIQ_AUDIO_DIR = require('node:path').join(tmp, 'audio');
process.env.ZIQ_THUMB_DIR = require('node:path').join(tmp, 'thumbs');
process.env.ZIQ_DB_FILE = require('node:path').join(tmp, 'local.db');

const test = require('node:test');
const assert = require('node:assert');
const { classifySource, namesOneVideo, safeFileName, lastErrorLine, resolveFormat, FORMATS, MIME } = require('../server.js');

test('classifySource reconnaît les liens YouTube', () => {
  assert.deepEqual(classifySource('https://www.youtube.com/watch?v=abc12345678'), { source: 'youtube' });
  assert.deepEqual(classifySource('https://youtu.be/abc12345678'), { source: 'youtube' });
  assert.deepEqual(classifySource('https://music.youtube.com/watch?v=abc'), { source: 'youtube' });
});

test('classifySource lit un identifiant Spotify malgré le segment de langue', () => {
  assert.deepEqual(
    classifySource('https://open.spotify.com/intl-fr/playlist/37i9dQZF1DX'),
    { source: 'spotify', kind: 'playlist', id: '37i9dQZF1DX' }
  );
  assert.deepEqual(
    classifySource('https://open.spotify.com/album/1A2b3C'),
    { source: 'spotify', kind: 'album', id: '1A2b3C' }
  );
});

test('classifySource lit un identifiant Deezer malgré le segment de langue', () => {
  assert.deepEqual(
    classifySource('https://www.deezer.com/fr/playlist/8675309'),
    { source: 'deezer', kind: 'playlist', id: '8675309' }
  );
  assert.deepEqual(
    classifySource('https://deezer.com/album/123'),
    { source: 'deezer', kind: 'album', id: '123' }
  );
});

test('classifySource refuse ce qui n\'est pas une des trois sources', () => {
  assert.equal(classifySource('https://soundcloud.com/a/b'), null);
  assert.equal(classifySource('pas une adresse'), null);
  assert.equal(classifySource('ftp://www.youtube.com/watch?v=abc'), null);
  assert.equal(classifySource(''), null);
  assert.equal(classifySource('https://open.spotify.com/track/abc'), null);
});

test('namesOneVideo distingue une vidéo d\'une liste', () => {
  // le cas qui avait fait télécharger une radio entière : une vidéo suivie d'un &list=
  assert.equal(namesOneVideo('https://www.youtube.com/watch?v=abc&list=RDEMxyz&start_radio=1'), true);
  assert.equal(namesOneVideo('https://www.youtube.com/playlist?list=PL123'), false);
  assert.equal(namesOneVideo('https://youtu.be/abc12345678?list=PL123'), true);
  assert.equal(namesOneVideo('https://www.youtube.com/shorts/abc12345678'), true);
  assert.equal(namesOneVideo('https://www.youtube.com/live/abc12345678'), true);
  assert.equal(namesOneVideo('https://youtu.be/'), false);
  assert.equal(namesOneVideo('pas une adresse'), false);
});

test('safeFileName retire les caractères interdits par Windows', () => {
  assert.equal(safeFileName('a/b\\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j');
  assert.equal(safeFileName('  deux   espaces  '), 'deux espaces');
  assert.equal(safeFileName(''), 'piste');
  assert.equal(safeFileName('   '), 'piste');
  assert.equal(safeFileName('x'.repeat(200)).length, 120);
});

test('lastErrorLine garde la dernière ligne d\'erreur, sans son préfixe', () => {
  assert.equal(lastErrorLine('bruit\nERROR: video indisponible\n'), 'video indisponible');
  // la dernière ligne qui mentionne une erreur gagne, et le préfixe n'est retiré qu'en début de ligne
  assert.equal(lastErrorLine('premier ERROR: a\nsecond ERROR: b'), 'second ERROR: b');
  assert.equal(lastErrorLine('aucune mention\ndernière ligne'), 'dernière ligne');
  assert.equal(lastErrorLine(''), '');
  assert.equal(lastErrorLine('ERROR: ' + 'x'.repeat(500)).length, 300);
});

test('resolveFormat traduit la consigne en format de fichier', () => {
  // 'source' est une consigne, pas une extension : ce qui atterrit sur le disque est de l'AAC
  assert.equal(resolveFormat('source'), 'm4a');
  assert.equal(resolveFormat('mp3'), 'mp3');
  assert.equal(resolveFormat('wav'), 'wav');
});

test('chaque format accepte a un type MIME, sinon le streaming par plages casse', () => {
  assert.deepEqual(FORMATS, ['source', 'mp3']);
  for (const demande of FORMATS) {
    assert.ok(MIME[resolveFormat(demande)], 'type MIME manquant pour ' + demande);
  }
  assert.equal(MIME.m4a, 'audio/mp4');
});

test('classifySource refuse les chaînes, recherches et flux YouTube', () => {
  for (const url of ['https://www.youtube.com/@unechaine', 'https://www.youtube.com/channel/UCabc',
    'https://www.youtube.com/results?search_query=x', 'https://www.youtube.com/feed/subscriptions',
    'https://www.youtube.com/', 'https://youtu.be/']) {
    assert.equal(classifySource(url), null, url);
  }
  for (const url of ['https://www.youtube.com/playlist?list=PL1', 'https://www.youtube.com/shorts/abc',
    'https://www.youtube.com/live/abc', 'https://www.youtube.com/embed/abc']) {
    assert.deepEqual(classifySource(url), { source: 'youtube' }, url);
  }
});

test('capped coupe la liste au plafond et le dit', () => {
  const { capped, MAX_ENTRIES } = require('../server.js');
  const small = { label: 'L', entries: [1, 2] };
  assert.equal(capped(small), small);
  const big = capped({ label: 'L', entries: Array.from({ length: MAX_ENTRIES + 5 }, (_, i) => i) });
  assert.equal(big.entries.length, MAX_ENTRIES);
  assert.match(big.label, /limité/);
});

test('parseLoudness lit le niveau intégré du résumé, pas celui des trames', () => {
  const { parseLoudness } = require('../server.js');
  const sortie = [
    't: 0.4  TARGET:-23 LUFS  M: -12.0 S:-120.7  I: -70.0 LUFS  LRA: 0.0 LU',
    '  Integrated loudness:',
    '    I:          -6.7 LUFS',
    '    Threshold: -17.2 LUFS',
  ].join('\n');
  assert.equal(parseLoudness(sortie), -6.7);
  assert.equal(parseLoudness('rien'), null);
  assert.equal(parseLoudness('    I:         -70.0 LUFS'), null, 'un silence ne donne pas de niveau');
});
