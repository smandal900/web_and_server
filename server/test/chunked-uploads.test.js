// Run with `npm test`. Resumable (chunked) uploads, through the real routers and a temporary data folder: an upload is its folder in
// tmp/ (assets/chunk-sweep.js), nothing about it is written to the database, there is no timestamp and no resume window setting,
// and the daily sweep removes every unfinished upload except one that is receiving data right now.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunked-uploads-test-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const express = (await import('express')).default;
const sharp = (await import('sharp')).default;
const { closeDb, db } = await import('../src/core/db.js');
const { TMP_DIR } = await import('../src/core/paths.js');
const { apiErrorHandler } = await import('../src/core/error-handler.js');
const { loadRoutes, mountRoutes } = await import('../src/routes/index.js');
const { DEFAULT_ADMIN_CONFIG, getAdminConfig, setAdminConfig } = await import('../src/core/system-config.js');
const { clearTmp, sweepExpiredUploads } = await import('../src/assets/chunk-sweep.js');

const MIB = 1024 * 1024;
let server;
let base;
let token;
let photo; // a JPEG of more than 2 MiB, so it goes in 3 or more chunks of 1 MiB

before(async () => {
  setAdminConfig({ upload: { chunkSizeMiB: 1 } });
  const api = express.Router();
  mountRoutes(api, [['/auth', (await import('../src/routes/auth.js')).router], ...(await loadRoutes(['upload']))]);
  const app = express();
  app.use('/api', express.json(), api);
  app.use(apiErrorHandler);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;

  const user = { email: 'a@example.com', name: 'A', password: 'password-for-tests' };
  await call('POST', '/auth/admin-sign-up', { json: user });
  token = (await call('POST', '/auth/login', { json: user })).body.accessToken;

  photo = await sharp({ create: { width: 2000, height: 1500, channels: 3, background: { r: 128, g: 128, b: 128 }, noise: { type: 'gaussian', mean: 128, sigma: 50 } } })
    .jpeg({ quality: 95 })
    .toBuffer();
  assert.ok(photo.length > 2 * MIB, `the test photo is ${photo.length} bytes`);
});

after(() => {
  server.closeAllConnections();
  server.close();
  closeDb();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function call(method, url, { json, body, headers = {} } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(token && { authorization: `Bearer ${token}` }), ...(json && { 'content-type': 'application/json' }), ...headers },
    body: json ? JSON.stringify(json) : body,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const create = (extra = {}) => call('POST', '/assets/chunked', { json: { filename: 'big.jpg', size: photo.length, ...extra } });
const piece = (index) => photo.subarray(index * MIB, Math.min(photo.length, (index + 1) * MIB));
const put = (id, index, data = piece(index), headers = {}) => call('PUT', `/assets/chunked/${id}/chunks/${index}`, { body: data, headers });
const folder = (id) => path.join(TMP_DIR, id);

describe('resumable uploads', () => {
  it('keeps an upload in its folder, writes nothing to the database, and ignores a timestamp from an older app', async () => {
    const sql = [];
    const prepare = db.prepare.bind(db);
    db.prepare = (text) => (sql.push(text), prepare(text));
    try {
      // an older app still sends a timestamp in the body and in a header of every chunk: it is simply ignored
      const made = await create({ timestamp: '2026-01-01T00:00:00.000Z', fileCreatedAt: '2025-05-05T10:00:00.000Z' });
      assert.equal(made.status, 201);
      const { uploadId, totalChunks } = made.body;
      assert.deepEqual(Object.keys(made.body).sort(), ['chunkSize', 'receivedChunks', 'totalChunks', 'uploadId']);
      assert.equal(totalChunks, Math.ceil(photo.length / MIB));
      assert.ok(totalChunks >= 3);

      assert.equal(prepare("SELECT 1 FROM sqlite_master WHERE name = 'chunked_uploads'").get(), undefined); // not even a table
      const session = JSON.parse(fs.readFileSync(path.join(folder(uploadId), 'session.json'), 'utf8'));
      assert.equal(session.filename, 'big.jpg');
      assert.equal(session.size, photo.length);

      assert.equal((await put(uploadId, 0, piece(0), { 'x-chunk-timestamp': '2026-01-01T00:00:00.000Z' })).status, 204);
      assert.equal((await put(uploadId, 0)).status, 204); // a retry of the same piece
      assert.deepEqual((await call('GET', `/assets/chunked/${uploadId}`)).body.receivedChunks, [0]);

      const early = await call('POST', `/assets/chunked/${uploadId}/complete`);
      assert.equal(early.status, 400);
      assert.match(early.body.message, /Missing chunks: 1/);

      for (let index = 1; index < totalChunks; index++) assert.equal((await put(uploadId, index)).status, 204);
      const done = await call('POST', `/assets/chunked/${uploadId}/complete`);
      assert.equal(done.status, 201);
      assert.equal(done.body.status, 'created');

      assert.equal(db.prepare('SELECT file_size FROM assets WHERE id = ?').get(done.body.id).file_size, photo.length);
      assert.ok(!fs.existsSync(folder(uploadId)), 'the folder of a finished upload is removed');
      assert.deepEqual(sql.filter((text) => /chunked/i.test(text)), []);
    } finally {
      delete db.prepare;
    }
  });

  it('refuses ids and owners it should, and deletes an upload with its folder', async () => {
    assert.equal((await call('GET', '/assets/chunked/not-a-uuid')).status, 404);
    assert.equal((await call('GET', '/assets/chunked/..%2Fsecret')).status, 404); // the id becomes ../secret: never reaches a path
    assert.equal((await call('GET', `/assets/chunked/${crypto.randomUUID()}`)).status, 404);

    const { uploadId } = (await create()).body;
    const file = path.join(folder(uploadId), 'session.json');
    const session = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...session, ownerId: 'someone-else' }));
    for (const [method, url] of [['GET', ''], ['PUT', '/chunks/0'], ['POST', '/complete'], ['DELETE', '']]) {
      assert.equal((await call(method, `/assets/chunked/${uploadId}${url}`, { body: method === 'PUT' ? piece(0) : undefined })).status, 404, `${method} ${url}`);
    }
    assert.ok(fs.existsSync(folder(uploadId)), "another user's request does not remove it");

    fs.writeFileSync(file, JSON.stringify(session));
    assert.equal((await call('DELETE', `/assets/chunked/${uploadId}`)).status, 204);
    assert.ok(!fs.existsSync(folder(uploadId)));
    assert.equal((await call('GET', `/assets/chunked/${uploadId}`)).status, 404);
  });

  it('lets a re-sent piece replace one whose sender vanished without closing the connection', async () => {
    const { uploadId } = (await create()).body;
    // A phone or browser that loses its network leaves a request that never ends (uploads have no timeout, and no close
    // reaches the server): it sent the head of piece 1 and then nothing, the socket stays open.
    const stuck = net.connect(server.address().port, '127.0.0.1');
    await new Promise((resolve) => stuck.once('connect', resolve));
    const closed = new Promise((resolve) => stuck.once('close', resolve));
    stuck.on('error', () => {}); // the server hanging up on it is expected
    stuck.write(
      `PUT /api/assets/chunked/${uploadId}/chunks/1 HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${token}\r\nContent-Length: ${piece(1).length}\r\n\r\n`,
    );
    stuck.write(piece(1).subarray(0, 1000));
    for (let i = 0; i < 100 && !fs.existsSync(path.join(folder(uploadId), '1.part.tmp')); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(fs.existsSync(path.join(folder(uploadId), '1.part.tmp')), 'the server is receiving the stuck piece');

    assert.equal((await put(uploadId, 1)).status, 204, 'the retry must not wait for the stuck request');
    await closed; // the server dropped the dead connection
    assert.deepEqual(fs.readdirSync(folder(uploadId)).sort(), ['1.part', 'session.json']);
    assert.ok(fs.readFileSync(path.join(folder(uploadId), '1.part')).equals(piece(1)), 'the stored piece is the whole one, not a mix');
    assert.equal((await put(uploadId, 1)).status, 204, 'an ordinary re-send still works');
    stuck.destroy();
    await call('DELETE', `/assets/chunked/${uploadId}`);
  });

  it('refuses a piece of the wrong size and leaves nothing of it', async () => {
    const { uploadId } = (await create()).body;
    const wrong = await put(uploadId, 0, piece(0).subarray(0, 1000));
    assert.equal(wrong.status, 400);
    assert.deepEqual(fs.readdirSync(folder(uploadId)), ['session.json']);
    await call('DELETE', `/assets/chunked/${uploadId}`);
  });
});

describe('sweeping uploads that made no progress', () => {
  const HOUR = 3600_000;
  /** A folder with these files, all as old as the folder (ageMs) unless a file says how old it is (null: as old as the folder). */
  const make = (name, files, ageMs) => {
    const root = path.join(TMP_DIR, name);
    fs.mkdirSync(root, { recursive: true });
    for (const [file, age] of Object.entries(files)) {
      const target = path.join(root, file);
      fs.writeFileSync(target, 'x');
      const when = new Date(Date.now() - (age ?? ageMs));
      fs.utimesSync(target, when, when);
    }
    const when = new Date(Date.now() - ageMs);
    fs.utimesSync(root, when, when);
    return root;
  };

  it('has no resume window setting; a stored one from an older server is dropped', () => {
    const saved = setAdminConfig({ upload: { chunkSizeMiB: 1, resumeWindowMinutes: 5 } });
    const expected = { ...DEFAULT_ADMIN_CONFIG.upload, chunkSizeMiB: 1 }; // the other upload settings keep their defaults, resumeWindowMinutes is gone
    assert.deepEqual(saved.upload, expected);
    assert.deepEqual(getAdminConfig().upload, expected);
    assert.equal('resumeWindowMinutes' in getAdminConfig().upload, false);
  });

  it('removes the unfinished folders, a crashed one without session.json too, and keeps one that is receiving data', async () => {
    const stale = make('stale-upload', { 'session.json': null, '0.part': null }, 3 * HOUR);
    const crashed = make('crashed-upload', { '0.part': null }, 3 * HOUR); // no session.json: the server stopped while it was created
    const idleButReceiving = make('receiving-upload', { 'session.json': null, '0.part': null, '1.part.tmp': 1000 }, 3 * HOUR); // a piece is arriving
    const recent = make('recent-upload', { 'session.json': null, '0.part': null }, 10 * 60_000);
    const loose = path.join(TMP_DIR, 'a-single-upload-in-progress');
    fs.writeFileSync(loose, 'x'); // a file, not a folder: belongs to a request that is running

    await sweepExpiredUploads();

    assert.deepEqual([stale, crashed].map((f) => fs.existsSync(f)), [false, false]);
    assert.deepEqual([idleButReceiving, recent, loose].map((f) => fs.existsSync(f)), [true, true, true]);
  });
});

describe('emptying tmp/ when the server starts', () => {
  it('removes every folder and loose file, a running-looking upload too, and keeps tmp/ itself', async () => {
    const { uploadId } = (await create()).body;
    assert.equal((await put(uploadId, 0)).status, 204); // an upload that is receiving data right now
    fs.writeFileSync(path.join(TMP_DIR, 'loose-file'), 'x');
    fs.mkdirSync(path.join(TMP_DIR, 'old', 'nested'), { recursive: true });
    const before = fs.readdirSync(TMP_DIR).length;
    assert.ok(before >= 3, `tmp/ holds ${before} entries`);

    assert.equal(await clearTmp(), before);

    assert.deepEqual(fs.readdirSync(TMP_DIR), []);
    assert.equal((await call('GET', `/assets/chunked/${uploadId}`)).status, 404, 'its device finds the upload gone and starts the file again');
    assert.equal(await clearTmp(), 0, 'an empty tmp/ is fine');
  });
});
