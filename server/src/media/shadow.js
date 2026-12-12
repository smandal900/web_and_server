// Lifts a shadow the user has painted over: inside the painted area the picture is made as bright (and as coloured) as the
// lit picture just around it, with a soft edge so no line shows.
//
//   removeShadow()  the picture (any format sharp reads, already the right way up) and the painted area -> a PNG buffer
//   planShadow()    the numbers for it (plain data, no pixels): the area in pixels and the size of the work region
//   gainsFor()      the per-channel gain from what is inside the area and what is around it
//
// The painted area is a list of points on the whole picture (0 to 1000 across and down) and a radius (a fraction of the long
// side), as a brush stroke made of round stamps. Only the part of the picture the brush touches (plus a margin) is decoded and
// written back, so a big photo costs little memory on a small computer.

const MAX_POINTS = 400;
/** Gain limits per channel: a shadow is at most this many times darker than what is around it. */
const GAIN_MIN = 1;
const GAIN_MAX = 3.5;
/** The ring around the area (as a multiple of the brush radius) that tells how bright the lit picture is. */
const RING = 0.9;
/** The soft edge (as a fraction of the brush radius). */
const FEATHER = 0.5;
/** Pixels of the ring that are used: the brighter ones are lit picture, the darker ones may be dark clothes or hair. */
const RING_KEEP = 0.5;
/** How far the colour of a channel may differ from the brightness gain (0.12 = 12 %). */
const COLOUR_LIMIT = 0.12;
/** A gain is applied to what is still dark; very bright pixels are brought up less so they do not clip. */
const SHOULDER = 215;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** `{ points, radius, strength }` from the edit's parameters, cleaned up; null when there is nothing to do. */
export function readShadow(parameters) {
  const points = (Array.isArray(parameters?.points) ? parameters.points : [])
    .filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .slice(0, MAX_POINTS)
    .map(([x, y]) => [clamp(x, 0, 1000) / 1000, clamp(y, 0, 1000) / 1000]);
  const radius = clamp(Number(parameters?.radius) || 0.03, 0.005, 0.25);
  const strength = clamp(Number.isFinite(parameters?.strength) ? parameters.strength : 1, 0, 1);
  return points.length && strength > 0 ? { points, radius, strength } : null;
}

/** The area in pixels of a picture `width` x `height`, and the box of the picture that has to be worked on. */
export function planShadow(shadow, width, height) {
  const side = Math.max(width, height);
  const r = Math.max(2, shadow.radius * side);
  const ring = r * RING;
  const margin = Math.ceil(r + ring + r * FEATHER + 2);
  const points = shadow.points.map(([x, y]) => [x * (width - 1), y * (height - 1)]);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of points) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const left = clamp(Math.floor(x0 - margin), 0, width - 1);
  const top = clamp(Math.floor(y0 - margin), 0, height - 1);
  const right = clamp(Math.ceil(x1 + margin), left + 1, width);
  const bottom = clamp(Math.ceil(y1 + margin), top + 1, height);
  return { r, ring, points, box: { left, top, width: right - left, height: bottom - top } };
}

/** Marks every pixel of the box within `radius` of a point (1) in a byte map. */
function stamp(points, radius, box, map) {
  const r2 = radius * radius;
  for (const [px, py] of points) {
    const cx = px - box.left;
    const cy = py - box.top;
    const y0 = Math.max(0, Math.floor(cy - radius));
    const y1 = Math.min(box.height - 1, Math.ceil(cy + radius));
    const x0 = Math.max(0, Math.floor(cx - radius));
    const x1 = Math.min(box.width - 1, Math.ceil(cx + radius));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2) map[y * box.width + x] = 1;
      }
    }
  }
}

/** A box blur (two passes make it close to a soft round edge) of a byte map into floats 0..1. */
function soften(map, width, height, radius) {
  const r = Math.max(1, Math.round(radius));
  let src = Float32Array.from(map);
  let dst = new Float32Array(src.length);
  for (let pass = 0; pass < 2; pass++) {
    // across
    for (let y = 0; y < height; y++) {
      const row = y * width;
      let sum = 0;
      for (let x = -r; x <= r; x++) sum += src[row + clamp(x, 0, width - 1)];
      for (let x = 0; x < width; x++) {
        dst[row + x] = sum / (2 * r + 1);
        sum += src[row + Math.min(width - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    // down
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) sum += dst[clamp(y, 0, height - 1) * width + x];
      for (let y = 0; y < height; y++) {
        src[y * width + x] = sum / (2 * r + 1);
        sum += dst[Math.min(height - 1, y + r + 1) * width + x] - dst[Math.max(0, y - r) * width + x];
      }
    }
  }
  return src;
}

/** The median of the `channel` values of the listed pixels. */
function median(rgb, indexes, channel) {
  if (!indexes.length) return 0;
  const hist = new Uint32Array(256);
  for (const i of indexes) hist[rgb[i * 3 + channel]]++;
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += hist[v];
    if (seen * 2 >= indexes.length) return v;
  }
  return 255;
}

/**
 * How much brighter each channel has to be inside the painted area to match the lit picture around it.
 * @param {Uint8Array} rgb the box, 3 bytes a pixel
 * @param {Uint8Array} inside 1 where the brush went
 * @param {Uint8Array} around 1 in the ring around it (not inside)
 * @returns {number[] | null} gains for r, g, b, or null when there is no ring to compare with
 */
export function gainsFor(rgb, inside, around) {
  const inList = [];
  const ringList = [];
  for (let i = 0; i < inside.length; i++) {
    if (inside[i]) inList.push(i);
    else if (around[i]) ringList.push(i);
  }
  if (inList.length < 16 || ringList.length < 16) return null;
  // only the brighter part of the ring is lit picture: the rest may be clothes, hair or a dark background that is not in shadow
  ringList.sort((a, b) => luma(rgb[b * 3], rgb[b * 3 + 1], rgb[b * 3 + 2]) - luma(rgb[a * 3], rgb[a * 3 + 1], rgb[a * 3 + 2]));
  const lit = ringList.slice(0, Math.max(16, Math.round(ringList.length * RING_KEEP)));
  const raw = [0, 1, 2].map((c) => Math.max(median(rgb, lit, c), 1) / Math.max(median(rgb, inList, c), 8));
  // the brightness is matched fully; the colour only a little, as the lit picture around may be lit by another colour of light
  const brightness = clamp(Math.exp((Math.log(raw[0]) * 0.2126 + Math.log(raw[1]) * 0.7152 + Math.log(raw[2]) * 0.0722)), GAIN_MIN, GAIN_MAX);
  return raw.map((g) => clamp(brightness * clamp(g / brightness, 1 - COLOUR_LIMIT, 1 + COLOUR_LIMIT), GAIN_MIN, GAIN_MAX));
}

/**
 * @param {import('sharp')} sharp
 * @param {Buffer} input the picture, the right way up
 * @param {{ points: number[][], radius: number, strength: number }} shadow from [readShadow]
 * @returns {Promise<Buffer>} the picture as a PNG with the shadow lifted
 */
export async function removeShadow(sharp, input, shadow) {
  const meta = await sharp(input, { failOn: 'none' }).metadata();
  const width = meta.width;
  const height = meta.height;
  const plan = planShadow(shadow, width, height);
  const { box } = plan;
  const region = await sharp(input, { failOn: 'none' }).extract(box).removeAlpha().toColourspace('srgb').raw().toBuffer();

  const n = box.width * box.height;
  const brushed = new Uint8Array(n);
  stamp(plan.points, plan.r, box, brushed);
  const reach = new Uint8Array(n);
  stamp(plan.points, plan.r + plan.ring, box, reach);
  const gains = gainsFor(region, brushed, reach);
  if (!gains) return sharp(input, { failOn: 'none' }).png({ compressionLevel: 1 }).toBuffer();

  const mask = soften(brushed, box.width, box.height, plan.r * FEATHER);
  for (let i = 0; i < n; i++) {
    const m = mask[i] * shadow.strength;
    if (m <= 0.002) continue;
    for (let c = 0; c < 3; c++) {
      const v = region[i * 3 + c];
      // the gain fades out towards the bright end so that highlights are not pushed past white
      const room = clamp((255 - v) / (255 - SHOULDER), 0, 1);
      const gain = 1 + (gains[c] - 1) * m * (0.35 + 0.65 * room);
      region[i * 3 + c] = Math.min(255, Math.round(v * gain));
    }
  }
  return sharp(input, { failOn: 'none' })
    .removeAlpha()
    .composite([{ input: region, raw: { width: box.width, height: box.height, channels: 3 }, left: box.left, top: box.top }])
    .png({ compressionLevel: 1 })
    .toBuffer();
}
