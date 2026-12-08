// Run with `npm test` (Node's built-in runner). Uses a throwaway database and data folder: DB_PATH is set before the server code is loaded.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplicates-test-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { db, closeDb } = await import('../src/core/db.js');
const { LIBRARY_DIR } = await import('../src/core/paths.js');
const {
  bitsApart,
  dismissPairs,
  duplicateGroups,
  fingerprintNewPhotos,
  fingerprintOfFile,
  fingerprintOfGrey,
  groupFingerprints,
  groupMembers,
  pairKey,
  regroupAll,
  regroupOwner,
  releaseGroup,
} = await import('../src/assets/duplicates.js');
const { getAdminConfig } = await import('../src/core/system-config.js');
const { removeAssets } = await import('../src/assets/purge.js');

sharp.cache(false);

after(() => {
  closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A smooth random picture, the same one for the same seed (blobs of colour, a bit like a photo). */
const picture = (seed, width = 240, height = 180) => {
  let s = seed;
  const rand = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const blobs = Buffer.from(Array.from({ length: 12 * 9 * 3 }, () => Math.floor(rand() * 256)));
  return sharp(blobs, { raw: { width: 12, height: 9, channels: 3 } }).resize(width, height, { kernel: 'cubic' });
};
const jpeg = (seed, { width = 240, height = 180, quality = 90 } = {}) => picture(seed, width, height).jpeg({ quality }).toBuffer();

/** A fingerprint that differs from all-zero bits in the first `bits` bits. */
const fingerprint = (bits) => {
  const bytes = Buffer.alloc(16);
  for (let i = 0; i < bits; i++) bytes[i >> 3] |= 0x80 >> (i & 7);
  return bytes.toString('hex');
};

describe('fingerprints', () => {
  it('turns a 9 x 9 grey picture into 128 bits: darker than the right neighbour, darker than the one below', () => {
    const flat = Buffer.alloc(81, 100);
    assert.equal(fingerprintOfGrey(flat), '00'.repeat(16));
    const ramp = Buffer.from(Array.from({ length: 81 }, (_, i) => 255 - (i % 9) * 20)); // darker to the right: every pixel is lighter than its right neighbour
    assert.equal(fingerprintOfGrey(ramp).slice(0, 16), 'ff'.repeat(8)); // all 64 "right" bits
    assert.equal(fingerprintOfGrey(ramp).slice(16), '00'.repeat(8)); // no "below" bit
    assert.throws(() => fingerprintOfGrey(Buffer.alloc(10)));
  });

  it('counts the bits that differ', () => {
    assert.equal(bitsApart(fingerprint(0), fingerprint(0)), 0);
    assert.equal(bitsApart(fingerprint(0), fingerprint(5)), 5);
    assert.equal(bitsApart(fingerprint(0), fingerprint(128)), 128);
    assert.equal(bitsApart(fingerprint(37), fingerprint(100)), 63);
  });

  it('keeps a smaller, saved-again copy of a picture close, and different pictures far apart', async () => {
    const original = await fingerprintOfFile(await jpeg(1), sharp);
    const copy = await fingerprintOfFile(await jpeg(1, { width: 120, height: 90, quality: 45 }), sharp);
    assert.ok(bitsApart(original, copy) <= 6, `a copy differs in ${bitsApart(original, copy)} bits`);
    for (const seed of [2, 3, 4, 5, 6]) {
      const other = await fingerprintOfFile(await jpeg(seed), sharp);
      assert.ok(bitsApart(original, other) >= 25, `picture ${seed} differs in only ${bitsApart(original, other)} bits`);
    }
  });

  it('does not mind a transparent picture or a picture with no colour', async () => {
    const png = await picture(7).ensureAlpha(0.5).png().toBuffer();
    assert.match(await fingerprintOfFile(png, sharp), /^[0-9a-f]{32}$/);
    const grey = await picture(7).greyscale().png().toBuffer();
    assert.match(await fingerprintOfFile(grey, sharp), /^[0-9a-f]{32}$/);
  });
});

describe('groupFingerprints', () => {
  const item = (id, bits, thumbhash) => ({ id, hash: fingerprint(bits), thumbhash });
  const ids = async (items, options) => (await groupFingerprints(items, { maxDifference: 8, ...options })).map((g) => g.join('+'));

  it('groups pictures that differ in few bits, the first one leads', async () => {
    assert.deepEqual(await ids([item('a', 0), item('b', 3), item('c', 8), item('d', 60)]), ['a+b+c']);
    assert.deepEqual(await ids([item('a', 0), item('b', 60), item('c', 61)]), ['b+c']);
  });

  it('compares with the first photo of a group only, so a chain of near copies cannot drift away', async () => {
    // a-b 6 bits, b-c 6 bits, a-c 12 bits: c is not a copy of a
    assert.deepEqual(await ids([item('a', 0), item('b', 6), item('c', 12)]), ['a+b']);
  });

  it('puts a photo in one group only', async () => {
    // b is close to a and to c (4 bits each way); it goes with a, c stays alone
    const found = await ids([item('a', 0), item('b', 5), item('c', 10)], { maxDifference: 5 });
    assert.deepEqual(found, ['a+b']);
  });

  it('keeps apart what the user said are not duplicates', async () => {
    assert.deepEqual(await ids([item('a', 0), item('b', 2)], { dismissed: new Set([pairKey('b', 'a')]) }), []);
    assert.deepEqual(await ids([item('a', 0), item('b', 2), item('c', 3)], { dismissed: new Set([pairKey('a', 'b')]) }), ['a+c']);
  });

  it('wants the same shape and colours when it can tell', async () => {
    const difference = (a, b) => (a === b ? 0 : a[0] === b[0] ? 10 : Infinity); // "same shape" = same first letter
    assert.deepEqual(await ids([item('a', 0, 'p1'), item('b', 1, 'p1')], { difference }), ['a+b']);
    assert.deepEqual(await ids([item('a', 0, 'p1'), item('b', 1, 'p2')], { difference }), ['a+b']); // a little different colours: still one
    assert.deepEqual(await ids([item('a', 0, 'p1'), item('b', 1, 'l1')], { difference }), []); // a portrait and a landscape
    assert.deepEqual(await ids([item('a', 0, 'p1'), item('b', 1, null)], { difference }), ['a+b']); // no thumbhash to tell by
  });

  it('only takes the same picture when asked for no difference', async () => {
    assert.deepEqual(await ids([item('a', 0), item('b', 0), item('c', 1)], { maxDifference: 0 }), ['a+b']);
  });

  it('ignores a photo without a usable fingerprint', async () => {
    const items = [item('a', 0), { id: 'b', hash: '' }, { id: 'c', hash: 'xyz' }, { id: 'd', hash: null }, item('e', 1)];
    assert.deepEqual(await ids(items), ['a+e']);
  });

  it('lets the caller stop in between', async () => {
    let ticks = 0;
    const many = Array.from({ length: 450 }, (_, i) => item(`p${i}`, 64 + (i % 64)));
    await groupFingerprints(many, { maxDifference: 0, tick: async () => void ticks++ });
    assert.ok(ticks >= 3);
    await assert.rejects(groupFingerprints(many, { maxDifference: 0, tick: async () => Promise.reject(new Error('stopped')) }), /stopped/);
  });
});

describe('the library (database)', () => {
  const insert = db.prepare(`INSERT INTO assets (id, owner_id, original_file_name, original_path, mime_type, type, checksum, file_size,
    file_created_at, file_modified_at, local_date_time, dup_hash, deleted_at, visibility)
    VALUES (?, ?, ?, ?, 'image/jpeg', ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let clock = 0;
  const add = (id, owner, hash, { type = 'IMAGE', size = 1, trashed = null, visibility = 'timeline', file } = {}) => {
    const time = new Date(Date.UTC(2025, 0, 1) + ++clock * 60_000).toISOString();
    insert.run(id, owner, `${id}.jpg`, file ?? `${owner}/${id}.jpg`, type, `sum-${id}`, size, time, time, time, hash, trashed, visibility);
  };
  const groupOf = (owner) => Object.fromEntries(db.prepare('SELECT id, duplicate_id FROM assets WHERE owner_id = ?').all(owner).map((r) => [r.id, r.duplicate_id]));

  before(() => {
    for (const id of ['u1', 'u2']) db.prepare(`INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, 'x')`).run(id, `${id}@example.com`, id);
    // u1: a pair (x1, x2) and a third copy in the trash, a lone photo, a copy that is in the locked folder, one that is hidden,
    // a video with the same fingerprint, a photo nobody could read
    add('x1', 'u1', fingerprint(0), { size: 100 });
    add('x2', 'u1', fingerprint(2), { size: 300 });
    add('x3', 'u1', fingerprint(1), { trashed: '2025-02-01T00:00:00.000Z' });
    add('lone', 'u1', fingerprint(64));
    add('secret', 'u1', fingerprint(1), { visibility: 'locked' });
    add('hidden', 'u1', fingerprint(1), { visibility: 'hidden' });
    add('video', 'u1', fingerprint(1), { type: 'VIDEO' });
    add('broken', 'u1', '');
    add('later', 'u1', null); // not fingerprinted yet
    add('y1', 'u2', fingerprint(0)); // another owner with the same picture
  });

  it('groups one owner at a time and saves the id of the oldest photo', async () => {
    const result = await regroupOwner('u1', { maxDifference: 8 });
    assert.deepEqual(result, { photos: 3, groups: 1, changed: 2 }); // x1, x2 and lone are candidates
    const saved = groupOf('u1');
    assert.deepEqual([saved.x1, saved.x2], ['x1', 'x1']);
    for (const id of ['x3', 'lone', 'secret', 'hidden', 'video', 'broken', 'later']) assert.equal(saved[id], null, id);
    assert.equal(groupOf('u2').y1, null);
  });

  it('writes nothing the second time, and does it for everybody with regroupAll', async () => {
    assert.equal((await regroupOwner('u1', { maxDifference: 8 })).changed, 0);
    add('y2', 'u2', fingerprint(3));
    const all = await regroupAll({ maxDifference: 8 });
    assert.equal(all.groups, 2);
    assert.equal(all.changed, 2); // y1 and y2
    assert.deepEqual([groupOf('u2').y1, groupOf('u2').y2], ['y1', 'y1']);
  });

  it('a stricter setting splits the group on the next run', async () => {
    await regroupOwner('u1', { maxDifference: 1 }); // x1 and x2 differ in 2 bits
    assert.deepEqual([groupOf('u1').x1, groupOf('u1').x2], [null, null]);
    await regroupOwner('u1', { maxDifference: 8 });
    assert.deepEqual([groupOf('u1').x1, groupOf('u1').x2], ['x1', 'x1']);
  });

  it('lists the groups with the biggest file first, and leaves out photos in the trash', () => {
    const groups = duplicateGroups('u1', 10);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].duplicateId, 'x1');
    assert.deepEqual(groups[0].rows.map((r) => r.id), ['x2', 'x1']);
    assert.deepEqual(duplicateGroups('u1', 0), []);
    removeAssets(['x2']); // trash one: the group is not a group any more
    assert.deepEqual(duplicateGroups('u1', 10), []);
    db.prepare('UPDATE assets SET deleted_at = NULL WHERE id = ?').run('x2');
    assert.equal(duplicateGroups('u1', 10).length, 1);
  });

  it('tells the members of a group, for the owner only', () => {
    assert.deepEqual(groupMembers('u1', 'x1').sort(), ['x1', 'x2']);
    assert.deepEqual(groupMembers('u2', 'x1'), []);
    assert.deepEqual(groupMembers('u1', 'nothing'), []);
  });

  it('"not duplicates" ends the group for good', async () => {
    const members = groupMembers('u1', 'x1');
    dismissPairs(members);
    releaseGroup(members);
    assert.deepEqual(duplicateGroups('u1', 10), []);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM duplicate_dismissals').get().n, 1);
    await regroupOwner('u1', { maxDifference: 8 }); // the job runs again that night
    assert.deepEqual([groupOf('u1').x1, groupOf('u1').x2], [null, null]);
    dismissPairs(members); // again: nothing new, no error
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM duplicate_dismissals').get().n, 1);
  });

  it('forgets a dismissal with the photo', () => {
    db.prepare("DELETE FROM assets WHERE id = 'x2'").run();
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM duplicate_dismissals').get().n, 0);
  });

  it('trashes, or deletes for good when the trash is off', () => {
    add('t1', 'u1', fingerprint(40));
    removeAssets(['t1']);
    assert.ok(db.prepare("SELECT deleted_at FROM assets WHERE id = 't1'").get().deleted_at);
    removeAssets(['t1'], { force: true });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM assets WHERE id = 't1'").get().n, 0);
  });
});

describe('fingerprinting the library (files)', () => {
  const insert = db.prepare(`INSERT INTO assets (id, owner_id, original_file_name, original_path, mime_type, type, checksum, file_size,
    file_created_at, file_modified_at, local_date_time, deleted_at)
    VALUES (?, 'u3', ?, ?, 'image/jpeg', ?, ?, 1, '2025-03-01T00:00:00.000Z', '2025-03-01T00:00:00.000Z', '2025-03-01T00:00:00.000Z', ?)`);
  const write = (name, data) => {
    fs.mkdirSync(path.join(LIBRARY_DIR, 'u3'), { recursive: true });
    fs.writeFileSync(path.join(LIBRARY_DIR, 'u3', name), data);
  };
  const add = (id, data, { type = 'IMAGE', trashed = null } = {}) => {
    write(`${id}.jpg`, data);
    insert.run(id, `${id}.jpg`, `u3/${id}.jpg`, type, `sum-${id}`, trashed);
  };
  const stored = (id) => db.prepare('SELECT dup_hash FROM assets WHERE id = ?').get(id).dup_hash;

  before(async () => {
    // the photo of the block above that was "not fingerprinted yet" has no file, so it would only show up as unreadable here
    db.prepare("DELETE FROM assets WHERE id = 'later'").run();
    db.prepare(`INSERT INTO users (id, email, name, password_hash) VALUES ('u3', 'u3@example.com', 'u3', 'x')`).run();
    add('big', await jpeg(10));
    add('small', await jpeg(10, { width: 100, height: 75, quality: 40 }));
    add('other', await jpeg(11));
    add('garbage', Buffer.from('this is not a picture'));
    add('movie', await jpeg(12), { type: 'VIDEO' });
    add('gone', await jpeg(13), { trashed: '2025-04-01T00:00:00.000Z' });
  });

  it('makes the fingerprint of every photo that has none, and marks the unreadable', async () => {
    const stats = await fingerprintNewPhotos({ sharp });
    assert.equal(stats.made, 3);
    assert.equal(stats.unreadable, 1);
    assert.match(stats.firstFailure, /^u3\/garbage\.jpg: /);
    for (const id of ['big', 'small', 'other']) assert.match(stored(id), /^[0-9a-f]{32}$/, id);
    assert.equal(stored('garbage'), '');
    assert.equal(stored('movie'), null); // a video has none
    assert.equal(stored('gone'), null); // nor has what is in the trash
  });

  it('does it once: the next run has nothing to do, and a thumbnail is read instead of the original when there is one', async () => {
    const again = await fingerprintNewPhotos({ sharp });
    assert.deepEqual([again.made, again.unreadable], [0, 0]);
  });

  it('then finds the two copies of one picture', async () => {
    const result = await regroupOwner('u3', { maxDifference: 8 });
    assert.equal(result.groups, 1);
    const saved = Object.fromEntries(db.prepare('SELECT id, duplicate_id FROM assets WHERE owner_id = ?').all('u3').map((r) => [r.id, r.duplicate_id]));
    assert.equal(saved.big, saved.small);
    assert.ok(saved.big);
    assert.equal(saved.other, null);
  });

  it('stops where the caller says (a tick that throws)', async () => {
    add('more', await jpeg(14));
    await assert.rejects(fingerprintNewPhotos({ sharp, tick: async () => Promise.reject(new Error('stopped')) }), /stopped/);
    assert.equal(stored('more'), null); // nothing half done: it is looked at again next time
    assert.equal((await fingerprintNewPhotos({ sharp })).made, 1);
  });
});

describe('settings', () => {
  const save = (config) => db.prepare("INSERT INTO settings (key, value) VALUES ('admin-config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(config));
  const detection = () => getAdminConfig().machineLearning.duplicateDetection;

  it('is on by default', () => {
    assert.deepEqual(detection(), { enabled: true, maxDifference: 8 });
  });
  it('counts what an older server saved (off, a distance) as not set', () => {
    save({ machineLearning: { enabled: true, duplicateDetection: { enabled: false, maxDistance: 0.01 } } });
    assert.deepEqual(detection(), { enabled: true, maxDifference: 8 });
  });
  it('keeps what the admin saved since', () => {
    save({ machineLearning: { enabled: true, duplicateDetection: { enabled: false, maxDifference: 4 } } });
    assert.deepEqual(detection(), { enabled: false, maxDifference: 4 });
    save({ machineLearning: { enabled: true, duplicateDetection: { enabled: true, maxDifference: 12 } } });
    assert.deepEqual(detection(), { enabled: true, maxDifference: 12 });
  });
});
