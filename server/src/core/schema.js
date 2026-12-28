// Every CREATE TABLE / migration in one place. It runs when db.js opens the database (server start, CLI scripts).
//
// Every moment is a Unix timestamp: whole seconds since 1970-01-01 UTC, an INTEGER (1781284542), never text. That is every column in
// TIME_COLUMNS below. Not a moment, so left as text: people.birth_date (a calendar day with no time of day) and the JSON in
// assets.exif (the camera's own words about the photo). A database that still has the older ISO text is converted at the end of
// migrate() (convertTimesToSeconds).

import path from 'node:path';
import { encodeStoredPath } from './stored-path.js';
import { splitFileName } from './util.js';

/** @param {import('./db.js').db} db */
export function migrate(db) {
  // Tags and star ratings were removed from the app. A database that still has the tags tables loses them, and the rating
  // (a key of assets.exif) with them. The tables are the marker, so this runs once and later starts do not scan the assets.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tags'").get()) {
    db.exec(`
      UPDATE assets SET exif = json_remove(exif, '$.rating') WHERE json_type(exif, '$.rating') IS NOT NULL;
      DROP TABLE IF EXISTS tag_assets;
      DROP TABLE IF EXISTS tags;
    `);
  }

  // The zip links made before they had a file name (column name) are dropped: a link lives a few hours, and the table is made again below.
  const linkColumns = db.prepare("SELECT name FROM pragma_table_info('download_links')").all().map((c) => c.name);
  if (linkColumns.length > 0 && !linkColumns.includes('name')) db.exec('DROP TABLE download_links');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            TEXT PRIMARY KEY,
      email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name          TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      is_admin      INTEGER NOT NULL DEFAULT 0,
      is_onboarded  INTEGER NOT NULL DEFAULT 0,
      should_change_password INTEGER NOT NULL DEFAULT 0,
      created_at    INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at    INTEGER NOT NULL DEFAULT (unixepoch()),
      deleted_at    INTEGER
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id          TEXT PRIMARY KEY,
      token_hash  TEXT NOT NULL UNIQUE,
      user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_type TEXT NOT NULL DEFAULT '',
      device_os   TEXT NOT NULL DEFAULT '',
      created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at  INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS error_logs (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      level      TEXT NOT NULL DEFAULT 'error',
      source     TEXT NOT NULL DEFAULT 'web',
      section    TEXT NOT NULL DEFAULT '',
      message    TEXT NOT NULL,
      stack      TEXT,
      method     TEXT,
      path       TEXT,
      status     INTEGER,
      user_id    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_error_logs_created ON error_logs(created_at);

    CREATE TABLE IF NOT EXISTS assets (
      id                 TEXT PRIMARY KEY,
      owner_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      original_file_name TEXT NOT NULL,   -- the name without its extension: "IMG_1" (core/util.js splitFileName / joinFileName)
      extension          TEXT NOT NULL DEFAULT '',   -- the extension without the dot, as written: "HEIC"; '' when the name has none
      original_path      TEXT NOT NULL,   -- only what original_file_name does not say: '' (a plain name), ' (1)' (a number was added), the folder for a file imported in place. See core/stored-path.js; the file is library/<owner_id>/<name><original_path>.<extension> (core/paths.js originalFile)
      mime_type          TEXT NOT NULL,
      type               TEXT NOT NULL,   -- IMAGE | VIDEO
      checksum           TEXT NOT NULL,   -- SHA-1, lowercase hex
      file_size          INTEGER NOT NULL,
      file_created_at    INTEGER NOT NULL,   -- UTC instant
      file_modified_at   INTEGER NOT NULL,
      local_date_time    INTEGER NOT NULL,   -- wall-clock time where it was taken, counted as if it were UTC
      local_offset_hours REAL NOT NULL DEFAULT 0,
      width              INTEGER,
      height             INTEGER,
      duration_ms        INTEGER,
      is_favorite        INTEGER NOT NULL DEFAULT 0,
      visibility         TEXT NOT NULL DEFAULT 'timeline',
      deleted_at         INTEGER,
      thumbhash          TEXT,
      exif               TEXT,            -- JSON
      created_at         INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at         INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE (owner_id, checksum)
    );
    CREATE INDEX IF NOT EXISTS idx_assets_timeline ON assets(owner_id, local_date_time DESC);

    -- Files a user deleted for good (assets/deleted.js): an upload of one of them is refused until the user asks for it back.
    CREATE TABLE IF NOT EXISTS deleted_assets (
      owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      checksum   TEXT NOT NULL,   -- SHA-1, lowercase hex, as assets.checksum
      deleted_at INTEGER NOT NULL DEFAULT (unixepoch()),
      file_name  TEXT NOT NULL DEFAULT '',   -- with its extension; only for the admin to read, the block goes by checksum
      delete_from_device INTEGER NOT NULL DEFAULT 0,   -- 1: "also delete from my phone" was ticked, the phone app removes its copy for good
      PRIMARY KEY (owner_id, checksum)
    );

    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

    -- Attempts that are limited (auth/attempts.js): sign-ins per address, password / PIN checks per user. Rows older than their window are deleted.
    CREATE TABLE IF NOT EXISTS auth_attempts (
      id    INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL,   -- login-ip | secret-user
      key   TEXT NOT NULL,   -- the address, or the user id
      at    INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS idx_auth_attempts ON auth_attempts(scope, key, at);

    -- Resumable uploads are kept in their folder in tmp/ (assets/chunk-sweep.js), not here. An older server kept them in this table.
    DROP TABLE IF EXISTS chunked_uploads;
  `);

  // Migration: users belong to a cluster group (shared people); default is a group of one.
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'cluster_group_id')) {
    db.exec('ALTER TABLE users ADD COLUMN cluster_group_id TEXT');
  }
  db.exec('UPDATE users SET cluster_group_id = id WHERE cluster_group_id IS NULL');

  const addColumn = (table, column, ddl) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
  };
  addColumn('users', 'pin_hash', 'TEXT'); //                 locked folder PIN
  addColumn('users', 'profile_image_path', "TEXT NOT NULL DEFAULT ''"); // file name inside data/profile
  addColumn('sessions', 'elevated_at', 'INTEGER'); //            set while the locked folder is unlocked
  addColumn('sessions', 'expires_at', 'INTEGER'); //             end of a login made without "remember me"; NULL = does not expire
  addColumn('assets', 'stack_id', 'TEXT');
  addColumn('assets', 'edits', 'TEXT'); //                    JSON list of crop / rotate / mirror / enhance edits
  addColumn('assets', 'edit_width', 'INTEGER'); //            size after the edits are applied
  addColumn('assets', 'edit_height', 'INTEGER');
  addColumn('assets', 'similar_id', 'TEXT'); //               "similar photos": the id of the first photo of the group, NULL when alone (assets/similar.js)
  addColumn('assets', 'faces_scanned_at', 'INTEGER'); //         when the faces of this photo were looked for (jobs/faces.js); NULL = not yet
  addColumn('assets', 'document_score', 'INTEGER'); //        0-100: how much the picture looks like a document (jobs/documents.js, documents/classify.js); NULL = not looked at yet, -1 = unreadable, -2 = the user said "not a document"
  addColumn('assets', 'dup_hash', 'TEXT'); //                 fingerprint of the picture for "Review duplicates" (assets/duplicates.js); NULL = not made yet, '' = unreadable
  addColumn('assets', 'duplicate_id', 'TEXT'); //             the id of the first photo of its group of duplicates, NULL when it has none
  addColumn('deleted_assets', 'file_name', "TEXT NOT NULL DEFAULT ''");
  addColumn('assets', 'delete_from_device', 'INTEGER NOT NULL DEFAULT 0'); // in the trash with "also delete from my phone" ticked
  addColumn('deleted_assets', 'delete_from_device', 'INTEGER NOT NULL DEFAULT 0');

  db.exec(`
    CREATE TABLE IF NOT EXISTS albums (
      id                  TEXT PRIMARY KEY,
      owner_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name                TEXT NOT NULL DEFAULT '',
      description         TEXT NOT NULL DEFAULT '',
      thumbnail_asset_id  TEXT,
      sort_order          TEXT NOT NULL DEFAULT 'desc',
      is_activity_enabled INTEGER NOT NULL DEFAULT 1,
      created_at          INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at          INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS idx_albums_owner ON albums(owner_id);

    CREATE TABLE IF NOT EXISTS album_assets (
      album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      added_at INTEGER NOT NULL DEFAULT (unixepoch()),
      PRIMARY KEY (album_id, asset_id)
    );
    CREATE INDEX IF NOT EXISTS idx_album_assets_asset ON album_assets(asset_id);

    CREATE TABLE IF NOT EXISTS album_users (
      album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
      user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role     TEXT NOT NULL DEFAULT 'editor',
      PRIMARY KEY (album_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_album_users_user ON album_users(user_id);

    CREATE TABLE IF NOT EXISTS activities (
      id         TEXT PRIMARY KEY,
      album_id   TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
      asset_id   TEXT REFERENCES assets(id) ON DELETE CASCADE,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type       TEXT NOT NULL,
      comment    TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS idx_activities_album ON activities(album_id, created_at);

    CREATE TABLE IF NOT EXISTS people (
      id                 TEXT PRIMARY KEY,
      owner_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name               TEXT NOT NULL DEFAULT '',
      birth_date         TEXT,
      is_hidden          INTEGER NOT NULL DEFAULT 0,
      is_favorite        INTEGER NOT NULL DEFAULT 0,
      thumbnail_asset_id TEXT,
      created_at         INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at         INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE IF NOT EXISTS person_assets (
      person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
      asset_id  TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      PRIMARY KEY (person_id, asset_id)
    );
    CREATE INDEX IF NOT EXISTS idx_person_assets_asset ON person_assets(asset_id);

    -- Faces: one row per face found in a photo (jobs/faces.js) or drawn by hand. person_assets above is only a copy of
    -- "which person is on which photo", kept right by the triggers below, so a face is the one place to change.
    CREATE TABLE IF NOT EXISTS asset_faces (
      id           TEXT PRIMARY KEY,
      asset_id     TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      person_id    TEXT REFERENCES people(id) ON DELETE SET NULL,
      image_width  INTEGER NOT NULL,   -- size of the picture the box below is measured in
      image_height INTEGER NOT NULL,
      x1           INTEGER NOT NULL,
      y1           INTEGER NOT NULL,
      x2           INTEGER NOT NULL,
      y2           INTEGER NOT NULL,
      score        REAL NOT NULL DEFAULT 1,      -- how sure the detector was (0-1); 1 for a face drawn by hand
      embedding    BLOB,                         -- 512 signed bytes (the face's direction, scaled to +-127) that tell faces apart; NULL for a face drawn by hand
      model        TEXT,                         -- the model that made the embedding: only faces of one model are compared
      excluded     INTEGER NOT NULL DEFAULT 0,   -- 1: the person was deleted or the face taken off them, so it is not grouped again
      grouped      INTEGER NOT NULL DEFAULT 0,   -- 1 once the grouping (faces/people.js) has looked at it; it may still belong to nobody
      source       TEXT NOT NULL DEFAULT 'machine-learning',
      created_at   INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS idx_asset_faces_asset ON asset_faces(asset_id);
    CREATE INDEX IF NOT EXISTS idx_asset_faces_person ON asset_faces(person_id);

    CREATE TRIGGER IF NOT EXISTS asset_faces_added AFTER INSERT ON asset_faces WHEN NEW.person_id IS NOT NULL
    BEGIN
      INSERT OR IGNORE INTO person_assets (person_id, asset_id) VALUES (NEW.person_id, NEW.asset_id);
    END;
    CREATE TRIGGER IF NOT EXISTS asset_faces_moved AFTER UPDATE OF person_id ON asset_faces
    BEGIN
      DELETE FROM person_assets WHERE person_id = OLD.person_id AND asset_id = OLD.asset_id
        AND NOT EXISTS (SELECT 1 FROM asset_faces WHERE person_id = OLD.person_id AND asset_id = OLD.asset_id);
      INSERT OR IGNORE INTO person_assets (person_id, asset_id) SELECT NEW.person_id, NEW.asset_id WHERE NEW.person_id IS NOT NULL;
    END;
    CREATE TRIGGER IF NOT EXISTS asset_faces_removed AFTER DELETE ON asset_faces WHEN OLD.person_id IS NOT NULL
    BEGIN
      DELETE FROM person_assets WHERE person_id = OLD.person_id AND asset_id = OLD.asset_id
        AND NOT EXISTS (SELECT 1 FROM asset_faces WHERE person_id = OLD.person_id AND asset_id = OLD.asset_id);
    END;

    CREATE TABLE IF NOT EXISTS stacks (
      id               TEXT PRIMARY KEY,
      owner_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      primary_asset_id TEXT NOT NULL,
      created_at       INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at       INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS idx_assets_stack ON assets(stack_id);

    CREATE TABLE IF NOT EXISTS shared_links (
      id             TEXT PRIMARY KEY,
      key            TEXT NOT NULL UNIQUE,
      owner_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type           TEXT NOT NULL,              -- ALBUM | INDIVIDUAL
      album_id       TEXT REFERENCES albums(id) ON DELETE CASCADE,
      description    TEXT,
      password       TEXT,
      slug           TEXT UNIQUE,
      expires_at     INTEGER,
      allow_upload   INTEGER NOT NULL DEFAULT 0,
      allow_download INTEGER NOT NULL DEFAULT 1,
      show_metadata  INTEGER NOT NULL DEFAULT 1,
      created_at     INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE IF NOT EXISTS shared_link_assets (
      link_id  TEXT NOT NULL REFERENCES shared_links(id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      PRIMARY KEY (link_id, asset_id)
    );

    -- a link to the zip of a selection of photos (routes/downloads.js): whoever has the token downloads it, no login, until expires_at or until the
    -- whole zip has been delivered once (then expires_at is set to that moment)
    CREATE TABLE IF NOT EXISTS download_links (
      token      TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      asset_ids  TEXT NOT NULL,                -- JSON list of the photos
      name       TEXT NOT NULL,                -- the zip's file name without ".zip": the album's name, "all-images", or the dates of the photos
      crcs       TEXT NOT NULL DEFAULT '{}',   -- JSON { photoId: [size, CRC-32] } worked out while sending, so a resumed download need not read earlier files again
      delivered  TEXT NOT NULL DEFAULT '{}',   -- JSON { total, ranges, unsure, starts }: the bytes of the zip that have been sent ([[from, to], ...]); all of them = delivered
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS partners (
      shared_by_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      shared_with_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      in_timeline    INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (shared_by_id, shared_with_id)
    );
  `);

  addColumn('people', 'face_id', 'TEXT'); // the face whose crop is the person's round picture (faces/crops.js); NULL = none made yet

  // "Not duplicates": two photos the user said are different, so they are never put in one group again (assets/duplicates.js).
  // The ids are stored in order (asset_a < asset_b), so a pair is one row.
  db.exec(`
    CREATE TABLE IF NOT EXISTS duplicate_dismissals (
      asset_a TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      asset_b TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      PRIMARY KEY (asset_a, asset_b)
    );
    CREATE INDEX IF NOT EXISTS idx_duplicate_dismissals_b ON duplicate_dismissals(asset_b);
    CREATE INDEX IF NOT EXISTS idx_assets_duplicate ON assets(duplicate_id) WHERE duplicate_id IS NOT NULL;
  `);

  convertTimesToSeconds(db);
  splitFileExtensions(db);
  stripPathExtensions(db);
  stripOwnerFromPaths(db);
  shortenStoredPaths(db);
}

// --- file extensions ------------------------------------------------------------------------------------------------------

/**
 * An older database keeps the whole file name ("IMG_1.HEIC") in assets.original_file_name and has no extension column. This makes
 * the table again with `extension` right after the name (SQLite can only add a column at the end), fills it, and cuts the extension
 * off the name. The same steps as rebuildWithSeconds: the new table is made from the old one's own CREATE statement, filled with the
 * same rowids (assets/timeline.js continues from them), and the indexes are made again. A database made by this
 * version has the column already and nothing happens; whoever gets the write lock first does the work, the others find it done.
 */
function splitFileExtensions(db) {
  const hasColumn = () => db.prepare('PRAGMA table_info(assets)').all().some((c) => c.name === 'extension');
  if (hasColumn()) return;
  const foreignKeys = db.prepare('PRAGMA foreign_keys').get().foreign_keys;
  db.exec('PRAGMA foreign_keys = OFF'); // dropping a table with it on would delete the rows that point to it
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!hasColumn()) {
        const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'assets'").get();
        const aside = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'assets' AND type IN ('index', 'trigger') AND sql IS NOT NULL").all();
        const columns = db.prepare('PRAGMA table_info(assets)').all().map((c) => `"${c.name}"`);

        const ddl = sql
          .replace(/^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?\w+"?/i, 'CREATE TABLE "assets__ext"')
          .replace(/(\boriginal_file_name\s+TEXT\s+NOT\s+NULL\s*,)/, `$1 extension TEXT NOT NULL DEFAULT '',`);
        if (ddl === sql) throw new Error('Adding assets.extension: could not find original_file_name in the CREATE statement of assets');
        db.exec(ddl);

        db.exec(`INSERT INTO "assets__ext" (rowid, ${columns.join(', ')}) SELECT rowid, ${columns.join(', ')} FROM assets`);
        const update = db.prepare('UPDATE "assets__ext" SET original_file_name = ?, extension = ? WHERE rowid = ?');
        for (const row of db.prepare('SELECT rowid AS rid, original_file_name AS name FROM "assets__ext"').all()) {
          const { name, extension } = splitFileName(row.name);
          if (extension) update.run(name, extension, row.rid);
        }
        const lost = db.prepare('SELECT (SELECT COUNT(*) FROM assets) - (SELECT COUNT(*) FROM "assets__ext") AS n').get().n;
        if (lost) throw new Error(`Adding assets.extension lost ${lost} rows`);

        db.exec('DROP TABLE assets');
        db.exec('ALTER TABLE "assets__ext" RENAME TO assets');
        for (const { sql: statement } of aside) db.exec(statement);
        const broken = db.prepare('PRAGMA foreign_key_check').all().length;
        if (broken) console.warn(`[database] ${broken} rows point to rows that do not exist (found while adding assets.extension; kept as they were)`);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.exec(`PRAGMA foreign_keys = ${foreignKeys ? 'ON' : 'OFF'}`);
  }
}

/** settings row that says assets.original_path has no extension any more (whether it has one cannot be told from the data). */
const PATHS_WITHOUT_EXTENSION = 'assets-paths-without-extension';

/**
 * assets.original_path used to be the whole path of the file ("<userId>/IMG_1.jpg"); now it has no extension ("<userId>/IMG_1") and
 * the file is original_path + "." + extension (core/paths.js storedFile). The files on disk are not touched, only the rows. A row whose
 * path does not end with its extension (it should not happen) is put back to "no extension": the whole original name goes back into
 * original_file_name and extension is '', so the file is still found and the name is still the original one. A database made by
 * this version has the flag from the start; whoever gets the write lock first does the work, the others find it done.
 */
function stripPathExtensions(db) {
  const done = () => !!db.prepare('SELECT 1 AS x FROM settings WHERE key = ?').get(PATHS_WITHOUT_EXTENSION);
  if (done()) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!done()) {
      const cut = db.prepare('UPDATE assets SET original_path = ? WHERE rowid = ?');
      const keepWhole = db.prepare("UPDATE assets SET original_file_name = original_file_name || '.' || extension, extension = '' WHERE rowid = ?");
      let odd = 0;
      for (const row of db.prepare("SELECT rowid AS rid, original_path AS p, extension AS e FROM assets WHERE extension != ''").all()) {
        if (row.p.endsWith(`.${row.e}`) && row.p.length > row.e.length + 1) cut.run(row.p.slice(0, -(row.e.length + 1)), row.rid);
        else (keepWhole.run(row.rid), odd++);
      }
      if (odd) console.warn(`[database] ${odd} files do not end with their extension: their path and name were kept whole`);
      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(PATHS_WITHOUT_EXTENSION, '1');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** settings row that says assets.original_path does not start with the owner's folder any more. */
const PATHS_WITHOUT_OWNER = 'assets-paths-without-owner';

/**
 * assets.original_path used to start with the owner's folder ("<userId>/IMG_1"); now it is "IMG_1" and the file is
 * library/<owner_id>/IMG_1.<extension> (core/paths.js originalFile), because the owner is the owner_id column anyway. The files on disk are
 * not touched, only the rows. A path that is absolute (imported in place) has no owner folder and stays as it is. A relative path that
 * does not start with its owner's id (it should not happen) is made absolute, to the file it pointed at in the library folder next to
 * the database, so it is still found, and never deleted with the asset (an absolute path belongs to the user). A database made by this
 * version has the flag from the start; whoever gets the write lock first does the work, the others find it done.
 */
function stripOwnerFromPaths(db) {
  const done = () => !!db.prepare('SELECT 1 AS x FROM settings WHERE key = ?').get(PATHS_WITHOUT_OWNER);
  if (done()) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!done()) {
      const set = db.prepare('UPDATE assets SET original_path = ? WHERE rowid = ?');
      const dbFile = db.prepare('PRAGMA database_list').all().find((d) => d.name === 'main')?.file;
      const library = dbFile ? path.join(path.dirname(dbFile), 'library') : null; // where core/paths.js keeps it: next to the database
      const absolute = (p) => p.startsWith('/') || p.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(p);
      let odd = 0;
      for (const row of db.prepare('SELECT rowid AS rid, owner_id AS o, original_path AS p FROM assets').all()) {
        if (absolute(row.p)) continue;
        if (row.p.startsWith(`${row.o}/`)) set.run(row.p.slice(row.o.length + 1), row.rid);
        else if (library) (set.run(path.join(library, row.p), row.rid), odd++);
      }
      if (odd) console.warn(`[database] ${odd} files were not in their owner's folder: their path was made absolute`);
      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(PATHS_WITHOUT_OWNER, '1');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** settings row that says assets.original_path keeps only what original_file_name does not say. */
const PATHS_DIFFERENCE_ONLY = 'assets-paths-difference-only';

/**
 * assets.original_path used to be the whole stored path ("IMG_1", "IMG_1 (1)", "D:\photos\IMG_1"); now it keeps only the part that
 * original_file_name does not already say ('', ' (1)', "D:\photos\"; see core/stored-path.js). The files on disk are not touched,
 * only the rows. A path that cannot be told that way is kept whole behind a "=". A database made by this version has the flag from the
 * start; whoever gets the write lock first does the work, the others find it done.
 */
function shortenStoredPaths(db) {
  const done = () => !!db.prepare('SELECT 1 AS x FROM settings WHERE key = ?').get(PATHS_DIFFERENCE_ONLY);
  if (done()) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!done()) {
      const set = db.prepare('UPDATE assets SET original_path = ? WHERE rowid = ?');
      for (const row of db.prepare('SELECT rowid AS rid, original_path AS p, original_file_name AS n FROM assets').all()) {
        const shorter = encodeStoredPath(row.p, row.n);
        if (shorter !== row.p) set.run(shorter, row.rid);
      }
      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(PATHS_DIFFERENCE_ONLY, '1');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// --- timestamps -----------------------------------------------------------------------------------------------------------

/** The columns that hold a moment, by table. (people.birth_date is a calendar day, not a moment, so it is not here.) */
export const TIME_COLUMNS = {
  users: ['created_at', 'updated_at', 'deleted_at'],
  sessions: ['created_at', 'updated_at', 'elevated_at', 'expires_at'],
  error_logs: ['created_at'],
  assets: ['file_created_at', 'file_modified_at', 'local_date_time', 'deleted_at', 'created_at', 'updated_at', 'faces_scanned_at'],
  albums: ['created_at', 'updated_at'],
  album_assets: ['added_at'],
  activities: ['created_at'],
  people: ['created_at', 'updated_at'],
  asset_faces: ['created_at'],
  stacks: ['created_at', 'updated_at'],
  shared_links: ['expires_at', 'created_at'],
};

// The older databases kept ISO text ("2026-12-16T17:31:30.516Z") in these columns, with this default.
const OLD_DEFAULT = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const ISO_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
// Settings rows that hold JSON with moments in it (jobs/status.js, jobs/os-schedule.js).
const SETTINGS_WITH_TIMES = ['jobs-status', 'jobs-os-schedule'];

/** The time columns of `table` that are still declared TEXT, so still hold ISO text. */
const textTimeColumns = (db, table, wanted = TIME_COLUMNS[table]) =>
  db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .filter((c) => wanted.includes(c.name) && String(c.type).toUpperCase() === 'TEXT')
    .map((c) => c.name);

/**
 * Makes `table` keep its moments as seconds. SQLite cannot change the type of a column, and a TEXT column would turn the number
 * back into text, so the table is built again: the new one is created from the old one's own CREATE statement with the time
 * columns INTEGER, filled from the old one (same rowid, which assets/timeline.js uses as a place to continue
 * from), then it replaces it, and the indexes and triggers of the old one are made again. The steps of
 * https://www.sqlite.org/lang_altertable.html#otheralter; the caller has turned foreign keys off and holds a transaction.
 */
function rebuildWithSeconds(db, table, converting) {
  const columns = db.prepare(`PRAGMA table_info("${table}")`).all();
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  const aside = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL").all(table);
  const hasSequences = !!db.prepare("SELECT 1 AS x FROM sqlite_master WHERE name = 'sqlite_sequence'").get();
  const sequence = hasSequences ? db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(table)?.seq : undefined;

  let ddl = sql.split(OLD_DEFAULT).join('unixepoch()');
  for (const name of converting) ddl = ddl.replace(new RegExp(`(\\b${name}\\s+)TEXT\\b`), '$1INTEGER');
  ddl = ddl.replace(/^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?\w+"?/i, `CREATE TABLE "${table}__seconds"`);
  db.exec(ddl);
  const still = textTimeColumns(db, `${table}__seconds`, converting).length;
  if (still) throw new Error(`Converting ${table} to timestamps: its CREATE statement has a time column that is still text`);

  // ISO text to whole seconds; a value that is not a date becomes NULL, or 0 where the column may not be empty
  const picked = columns.map((c) => {
    if (!converting.includes(c.name)) return `"${c.name}"`;
    const seconds = `CAST(strftime('%s', "${c.name}") AS INTEGER)`;
    return c.notnull ? `COALESCE(${seconds}, 0)` : seconds;
  });
  const keyed = columns.filter((c) => c.pk > 0);
  const ownRowid = keyed.length === 1 && String(keyed[0].type).toUpperCase() === 'INTEGER'; // the key IS the rowid
  const names = columns.map((c) => `"${c.name}"`);
  db.exec(
    `INSERT INTO "${table}__seconds" (${ownRowid ? '' : 'rowid, '}${names.join(', ')}) SELECT ${ownRowid ? '' : 'rowid, '}${picked.join(', ')} FROM "${table}"`,
  );
  const lost = db.prepare(`SELECT (SELECT COUNT(*) FROM "${table}") - (SELECT COUNT(*) FROM "${table}__seconds") AS n`).get().n;
  if (lost) throw new Error(`Converting ${table} to timestamps lost ${lost} rows`);

  db.exec(`DROP TABLE "${table}"`);
  db.exec(`ALTER TABLE "${table}__seconds" RENAME TO "${table}"`);
  for (const { sql: statement } of aside) db.exec(statement);
  if (sequence !== undefined) {
    // the next id of an AUTOINCREMENT table must not go back below what the old one had reached
    const now = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(table)?.seq;
    if (now === undefined) db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(table, sequence);
    else if (now < sequence) db.prepare('UPDATE sqlite_sequence SET seq = ? WHERE name = ?').run(sequence, table);
  }
}

/** The ISO texts inside a settings JSON value, as seconds. Returns whether anything changed. */
function secondsInJson(node) {
  let changed = false;
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === 'string' && ISO_TEXT.test(value) && Number.isFinite(Date.parse(value))) {
      node[key] = Math.floor(Date.parse(value) / 1000);
      changed = true;
    } else if (value && typeof value === 'object') changed = secondsInJson(value) || changed;
  }
  return changed;
}

/**
 * Brings an older database (ISO text in its time columns) to timestamps; a database made by this version does nothing here, and
 * a start that finds nothing to do touches nothing. Safe when the server, the jobs child and a script open the same file at once:
 * whoever gets the write lock first does the work, the others find it done and go on.
 */
function convertTimesToSeconds(db) {
  const pending = (table) => textTimeColumns(db, table);
  if (Object.keys(TIME_COLUMNS).some((table) => pending(table).length)) {
    const foreignKeys = db.prepare('PRAGMA foreign_keys').get().foreign_keys;
    db.exec('PRAGMA foreign_keys = OFF'); // dropping a table with it on would delete the rows that point to it
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const table of Object.keys(TIME_COLUMNS)) {
          const converting = pending(table); // asked again inside the lock: another process may have done it meanwhile
          if (converting.length) rebuildWithSeconds(db, table, converting);
        }
        const broken = db.prepare('PRAGMA foreign_key_check').all().length;
        if (broken) console.warn(`[database] ${broken} rows point to rows that do not exist (found while converting the dates to timestamps; kept as they were)`);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    } finally {
      db.exec(`PRAGMA foreign_keys = ${foreignKeys ? 'ON' : 'OFF'}`);
    }
  }

  for (const key of SETTINGS_WITH_TIMES) {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    if (!row || !/\d{4}-\d{2}-\d{2}T/.test(row.value)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      const fresh = db.prepare('SELECT value FROM settings WHERE key = ?').get(key); // read again under the lock
      const json = fresh && JSON.parse(fresh.value);
      if (json && typeof json === 'object' && secondsInJson(json)) {
        db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify(json), key);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}
