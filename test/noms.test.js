// cleanName sert a la creation comme au renommage : un seul endroit, donc un seul comportement.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ziq-noms-'));
process.env.ZIQ_AUDIO_DIR = path.join(tmp, 'audio');
process.env.ZIQ_THUMB_DIR = path.join(tmp, 'thumbs');
process.env.ZIQ_DB_FILE = path.join(tmp, 'local.db');

const test = require('node:test');
const assert = require('node:assert');
const { cleanName } = require('../server.js');

test('cleanName resserre les espaces et coupe les bords', () => {
  assert.equal(cleanName('  Soirée  '), 'Soirée');
  assert.equal(cleanName('deux   espaces'), 'deux espaces');
  assert.equal(cleanName('saut\nde ligne'), 'saut de ligne');
  assert.equal(cleanName('tab\tulation'), 'tab ulation');
});

test('cleanName refuse le vide et accepte les accents', () => {
  assert.equal(cleanName(''), '');
  assert.equal(cleanName('   '), '');
  assert.equal(cleanName(undefined), '');
  assert.equal(cleanName(null), '');
  assert.equal(cleanName('Été à Noël'), 'Été à Noël');
});

test('cleanName plafonne a 120 caracteres', () => {
  assert.equal(cleanName('x'.repeat(300)).length, 120);
});

test('tidyMeta retire les mentions de mise en ligne et sépare artiste et titre', () => {
  const { tidyMeta } = require('../server.js');
  assert.deepEqual(tidyMeta({ title: 'Daft Punk - Get Lucky (Official Video) [HD]', uploader: 'DaftPunkVEVO' }),
    { title: 'Get Lucky', artist: 'Daft Punk' });
  assert.deepEqual(tidyMeta({ title: 'Stromae - Papaoutai (Clip Officiel)', channel: 'Stromae' }),
    { title: 'Papaoutai', artist: 'Stromae' });
  // les versions restent distinctes : un remix n'est pas du bruit
  assert.deepEqual(tidyMeta({ title: 'Artiste - Titre (Remix) [Lyrics]', uploader: 'Une chaine' }),
    { title: 'Titre (Remix)', artist: 'Artiste' });
  // YouTube Music donne deja les bons champs
  assert.deepEqual(tidyMeta({ title: 'x', track: 'Titre', artist: 'Artiste - Topic' }), { title: 'Titre', artist: 'Artiste' });
  // un vrai artiste renseigne, autre que la chaine : le tiret du titre est respecte
  assert.deepEqual(tidyMeta({ title: 'Part 1 - Intro', artist: 'Groupe', uploader: 'Label' }), { title: 'Part 1 - Intro', artist: 'Groupe' });
  assert.equal(tidyMeta({ title: '(Official Video)' }).title, '(Official Video)');
});
