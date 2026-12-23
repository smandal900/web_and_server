// The download link (src/routes/downloads.js): the pure parts of it. The ranges that have been sent decide when a link ends ("expire
// after the zip was delivered"), the Range header is read as the standard says, the gate holds the number of streams.
// The database is a throwaway file: importing the route opens one, and this must never be the real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'download-link-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { addRange, coversAll, noteDelivery, parseRange, createGate, clientWentAway } = await import('../src/routes/downloads.js');
const { db } = await import('../src/core/db.js');
test.after(() => {
  db.close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

const MB = 1024 ** 2;

test('addRange joins ranges that overlap or touch and keeps the list sorted', () => {
  assert.deepEqual(addRange([], 0, 9), [[0, 9]]);
  assert.deepEqual(addRange([[0, 9]], 10, 19), [[0, 19]]);
  assert.deepEqual(addRange([[0, 9]], 11, 19), [[0, 9], [11, 19]]);
  assert.deepEqual(addRange([[0, 9], [20, 29]], 5, 25), [[0, 29]]);
  assert.deepEqual(addRange([[20, 29], [0, 9]], 12, 14).map((r) => r[0]), [0, 12, 20]);
});

test('coversAll: only one range from byte 0 to the last byte is the whole zip', () => {
  assert.ok(coversAll([[0, 99]], 100));
  assert.ok(!coversAll([[0, 98]], 100));
  assert.ok(!coversAll([[1, 99]], 100));
  assert.ok(!coversAll([[0, 49], [51, 99]], 100));
  assert.ok(!coversAll([], 100));
});

test('parseRange: bytes=a-b, a-, -n; anything else is ignored or unsatisfiable', () => {
  assert.deepEqual(parseRange('bytes=0-99', 1000), { start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=500-', 1000), { start: 500, end: 999 });
  assert.deepEqual(parseRange('bytes=-200', 1000), { start: 800, end: 999 });
  assert.deepEqual(parseRange('bytes=900-5000', 1000), { start: 900, end: 999 }); // the end is cut to the zip
  assert.deepEqual(parseRange('bytes=-5000', 1000), { start: 0, end: 999 });
  assert.equal(parseRange('bytes=1000-', 1000), 'unsatisfiable');
  assert.equal(parseRange('bytes=-0', 1000), 'unsatisfiable');
  for (const bad of [undefined, '', 'bytes=-', 'bytes=9-3', 'bytes=0-1,5-6', 'items=0-5', 'bytes=a-b']) assert.equal(parseRange(bad, 1000), null, String(bad));
});

test('a link ends when the whole zip has been sent once, in one go', () => {
  const total = 10 * MB;
  const p = noteDelivery({}, total, { start: 0, sent: total, finished: true });
  assert.ok(coversAll(p.ranges, total));
});

test('a download that was cut and resumed ends the link; a cut alone does not', () => {
  const total = 10 * MB;
  const cut = noteDelivery({}, total, { start: 0, sent: 4 * MB, finished: false }); // the last 1 MiB may not have arrived
  assert.ok(!coversAll(cut.ranges, total));
  assert.deepEqual(cut.ranges, [[0, 3 * MB - 1]]);
  assert.deepEqual(cut.unsure, [[3 * MB, 4 * MB - 1]]);
  // the client asks from 3.5 MiB: it holds everything before that, so what was sent up to there is delivered
  const resumed = noteDelivery(cut, total, { start: 3.5 * MB, sent: total - 3.5 * MB, finished: true });
  assert.ok(coversAll(resumed.ranges, total));
});

test('the sections of a download manager, in any order, end the link', () => {
  const total = 12 * MB;
  const sections = [[0, 4 * MB], [4 * MB, 8 * MB], [8 * MB, 12 * MB]];
  for (const order of [[0, 1, 2], [2, 1, 0], [1, 0, 2], [2, 0, 1]]) {
    let p = {};
    order.forEach((i, n) => {
      const [from, to] = sections[i];
      p = noteDelivery(p, total, { start: from, sent: to - from, finished: true });
      assert.equal(coversAll(p.ranges, total), n === 2, `order ${order} after ${n + 1}`);
    });
  }
});

test('a missing middle part keeps the link alive, and another zip size starts over', () => {
  const total = 10 * MB;
  let p = noteDelivery({}, total, { start: 0, sent: 3 * MB, finished: true });
  p = noteDelivery(p, total, { start: 6 * MB, sent: 4 * MB, finished: true });
  assert.ok(!coversAll(p.ranges, total));
  assert.deepEqual(p.ranges, [[0, 3 * MB - 1], [6 * MB, 10 * MB - 1]]);
  const changed = noteDelivery(p, total + 5, { start: 0, sent: MB, finished: true }); // a photo went: not the same zip any more
  assert.deepEqual(changed.ranges, [[0, MB - 1]]);
});

test('the gate runs at most `limit` jobs at a time, in the order they came, and skips a client that left', async () => {
  const gate = createGate(2);
  const log = [];
  let active = 0;
  let peak = 0;
  const job = (name, ms) => async () => {
    active++;
    peak = Math.max(peak, active);
    log.push(`start ${name}`);
    await new Promise((r) => setTimeout(r, ms));
    active--;
    log.push(`end ${name}`);
  };
  const live = { destroyed: false };
  const gone = { destroyed: true };
  await Promise.all([gate(live, job('a', 30)), gate(live, job('b', 10)), gate(gone, job('skipped', 10)), gate(live, job('c', 5)), gate(live, async () => { throw new Error('boom'); }).catch(() => log.push('failed'))]);
  assert.equal(peak, 2);
  assert.ok(!log.includes('start skipped'));
  assert.ok(log.indexOf('start c') > log.indexOf('end b')); // c waited for room
  assert.ok(log.includes('failed'));
});

test('a browser that left is not a server error', () => {
  assert.ok(clientWentAway(Object.assign(new Error('x'), { code: 'ECONNRESET' }), {}));
  assert.ok(clientWentAway(new Error('client stopped reading'), {}));
  assert.ok(clientWentAway(new Error('x'), { destroyed: true }));
  assert.ok(!clientWentAway(new Error('disk on fire'), { socket: {} }));
});
