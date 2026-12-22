// The two layers against SQL injection: the request guard (src/auth/injection-guard.js) and the statement guard (src/core/sql-guard.js).
// The database is a throwaway file: importing the db code opens one, and this must never be the real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sql-injection-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { injectionIn, findInjection, rejectSqlInjection } = await import('../src/auth/injection-guard.js');
const { assertSafeSql, UnsafeSqlError } = await import('../src/core/sql-guard.js');
const { AssetFilter } = await import('../src/assets/asset-filter.js');
const { apiErrorHandler } = await import('../src/core/error-handler.js');
const { db } = await import('../src/core/db.js');
test.after(() => {
  db.close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

const ATTACKS = [
  "1; DROP TABLE users",
  "x'; DELETE FROM assets; --",
  "' OR '1'='1",
  "' or 1=1 --",
  "admin' --",
  '1) OR (1=1',
  "1 UNION SELECT id, password_hash FROM users",
  '1 union/**/all/**/select 1,2',
  "%27%20OR%201%3D1", // URL-encoded once more
  "%2527 OR 1=1", // and twice
  "' AND (SELECT sql FROM sqlite_master) LIKE '%",
  "1 AND randomblob(500000000) > 0",
  "x'; ATTACH DATABASE '/tmp/x.db' AS x; --",
  "1; SELECT load_extension('evil')",
  "' AND sleep(5)",
];

const NORMAL = [
  'Holiday 2024',
  "O'Brien's birthday",
  'Rock; update later', // a ";" and the word "update" are not an attack
  'select photos from the trip',
  'Mom & Dad',
  'beach -- sunset',
  'IMG_0001.HEIC',
  'a OR b', // no quote before the OR
  '2024-12-18T10:00:00.000Z',
  'café ☕',
  '50% off',
  '"quoted" title',
  'drop zone', // "drop" is only a word
  'union square',
];

test('request guard: attack strings are found', () => {
  for (const text of ATTACKS) assert.ok(injectionIn(text), `not found: ${text}`);
});

test('request guard: ordinary text is left alone', () => {
  for (const text of NORMAL) assert.equal(injectionIn(text), null, `wrongly refused: ${text}`);
});

test('request guard: looks through nested bodies and keys, never judges a password', () => {
  assert.equal(findInjection({ a: { b: ['ok', { c: "1; DROP TABLE users" }] } }).where, 'request.a.b[1].c');
  assert.ok(findInjection({ 'id; DROP TABLE users': 1 }));
  assert.equal(findInjection({ email: 'a@b.c', password: "' OR '1'='1; DROP TABLE x" }), null);
  assert.equal(findInjection({ assetIds: ['a1', 'b2'], isFavorite: true, size: 50, note: null }), null);
});

test('request guard: a deep or huge body is bounded, not a way to hang the server', () => {
  let deep = "' OR 1=1";
  for (let i = 0; i < 100; i++) deep = { x: deep };
  assert.equal(findInjection(deep), null); // beyond the depth limit it stops looking instead of recursing
  const started = Date.now();
  findInjection({ list: Array.from({ length: 100_000 }, (_, i) => `value ${i}`) });
  findInjection({ text: ' '.repeat(5_000_000) + "' OR 1=1" });
  assert.ok(Date.now() - started < 2000, 'took too long');
});

test('statement guard: the SQL the server writes is accepted', () => {
  for (const sql of [
    'SELECT * FROM assets WHERE owner_id = ? AND deleted_at IS NULL ORDER BY local_date_time DESC LIMIT ? OFFSET ?',
    "SELECT 1 FROM users WHERE is_admin = 1 AND name = '' LIMIT 1",
    "SELECT * FROM assets WHERE json_extract(exif, '$.city') = ? COLLATE NOCASE",
    "SELECT * FROM assets WHERE original_file_name LIKE ? ESCAPE '\\'",
    'PRAGMA table_info("assets")',
    'PRAGMA table_info(users)',
    'PRAGMA database_list',
    'PRAGMA foreign_keys',
    'PRAGMA foreign_key_check',
    `DELETE FROM sessions WHERE expires_at <= unixepoch()`,
    'UPDATE assets SET deleted_at = ? WHERE id IN (?,?,?)',
    'SELECT * FROM "it""s" ;', // a trailing ";" alone is fine
  ]) assert.equal(assertSafeSql(sql), sql);
});

test('statement guard: a value spliced into the SQL text is refused', () => {
  const value = "x'; DROP TABLE users; --";
  for (const sql of [
    `SELECT * FROM users WHERE email = '${value}'`,
    `SELECT * FROM users WHERE id = ${'1; DROP TABLE users'}`,
    `SELECT * FROM users WHERE id = ${"1 -- the rest"}`,
    `SELECT * FROM users WHERE name = '${"it's"}'`, // a quote left open
    `SELECT * FROM users WHERE id = 1 /* ${'x'} */`,
    `ATTACH DATABASE 'x.db' AS x`,
    `SELECT load_extension('x')`,
    `PRAGMA writable_schema = 1`,
    `PRAGMA journal_mode = DELETE`,
    `PRAGMA foreign_keys = OFF`,
    `DROP TABLE users`,
  ]) assert.throws(() => assertSafeSql(sql), UnsafeSqlError, sql);
});

test('database: a hostile value sent as a parameter is stored as plain text and does nothing', () => {
  db.exec('CREATE TABLE IF NOT EXISTS probe (id INTEGER PRIMARY KEY, name TEXT)');
  const hostile = "x'); DROP TABLE probe; --";
  db.prepare('INSERT INTO probe (name) VALUES (?)').run(hostile);
  assert.equal(db.prepare('SELECT name FROM probe WHERE name = ?').get(hostile).name, hostile);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM probe WHERE name = ?').get("' OR '1'='1").n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM probe').get().n, 1);
});

test('database: Db.prepare refuses an injected statement and the data survives', () => {
  const evil = "1; DROP TABLE probe";
  assert.throws(() => db.prepare(`SELECT * FROM probe WHERE id = ${evil}`), UnsafeSqlError);
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM probe').get().n >= 1);
});

test('HTTP: a request carrying an injection gets a 400 before any route runs, an ordinary one passes', async () => {
  let routeRuns = 0;
  const app = express();
  app.use('/api', express.json(), rejectSqlInjection, express.Router().all('/{*splat}', (req, res) => (routeRuns++, res.json({ ok: true }))));
  app.use(apiErrorHandler);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  try {
    const send = (url, init) => fetch(base + url, init).then(async (r) => [r.status, await r.json()]);
    const json = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

    assert.deepEqual(await send('/albums?search=holiday'), [200, { ok: true }]);
    assert.deepEqual(await send('/search/metadata', json({ originalFileName: "O'Brien", page: 1 })), [200, { ok: true }]);
    assert.deepEqual(await send('/auth/login', json({ email: 'a@b.c', password: "' OR '1'='1" })), [200, { ok: true }]); // a password is never judged
    assert.equal(routeRuns, 3);

    for (const [url, init] of [
      ["/albums?search=' OR 1=1 --"],
      ['/albums?search=%27%20OR%201%3D1%20--'],
      ['/assets/1;%20DROP%20TABLE%20users'],
      ['/search/metadata', json({ city: "x' UNION SELECT 1,2 --" })],
      ['/assets', { ...json({ ids: ['ok', '1; DELETE FROM assets'] }), method: 'PUT' }],
    ]) {
      const [status, body] = await send(url, init);
      assert.equal(status, 400, url);
      assert.equal(body.message, 'The request was refused'); // no hint about which rule fired
    }
    assert.equal(routeRuns, 3, 'a refused request must never reach a route');
  } finally {
    server.close();
  }
});

test('filters: a column or table name outside the lists is refused before it reaches SQL', () => {
  assert.throws(() => new AssetFilter().between('created_at; DROP TABLE users', '2024-01-01', null), /Not a date column/);
  assert.throws(() => new AssetFilter().between('constructor', '2024-01-01', null), /Not a date column/);
  assert.throws(() => new AssetFilter().linked('users', 'id', ['a']), /Not a link table/);
  assert.throws(() => new AssetFilter().linked('constructor', 'x', ['a']), /Not a link table/);
  assert.throws(() => new AssetFilter().linked('person_assets', 'asset_id', ['a']), /Not a link table/);
  const ok = new AssetFilter().between('created_at', '2024-01-01', null).linked('album_assets', 'album_id', ['a1']);
  assert.match(ok.clause, /created_at >= \?.*album_assets/);
});
