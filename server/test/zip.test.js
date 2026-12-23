// The streaming zip (src/media/zip.js): the length is exact, any range is the same bytes as the same part of the whole zip, a read of
// the zip gives back every file (classic and zip64 with small thresholds), the pacer holds its limit, and a stalled client is dropped.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { crc32 } from 'node:zlib';
import { makePacer, streamZip, zipLayout, zipLength } from '../src/media/zip.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-test-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

function makeFiles(sizes) {
  return sizes.map((size, i) => {
    const file = path.join(dir, `f${i}.bin`);
    const data = Buffer.alloc(size);
    for (let k = 0; k < size; k++) data[k] = (k * 31 + i * 7) & 255;
    fs.writeFileSync(file, data);
    return { key: `k${i}`, name: `photo-${i}.jpg`, file, size, date: new Date(2024, 4, 5, 6, 7, 8), data };
  });
}

async function collect(entries, options) {
  const chunks = [];
  const out = new Writable({ write: (c, _e, cb) => (chunks.push(c), cb()) });
  await streamZip(entries, out, options);
  return Buffer.concat(chunks);
}

/** A small zip reader for these tests: the files named in the central directory, with the data found through the local header. */
function readZip(zip, zip64At) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let count = zip.readUInt16LE(end + 10);
  let centralOffset = zip.readUInt32LE(end + 16);
  if (zip.readUInt32LE(end - 20) === 0x07064b50) {
    const rec = Number(zip.readBigUInt64LE(end - 20 + 8));
    assert.equal(zip.readUInt32LE(rec), 0x06064b50);
    count = Number(zip.readBigUInt64LE(rec + 32));
    centralOffset = Number(zip.readBigUInt64LE(rec + 48));
  }
  const files = [];
  let p = centralOffset;
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(p), 0x02014b50, 'central entry');
    const crc = zip.readUInt32LE(p + 16);
    let size = zip.readUInt32LE(p + 24);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    let offset = zip.readUInt32LE(p + 42);
    const name = zip.toString('utf8', p + 46, p + 46 + nameLen);
    let q = p + 46 + nameLen;
    const extraEnd = q + extraLen;
    while (q < extraEnd) {
      const id = zip.readUInt16LE(q);
      const len = zip.readUInt16LE(q + 2);
      if (id === 1) {
        let r = q + 4;
        if (size === 0xffffffff) (size = Number(zip.readBigUInt64LE(r))), (r += 16);
        if (offset === 0xffffffff) offset = Number(zip.readBigUInt64LE(r));
      }
      q += 4 + len;
    }
    assert.equal(zip.readUInt32LE(offset), 0x04034b50, 'local header');
    const dataStart = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    files.push({ name, crc, size, data: zip.subarray(dataStart, dataStart + size) });
    p += 46 + nameLen + extraLen;
  }
  return files;
}

test('the zip reads back: every file, its name, size and CRC, and the length is exact', async () => {
  const files = makeFiles([0, 1, 1000, 200_000]);
  const zip = await collect(files);
  assert.equal(zip.length, zipLength(files));
  const back = readZip(zip);
  assert.equal(back.length, files.length);
  back.forEach((f, i) => {
    assert.equal(f.name, files[i].name);
    assert.equal(f.size, files[i].size);
    assert.ok(f.data.equals(files[i].data));
    assert.equal(f.crc, crc32(files[i].data) >>> 0);
  });
});

test('zip64 (small thresholds): big files, far offsets, many files, and a zip64 end record all read back', async () => {
  const files = makeFiles([300, 5, 700, 0, 40]);
  for (const zip64At of [{ bytes: 256, files: 65535 }, { bytes: 1000, files: 65535 }, { bytes: 0xffffffff, files: 3 }]) {
    const zip = await collect(files, { zip64At });
    assert.equal(zip.length, zipLength(files, zip64At), JSON.stringify(zip64At));
    const back = readZip(zip, zip64At);
    back.forEach((f, i) => assert.ok(f.data.equals(files[i].data), `${f.name} ${JSON.stringify(zip64At)}`));
  }
});

test('any range is the same bytes as that part of the whole zip, with or without known CRCs', async () => {
  const files = makeFiles([0, 100, 70_000, 3, 140_000]);
  const whole = await collect(files);
  const total = whole.length;
  const ranges = [[0, 0], [0, 29], [10, 500], [31, 31], [100, total - 1], [total - 22, total - 1], [total - 200, total - 30], [70_000, 140_100], [total - 1, total - 1]];
  for (const [start, end] of ranges) {
    const cold = await collect(files, { start, end });
    assert.ok(cold.equals(whole.subarray(start, end + 1)), `cold ${start}-${end}`);
    const crcs = new Map(files.map((f) => [f.key, [f.size, crc32(f.data) >>> 0]]));
    const warm = await collect(files, { start, end, crcs });
    assert.ok(warm.equals(whole.subarray(start, end + 1)), `warm ${start}-${end}`);
  }
});

test('a late range reports the CRCs it had to work out, and onSent adds up to the bytes sent', async () => {
  const files = makeFiles([5000, 6000]);
  const whole = await collect(files);
  const learned = new Map();
  let sent = 0;
  const start = whole.length - 300;
  const part = await collect(files, { start, onCrc: (key, size, crc) => learned.set(key, [size, crc]), onSent: (n) => (sent += n) });
  assert.equal(sent, part.length);
  assert.ok(part.equals(whole.subarray(start)));
  assert.equal(learned.size, 2); // the central directory needed both
  assert.equal(learned.get('k1')[1], crc32(files[1].data) >>> 0);
});

test('a file that got shorter while sending is an error, not a broken zip', async () => {
  const files = makeFiles([1000]);
  fs.truncateSync(files[0].file, 600);
  await assert.rejects(collect(files), /changed while it was being sent/);
});

test('zipLayout: classic below the limit, zip64 end record only when needed', () => {
  const small = zipLayout([{ name: 'a', size: 10 }]);
  assert.equal(small.zip64End, false);
  assert.equal(small.total, 30 + 1 + 10 + 16 + 46 + 1 + 22);
  assert.equal(zipLayout([{ name: 'a', size: 10 }], { bytes: 5, files: 99 }).zip64End, true);
  assert.equal(zipLayout([{ name: 'a', size: 1 }, { name: 'b', size: 1 }], { bytes: 0xffffffff, files: 2 }).zip64End, true);
});

test('the pacer holds its limit and saves up at most a quarter second of credit', async () => {
  let t = 0;
  const slept = [];
  const pace = makePacer(1000, () => t, async (ms) => (slept.push(ms), (t += ms)));
  await pace(500); // 0.5 s worth
  await pace(500);
  assert.ok(Math.abs(t - 1000) < 1e-6, `1000 bytes at 1000 B/s take 1 s, took ${t} ms`);
  t += 10_000; // a slow client
  slept.length = 0;
  await pace(1000);
  await pace(1000);
  assert.ok(t >= 11_000 + 1750 - 1, 'after a pause there is no burst beyond a quarter second');
  assert.equal(await makePacer(0)(1e9), undefined); // 0 = no limit
});

test('a client that takes nothing for idleMs is dropped', async () => {
  const files = makeFiles([300_000]);
  const out = new PassThrough({ highWaterMark: 16 }); // nobody reads it
  await assert.rejects(streamZip(files, out, { idleMs: 50 }), /client stopped reading/);
  assert.ok(out.destroyed);
});
