import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PREVIEW_FORMATS, THUMB_SIZES, TMP_DIR, thumbFile } from '../core/paths.js';
import { readShadow, removeShadow } from './shadow.js';
import { shortenThumbhash } from './thumbhash-short.js';
// system-config.js opens the database, so it is imported only when a caller did not pass `previewFormat` in the job
// (an upload worker never reads the database; the server passes the format along).

// Re-exported so existing imports keep working.
export { LIBRARY_DIR, THUMB_DIR, TMP_DIR, THUMB_SIZES, thumbFile } from '../core/paths.js';

// --- lazy heavy libraries ----------------------------------------------------
// sharp (libvips), exifr and thumbhash cost tens of MB. A server that only serves files never loads them;
// the first call that really needs one pays the import.
let sharpPromise;
export const getSharp = () =>
  (sharpPromise ??= import('sharp').then(({ default: sharp }) => {
    // Keep memory low: no cache of decoded images, and one libvips thread per image.
    sharp.cache(false);
    sharp.concurrency(Number(process.env.SHARP_THREADS) || 1);
    return sharp;
  }));
let exifrPromise;
const getExifr = () => (exifrPromise ??= import('exifr').then((m) => m.default));
let thumbhashPromise;
const getThumbhash = () => (thumbhashPromise ??= import('thumbhash'));

// --- concurrency gate ---------------------------------------------------------
// Decoding images / running ffmpeg is where RAM spikes. Only MEDIA_JOBS run at once per process; the rest wait.
const MAX_JOBS = Math.max(1, Number(process.env.MEDIA_JOBS) || 1);

/** A gate: of the calls made through the returned function, only `max` run at once; the rest wait their turn. */
export function createGate(max) {
  let running = 0;
  const waiting = [];
  return async function gate(fn) {
    if (running >= max) await new Promise((resolve) => waiting.push(resolve));
    running++;
    try {
      return await fn();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
}
const gated = createGate(MAX_JOBS);

const IMAGE_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
};
const VIDEO_TYPES = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.3gp': 'video/3gpp',
};

/** Extensions (with the leading dot) the web app is allowed to upload. */
export const MEDIA_EXTENSIONS = { image: Object.keys(IMAGE_TYPES), video: Object.keys(VIDEO_TYPES) };

/** @returns {{ type: 'IMAGE' | 'VIDEO', mime: string } | null} */
export function mediaInfoFor(fileName) {
  const ext = path.extname(fileName).toLowerCase();
  if (IMAGE_TYPES[ext]) return { type: 'IMAGE', mime: IMAGE_TYPES[ext] };
  if (VIDEO_TYPES[ext]) return { type: 'VIDEO', mime: VIDEO_TYPES[ext] };
  return null;
}

export function sha1File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha1');
    fs.createReadStream(filePath)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    const out = [];
    let err = '';
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0
        ? resolve(Buffer.concat(out))
        : reject(new Error(`${cmd} exited with ${code}: ${err.trim().split('\n').pop()}`)),
    );
  });
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const MIN_YEAR = 1990;
const plausible = (year) => year >= MIN_YEAR && year <= new Date().getUTCFullYear() + 1;
const pad = (n) => String(n).padStart(2, '0');

/** "2018:10:17 11:26:33" -> "2018-10-17T11:26:33", or null when missing or implausible. */
function wallClockFromExif(value) {
  const m = typeof value === 'string' && value.match(/^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  return m && plausible(+m[1]) && +m[2] >= 1 && +m[2] <= 12 ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : null;
}

/** Camera file names carry the local time: IMG_20181017_112633.jpg, VID_20231002_201520919.mp4 */
function wallClockFromName(name) {
  const m = name.match(/(?:^|\D)(\d{4})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/);
  if (m && plausible(+m[1]) && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31 && +m[4] < 24) {
    return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  }
  // WhatsApp/Facebook style: a millisecond epoch, e.g. FB_IMG_1550944211822.jpg
  const epoch = name.match(/(?:^|\D)(1\d{12})(?:\D|$)/)?.[1];
  if (epoch) {
    const d = new Date(Number(epoch));
    if (plausible(d.getUTCFullYear())) return d.toISOString().slice(0, 19);
  }
  return null;
}

function offsetMinutes(value) {
  const m = typeof value === 'string' && value.match(/^([+-])(\d{2}):?(\d{2})$/);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

/** Build the three date fields stored for an asset from a local wall-clock time and its UTC offset. */
function datesFrom(wallClock, offsetMin) {
  return {
    localDateTime: `${wallClock}.000Z`,
    fileCreatedAt: new Date(Date.parse(`${wallClock}Z`) - offsetMin * 60_000).toISOString(),
    localOffsetHours: offsetMin / 60,
  };
}

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

const formatExposure = (t) => (typeof t !== 'number' ? null : t >= 1 ? String(t) : `1/${Math.round(1 / t)}`);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

async function readImage(filePath) {
  const [sharp, exifr] = await Promise.all([getSharp(), getExifr()]);
  const meta = await sharp(filePath, { failOn: 'none' }).metadata();
  const swap = (meta.orientation ?? 1) >= 5;
  const out = { width: (swap ? meta.height : meta.width) ?? null, height: (swap ? meta.width : meta.height) ?? null };

  let raw = {};
  try {
    raw = (await exifr.parse(filePath, { reviveValues: false, translateValues: false, gps: true })) ?? {};
  } catch {
    // no readable EXIF block; the file name and file times still give a date
  }

  const wall = wallClockFromExif(raw.DateTimeOriginal ?? raw.CreateDate);
  return {
    ...out,
    wallClock: wall,
    offsetMin: wall ? offsetMinutes(raw.OffsetTimeOriginal ?? raw.OffsetTime) : 0,
    exif: {
      make: raw.Make ?? null,
      model: raw.Model ?? null,
      lensModel: raw.LensModel ?? null,
      exposureTime: formatExposure(raw.ExposureTime),
      fNumber: num(raw.FNumber),
      iso: num(raw.ISO),
      focalLength: num(raw.FocalLength),
      orientation: raw.Orientation != null ? String(raw.Orientation) : null,
      latitude: num(raw.latitude),
      longitude: num(raw.longitude),
      description: typeof raw.ImageDescription === 'string' ? raw.ImageDescription.trim() || null : null,
      exifImageWidth: num(raw.ExifImageWidth) ?? out.width,
      exifImageHeight: num(raw.ExifImageHeight) ?? out.height,
    },
  };
}

/**
 * A GPS position written the way phones store it in a video: ISO 6709, "+31.0871+077.1406/" (an altitude may follow).
 * @returns {{ latitude: number, longitude: number } | null}
 */
export function parseIso6709(value) {
  const m = /^\s*([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)/.exec(String(value ?? ''));
  if (!m) return null;
  const latitude = Number(m[1]);
  const longitude = Number(m[2]);
  if (!(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180)) return null;
  if (latitude === 0 && longitude === 0) return null; // what a camera writes when it had no GPS fix
  return { latitude, longitude };
}

const positionIn = (tags) => parseIso6709(tags?.location ?? tags?.['location-eng'] ?? tags?.['com.apple.quicktime.location.ISO6709']);

/** The GPS position stored in a video file, or null (used to name the places of videos stored before this was read). */
export async function readVideoPosition(filePath) {
  const info = JSON.parse((await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', filePath])).toString());
  return positionIn(info.format?.tags);
}

async function readVideo(filePath) {
  const info = JSON.parse(
    (await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath])).toString(),
  );
  const stream = info.streams?.find((s) => s.codec_type === 'video');
  let width = stream?.width ?? null;
  let height = stream?.height ?? null;
  const rotation = Math.abs(Number(stream?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? stream?.tags?.rotate ?? 0));
  if (rotation % 180 === 90) [width, height] = [height, width];

  const seconds = Number(info.format?.duration ?? stream?.duration);
  const created = info.format?.tags?.creation_time;
  return {
    width,
    height,
    durationMs: Number.isFinite(seconds) ? Math.round(seconds * 1000) : null,
    // the container stores UTC; only used when the file name has no local time
    wallClock: wallClockFromExif(typeof created === 'string' ? created.replace(/\.\d+Z?$/, '').replace('Z', '') : null),
    offsetMin: 0,
    exif: { exifImageWidth: width, exifImageHeight: height, ...(positionIn(info.format?.tags) ?? { latitude: null, longitude: null }) },
  };
}

/**
 * Read dimensions, duration, EXIF and the date taken.
 * Date priority: EXIF (photos) / file name (videos) / container time / the time the client reported.
 */
export async function readMetadata(filePath, { type, name, clientCreatedAt }) {
  const meta = await gated(() => (type === 'VIDEO' ? readVideo(filePath) : readImage(filePath)));
  const fromName = wallClockFromName(name);
  const wall = type === 'VIDEO' ? (fromName ?? meta.wallClock) : (meta.wallClock ?? fromName);
  const dates = wall
    ? datesFrom(wall, wall === meta.wallClock ? meta.offsetMin : 0)
    : datesFrom(clientCreatedAt.slice(0, 19), 0);
  return { ...meta, ...dates };
}

// ---------------------------------------------------------------------------
// Thumbnails
// ---------------------------------------------------------------------------

async function render(source, out, size, format) {
  const sharp = await getSharp();
  const { px } = THUMB_SIZES[size];
  await fsp.mkdir(path.dirname(out), { recursive: true });
  const img = sharp(source, { failOn: 'none', sequentialRead: true })
    .rotate()
    .resize({ width: px, height: px, fit: 'outside', withoutEnlargement: true });
  await (size === 'preview' && format === 'jpeg' ? img.jpeg({ quality: 80 }) : img.webp({ quality: 80 })).toFile(out);
}

async function thumbhashOf(source) {
  const [sharp, { rgbaToThumbHash }] = await Promise.all([getSharp(), getThumbhash()]);
  const { data, info } = await sharp(source, { failOn: 'none' })
    .rotate()
    .resize(100, 100, { fit: 'inside' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  // stored without the colour detail and without the "=" padding (see thumbhash-short.js); decoders put the detail back
  return Buffer.from(shortenThumbhash(rgbaToThumbHash(info.width, info.height, data))).toString('base64').replace(/=+$/, '');
}

async function extractFrame(videoPath, id, durationMs) {
  const frame = path.join(TMP_DIR, `${id}-frame.jpg`);
  for (const at of durationMs > 2000 ? ['1', '0'] : ['0']) {
    try {
      await run('ffmpeg', ['-y', '-v', 'error', '-ss', at, '-i', videoPath, '-frames:v', '1', '-vf', "scale='min(1920,iw)':-2", '-q:v', '3', frame]);
      if (fs.existsSync(frame)) return frame;
    } catch (error) {
      if (at === '0') throw error;
    }
  }
  throw new Error('no video frame could be extracted');
}

/**
 * Render the requested thumbnail sizes into the thumbs directory.
 * @returns {Promise<string | null>} the thumbhash, or null when it was not requested
 */
export const generateThumbnails = (job, sizes, withThumbhash) => gated(() => generate(job, sizes, withThumbhash));

// The edits ({ action, parameters }): 'crop', 'rotate' and 'mirror' move or cut pixels and are applied in the order given.
// 'shadow' (the painted area and a strength, see shadow.js) lifts a shadow in the whole picture, before anything is cut or turned (its
// points are on the whole picture), and 'enhance' ({ strength: 0..1 }, see enhance.js) changes colours only and is applied last.
// Both ignore their place in the list.
const geometryOf = (edits) => edits.filter((edit) => edit.action !== 'enhance' && edit.action !== 'shadow');
const enhanceOf = (edits) => edits.find((edit) => edit.action === 'enhance');
const shadowOf = (edits) => {
  const edit = edits.find((e) => e.action === 'shadow');
  return edit ? readShadow(edit.parameters) : null;
};
const strengthOf = (edit) => (Number.isFinite(edit.parameters?.strength) ? edit.parameters.strength : 1);

/**
 * Applies crop / rotate / mirror edits to a picture held in memory. Every step goes through a buffer, because sharp would
 * otherwise reorder crop and rotate. Crops are in pixels of the whole picture: `scale` says how much smaller this copy is.
 */
async function applyGeometry(sharp, buffer, edits, scale = 1) {
  for (const edit of edits) {
    const p = edit.parameters ?? {};
    let img = sharp(buffer, { failOn: 'none' });
    if (edit.action === 'crop') {
      const meta = await img.metadata();
      const of = (value, whole) => (value == null ? whole : Math.round(value * scale));
      const left = Math.max(0, Math.min(of(p.x, 0), (meta.width ?? 1) - 1));
      const top = Math.max(0, Math.min(of(p.y, 0), (meta.height ?? 1) - 1));
      const width = Math.max(1, Math.min(of(p.width, meta.width), (meta.width ?? 1) - left));
      const height = Math.max(1, Math.min(of(p.height, meta.height), (meta.height ?? 1) - top));
      img = img.extract({ left, top, width, height });
    } else if (edit.action === 'rotate') {
      img = img.rotate(Number(p.angle) || 0);
    } else if (edit.action === 'mirror') {
      img = p.axis === 'vertical' ? img.flip() : img.flop();
    }
    buffer = await img.toBuffer();
  }
  return buffer;
}

/**
 * Apply a list of edits in order and write the result to a temp file.
 * With an enhance edit and `shortSide`, the result is first shrunk until its shorter side is that many pixels (never enlarged),
 * which is all a thumbnail or preview of it needs, and keeps the colour work small on a small computer. Its size is then not the
 * size of the edited picture (see [editedSize]).
 * @returns {Promise<{ file: string, width: number, height: number }>}
 */
export async function renderEdited(source, edits, id, { shortSide } = {}) {
  const sharp = await getSharp();
  const geometry = geometryOf(edits);
  const enhance = enhanceOf(edits);
  const shadow = shadowOf(edits);
  const file = path.join(TMP_DIR, `${id}-edited.png`);
  await fsp.mkdir(TMP_DIR, { recursive: true });
  // an enhance on its own reads the file itself: there is nothing to cut, so no reason to re-encode the whole picture first
  let input = geometry.length || shadow || !enhance ? await sharp(source, { failOn: 'none' }).rotate().toBuffer() : source;
  if (shadow) input = await removeShadow(sharp, input, shadow); // on the whole picture: its points are fractions of it
  if (geometry.length) input = await applyGeometry(sharp, input, geometry);
  if (enhance) {
    const { enhanceRaw } = await import('./enhance.js');
    const out = await enhanceRaw(sharp, input, strengthOf(enhance), { shortSide });
    const info = await sharp(out.data, { raw: { width: out.width, height: out.height, channels: out.channels } }).png({ compressionLevel: 1 }).toFile(file);
    return { file, width: info.width, height: info.height };
  }
  const info = await sharp(input, { failOn: 'none' }).png({ compressionLevel: 1 }).toFile(file);
  return { file, width: info.width, height: info.height };
}

/**
 * The picture with the edits applied, small, as a JPEG: what the editor on a phone shows while the user is still choosing.
 * Nothing is stored.
 * @param {{ maxSide?: number, quality?: number, cancelled?: () => boolean }} [options] cancelled: asked when the turn comes,
 *   so work for a request that was dropped meanwhile (the slider moved on) is not done
 * @returns {Promise<Buffer>}
 */
export const renderPreview = (source, edits, { maxSide = 1080, quality = 82, cancelled } = {}) =>
  gated(async () => {
    if (cancelled?.()) throw new Error('cancelled');
    const sharp = await getSharp();
    const meta = await sharp(source, { failOn: 'none' }).metadata();
    const wholeWidth = (meta.orientation ?? 1) >= 5 ? meta.height : meta.width;
    // lossless between the steps: a lossy copy of a lossy copy would show
    const small = await sharp(source, { failOn: 'none', sequentialRead: true })
      .rotate()
      .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 0 })
      .toBuffer({ resolveWithObject: true });
    const shadow = shadowOf(edits);
    const upright = shadow ? await removeShadow(sharp, small.data, shadow) : small.data;
    const buffer = await applyGeometry(sharp, upright, geometryOf(edits), small.info.width / (wholeWidth || small.info.width));
    const enhance = enhanceOf(edits);
    if (!enhance) return sharp(buffer, { failOn: 'none' }).flatten({ background: '#ffffff' }).jpeg({ quality }).toBuffer();
    const { enhanceRaw } = await import('./enhance.js');
    const out = await enhanceRaw(sharp, buffer, strengthOf(enhance));
    return sharp(out.data, { raw: { width: out.width, height: out.height, channels: out.channels } }).jpeg({ quality }).toBuffer();
  });

async function generate({ id, ownerId, originalPath, type, filePath, durationMs, edits, previewFormat }, sizes = ['thumbnail', 'preview'], withThumbhash = true) {
  let source = type === 'VIDEO' ? await extractFrame(filePath, id, durationMs) : filePath;
  let edited = null;
  try {
    if (type === 'IMAGE' && edits?.length) {
      edited = await renderEdited(source, edits, id, { shortSide: THUMB_SIZES.preview.px });
      source = edited.file;
    }
    const asset = { id, owner_id: ownerId, original_path: originalPath };
    const format = previewFormat ?? (await import('../core/system-config.js')).previewFormat();
    for (const size of sizes) await render(source, thumbFile(asset, size, format), size, format);
    // a preview kept in another format (made before the setting changed, or before webp became the default) is now stale
    if (sizes.includes('preview')) for (const other of Object.keys(PREVIEW_FORMATS)) if (other !== format) await fsp.rm(thumbFile(asset, 'preview', other), { force: true });
    const hash = withThumbhash ? await thumbhashOf(source) : null;
    return hash;
  } finally {
    if (type === 'VIDEO') await fsp.rm(source, { force: true });
    if (edited) await fsp.rm(edited.file, { force: true });
  }
}

/** Size of an image after the edits (used for the grid aspect ratio). */
export async function editedSize(filePath, edits, id) {
  // an enhancement changes colours, not the size: with nothing else in the list the size is that of the picture as it stands
  if (!geometryOf(edits).length) {
    const meta = await (await getSharp())(filePath, { failOn: 'none' }).metadata();
    const swap = (meta.orientation ?? 1) >= 5;
    return { width: (swap ? meta.height : meta.width) ?? null, height: (swap ? meta.width : meta.height) ?? null };
  }
  const { file, width, height } = await renderEdited(filePath, geometryOf(edits), id);
  await fsp.rm(file, { force: true });
  return { width, height };
}
