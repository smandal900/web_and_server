// A tiny streaming zip writer (method "stored": photos and videos are already compressed, so deflate would only cost CPU).
// Memory stays at one 64 KB chunk no matter how large the files are. Zip64 is used where the classic fields are too small (a file or the
// whole zip past 4 GiB, or 65535 files), so one zip can hold any selection; below that the zip is the plain classic one.
//
// The zip is the same bytes every time for the same files, so any part of it can be asked for again: a download manager that was cut
// off (or a browser that was closed) continues with "Range: bytes=N-". The one thing that costs is the CRC-32 of each file, which the
// zip repeats at the end: the caller keeps the CRCs it learned (`crcs`) so a resumed download does not read the earlier files again.
// A range that starts in the middle (a section of a download manager: "bytes=N-") sends its own data at once; the CRCs of the files
// before it, which only the central directory at the very end needs, are looked up then (and read from disk only if nobody knows them).
import fs from 'node:fs';
import { crc32 } from 'node:zlib';

const u16 = (n) => Buffer.from([n & 255, (n >> 8) & 255]);
const u32 = (n) => Buffer.from([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);

function dosDateTime(d) {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const MARK32 = 0xffffffff; // in a classic field: "the real number is in the zip64 field"
const MARK16 = 0xffff;
/** From these numbers on zip64 is needed; a parameter only so that a test can use small ones. */
const ZIP64_AT = { bytes: MARK32, files: MARK16 };

const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};

/**
 * Where every part of the zip sits. A file is: local header (30 bytes + name), the data, a data descriptor (16 bytes); after all
 * files come the central directory (46 bytes + name for each) and the end record (22 bytes).
 * Zip64 where needed: a file of 4 GiB or more has 20 more bytes in its local header (the zip64 field, which tells a reader that its
 * descriptor has 64-bit sizes: 24 bytes); a central entry whose size or offset passes 4 GiB has the zip64 field with the real numbers;
 * and when the central directory ends past 4 GiB, or there are 65535 files or more, a zip64 end record (56) and its locator (20)
 * stand in front of the end record.
 * @param {{ name: string, size: number }[]} entries the file name inside the zip and the size of the file on disk
 */
export function zipLayout(entries, zip64At = ZIP64_AT) {
  let position = 0;
  const items = entries.map((entry) => {
    const name = Buffer.from(entry.name, 'utf8');
    const big = entry.size >= zip64At.bytes;
    const localStart = position;
    const dataStart = localStart + 30 + name.length + (big ? 20 : 0);
    const dataEnd = dataStart + entry.size;
    position = dataEnd + (big ? 24 : 16);
    return { ...entry, nameBytes: name, big, localStart, dataStart, dataEnd, descriptorEnd: position };
  });
  const centralStart = position;
  for (const item of items) {
    item.far = item.localStart >= zip64At.bytes;
    item.zip64Bytes = (item.big ? 16 : 0) + (item.far ? 8 : 0); // the numbers that did not fit the classic fields
    item.centralStart = position;
    position += 46 + item.nameBytes.length + (item.zip64Bytes ? 4 + item.zip64Bytes : 0);
    item.centralEnd = position;
  }
  const centralSize = position - centralStart;
  const zip64End = items.length >= zip64At.files || centralStart >= zip64At.bytes || centralSize >= zip64At.bytes;
  const zip64Start = position;
  return { items, centralStart, centralSize, zip64End, zip64Start, total: position + (zip64End ? 56 + 20 : 0) + 22 };
}

/** The exact size of the zip streamZip makes, so a browser can show "1.2 GB of 4 GB" (Content-Length) before the first byte. */
export const zipLength = (entries, zip64At) => zipLayout(entries, zip64At).total;

/**
 * Keeps a stream at or under `bytesPerSecond`: call `await pace(bytes)` after sending that many. It never saves up more than a
 * quarter of a second of credit, so a client that was slow for a while does not get a burst at full speed afterwards.
 * @param {number} bytesPerSecond 0 = no limit
 */
export function makePacer(bytesPerSecond, now = () => performance.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  if (!(bytesPerSecond > 0)) return async () => {};
  let free = now(); // the moment the link is free again
  return async (bytes) => {
    free = Math.max(free, now() - 250) + (bytes / bytesPerSecond) * 1000;
    const wait = free - now();
    if (wait > 0) await sleep(wait);
  };
}

/** Write a chunk. A client that takes nothing for `idleMs` (0 = wait for ever) has stopped reading: the connection is dropped. */
const write = (out, chunk, idleMs = 0) =>
  new Promise((resolve, reject) => {
    if (out.destroyed) return reject(new Error('client went away'));
    const timer =
      idleMs > 0
        ? setTimeout(() => {
            out.destroy();
            reject(new Error('client stopped reading'));
          }, idleMs)
        : undefined;
    out.write(chunk, (err) => {
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    });
  });

/** The local header of a file: its sizes and CRC come after the data (the descriptor), so they are 0 here; a zip64 file says so in a field. */
function localHeader(item) {
  const { time, date } = dosDateTime(item.date);
  const zip64 = item.big ? Buffer.concat([u16(1), u16(16), u64(0), u64(0)]) : Buffer.alloc(0);
  const size = u32(item.big ? MARK32 : 0);
  return Buffer.concat([u32(0x04034b50), u16(item.big ? 45 : 20), u16(0x0808), u16(0), u16(time), u16(date), u32(0), size, size, u16(item.nameBytes.length), u16(zip64.length), item.nameBytes, zip64]);
}

/** What follows the data of a file: its CRC and its size (twice), 32 bit, or 64 bit for a zip64 file. */
const descriptor = (item, crc) =>
  item.big
    ? Buffer.concat([u32(0x08074b50), u32(crc), u64(item.size), u64(item.size)])
    : Buffer.concat([u32(0x08074b50), u32(crc), u32(item.size), u32(item.size)]);

/** The entry of a file in the central directory (what a reader that opens the zip at its end uses to list and find the files). */
function centralEntry(item, crc) {
  const { time, date } = dosDateTime(item.date);
  const zip64 = item.zip64Bytes
    ? Buffer.concat([u16(1), u16(item.zip64Bytes), ...(item.big ? [u64(item.size), u64(item.size)] : []), ...(item.far ? [u64(item.localStart)] : [])])
    : Buffer.alloc(0);
  const version = item.zip64Bytes ? 45 : 20;
  const size = u32(item.big ? MARK32 : item.size);
  return Buffer.concat([
    u32(0x02014b50), u16(version), u16(version), u16(0x0808), u16(0), u16(time), u16(date), u32(crc), size, size,
    u16(item.nameBytes.length), u16(zip64.length), u16(0), u16(0), u16(0), u32(0), u32(item.far ? MARK32 : item.localStart), item.nameBytes, zip64,
  ]);
}

/**
 * Send bytes `start` to `end` (both included; the whole zip when left out) of the zip of these files.
 * @param {{ key: string, name: string, file: string, size: number, date: Date }[]} entries `key` names the file in `crcs`, `size` is its size on disk now
 * @param {import('node:stream').Writable} out
 * @param {object} [options]
 * @param {Map<string, [number, number]>} [options.crcs] key -> [size, CRC-32] learned by an earlier pass; used when the size still matches. It is READ whenever a
 *   CRC is needed, so a caller that adds to it from `onCrc` (other passes of the same zip running at the same time) shares what they learn
 * @param {(key: string, size: number, crc: number) => void} [options.onCrc] told each CRC this pass had to work out
 * @param {number} [options.maxBytesPerSecond] the file data is sent no faster than this (0 or missing = as fast as the client takes it)
 * @param {(bytes: number) => void} [options.onSent] told how many bytes went out, after each write; the bytes sent are always the ones from `start` on
 * @param {(bytes: number) => Promise<void>} [options.pace] a pacer from makePacer, shared with the other zips being sent at the same time, so together they
 *   keep to ONE limit; without it this zip has a pacer of its own (maxBytesPerSecond)
 * @param {number} [options.idleMs] a client that takes no data for this long is dropped (the stream ends with an error); 0 = wait for ever
 * @param {{ bytes: number, files: number }} [options.zip64At] only for tests: where zip64 begins (it must be the same as given to zipLayout)
 */
export async function streamZip(entries, out, { start = 0, end, crcs = new Map(), onCrc, onSent, pace, idleMs = 0, maxBytesPerSecond = 0, zip64At } = {}) {
  const { items, centralStart, centralSize, zip64End, zip64Start, total } = zipLayout(entries, zip64At);
  const last = Math.min(end ?? total - 1, total - 1);
  const sendPace = pace ?? makePacer(maxBytesPerSecond);

  /** Send the part of `buf` (which sits at `at` in the zip) that is inside the asked range; returns how many bytes that was. */
  const emit = async (buf, at) => {
    const from = Math.max(start, at);
    const to = Math.min(last, at + buf.length - 1);
    if (from > to) return 0;
    await write(out, from === at && to === at + buf.length - 1 ? buf : buf.subarray(from - at, to - at + 1), idleMs);
    onSent?.(to - from + 1);
    return to - from + 1;
  };

  const own = new Map(); // key -> CRC, worked out by this pass
  const knownCrc = (item) => {
    const known = own.get(item.key) ?? crcs.get(item.key);
    return known && known[0] === item.size ? known[1] : undefined;
  };
  const learn = (item, crc) => {
    own.set(item.key, [item.size, crc]);
    onCrc?.(item.key, item.size, crc);
  };

  for (const item of items) {
    if (item.localStart > last) break; // nothing of this file or the ones after it is asked for
    await emit(localHeader(item), item.localStart);

    // The CRC is needed now only when the descriptor behind the data is inside the range. The one in the central directory is looked
    // up when the directory is reached: a section of a download manager that starts late sends its own data at once.
    const descriptorAsked = item.dataEnd <= last && item.descriptorEnd > start;
    const dataAsked = item.size > 0 && item.dataEnd > start && item.dataStart <= last;
    let crc = knownCrc(item);
    if (crc === undefined && item.size === 0) crc = 0;

    if (dataAsked || (descriptorAsked && crc === undefined)) {
      // An unknown CRC that is needed now needs the whole file (the range may start later or end earlier: the rest is read but not sent).
      // Otherwise the read starts where the range does, and ends where it ends: that CRC is then not learned.
      const wholeFile = crc === undefined && descriptorAsked;
      const from = wholeFile ? 0 : Math.max(0, start - item.dataStart);
      const to = wholeFile ? item.size - 1 : Math.min(item.size - 1, last - item.dataStart);
      const track = crc === undefined && from === 0 && to === item.size - 1;
      let running = 0;
      let at = from;
      for await (const chunk of fs.createReadStream(item.file, { start: from, end: to, highWaterMark: 64 * 1024 })) {
        if (track) running = crc32(chunk, running);
        const sent = await emit(chunk, item.dataStart + at);
        at += chunk.length;
        if (sent) await sendPace(sent);
      }
      if (at !== to + 1) throw new Error(`${item.name} changed while it was being sent`);
      if (track) {
        crc = running >>> 0;
        learn(item, crc);
      }
    }
    if (descriptorAsked) {
      if (crc === undefined) throw new Error(`the CRC of ${item.name} is not known`);
      await emit(descriptor(item, crc), item.dataEnd);
    }
  }

  /** The CRC of a file nobody has worked out yet: read it whole (the central directory needs it). Not sent, so not paced. */
  const readCrc = async (item) => {
    let running = 0;
    let at = 0;
    for await (const chunk of fs.createReadStream(item.file, { highWaterMark: 64 * 1024 })) {
      if (out.destroyed) throw new Error('client went away');
      running = crc32(chunk, running);
      at += chunk.length;
    }
    if (at !== item.size) throw new Error(`${item.name} changed while it was being sent`);
    const crc = running >>> 0;
    learn(item, crc);
    return crc;
  };

  if (last >= centralStart) {
    for (const item of items) {
      if (item.centralEnd <= start || item.centralStart > last) continue; // only the entries inside the range
      const crc = item.size === 0 ? 0 : (knownCrc(item) ?? (await readCrc(item)));
      await emit(centralEntry(item, crc), item.centralStart);
    }
    if (zip64End) {
      const count = items.length;
      await emit(Buffer.concat([u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(count), u64(count), u64(centralSize), u64(centralStart)]), zip64Start);
      await emit(Buffer.concat([u32(0x07064b50), u32(0), u64(zip64Start), u32(1)]), zip64Start + 56);
    }
    const count = Math.min(items.length, MARK16);
    await emit(Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(count), u16(count), u32(Math.min(centralSize, MARK32)), u32(Math.min(centralStart, MARK32)), u16(0)]), total - 22);
  }
  out.end();
}
