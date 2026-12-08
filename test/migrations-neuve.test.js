// Migrations sur une base vide : c'est le chemin d'une installation neuve.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ziq-neuve-'));
process.env.ZIQ_AUDIO_DIR = path.join(tmp, 'audio');
process.env.ZIQ_THUMB_DIR = path.join(tmp, 'thumbs');
process.env.ZIQ_DB_FILE = path.join(tmp, 'local.db');

const test = require('node:test');
const assert = require('node:assert');
const { db, migrate, verifySchema, columnsOf, MIGRATIONS } = require('../server.js');

test('une base vide reçoit toutes les migrations et passe la vérification', async () => {
  await migrate();
  await verifySchema();

  const versions = await db.execute('SELECT id FROM schema_version ORDER BY id');
  assert.deepEqual(versions.rows.map(r => Number(r.id)), MIGRATIONS.map(m => m.id));

  const columns = await columnsOf('tracks');
  assert.ok(columns.includes('userId'), 'colonne userId attendue');
  assert.ok(columns.includes('liked'), 'colonne liked attendue');
  assert.ok(columns.includes('kind'), 'colonne kind attendue');
  assert.ok(!columns.includes('collection'), 'la colonne collection ne doit plus exister');

  for (const table of ['tracks', 'track_collections', 'playlists', 'playlist_tracks']) {
    assert.ok((await columnsOf(table)).length > 0, 'table ' + table + ' attendue');
  }
});

test('les index de lecture sont créés', async () => {
  const { rows } = await db.execute("SELECT name FROM sqlite_master WHERE type = 'index'");
  const names = rows.map(r => String(r.name));
  // l'unicite est par personne depuis la migration 8 : deux personnes peuvent detenir la meme video
  for (const index of ['tracks_user_video_format', 'tracks_kind', 'tracks_liked', 'tracks_added',
    'tracks_position', 'tracks_user', 'playlists_user', 'playlist_tracks_track', 'track_collections_name']) {
    assert.ok(names.includes(index), 'index ' + index + ' attendu');
  }
});

test('migrer deux fois ne change rien et n\'échoue pas', async () => {
  const avant = await db.execute('SELECT COUNT(*) AS n FROM schema_version');
  await migrate();
  const apres = await db.execute('SELECT COUNT(*) AS n FROM schema_version');
  assert.equal(Number(apres.rows[0].n), Number(avant.rows[0].n));
});
