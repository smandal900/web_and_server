// POST /search/documents/dismiss (Utilities > Documents, "Not a document"): the photo leaves the list, stays in the library,
// and the "Find documents" job never scores it again. Only the user's own photos change.
// The database is a throwaway file: importing the server code opens one, and this must never be the real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'documents-dismiss-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { db } = await import('../src/core/db.js');
const { createSession } = await import('../src/auth/auth.js');
const { searchRouter } = await import('../src/routes/discover.js');
const { apiErrorHandler } = await import('../src/core/error-handler.js');
const { DOCUMENT_DISMISSED, DOCUMENT_MIN_SCORE } = await import('../src/core/util.js');

for (const [id, email] of [['u1', 'a@example.com'], ['u2', 'b@example.com']]) {
  db.prepare('INSERT INTO users (id, cluster_group_id, email, name, password_hash, is_admin) VALUES (?, ?, ?, ?, ?, 0)').run(id, id, email, id, 'x');
}
const insert = db.prepare(
  `INSERT INTO assets (id, owner_id, original_file_name, extension, original_path, mime_type, type, checksum, file_size, file_created_at,
     file_modified_at, local_date_time, local_offset_hours, width, height, is_favorite, visibility, document_score)
   VALUES (?, ?, ?, 'jpg', ?, 'image/jpeg', 'IMAGE', ?, 1, 1, 1, ?, 0, 10, 10, 0, 'timeline', ?)`,
);
insert.run('a1', 'u1', 'a1', 'a1', 'sum-a1', 1_000_001, 99);
insert.run('a2', 'u1', 'a2', 'a2', 'sum-a2', 1_000_002, 98);
insert.run('a3', 'u1', 'a3', 'a3', 'sum-a3', 1_000_003, 97);
insert.run('b1', 'u2', 'b1', 'b1', 'sum-b1', 1_000_004, 99); // someone else's document
const token = createSession('u1', { headers: {} });

const app = express();
app.use(express.json());
app.use('/search', searchRouter);
app.use(apiErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
const post = async (route, body) => {
  const response = await fetch(`${base}/search/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  return response.json();
};
const score = (id) => db.prepare('SELECT document_score AS s FROM assets WHERE id = ?').get(id).s;
const listed = async () => (await post('documents', {})).assets.map((a) => a.id).sort();

test.after(() => {
  server.close();
  db.close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the dismissed score is below every level the page offers and is not NULL', () => {
  assert.ok(DOCUMENT_DISMISSED < 0 && DOCUMENT_DISMISSED < DOCUMENT_MIN_SCORE);
  assert.notEqual(DOCUMENT_DISMISSED, -1); // -1 is "unreadable"
});

test('a dismissed photo leaves the list but keeps its place in the library', async () => {
  assert.deepEqual(await listed(), ['a1', 'a2', 'a3']);
  assert.deepEqual(await post('documents/dismiss', { ids: ['a2'] }), { dismissed: 1 });
  assert.deepEqual(await listed(), ['a1', 'a3']);
  assert.equal(score('a2'), DOCUMENT_DISMISSED);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM assets WHERE id = 'a2' AND deleted_at IS NULL").get().n, 1);
  for (const minScore of [50, 70, 85, 95]) assert.ok(!(await post('documents', { minScore })).assets.some((a) => a.id === 'a2'), `level ${minScore}`);
});

test('the "Find documents" job skips it, because it only looks at photos with no score', () => {
  const scannable = db.prepare("SELECT id FROM assets WHERE type = 'IMAGE' AND deleted_at IS NULL AND visibility != 'locked' AND document_score IS NULL").all();
  assert.ok(!scannable.some((r) => r.id === 'a2'));
});

test('many photos at once, and a photo dismissed twice stays dismissed', async () => {
  assert.deepEqual(await post('documents/dismiss', { ids: ['a1', 'a3', 'a2'] }), { dismissed: 3 });
  assert.deepEqual(await listed(), []);
});

test("someone else's photo, an unknown id, and a bad body change nothing", async () => {
  assert.deepEqual(await post('documents/dismiss', { ids: ['b1', 'nope'] }), { dismissed: 0 });
  assert.equal(score('b1'), 99);
  assert.deepEqual(await post('documents/dismiss', {}), { dismissed: 0 });
  assert.deepEqual(await post('documents/dismiss', { ids: 'a1' }), { dismissed: 0 });
});
