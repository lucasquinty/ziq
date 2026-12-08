// Migrations sur le schéma d'avant l'audit : colonne collection présente, liked et kind absentes.
// C'est exactement l'état décrit en P0-1, celui qui faisait échouer POST /api/tracks/liked en silence.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ziq-ancienne-'));
process.env.ZIQ_AUDIO_DIR = path.join(tmp, 'audio');
process.env.ZIQ_THUMB_DIR = path.join(tmp, 'thumbs');
process.env.ZIQ_DB_FILE = path.join(tmp, 'local.db');

const test = require('node:test');
const assert = require('node:assert');
const { db, migrate, verifySchema, columnsOf } = require('../server.js');

test('une base à l\'ancien schéma est rattrapée sans perdre de données', async () => {
  await db.execute(`CREATE TABLE tracks (
    id TEXT PRIMARY KEY, videoId TEXT NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL DEFAULT '',
    duration INTEGER NOT NULL DEFAULT 0, format TEXT NOT NULL, filename TEXT NOT NULL,
    filesize INTEGER NOT NULL DEFAULT 0, thumbnail TEXT NOT NULL DEFAULT '',
    collection TEXT NOT NULL DEFAULT '', sourceUrl TEXT NOT NULL DEFAULT '', addedAt TEXT NOT NULL
  )`);
  await db.execute({
    sql: `INSERT INTO tracks (id, videoId, title, artist, duration, format, filename, addedAt, collection)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: ['t1', 'vid1', 'Piste d\'avant', 'Artiste', 200, 'mp3', 'vid1.mp3', '2026-11-01', 'Vieille collection'],
  });

  const avant = await columnsOf('tracks');
  assert.ok(avant.includes('collection'), 'le point de départ doit avoir la colonne collection');
  assert.ok(!avant.includes('liked'), 'le point de départ ne doit pas avoir liked');

  await migrate();
  await verifySchema();

  const apres = await columnsOf('tracks');
  assert.ok(apres.includes('liked') && apres.includes('kind'), 'liked et kind attendues');
  assert.ok(!apres.includes('collection'), 'collection doit avoir été retirée');

  const piste = await db.execute('SELECT * FROM tracks WHERE id = ?', ['t1']);
  assert.equal(piste.rows.length, 1, 'la piste existante doit survivre');
  assert.equal(piste.rows[0].title, 'Piste d\'avant');
  assert.equal(Number(piste.rows[0].liked), 0, 'valeur par défaut de liked');
  assert.equal(piste.rows[0].kind, 'music', 'valeur par défaut de kind');

  const liens = await db.execute('SELECT * FROM track_collections');
  assert.equal(liens.rows.length, 1, 'la collection doit avoir été reversée');
  assert.equal(liens.rows[0].trackId, 't1');
  assert.equal(liens.rows[0].name, 'Vieille collection');
});
