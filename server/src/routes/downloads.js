import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { Router } from 'express';
import { HttpError, requireAuth } from '../auth/auth.js';
import { db } from '../core/db.js';
import { albumFor, viewableAssets } from '../auth/access.js';
import { absolutePath } from '../assets/assets.js';
import { appSettings } from '../core/app-settings.js';
import { joinFileName, nowSec, stringList } from '../core/util.js';
import { makePacer, streamZip, zipLength } from '../media/zip.js';
import { zipBaseName, zipContentDisposition } from '../media/zip-name.js';

// Downloading several photos as one zip (the paths of the official Immich API: POST /download/info, and a link for the zip).
// Files are streamed 64 KB at a time, so the size of the download does not matter to the server's memory, and the zip is zip64
// where it has to be (src/media/zip.js), so ONE zip and one link hold any selection, however big. The zip is made while it is sent and
// is never stored: there is nothing on the server to clean up afterwards.
//
// The zip is fetched through a LINK (POST /download/link makes it, GET /download/zip/:token is the zip). The token in the link is the
// key, like the key of a shared link: it needs no login, so the browser can hand it to a download manager, and the download goes on
// when the browser is closed. The zip supports HEAD and Range (with ETag / If-Range), so a download that was cut off, by the
// network or by closing the browser, continues where it stopped instead of starting again.
// A link ends when its time is up (appsettings.json download.linkValidHours) or as soon as every byte of the zip has been sent once,
// whether in one go, in a resumed download or in the pieces of a download manager: the bytes sent are kept as ranges (delivered).
// A request for a range (what a download manager and a resumed download send) is answered with at most download.chunkMiB of it: the
// client comes back for the next chunk, and the download manager joins the chunks into the one file.
export const router = Router();

const MAX_BYTES_PER_SECOND = appSettings.download.maxMiBPerSecond * 1024 ** 2; // appsettings.json download.maxMiBPerSecond, 0 = no limit
// ONE pacer for every zip being sent: however many streams run, together they never pass the limit (the Pi's Wi-Fi is the bottleneck)
const SHARED_PACE = makePacer(MAX_BYTES_PER_SECOND);
const MAX_STREAMS = appSettings.download.maxStreams; // appsettings.json download.maxStreams
export const chunk = { bytes: appSettings.download.chunkMiB * 1024 ** 2 }; // appsettings.json download.chunkMiB (an object, so that a test can make the chunks small)
const IDLE_MS = 60_000; // a client that takes no data for this long has stopped reading (a paused download manager, a sleeping laptop): dropped
const LINK_SECONDS = appSettings.download.linkValidHours * 3600; // appsettings.json download.linkValidHours
// A connection that broke may have had its last bytes still in the network buffers: that much of what it sent is not counted as delivered.
const UNSURE_BYTES = 1024 ** 2;

// only the columns a download needs: a big selection must not hold every photo's metadata in memory
const DOWNLOAD_COLUMNS = 'a.id, a.owner_id, a.original_file_name, a.extension, a.original_path, a.file_size, a.file_created_at, a.local_date_time, a.visibility';

// At most MAX_STREAMS zip streams are sent at a time, and they share one speed limit (SHARED_PACE). A download manager asks for the
// pieces of one zip in many connections: all of them get a steady share instead of one getting everything and the rest waiting until
// their connections time out. More than MAX_STREAMS wait, in the order they came.
/**
 * A gate that lets `limit` jobs run at a time. `gate(res, run)` runs `run` when there is room and answers what it answers; a client that left
 * (`res.destroyed`) while it waited is skipped, and a job that fails does not hold up the ones behind it.
 */
export function createGate(limit) {
  let active = 0;
  const waiting = [];
  const next = () => {
    while (active < limit && waiting.length) {
      const { res, run, resolve, reject } = waiting.shift();
      if (res.destroyed) {
        resolve();
        continue;
      }
      active++;
      Promise.resolve()
        .then(run)
        .then(resolve, reject)
        .finally(() => {
          active--;
          next();
        });
    }
  };
  return (res, run) =>
    new Promise((resolve, reject) => {
      waiting.push({ res, run, resolve, reject });
      next();
    });
}
const takeSlot = createGate(MAX_STREAMS);

// The CRCs worked out by the streams of one link that are running now, shared between them: a section of a download manager that
// reaches the end of the zip needs the CRC of every file, and the other sections have just read most of them. (token -> { crcs, streams })
const liveCrcs = new Map();

/** The size of each file as it is on disk, a few at a time (a thousand files on a slow drive). */
async function withSizes(entries) {
  const sized = [];
  for (let i = 0; i < entries.length; i += 32) {
    sized.push(...(await Promise.all(entries.slice(i, i + 32).map(async (e) => ({ ...e, size: (await fs.stat(e.file)).size })))));
  }
  return sized;
}

/** The photos a request names (a list of ids, or an album), as the caller may see them; locked ones are never zipped. `album` is the album when it is one. */
function downloadRequest(req) {
  let ids = stringList(req.body?.assetIds);
  let album = null;
  if (req.body?.albumId) {
    album = albumFor(String(req.body.albumId), req.user.id).album;
    ids = db.prepare('SELECT asset_id FROM album_assets WHERE album_id = ?').all(album.id).map((r) => r.asset_id);
  }
  return { rows: visibleRows(ids, req.user.id), album };
}
const downloadRows = (req) => downloadRequest(req).rows;

function visibleRows(ids, userId) {
  const rows = viewableAssets(ids, userId, DOWNLOAD_COLUMNS);
  return ids.map((id) => rows.get(id)).filter((r) => r && r.visibility !== 'locked');
}

/** The files of a zip: a name inside the zip for each (two photos with one name get _1, _2...). */
function zipEntries(rows) {
  const used = new Set();
  return rows.map((row) => {
    let name = joinFileName(row.original_file_name, row.extension);
    for (let i = 1; used.has(name.toLowerCase()); i++) name = joinFileName(`${row.original_file_name}_${i}`, row.extension);
    used.add(name.toLowerCase());
    return { key: row.id, name, file: absolutePath(row), date: new Date(row.file_created_at * 1000) };
  });
}

/**
 * Whether this error only means the other end is gone: the browser was cancelled or closed, the connection dropped. That is not a failure
 * of the server and stays out of the error log. (The socket can report the error a moment before the response knows it is destroyed.)
 */
export function clientWentAway(error, res) {
  const gone = ['ECANCELED', 'ECONNRESET', 'EPIPE', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_PREMATURE_CLOSE'];
  return !!res.destroyed || !!res.socket?.destroyed || gone.includes(error?.code) || ['client went away', 'client stopped reading'].includes(error?.message);
}

/** Add the bytes from..to to a sorted list of [from, to] ranges; ranges that overlap or touch become one. */
export function addRange(ranges, from, to) {
  let a = from;
  let b = to;
  const kept = [];
  for (const [x, y] of ranges) {
    if (y + 1 < a || x > b + 1) kept.push([x, y]);
    else (a = Math.min(a, x)), (b = Math.max(b, y));
  }
  kept.push([a, b]);
  return kept.sort((p, q) => p[0] - q[0]);
}

/**
 * What a link knows about the bytes sent, after one more request: { total, ranges, unsure, starts }.
 * `ranges` are bytes that have been delivered. A request that broke ("finished" false) may have had its last bytes still in the network
 * buffers, so those (UNSURE_BYTES) wait in `unsure`. A client that asks from byte N says it holds every byte before N, so once ANY request has
 * started after an unsure tail, what was sent up to there is delivered. This is every normal resume, and also the sections of a download manager
 * (each one runs to where the next begins); `starts` remembers where requests began, so it does not matter which of two connections is written
 * down first.
 * @param {{ total?: number, ranges?: number[][], unsure?: number[][], starts?: number[] }} progress what was stored (another `total` = another zip: start over)
 * @param {{ start: number, sent: number, finished: boolean }} request the first byte this request was asked for, how many it sent, whether it ran to its end
 */
export function noteDelivery(progress, total, { start, sent, finished }) {
  const same = progress.total === total;
  let ranges = same ? (progress.ranges ?? []) : [];
  let pending = same ? (progress.unsure ?? []) : [];
  const starts = same ? [...(progress.starts ?? [])] : [];
  if (start > 0 && !starts.includes(start)) starts.push(start);
  starts.sort((p, q) => p - q);
  if (starts.length > 512) starts.splice(0, starts.length - 512);
  const sure = finished ? sent : Math.max(0, sent - UNSURE_BYTES);
  if (sure > 0) ranges = addRange(ranges, start, start + sure - 1);
  if (sent > sure) pending = [...pending, [start + sure, start + sent - 1]];
  const unsure = [];
  for (const [a, b] of pending) {
    const next = starts.find((s) => s > a);
    if (next === undefined) unsure.push([a, b]);
    else ranges = addRange(ranges, a, Math.min(b, next - 1));
  }
  return { total, ranges, unsure, starts };
}

/** Whether the ranges are the whole zip of `total` bytes. */
export const coversAll = (ranges, total) => ranges.length === 1 && ranges[0][0] === 0 && ranges[0][1] >= total - 1;

/** "bytes=0-99", "bytes=500-", "bytes=-200": { start, end } inside the zip, 'unsatisfiable', or null when the header is to be ignored. */
export function parseRange(header, total) {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(String(header ?? '').trim()); // one range only: a list of ranges is answered with the whole zip
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start;
  let end;
  if (m[1] === '') {
    const tail = Number(m[2]); // the last N bytes
    if (tail === 0) return 'unsatisfiable';
    start = Math.max(0, total - tail);
    end = total - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
  }
  if (start >= total) return 'unsatisfiable';
  if (end < start) return null; // "bytes=9-3" is not a range: ignore it, as the standard says
  return { start, end };
}

/**
 * The zip behind a link. No login: the token is the key. HEAD and Range work, so a download manager can ask for the size and for pieces.
 * (Mounted before requireAuth.)
 */
router.get('/zip/:token', async (req, res, next) => {
  try {
    await sendZip(req, res);
  } catch (error) {
    next(error);
  }
});

async function sendZip(req, res) {
  const token = String(req.params.token);
  const link = db.prepare('SELECT * FROM download_links WHERE token = ? AND expires_at > ?').get(token, nowSec());
  if (!link) throw new HttpError(404, 'This download link does not exist, has run out or has already been used. Start the download again.', { log: false });

  const rows = visibleRows(JSON.parse(link.asset_ids), link.user_id);
  if (rows.length === 0) throw new HttpError(404, 'The photos of this download are not there any more', { log: false });
  const sized = await withSizes(zipEntries(rows)); // a missing file is a clean error here, not a zip that breaks half way
  const total = zipLength(sized);
  const etag = `"${link.created_at.toString(36)}-${total.toString(36)}-${sized.length}"`; // a zip with other photos in it has another one

  let range = parseRange(req.headers.range, total);
  const ifRange = req.headers['if-range'];
  if (range && ifRange && ifRange !== etag) range = null; // the zip is not the one the client started: all of it again
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'private, no-store');
  if (range === 'unsatisfiable') {
    res.setHeader('Content-Range', `bytes */${total}`);
    res.status(416).end();
    return;
  }
  const { start, end } = range ? { start: range.start, end: Math.min(range.end, range.start + chunk.bytes - 1) } : { start: 0, end: total - 1 };
  res.status(range ? 206 : 200);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Length', end - start + 1);
  if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
  res.setHeader('Content-Disposition', zipContentDisposition(link.name));
  res.flushHeaders(); // the browser lists the download at once, also when this zip has to wait for a free stream
  if (req.method === 'HEAD') return void res.end();

  try {
    await takeSlot(res, async () => {
      const saved = db.prepare('SELECT crcs FROM download_links WHERE token = ? AND expires_at > ?').get(token, nowSec());
      if (!saved) return void res.destroy(); // the zip was delivered, by other requests, while this one waited for a free stream
      const learned = new Map();
      let live = liveCrcs.get(token);
      if (!live) liveCrcs.set(token, (live = { crcs: new Map(Object.entries(JSON.parse(saved.crcs))), streams: 0 }));
      live.streams++;
      let sent = 0;
      let finished = false;
      try {
        await streamZip(sized, res, {
          start,
          end,
          crcs: live.crcs,
          onCrc: (key, size, crc) => (learned.set(key, [size, crc]), live.crcs.set(key, [size, crc])),
          onSent: (bytes) => (sent += bytes),
          pace: SHARED_PACE,
          idleMs: IDLE_MS,
        });
        finished = true;
      } finally {
        if (--live.streams === 0) liveCrcs.delete(token);
        // What this pass worked out (CRCs) is kept, so a resumed download does not read the files it already sent again; the bytes it
        // sent are kept too, and when together they are the whole zip the link ends. Streams of one link run at the same time, so what
        // is stored is read NOW and written back in the same breath (nothing awaits in between): none loses what another one noted.
        const row = db.prepare('SELECT crcs, delivered, expires_at FROM download_links WHERE token = ?').get(token);
        if (row && (learned.size || sent > 0 || start > 0)) {
          const delivered = noteDelivery(JSON.parse(row.delivered), total, { start, sent, finished }); // another total = another zip (a photo went): start over
          db.prepare('UPDATE download_links SET crcs = ?, delivered = ?, expires_at = ? WHERE token = ?').run(
            JSON.stringify({ ...JSON.parse(row.crcs), ...Object.fromEntries(learned) }),
            JSON.stringify(delivered),
            coversAll(delivered.ranges, total) ? Math.min(row.expires_at, nowSec()) : row.expires_at,
            token,
          );
        }
      }
    });
  } catch (error) {
    if (!clientWentAway(error, res)) throw error; // the browser cancelled or went away: not a failure of the server, nothing for the error log
  }
}

router.use(requireAuth);

/** The photos as one zip: { archives: [{ assetIds, size }], totalSize } (no archives when there is nothing to download). One zip holds any size (zip64). */
router.post('/info', (req, res) => {
  const rows = downloadRows(req);
  const size = rows.reduce((n, r) => n + r.file_size, 0);
  res.json({ archives: rows.length ? [{ assetIds: rows.map((r) => r.id), size }] : [], totalSize: size });
});

/**
 * A link for the zip of these photos: { token, size, name } (`name` is the zip's file name). The body is { assetIds }, or { albumId } for
 * a whole album; `kind: 'all'` says it is "select all" of the main Photos page. The file is named after the album, "all-images", or the
 * dates the photos were taken (media/zip-name.js). The link works for appsettings.json download.linkValidHours, for anyone who has it,
 * and ends as soon as the whole zip has been delivered.
 */
router.post('/link', (req, res) => {
  const { rows, album } = downloadRequest(req);
  if (rows.length === 0) throw new HttpError(400, 'No assets to download');
  const size = rows.reduce((n, r) => n + r.file_size, 0);
  const name = zipBaseName({ albumName: album?.name, kind: req.body?.kind, rows }); // the album's name, "all-images" (select all), or the dates of the photos
  const token = crypto.randomBytes(24).toString('hex'); // letters a-f and digits only: nothing in it can look like something else to the guards or a proxy
  const now = nowSec();
  db.prepare('DELETE FROM download_links WHERE expires_at <= ?').run(now);
  db.prepare('INSERT INTO download_links (token, user_id, asset_ids, name, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)').run(token, req.user.id, JSON.stringify(rows.map((r) => r.id)), name, now, now + LINK_SECONDS);
  res.json({ token, size, name: `${name}.zip` });
});
