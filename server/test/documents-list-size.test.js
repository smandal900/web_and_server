// POST /search/documents (Utilities > Documents): without a "size" every document is sent, with one at most that many (never over 1000).
// The database is a throwaway file: importing the server code opens one, and this must never be the real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'documents-list-size-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { db } = await import('../src/core/db.js');
const { createSession } = await import('../src/auth/auth.js');
const { searchRouter } = await import('../src/routes/discover.js');
const { apiErrorHandler } = await import('../src/core/error-handler.js');
const { DOCUMENT_MIN_SCORE } = await import('../src/core/util.js');

const DOCUMENTS = 1100; // more than the 1000 a request with a size may ask for
const SPREAD = 101 - DOCUMENT_MIN_SCORE; // the scores of the documents run from the default cutoff up to 100
const scoreOf = (i) => DOCUMENT_MIN_SCORE + (i % SPREAD);
db.prepare("INSERT INTO users (id, cluster_group_id, email, name, password_hash, is_admin) VALUES ('u1', 'u1', 'a@example.com', 'A', 'x', 1)").run();
const insert = db.prepare(
  `INSERT INTO assets (id, owner_id, original_file_name, extension, original_path, mime_type, type, checksum, file_size, file_created_at,
     file_modified_at, local_date_time, local_offset_hours, width, height, is_favorite, visibility, document_score)
   VALUES (?, 'u1', ?, 'jpg', ?, 'image/jpeg', 'IMAGE', ?, 1, 1, 1, ?, 0, 10, 10, 0, 'timeline', ?)`,
);
db.exec('BEGIN');
for (let i = 0; i < DOCUMENTS; i++) insert.run(`d${i}`, `doc${i}`, `doc${i}`, `sum${i}`, 1_000_000 + i, scoreOf(i));
insert.run('p1', 'photo', 'photo', 'sump', 5, 40); // a photo below the cutoff
insert.run('n1', 'unscored', 'unscored', 'sumn', 6, null); // not looked at yet
db.exec('COMMIT');
const token = createSession('u1', { headers: {} });

const app = express();
app.use(express.json());
app.use('/search', searchRouter);
app.use(apiErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
const ask = async (body) => {
  const response = await fetch(`${base}/search/documents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  return response.json();
};

test.after(() => {
  server.close();
  db.close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('without a size every document is sent, best score first', async () => {
  const { assets, waiting } = await ask({});
  assert.equal(assets.length, DOCUMENTS);
  assert.equal(waiting, 1);
  assert.ok(!assets.some((a) => a.id === 'p1' || a.id === 'n1'));
});

test('scores holds the score of every asset sent (id -> 0-100), and the assets come best match first', async () => {
  const { assets, scores } = await ask({});
  assert.equal(Object.keys(scores).length, assets.length);
  for (const a of assets) assert.equal(scores[a.id], scoreOf(Number(a.id.slice(1))), a.id);
  const sent = assets.map((a) => scores[a.id]);
  assert.deepEqual(sent, [...sent].sort((x, y) => y - x));
});

test('with a size at most that many are sent, and never over 1000', async () => {
  assert.equal((await ask({ size: 3 })).assets.length, 3);
  assert.equal((await ask({ size: 5000 })).assets.length, 1000);
});

test('a size that is not a positive number means no limit', async () => {
  for (const size of [0, -4, 'abc', null]) assert.equal((await ask({ size })).assets.length, DOCUMENTS, `size ${JSON.stringify(size)}`);
});

test('the score level still narrows the list', async () => {
  const { assets } = await ask({ minScore: DOCUMENT_MIN_SCORE + 3 });
  assert.ok(assets.length > 0 && assets.length < DOCUMENTS);
  assert.ok(assets.every((a) => a.id.startsWith('d')));
});
