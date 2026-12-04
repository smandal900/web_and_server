// Run with `npm test` (Node's built-in runner). Uses a throwaway database: DB_PATH is set before the server code is loaded.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { rgbaToThumbHash } from 'thumbhash';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'similar-test-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { db, closeDb } = await import('../src/core/db.js');
const { differenceOf, groupRows, regroupDay, regroupAround, regroupAll } = await import('../src/assets/similar.js');

after(() => {
  closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The thumbhash of a plain picture of one grey level. */
const hash = (level, w = 40, h = 30) => {
  const rgba = new Uint8Array(w * h * 4).map((_, i) => (i % 4 === 3 ? 255 : level));
  return Buffer.from(rgbaToThumbHash(w, h, rgba)).toString('base64');
};
const row = (id, second, over = {}) => ({ id, owner: 'u', ms: Date.UTC(2024, 0, 1, 12) - second * 1000, image: true, hash: hash(100), ...over });
const ids = (rows) => groupRows(rows).map((g) => g.map((r) => r.id).join('+'));

describe('differenceOf', () => {
  const difference = differenceOf();
  it('measures how different two previews look', () => {
    assert.equal(difference(hash(100), hash(100)), 0);
    assert.ok(difference(hash(100), hash(110)) <= 30);
    assert.ok(difference(hash(100), hash(200)) > 30);
  });
  it('cannot tell a portrait from a landscape, a missing or a broken hash', () => {
    assert.equal(difference(hash(100), hash(100, 30, 40)), Infinity);
    assert.equal(difference(hash(100), null), Infinity);
    assert.equal(difference(hash(100), 'AAA='), Infinity);
  });
});

describe('groupRows', () => {
  it('groups quick shots that look alike', () => {
    assert.deepEqual(ids([row('a', 0), row('b', 4), row('c', 9)]), ['a+b+c']);
  });
  it('splits on a long pause, a different picture, or another owner', () => {
    assert.deepEqual(ids([row('a', 0), row('b', 61)]), ['a', 'b']);
    assert.deepEqual(ids([row('a', 0), row('b', 60)]), ['a+b']);
    assert.deepEqual(ids([row('a', 0), row('b', 2, { hash: hash(220) })]), ['a', 'b']);
    assert.deepEqual(ids([row('a', 0), row('b', 2, { owner: 'partner' })]), ['a', 'b']);
  });
  it('compares with the first photo, so a group cannot drift into another scene', () => {
    assert.deepEqual(ids([row('a', 0), row('b', 1, { hash: hash(120) }), row('c', 2, { hash: hash(140) })]), ['a+b', 'c']);
  });
  it('never groups videos, and a video ends the group', () => {
    assert.deepEqual(ids([row('a', 0, { image: false }), row('b', 1, { image: false })]), ['a', 'b']);
    assert.deepEqual(ids([row('a', 0), row('v', 1, { image: false }), row('b', 2)]), ['a', 'v', 'b']);
  });
  it('does not group a photo with an unreadable time or hash', () => {
    assert.deepEqual(ids([row('a', 0), row('b', 1, { ms: NaN })]), ['a', 'b']);
    assert.deepEqual(ids([row('a', 0), row('b', 1, { hash: null })]), ['a', 'b']);
  });
});

describe('regroupDay (database)', () => {
  const insert = db.prepare(`INSERT INTO assets (id, owner_id, original_file_name, original_path, mime_type, type, checksum, file_size,
    file_created_at, file_modified_at, local_date_time, thumbhash, stack_id, deleted_at)
    VALUES (?, ?, ?, ?, 'image/jpeg', ?, ?, 1, ?, ?, ?, ?, ?, ?)`);
  const add = (id, owner, time, { type = 'IMAGE', level = 100, stack = null, trashed = null } = {}) =>
    insert.run(id, owner, `${id}.jpg`, `${owner}/${id}.jpg`, type, `sum-${id}`, time, time, time, hash(level), stack, trashed);
  const similar = (owner) => Object.fromEntries(db.prepare('SELECT id, similar_id FROM assets WHERE owner_id = ?').all(owner).map((r) => [r.id, r.similar_id]));

  before(() => {
    for (const id of ['u1', 'u2']) db.prepare(`INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, 'x')`).run(id, `${id}@example.com`, id);
    // u1, 2025-10-19: a burst of three, a pause, a lone photo, a quick pair that looks different, a video, and a night owl at midnight
    add('a1', 'u1', '2025-10-19T17:21:24.000Z');
    add('a2', 'u1', '2025-10-19T17:21:20.000Z');
    add('a3', 'u1', '2025-10-19T17:20:50.000Z');
    add('b1', 'u1', '2025-10-19T16:00:00.000Z');
    add('c1', 'u1', '2025-10-19T15:00:10.000Z');
    add('c2', 'u1', '2025-10-19T15:00:08.000Z', { level: 220 });
    add('v1', 'u1', '2025-10-19T14:00:05.000Z', { type: 'VIDEO' });
    add('v2', 'u1', '2025-10-19T14:00:03.000Z', { type: 'VIDEO' });
    add('n1', 'u1', '2025-10-19T23:59:59.000Z');
    add('n2', 'u1', '2025-10-20T00:00:01.000Z');
    add('o1', 'u2', '2025-10-19T17:21:23.000Z'); // another owner at the same time
  });

  it('groups a day and saves the id of the first (newest) photo', () => {
    const result = regroupDay('u1', '2025-10-19');
    assert.equal(result.photos, 9);
    const saved = similar('u1');
    assert.deepEqual([saved.a1, saved.a2, saved.a3], ['a1', 'a1', 'a1']);
    assert.equal(saved.b1, null);
    assert.deepEqual([saved.c1, saved.c2], [null, null]);
    assert.deepEqual([saved.v1, saved.v2], [null, null]);
    assert.equal(saved.n1, null); // 23:59:59 and 00:00:01 are two days: never one group
    assert.equal(result.groups, 1);
  });
  it('does not touch another owner or another day', () => {
    assert.equal(similar('u2').o1, null);
    assert.equal(similar('u1').n2, null);
  });
  it('writes nothing the second time', () => {
    assert.equal(regroupDay('u1', '2025-10-19').changed, 0);
  });
  it('lets a stack or the trash be, the timeline hides them', () => {
    db.prepare(`UPDATE assets SET stack_id = 's', deleted_at = '2025-10-20T00:00:00.000Z' WHERE id = 'a2'`).run();
    assert.equal(regroupDay('u1', '2025-10-19').changed, 0);
    assert.equal(similar('u1').a2, 'a1');
  });
  it('splits a group when a photo leaves it (deleted), and joins one when a photo arrives', () => {
    db.prepare(`DELETE FROM assets WHERE id = 'a2'`).run();
    regroupAround([{ ownerId: 'u1', localDateTime: '2025-10-19T17:21:20.000Z' }]);
    // a1 (17:21:24) and a3 (17:20:50) are 34 s apart: still one group
    assert.deepEqual([similar('u1').a1, similar('u1').a3], ['a1', 'a1']);
    add('a0', 'u1', '2025-10-19T17:22:10.000Z');
    regroupAround([{ ownerId: 'u1', localDateTime: '2025-10-19T17:22:10.000Z' }]);
    assert.deepEqual([similar('u1').a0, similar('u1').a1, similar('u1').a3], ['a0', 'a0', 'a0']); // a0 is now the newest: the group's id
    db.prepare(`DELETE FROM assets WHERE id = 'a1'`).run();
    regroupAround([{ ownerId: 'u1', localDateTime: '2025-10-19T17:21:24.000Z' }]);
    // a0 (17:22:10) and a3 (17:20:50) are 80 s apart: the group falls apart
    assert.deepEqual([similar('u1').a0, similar('u1').a3], [null, null]);
  });
  it('regroupAll fills in a whole library and reports what it did', async () => {
    db.prepare('UPDATE assets SET similar_id = NULL').run(); // a library from before the groups were stored
    add('d1', 'u2', '2025-10-19T17:21:20.000Z');
    const result = await regroupAll();
    assert.equal(similar('u2').o1, 'o1');
    assert.equal(similar('u2').d1, 'o1');
    assert.ok(result.groups >= 1 && result.changed >= 2);
    assert.equal((await regroupAll()).changed, 0);
  });
});
