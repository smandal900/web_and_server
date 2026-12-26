// A read-only look at every table of the database, for the admin "Database" page (routes/admin.js, web/src/pages/admin/Database.tsx).
//
// It only ever runs SELECT and PRAGMA table_info, and the table name that reaches the SQL text is one the database itself listed
// (never the text the browser sent), so there is nothing to inject and nothing that can change a row. It takes the database as an
// argument and imports nothing.
//
// Credentials are not shown. A column that holds one is answered as { hidden: true } when it has a value (NULL stays NULL, so you can
// still see that no PIN is set): add a new credential column to SECRET_COLUMNS.

/** Largest page a client may ask for. A row can hold long text (a stack trace, the system config), and the Pi has 1 GB of RAM. */
export const MAX_PAGE_ROWS = 200;
export const DEFAULT_PAGE_ROWS = 100;
/** Longest search text that is looked for; the rest is dropped. */
export const MAX_SEARCH_LENGTH = 200;

/**
 * Columns that hold a password or PIN (hashed), a session token (hashed), or a shared link's key and password (anyone holding the
 * key opens the shared photos), by table. Never sent to a browser.
 */
export const SECRET_COLUMNS = {
  users: ['password_hash', 'pin_hash'],
  sessions: ['token_hash'],
  shared_links: ['key', 'password'],
  download_links: ['token'], // whoever holds a zip link downloads the zip
};

/**
 * In the JSON of the `settings` table (the system config...) a text under a key that ENDS in one of these
 * words: apiToken, adminPassword. Not one that merely contains them.
 */
const SECRET_KEY = /(secret|password|token|api_?key|private_?key)$/i;

const quote = (name) => `"${name.replaceAll('"', '""')}"`;

/** The tables the database has, except SQLite's own (sqlite_sequence...): [{ name, sql }] in name order. */
function tablesOf(db) {
  return db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
}

/** Every table with its column count and row count: [{ name, columns, rows }]. */
export function listTables(db) {
  return tablesOf(db).map(({ name }) => ({
    name,
    columns: db.prepare(`PRAGMA table_info(${quote(name)})`).all().length,
    rows: db.prepare(`SELECT COUNT(*) AS n FROM ${quote(name)}`).get().n,
  }));
}

/** The value as the page shows it: text and numbers as they are, a BLOB as its size (JSON cannot carry bytes). */
function plain(value) {
  return value instanceof Uint8Array ? { blob: value.byteLength } : value;
}

/** The JSON text with every secret value replaced, or the same text when it is not JSON or holds none. */
function withoutSecrets(text) {
  let found = false;
  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      return Object.fromEntries(
        Object.entries(node).map(([key, value]) => {
          if (SECRET_KEY.test(key) && typeof value === 'string' && value !== '') return ((found = true), [key, '(hidden)']);
          return [key, walk(value)];
        }),
      );
    }
    return node;
  };
  try {
    const cleaned = walk(JSON.parse(text));
    return found ? JSON.stringify(cleaned) : text;
  } catch {
    return text;
  }
}

/**
 * The WHERE clause that keeps the rows with `text` in one of the columns (ASCII letters in either case; % and _ are plain
 * characters). Secret columns are not looked in, or a hidden value could be guessed from what matches. BLOBs are not either.
 */
function matching(columns, secret, text) {
  const pattern = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
  const names = columns.filter((c) => !secret.has(c.name)).map((c) => quote(c.name));
  const tests = names.map((n) => `(typeof(${n}) <> 'blob' AND ${n} LIKE ? ESCAPE '\\')`);
  return { where: `WHERE ${tests.join(' OR ') || '0'}`, params: names.map(() => pattern) };
}

/**
 * One page of a table, oldest row first (the order the rows were added):
 * { name, columns: [{ name, type, primaryKey }], rows: [[cell, ...], ...], total, page, size }.
 * A cell is text, a number, null, { blob: bytes } or { hidden: true }. Returns null when the database has no such table.
 * With `search`, only the rows that hold that text are paged and counted in `total`.
 */
export function readTable(db, name, page = 1, size = DEFAULT_PAGE_ROWS, search = '') {
  const table = tablesOf(db).find((t) => t.name === name);
  if (!table) return null;

  const safePage = Math.max(1, Math.trunc(page) || 1);
  const safeSize = Math.min(MAX_PAGE_ROWS, Math.max(1, Math.trunc(size) || DEFAULT_PAGE_ROWS));
  const columns = db.prepare(`PRAGMA table_info(${quote(table.name)})`).all();
  const secret = new Set(SECRET_COLUMNS[table.name] ?? []);
  const order = /WITHOUT\s+ROWID/i.test(table.sql ?? '') ? '' : 'ORDER BY rowid'; // every table of the schema has a rowid
  const offset = (safePage - 1) * safeSize;
  const text = String(search).slice(0, MAX_SEARCH_LENGTH).trim();
  const cellsOf = (row) =>
    columns.map((c) => {
      const value = row[c.name];
      if (value === null || value === undefined) return null;
      if (secret.has(c.name)) return { hidden: true };
      if (table.name === 'settings' && c.name === 'value' && typeof value === 'string') return withoutSecrets(value);
      return plain(value);
    });

  let rows;
  let total;
  if (text && table.name === 'settings') {
    // its secrets sit inside a JSON text, so SQL cannot leave them out: search what the page shows (the table is small)
    const wanted = text.toLowerCase();
    const found = db
      .prepare(`SELECT * FROM ${quote(table.name)} ${order}`)
      .all()
      .map(cellsOf)
      .filter((cells) => cells.some((cell) => (typeof cell === 'string' || typeof cell === 'number') && String(cell).toLowerCase().includes(wanted)));
    rows = found.slice(offset, offset + safeSize);
    total = found.length;
  } else {
    const { where, params } = text ? matching(columns, secret, text) : { where: '', params: [] };
    rows = db
      .prepare(`SELECT * FROM ${quote(table.name)} ${where} ${order} LIMIT ? OFFSET ?`)
      .all(...params, safeSize, offset)
      .map(cellsOf);
    total = db.prepare(`SELECT COUNT(*) AS n FROM ${quote(table.name)} ${where}`).get(...params).n;
  }

  return {
    name: table.name,
    columns: columns.map((c) => ({ name: c.name, type: c.type, primaryKey: c.pk > 0 })),
    rows,
    total,
    page: safePage,
    size: safeSize,
  };
}
