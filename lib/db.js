const path = require('path');
const fs = require('fs');
const { createClient } = require('@libsql/client');
const { AUDIO_DIR, THUMB_DIR, DB_FILE, DEFAULT_USERS } = require('./config');

fs.mkdirSync(AUDIO_DIR, { recursive: true });
fs.mkdirSync(THUMB_DIR, { recursive: true });
// the database folder was only ever created as a side effect of AUDIO_DIR sitting inside it:
// with ZIQ_AUDIO_DIR pointing elsewhere, opening the database failed on a missing folder.
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

// same client as the calendar app: a local file by default, Turso if the env vars are set, no code branching.
// only the metadata would move to Turso, the audio files always stay next to this server.
const db = createClient(
  process.env.TURSO_DATABASE_URL
    ? { url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN }
    : { url: 'file:' + DB_FILE }
);

// Versioned migrations. Each one is a numbered list of statements, applied once, recorded in
// schema_version, and sent as a single batch so a half applied migration cannot exist. A failure stops
// the server instead of leaving it on a schema nobody can vouch for: the old empty catch blocks hid
// exactly that, and a library without the liked and kind columns was the result.
async function columnsOf(table) {
  const { rows } = await db.execute("SELECT name FROM pragma_table_info('" + table + "')");
  return rows.map(r => String(r.name));
}

const MIGRATIONS = [
  {
    id: 1,
    label: 'schéma initial',
    statements: async () => ([
      `CREATE TABLE IF NOT EXISTS tracks (
        id TEXT PRIMARY KEY, videoId TEXT NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL DEFAULT '',
        duration INTEGER NOT NULL DEFAULT 0, format TEXT NOT NULL, filename TEXT NOT NULL,
        filesize INTEGER NOT NULL DEFAULT 0, thumbnail TEXT NOT NULL DEFAULT '',
        sourceUrl TEXT NOT NULL DEFAULT '', addedAt TEXT NOT NULL,
        liked INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT 'music'
      )`,
      // one row per (video, format): asking twice for the same mp3 is a no-op, the wav still works.
      'CREATE UNIQUE INDEX IF NOT EXISTS tracks_video_format ON tracks (videoId, format)',
      // a track can come from several lists, so its collections live in their own table.
      `CREATE TABLE IF NOT EXISTS track_collections (
        trackId TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (trackId, name)
      )`,
      // playlists made here, which have nothing to do with the list a track was downloaded from.
      `CREATE TABLE IF NOT EXISTS playlists (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, createdAt TEXT NOT NULL
      )`,
      // position keeps the order tracks were added in, the primary key keeps one from being added twice.
      `CREATE TABLE IF NOT EXISTS playlist_tracks (
        playlistId TEXT NOT NULL, trackId TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (playlistId, trackId)
      )`,
    ]),
  },
  {
    id: 2,
    label: 'colonnes liked et kind',
    statements: async () => {
      const columns = await columnsOf('tracks');
      const statements = [];
      if (!columns.includes('liked')) statements.push('ALTER TABLE tracks ADD COLUMN liked INTEGER NOT NULL DEFAULT 0');
      if (!columns.includes('kind')) statements.push("ALTER TABLE tracks ADD COLUMN kind TEXT NOT NULL DEFAULT 'music'");
      return statements;
    },
  },
  {
    id: 3,
    label: 'reprise de la colonne collection',
    statements: async () => {
      const columns = await columnsOf('tracks');
      if (!columns.includes('collection')) return [];
      return [
        "INSERT OR IGNORE INTO track_collections (trackId, name) SELECT id, collection FROM tracks WHERE collection <> ''",
        'ALTER TABLE tracks DROP COLUMN collection',
      ];
    },
  },
  {
    id: 4,
    label: 'retrait des colonnes d\'extrait',
    statements: async () => {
      const columns = await columnsOf('tracks');
      const statements = ['DROP INDEX IF EXISTS tracks_video_format_clip'];
      if (columns.includes('clipStart')) statements.push('ALTER TABLE tracks DROP COLUMN clipStart');
      if (columns.includes('clipEnd')) statements.push('ALTER TABLE tracks DROP COLUMN clipEnd');
      return statements;
    },
  },
  {
    id: 5,
    // the library reads on these columns and sorts on addedAt, and deleting a track hits trackId.
    label: 'index de lecture',
    statements: async () => ([
      'CREATE INDEX IF NOT EXISTS tracks_kind ON tracks (kind)',
      'CREATE INDEX IF NOT EXISTS tracks_liked ON tracks (liked)',
      'CREATE INDEX IF NOT EXISTS tracks_added ON tracks (addedAt)',
      'CREATE INDEX IF NOT EXISTS playlist_tracks_track ON playlist_tracks (trackId)',
      'CREATE INDEX IF NOT EXISTS track_collections_name ON track_collections (name)',
    ]),
  },
  {
    id: 6,
    // the library had no order of its own, only addedAt DESC. A manual order needs a column, seeded so
    // that the visible order does not move: 0 for the newest, which keeps newest first by default.
    label: 'ordre manuel de la bibliothèque',
    statements: async () => {
      const columns = await columnsOf('tracks');
      if (columns.includes('position')) return [];
      return [
        'ALTER TABLE tracks ADD COLUMN position INTEGER NOT NULL DEFAULT 0',
        `UPDATE tracks SET position = (
          SELECT COUNT(*) FROM tracks AS other
          WHERE other.addedAt > tracks.addedAt
             OR (other.addedAt = tracks.addedAt AND other.id > tracks.id)
        )`,
        'CREATE INDEX IF NOT EXISTS tracks_position ON tracks (position)',
      ];
    },
  },
  {
    id: 7,
    // sessions in the database and not in memory: on a host that restarts or sleeps, a memory map
    // would log you out at every wake up.
    label: 'sessions',
    statements: async () => ([
      `CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY, createdAt TEXT NOT NULL, expiresAt TEXT NOT NULL
      )`,
    ]),
  },
  {
    id: 8,
    label: 'utilisateurs',
    statements: async () => {
      const tracks = await columnsOf('tracks');
      const playlists = await columnsOf('playlists');
      const sessions = await columnsOf('sessions');
      const statements = [
        `CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY, name TEXT NOT NULL
        )`,
      ];
      for (const user of DEFAULT_USERS) {
        statements.push({
          sql: 'INSERT OR IGNORE INTO users (id, name) VALUES (?, ?)',
          args: [user.id, user.name],
        });
      }

      if (!tracks.includes('userId')) {
        statements.push("ALTER TABLE tracks ADD COLUMN userId TEXT NOT NULL DEFAULT ''");
        // a library that predates the split belongs to the first user rather than to nobody
        statements.push({
          sql: "UPDATE tracks SET userId = ? WHERE userId = ''",
          args: [DEFAULT_USERS[0].id],
        });
        // two people can hold the same video: the row is per person, the file is shared
        statements.push('DROP INDEX IF EXISTS tracks_video_format');
        statements.push('CREATE UNIQUE INDEX IF NOT EXISTS tracks_user_video_format ON tracks (userId, videoId, format)');
        statements.push('CREATE INDEX IF NOT EXISTS tracks_user ON tracks (userId)');
      }
      if (!playlists.includes('userId')) {
        statements.push("ALTER TABLE playlists ADD COLUMN userId TEXT NOT NULL DEFAULT ''");
        statements.push({
          sql: "UPDATE playlists SET userId = ? WHERE userId = ''",
          args: [DEFAULT_USERS[0].id],
        });
        statements.push('CREATE INDEX IF NOT EXISTS playlists_user ON playlists (userId)');
      }
      if (!sessions.includes('userId')) {
        statements.push("ALTER TABLE sessions ADD COLUMN userId TEXT NOT NULL DEFAULT ''");
      }
      return statements;
    },
  },
  {
    id: 9,
    // where you stopped, per track and per person. Only long content is resumed, see the front:
    // restarting a song from the middle is a nuisance, restarting a podcast from zero is worse.
    label: 'reprise de lecture',
    statements: async () => {
      const columns = await columnsOf('tracks');
      if (columns.includes('resumeAt')) return [];
      return ['ALTER TABLE tracks ADD COLUMN resumeAt INTEGER NOT NULL DEFAULT 0'];
    },
  },
  {
    id: 10,
    // measured loudness in LUFS, null until measured. Stored rather than a gain so the target can move
    // on the front without measuring every file again.
    label: 'niveau sonore mesuré',
    statements: async () => {
      const columns = await columnsOf('tracks');
      if (columns.includes('loudness')) return [];
      return ['ALTER TABLE tracks ADD COLUMN loudness REAL'];
    },
  },
];

async function migrate() {
  await db.execute(`CREATE TABLE IF NOT EXISTS schema_version (
    id INTEGER PRIMARY KEY, label TEXT NOT NULL, appliedAt TEXT NOT NULL
  )`);
  const applied = new Set((await db.execute('SELECT id FROM schema_version')).rows.map(r => Number(r.id)));

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.id)) continue;

    let statements;
    try {
      statements = await migration.statements();
    } catch (err) {
      throw new Error('migration ' + migration.id + ' (' + migration.label + ') : schéma illisible, ' + err.message);
    }
    statements.push({
      sql: 'INSERT INTO schema_version (id, label, appliedAt) VALUES (?, ?, ?)',
      args: [migration.id, migration.label, new Date().toISOString()],
    });

    try {
      await db.batch(statements, 'write');
    } catch (err) {
      throw new Error('migration ' + migration.id + ' (' + migration.label + ') a échoué : ' + err.message);
    }
    console.log('[ziq] migration ' + migration.id + ' appliquée : ' + migration.label);
  }
}

// what the code reads, checked for real after migrating: a mismatch surfaces here, at startup,
// and not later as a 500 sur un bouton que personne ne comprend.
const EXPECTED_SCHEMA = {
  tracks: ['id', 'videoId', 'title', 'artist', 'duration', 'format', 'filename', 'filesize',
    'thumbnail', 'sourceUrl', 'addedAt', 'liked', 'kind', 'position', 'userId', 'resumeAt', 'loudness'],
  users: ['id', 'name'],
  track_collections: ['trackId', 'name'],
  playlists: ['id', 'name', 'createdAt', 'userId'],
  playlist_tracks: ['playlistId', 'trackId', 'position'],
};

async function verifySchema() {
  for (const table of Object.keys(EXPECTED_SCHEMA)) {
    const found = await columnsOf(table);
    if (!found.length) throw new Error('table ' + table + ' absente après migration');
    const missing = EXPECTED_SCHEMA[table].filter(column => !found.includes(column));
    if (missing.length) throw new Error('colonnes absentes dans ' + table + ' : ' + missing.join(', '));
  }
}

module.exports = {
  db, columnsOf, MIGRATIONS, migrate, EXPECTED_SCHEMA, verifySchema,
};
