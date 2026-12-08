// Isolation entre les deux personnes. Teste contre un vrai serveur lance sur un port libre, parce que
// c'est la seule facon de verifier que le filtrage tient au niveau des routes et pas seulement du SQL.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ziq-users-'));
const PORT = 3400 + Math.floor(Math.random() * 300);
const base = 'http://127.0.0.1:' + PORT + '/api';
let serveur;
let db;

const stub = path.join(tmp, 'faux-ytdlp');
fs.writeFileSync(stub, '#!/bin/bash\necho stub\nexit 0\n');
fs.chmodSync(stub, 0o755);

before(async () => {
  serveur = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      ZIQ_DB_FILE: path.join(tmp, 'local.db'),
      ZIQ_AUDIO_DIR: path.join(tmp, 'audio'),
      ZIQ_THUMB_DIR: path.join(tmp, 'thumbs'),
      YTDLP_PATH: stub,
      ZIQ_PASSWORD: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await new Promise((resolve, reject) => {
    const limite = setTimeout(() => reject(new Error('le serveur n\'a pas demarre')), 20000);
    serveur.stdout.on('data', (chunk) => {
      if (String(chunk).includes('ziq sur')) {
        clearTimeout(limite);
        resolve();
      }
    });
    serveur.on('error', reject);
  });

  const { createClient } = require('@libsql/client');
  db = createClient({ url: 'file:' + path.join(tmp, 'local.db') });
});

after(() => {
  if (serveur) serveur.kill();
});

// chaque personne a son bocal a cookies, comme deux navigateurs differents
async function ouvrirSession(userId) {
  const res = await fetch(base + '/session/user', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId }),
  });
  const cookie = (res.headers.getSetCookie()[0] || '').split(';')[0];
  return { cookie, statut: res.status };
}

function appel(cookie, chemin, method = 'GET', body) {
  return fetch(base + chemin, {
    method,
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: body && JSON.stringify(body),
  });
}

test('sans utilisateur choisi, les routes de donnees repondent 403', async () => {
  const res = await fetch(base + '/tracks');
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /utilisateur/);
});

test('un utilisateur inconnu est refuse', async () => {
  const { statut } = await ouvrirSession('quelquun');
  assert.equal(statut, 404);
});

test('chacun ne voit que sa bibliotheque et ses playlists', async () => {
  const lucas = (await ouvrirSession('lucas')).cookie;
  const marieLou = (await ouvrirSession('marie-lou')).cookie;
  assert.ok(lucas && marieLou && lucas !== marieLou, 'deux sessions distinctes');

  await db.execute(`INSERT INTO tracks (id, videoId, title, format, filename, addedAt, kind, position, userId)
    VALUES ('tl', 'v1', 'Titre de Lucas', 'mp3', 'v1.mp3', '2026-11-01', 'music', 0, 'lucas')`);
  const playlist = await (await appel(lucas, '/playlists', 'POST', { name: 'Liste de Lucas' })).json();

  const vuLucas = await (await appel(lucas, '/tracks')).json();
  const vuMarieLou = await (await appel(marieLou, '/tracks')).json();
  assert.equal(vuLucas.length, 1);
  assert.equal(vuMarieLou.length, 0, 'Marie-Lou ne doit rien voir de Lucas');

  assert.equal((await (await appel(lucas, '/playlists')).json()).length, 1);
  assert.equal((await (await appel(marieLou, '/playlists')).json()).length, 0);

  // une playlist qui n'est pas la tienne n'existe pas pour toi
  assert.equal((await appel(marieLou, '/playlists/' + playlist.id + '/rename', 'POST', { name: 'Volee' })).status, 404);
  assert.equal((await appel(marieLou, '/playlists/' + playlist.id, 'DELETE')).status, 404);
  assert.equal((await appel(marieLou, '/playlists/' + playlist.id + '/tracks', 'POST', { ids: ['tl'] })).status, 404);
  assert.equal((await appel(marieLou, '/playlists/' + playlist.id + '/order', 'POST', { ids: ['tl'] })).status, 404);
  // et elle est toujours la pour Lucas
  assert.equal((await (await appel(lucas, '/playlists')).json())[0].name, 'Liste de Lucas');
});

test('une piste de l\'autre ne se lit pas, ne se modifie pas, ne se supprime pas', async () => {
  const lucas = (await ouvrirSession('lucas')).cookie;
  const marieLou = (await ouvrirSession('marie-lou')).cookie;

  assert.equal((await appel(marieLou, '/stream/tl')).status, 404);
  assert.equal((await appel(marieLou, '/tracks/tl/file')).status, 404);

  assert.equal((await (await appel(marieLou, '/tracks/liked', 'POST', { ids: ['tl'], liked: true })).json()).changed, 0);
  assert.equal((await (await appel(marieLou, '/tracks/kind', 'POST', { ids: ['tl'], kind: 'podcast' })).json()).changed, 0);
  assert.equal((await (await appel(marieLou, '/tracks/delete', 'POST', { ids: ['tl'] })).json()).deleted, 0);

  const apres = await (await appel(lucas, '/tracks')).json();
  assert.equal(apres.length, 1, 'la piste de Lucas est toujours la');
  assert.equal(Number(apres[0].liked), 0, 'et son coup de coeur n\'a pas bouge');
  assert.equal(apres[0].kind, 'music', 'et son type non plus');
});

test('changer d\'utilisateur rend la session anonyme a nouveau', async () => {
  const cookie = (await ouvrirSession('lucas')).cookie;
  assert.equal((await appel(cookie, '/tracks')).status, 200);

  await appel(cookie, '/session/user', 'POST', { userId: '' });
  assert.equal((await appel(cookie, '/tracks')).status, 403);

  const session = await (await appel(cookie, '/session')).json();
  assert.equal(session.userId, '');
  assert.deepEqual(session.users.map(u => u.id).sort(), ['lucas', 'marie-lou']);
});

test('la position de lecture est personnelle elle aussi', async () => {
  const lucas = (await ouvrirSession('lucas')).cookie;
  const marieLou = (await ouvrirSession('marie-lou')).cookie;

  assert.equal((await appel(marieLou, '/tracks/tl/progress', 'POST', { seconds: 100 })).status, 404);

  const res = await appel(lucas, '/tracks/tl/progress', 'POST', { seconds: 125 });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).resumeAt, 125);

  const pistes = await (await appel(lucas, '/tracks')).json();
  assert.equal(Number(pistes[0].resumeAt), 125, 'la position est rendue avec la piste');

  // une valeur negative ou absurde est ramenee a zero plutot que refusee
  await appel(lucas, '/tracks/tl/progress', 'POST', { seconds: -5 });
  assert.equal(Number((await (await appel(lucas, '/tracks')).json())[0].resumeAt), 0);
});

test('on ne range pas la piste de l\'autre dans sa propre playlist', async () => {
  const marieLou = (await ouvrirSession('marie-lou')).cookie;
  const sienne = await (await appel(marieLou, '/playlists', 'POST', { name: 'Liste de Marie-Lou' })).json();
  const res = await (await appel(marieLou, '/playlists/' + sienne.id + '/tracks', 'POST', { ids: ['tl'] })).json();
  assert.equal(res.added, 0);
});

test('un fichier partage reste tant qu\'une fiche le designe, puis part avec la derniere', async () => {
  const lucas = (await ouvrirSession('lucas')).cookie;
  const marieLou = (await ouvrirSession('marie-lou')).cookie;
  fs.mkdirSync(path.join(tmp, 'audio'), { recursive: true });
  const fichier = path.join(tmp, 'audio', 'v2.mp3');
  fs.writeFileSync(fichier, 'son');
  await db.execute(`INSERT INTO tracks (id, videoId, title, format, filename, addedAt, kind, position, userId) VALUES
    ('p1', 'v2', 'Commun', 'mp3', 'v2.mp3', '2026-11-01', 'music', 1, 'lucas'),
    ('p2', 'v2', 'Commun', 'mp3', 'v2.mp3', '2026-11-01', 'music', 0, 'marie-lou')`);

  assert.equal((await (await appel(lucas, '/tracks/delete', 'POST', { ids: ['p1'] })).json()).deleted, 1);
  await new Promise(r => setTimeout(r, 100));
  assert.ok(fs.existsSync(fichier), 'Marie-Lou designe encore le fichier');

  assert.equal((await (await appel(marieLou, '/tracks/delete', 'POST', { ids: ['p2'] })).json()).deleted, 1);
  await new Promise(r => setTimeout(r, 100));
  assert.ok(!fs.existsSync(fichier), 'plus personne ne le designe');
});

test('les taches de telechargement sont personnelles elles aussi', async () => {
  const lucas = (await ouvrirSession('lucas')).cookie;
  const marieLou = (await ouvrirSession('marie-lou')).cookie;
  const res = await appel(lucas, '/jobs', 'POST', { url: 'https://www.youtube.com/watch?v=abc12345678', format: 'mp3' });
  assert.equal(res.status, 201);
  const job = await res.json();

  assert.ok((await (await appel(lucas, '/jobs')).json()).some(j => j.id === job.id));
  assert.ok(!(await (await appel(marieLou, '/jobs')).json()).some(j => j.id === job.id), 'Marie-Lou ne voit pas la tache');
  assert.equal((await appel(marieLou, '/jobs/' + job.id + '/retry', 'POST')).status, 404);
  assert.equal((await appel(marieLou, '/jobs/' + job.id + '/cancel', 'POST')).status, 404);
  assert.equal((await appel(lucas, '/jobs/' + job.id + '/cancel', 'POST')).status, 200);
});

test('la sante du serveur repond, versions et derniere version de yt-dlp comprises', async () => {
  const cookie = (await ouvrirSession('lucas')).cookie;
  const res = await appel(cookie, '/health');
  assert.equal(res.status, 200);
  const sante = await res.json();
  assert.ok('ytdlp' in sante && 'ffmpeg' in sante && 'latest' in sante);
});

test('la maintenance signale les fiches sans fichier, et le nettoyage des titres se previsualise', async () => {
  const lucas = (await ouvrirSession('lucas')).cookie;
  await db.execute(`INSERT INTO tracks (id, videoId, title, artist, format, filename, addedAt, kind, position, userId)
    VALUES ('m1', 'v9', 'Groupe - Chanson (Official Video)', 'Une chaine', 'mp3', 'absent.mp3', '2026-11-01', 'music', 5, 'lucas')`);
  const info = await (await appel(lucas, '/maintenance')).json();
  assert.ok(info.missing.some(t => t.id === 'm1'));

  const apercu = await (await appel(lucas, '/tracks/tidy', 'POST', { dryRun: true })).json();
  assert.ok(apercu.changed >= 1);
  const avant = await db.execute("SELECT title FROM tracks WHERE id = 'm1'");
  assert.equal(avant.rows[0].title, 'Groupe - Chanson (Official Video)', 'un apercu ne modifie rien');

  await appel(lucas, '/tracks/tidy', 'POST', {});
  const apres = await db.execute("SELECT title, artist FROM tracks WHERE id = 'm1'");
  assert.equal(apres.rows[0].title, 'Chanson');
  assert.equal(apres.rows[0].artist, 'Groupe');
});

test('sans mot de passe, un nom d\'hote etranger est refuse (DNS rebinding)', async () => {
  const http = require('node:http');
  const statut = (host) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: '/api/session', headers: { Host: host } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(await statut('attaquant.example:' + PORT), 403);
  assert.equal(await statut('localhost:' + PORT), 200);
});

test('une sauvegarde du jour de la base est faite au demarrage', async () => {
  const dossier = path.join(tmp, 'backups');
  for (let essai = 0; essai < 20 && !fs.existsSync(dossier); essai++) await new Promise(r => setTimeout(r, 100));
  assert.ok(fs.readdirSync(dossier).some(n => /^local-\d{4}-\d{2}-\d{2}\.db$/.test(n)));
});
