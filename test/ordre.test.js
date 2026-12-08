// reorderSlots redistribue les places deja occupees, ce qui permet de reordonner ce qui est
// affiche sans deplacer ce qui est filtre.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ziq-ordre-'));
process.env.ZIQ_AUDIO_DIR = path.join(tmp, 'audio');
process.env.ZIQ_THUMB_DIR = path.join(tmp, 'thumbs');
process.env.ZIQ_DB_FILE = path.join(tmp, 'local.db');

const test = require('node:test');
const assert = require('node:assert');
const { reorderSlots } = require('../server.js');

test('un ordre complet redistribue les places dans le nouvel ordre', () => {
  const current = [{ id: 'a', position: 0 }, { id: 'b', position: 1 }, { id: 'c', position: 2 }];
  assert.deepEqual(reorderSlots(current, ['c', 'a', 'b']), [
    { id: 'c', position: 0 }, { id: 'a', position: 1 }, { id: 'b', position: 2 },
  ]);
});

test('les places non contigues sont conservees telles quelles', () => {
  // c'est le coeur du mecanisme : seules les places 3 et 7 changent de main, les autres pistes
  // de la bibliotheque gardent les leurs
  const current = [{ id: 'a', position: 3 }, { id: 'b', position: 7 }];
  assert.deepEqual(reorderSlots(current, ['b', 'a']), [
    { id: 'b', position: 3 }, { id: 'a', position: 7 },
  ]);
});

test('l\'ordre dans lequel la base renvoie les lignes n\'a pas d\'importance', () => {
  const desordre = [{ id: 'c', position: 2 }, { id: 'a', position: 0 }, { id: 'b', position: 1 }];
  assert.deepEqual(reorderSlots(desordre, ['b', 'c', 'a']), [
    { id: 'b', position: 0 }, { id: 'c', position: 1 }, { id: 'a', position: 2 },
  ]);
});

test('les identifiants inconnus sont ignores', () => {
  const current = [{ id: 'a', position: 5 }, { id: 'b', position: 6 }];
  assert.deepEqual(reorderSlots(current, ['fantome', 'b', 'a']), [
    { id: 'b', position: 5 }, { id: 'a', position: 6 },
  ]);
  assert.deepEqual(reorderSlots(current, []), []);
  assert.deepEqual(reorderSlots([], ['a']), []);
});

test('des places negatives, comme celles des pistes ajoutees en tete, sont triees correctement', () => {
  const current = [{ id: 'vieille', position: 2 }, { id: 'neuve', position: -1 }];
  assert.deepEqual(reorderSlots(current, ['vieille', 'neuve']), [
    { id: 'vieille', position: -1 }, { id: 'neuve', position: 2 },
  ]);
});
