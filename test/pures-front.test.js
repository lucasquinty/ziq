// le front touche le DOM dès sa première ligne, donc il ne peut pas être require() ici.
// Les deux fonctions visées sont pures : leur source est extraite et évaluée seule, sans toucher
// au code de production. Les fichiers de public/js sont lus ensemble, dans n'importe quel ordre : seules les fonctions visées comptent.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = path.join(__dirname, '..', 'public', 'js');
const source = fs.readdirSync(dir).map(name => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n');

function extract(name) {
  const start = source.indexOf('function ' + name + '(');
  assert.notEqual(start, -1, 'fonction ' + name + ' introuvable dans public/js');
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error('accolade fermante introuvable pour ' + name);
}

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext([
  extract('formatTime'),
  extract('jobPercent'),
  extract('normalizeText'),
  extract('withinOneEdit'),
  extract('looseMatch'),
  extract('sortedTracks'),
].join('\n'), sandbox);
const { formatTime, jobPercent, normalizeText, withinOneEdit, looseMatch, sortedTracks } = sandbox;

test('formatTime écrit les minutes, et les heures seulement quand il y en a', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(5), '0:05');
  assert.equal(formatTime(65), '1:05');
  assert.equal(formatTime(600), '10:00');
  assert.equal(formatTime(3600), '1:00:00');
  assert.equal(formatTime(3725), '1:02:05');
  assert.equal(formatTime(205.9), '3:25');
});

test('formatTime ne casse pas sur une durée absente ou infinie', () => {
  assert.equal(formatTime(undefined), '0:00');
  assert.equal(formatTime(null), '0:00');
  assert.equal(formatTime(NaN), '0:00');
  assert.equal(formatTime(Infinity), '0:00');
});

test('jobPercent combine les pistes faites et la progression de la piste en cours', () => {
  assert.equal(jobPercent({ total: 0, done: 0, percent: 42 }), 42);
  assert.equal(jobPercent({ total: 4, done: 1, percent: 50 }), 38);
  assert.equal(jobPercent({ total: 4, done: 2, percent: 0 }), 50);
  assert.equal(jobPercent({ total: 1, done: 0, percent: 100 }), 100);
});

test('jobPercent ne dépasse jamais 100', () => {
  assert.equal(jobPercent({ total: 2, done: 2, percent: 100 }), 100);
  assert.equal(jobPercent({ total: 0, done: 0, percent: 150 }), 100);
});

test('normalizeText retire les accents et la casse', () => {
  assert.equal(normalizeText('Françoise'), 'francoise');
  assert.equal(normalizeText('ÉTÉ à Noël'), 'ete a noel');
  assert.equal(normalizeText('Düsseldorf'), 'dusseldorf');
  assert.equal(normalizeText(''), '');
  assert.equal(normalizeText(undefined), '');
});

test('withinOneEdit tolere une lettre changee, ajoutee ou oubliee', () => {
  assert.equal(withinOneEdit('chanson', 'chanson'), true);
  assert.equal(withinOneEdit('chanson', 'chamson'), true);
  assert.equal(withinOneEdit('chanson', 'chansson'), true);
  assert.equal(withinOneEdit('chanson', 'chanon'), true);
  assert.equal(withinOneEdit('chanson', 'chamsom'), false);
  assert.equal(withinOneEdit('chanson', 'guitare'), false);
  assert.equal(withinOneEdit('abc', 'abcde'), false);
});

test('looseMatch trouve malgre les accents et une faute de frappe', () => {
  const titre = 'Françoise Hardy . Le temps de l\'amour';
  assert.equal(looseMatch(titre, 'francoise'), true, 'sans accent');
  assert.equal(looseMatch(titre, 'FRANCOISE'), true, 'en majuscules');
  assert.equal(looseMatch(titre, 'fransoise'), true, 'avec une faute');
  assert.equal(looseMatch(titre, 'temps amour'), true, 'deux mots dans le desordre');
  assert.equal(looseMatch(titre, 'hardy francoise'), true);
  assert.equal(looseMatch(titre, ''), true, 'une recherche vide montre tout');
  assert.equal(looseMatch(titre, 'guitare'), false);
});

test('looseMatch reste precis sur les recherches courtes', () => {
  // en dessous de quatre lettres, aucune faute toleree, sinon tout correspond a tout
  assert.equal(looseMatch('Beatles', 'bea'), true);
  assert.equal(looseMatch('Beatles', 'bez'), false);
  assert.equal(looseMatch('Beatles', 'beatlez'), true);
});

test('sortedTracks trie une copie, sans accents ni casse, et garde un artiste groupé', () => {
  const list = [
    { id: 'a', title: 'zèbre', artist: 'Émile', duration: 30, addedAt: '2026-01-02' },
    { id: 'b', title: 'Abricot', artist: 'emile', duration: 10, addedAt: '2026-01-03' },
    { id: 'c', title: 'Mangue', artist: 'Bach', duration: 20, addedAt: '2026-01-01' },
  ];
  const ids = (l) => l.map(t => t.id).join('');
  assert.equal(ids(sortedTracks(list, 'title')), 'bca');
  assert.equal(ids(sortedTracks(list, 'artist')), 'cba');
  assert.equal(ids(sortedTracks(list, 'duration')), 'bca');
  assert.equal(ids(sortedTracks(list, 'added')), 'bac');
  assert.equal(ids(list), 'abc', "la liste d'origine ne bouge pas");
});
