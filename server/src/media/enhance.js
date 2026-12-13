// Auto enhance, tuned to give the same kind of result as the "AI enhance" of Google Photos.
//
// The numbers below were measured, not guessed: about 150 photos were enhanced by Google Photos, and what it did was compared with the
// picture before (tools: .claude/skills/auto-enhance-comparison). What Google does, and what is done here about it:
//   tone       almost no brightening: a dark picture is lifted a little, a bright one is lowered a little, and the top is rolled off so
//              the highlights stop clipping (240 comes out near 220). The curve is worked out from the picture's own median and highlights.
//   colour     a slight warming (red up, blue down, from the picture's own average colour) and a pull of the colour strength towards
//              the middle: a dull picture gets a little more colour, a vivid one a little less (never neon)
//   detail     a touch more (fine detail +5 to 9 %, broader contrast +3 to 8 %): a gentle sharpening
// It is not a neural network: every number comes from the picture itself, so it is fast, needs no model file, and the same picture
// always gives the same result. `strength` (0 to 1) is how much of the correction is applied.
//
//   measure()     what the picture looks like (from a sample of its pixels)
//   planTone()    the brightness curve and the colour gains for that (plain numbers, no pixels); the curve is applied to each pixel's
//                 brightness and all three channels are scaled by the same ratio, so colours keep their proportions
//   planFinish()  the saturation and the sharpening, worked out on the picture as it is after the tone pass
//   enhanceRaw()  applies them over the raw pixels, then the saturation and the sharpening

/** Samples taken for a measurement: plenty for a histogram, and a fixed cost whatever the size of the picture. */
const SAMPLES = 90_000;

/**
 * Google's brightness curve, as measured: for each input level, the output level is `c + a * median + b * p95` of the picture
 * (median and 95th percentile of its brightness). Fitted on 165 pairs. The curve between the points is smooth and never goes down.
 */
const CURVE_LEVELS = [16, 32, 48, 64, 80, 96, 112, 128, 144, 160, 176, 192, 208, 224, 240];
const CURVE_FIT = [
  [20.6, -0.062, -0.007],
  [39.9, -0.089, -0.009],
  [58.4, -0.096, -0.02],
  [84.1, -0.074, -0.078],
  [107.3, -0.052, -0.129],
  [128.8, -0.015, -0.181],
  [152.9, 0.025, -0.246],
  [172.5, 0.045, -0.278],
  [194.1, 0.065, -0.32],
  [218.7, 0.081, -0.372],
  [233.8, 0.087, -0.373],
  [245.3, 0.081, -0.351],
  [254.8, 0.081, -0.322],
  [262.2, 0.075, -0.28],
  [261.0, 0.025, -0.176],
];
/** The median of the result is `base + slope * median + high * p95` of the picture (Google keeps the middle of the picture close to where it was,
 * a little darker for a bright one): the curve is moved so that it passes through that point. */
const MEDIAN_BASE = 50.5;
const MEDIAN_SLOPE = 0.965;
const MEDIAN_HIGH = -0.261;
/** The curve keeps rising by at least this much per step of 16 levels, so the brightest tones do not flatten into one. */
const MIN_RISE = 4;
/** Colour: the new red/green and blue/green ratios of the average colour are `base + slope * old ratio` (Google warms the picture). */
const RED_BASE = 0.3;
const RED_SLOPE = 0.812;
const BLUE_BASE = 0.358;
const BLUE_SLOPE = 0.591;
const GAIN_MIN = 0.9;
const GAIN_MAX = 1.15;
/**
 * Colour strength, as measured (mean saturation of the picture, old then new): a dull or middling picture gets about 10 to 13 % more colour,
 * a vivid one (above 0.5) gets 10 to 15 % less, so nothing turns neon. Between the points the table is read in a straight line.
 */
const SAT_TABLE = [
  [0, 0],
  [0.059, 0.069],
  [0.156, 0.173],
  [0.265, 0.308],
  [0.361, 0.42],
  [0.446, 0.478],
  [0.546, 0.498],
  [0.665, 0.553],
  [1, 0.83],
];
const SAT_FACTOR_MIN = 0.55;
const SAT_FACTOR_MAX = 1.4;
/** A picture with less colour than this (mean saturation) is black and white or nearly: it is not given colour. */
const SAT_NONE = 0.03;

/** Sharpening: the same for every picture, as Google's detail change does not depend on the picture. */
const SHARPEN_M1 = 1;
const SHARPEN_M2 = 1.4;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/**
 * What a picture looks like, from raw RGB (3 bytes a pixel): the histogram of its brightness, its average colour, and its
 * mean saturation (0 grey, 1 a pure colour), from a sample of the pixels.
 * @param {Uint8Array} rgb
 */
export function measure(rgb, width, height) {
  const hist = new Uint32Array(256);
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / SAMPLES)));
  let pixels = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  let saturationSum = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 3;
      const pr = rgb[i];
      const pg = rgb[i + 1];
      const pb = rgb[i + 2];
      hist[Math.round(0.2126 * pr + 0.7152 * pg + 0.0722 * pb)]++;
      pixels++;
      r += pr;
      g += pg;
      b += pb;
      const max = Math.max(pr, pg, pb);
      if (max > 0) saturationSum += (max - Math.min(pr, pg, pb)) / max;
    }
  }
  const n = Math.max(pixels, 1);
  return { hist, pixels, mean: { r: r / n, g: g / n, b: b / n }, saturation: saturationSum / n };
}

/** The colour of one pixel moved away from (or towards) its own brightness: factor 1 changes nothing. Writes into out[0..2]. */
function scaleColour(r, g, b, factor, out) {
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  out[0] = clamp(Math.round(luma + factor * (r - luma)), 0, 255);
  out[1] = clamp(Math.round(luma + factor * (g - luma)), 0, 255);
  out[2] = clamp(Math.round(luma + factor * (b - luma)), 0, 255);
}

/** The mean saturation (as measure() reads it) the sampled pixels would have after scaleColour with this factor. */
function saturationAfter(rgb, width, height, factor) {
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / SAMPLES)));
  const out = [0, 0, 0];
  let sum = 0;
  let pixels = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 3;
      scaleColour(rgb[i], rgb[i + 1], rgb[i + 2], factor, out);
      const max = Math.max(out[0], out[1], out[2]);
      if (max > 0) sum += (max - Math.min(out[0], out[1], out[2])) / max;
      pixels++;
    }
  }
  return sum / Math.max(pixels, 1);
}

/** The factor for scaleColour that brings the mean saturation to `target`, searched between the limits (clipping and dark pixels make it not a straight line). */
function solveColourFactor(rgb, width, height, target, low, high) {
  let lo = low;
  let hi = high;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (saturationAfter(rgb, width, height, mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** `table` is a list of [x, y] points in rising x: the y at `x`, read in a straight line between the points. */
function tableValue(table, x) {
  for (let i = 1; i < table.length; i++) {
    if (x <= table[i][0]) {
      const [x0, y0] = table[i - 1];
      const [x1, y1] = table[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return table[table.length - 1][1];
}

/** The value below which `fraction` of the pixels lie. */
function percentile(hist, pixels, fraction) {
  const wanted = pixels * fraction;
  let seen = 0;
  for (let value = 0; value < 256; value++) {
    seen += hist[value];
    if (seen >= wanted) return value;
  }
  return 255;
}

/** A smooth curve through the points that never goes down (Fritsch-Carlson), as a table of 256 values. */
function smoothCurve(xs, ys) {
  const n = xs.length;
  const h = [];
  const d = [];
  for (let i = 0; i < n - 1; i++) {
    h.push(xs[i + 1] - xs[i]);
    d.push((ys[i + 1] - ys[i]) / h[i]);
  }
  const slope = new Array(n);
  slope[0] = d[0];
  slope[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) slope[i] = 0;
    else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      slope[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    }
  }
  const curve = new Float64Array(256);
  let segment = 0;
  for (let x = 0; x < 256; x++) {
    while (segment < n - 2 && x > xs[segment + 1]) segment++;
    const t = (x - xs[segment]) / h[segment];
    const t2 = t * t;
    const t3 = t2 * t;
    const y =
      (2 * t3 - 3 * t2 + 1) * ys[segment] +
      (t3 - 2 * t2 + t) * h[segment] * slope[segment] +
      (-2 * t3 + 3 * t2) * ys[segment + 1] +
      (t3 - t2) * h[segment] * slope[segment + 1];
    curve[x] = clamp(y, 0, 255);
  }
  return curve;
}

/**
 * The brightness curve and the colour gains for a picture. `curve[v]` is the new value (0 to 255) of a channel value `v`, and each
 * channel is multiplied by its gain first. Every part moves towards "no change" as `strength` goes to 0.
 * @param {ReturnType<typeof measure>} m
 * @param {number} strength 0 to 1
 */
export function planTone(m, strength = 1) {
  const s = clamp(Number.isFinite(strength) ? strength : 1, 0, 1);
  const median = clamp(percentile(m.hist, m.pixels, 0.5), 20, 200);
  const high = clamp(percentile(m.hist, m.pixels, 0.95), 60, 255);
  const light = percentile(m.hist, m.pixels, 0.995);
  // A frame whose brightest pixels are dark has nothing in it to bring out, only noise: it is left alone when it is black
  // (`content` goes from 0 to 1 as its brightest pixels go from 25 to 80).
  const k = s * clamp((light - 25) / 55, 0, 1);

  const ys = CURVE_FIT.map(([c, a, b]) => c + a * median + b * high);
  for (let i = 0; i < ys.length; i++) ys[i] = Math.max(ys[i], i ? ys[i - 1] + MIN_RISE : 0);
  const startSlope = clamp((ys[1] - ys[0]) / (CURVE_LEVELS[1] - CURVE_LEVELS[0]), 0.7, 1.2);
  const endSlope = Math.max(0.25, (ys[ys.length - 1] - ys[ys.length - 2]) / 16);
  const xs = [0, ...CURVE_LEVELS, 255];
  const points = [clamp(ys[0] - 16 * startSlope, 0, 20), ...ys, Math.min(255, ys[ys.length - 1] + 15 * endSlope)];
  const google = smoothCurve(xs, points);
  // pin the middle of the curve to where Google puts the median (a tent: no change at black and white, all of it at the median)
  const shift = clamp(MEDIAN_BASE + MEDIAN_SLOPE * median + MEDIAN_HIGH * high, 0, 255) - google[median];
  for (let v = 0; v < 256; v++) {
    const weight = v <= median ? v / median : (255 - v) / (255 - median);
    google[v] = clamp(google[v] + shift * weight, 0, 255);
    if (v) google[v] = Math.max(google[v], google[v - 1]);
  }
  const curve = google.map((value, v) => v + k * (value - v));

  // Colour: the red and blue are scaled so that the average colour moves to where Google puts it (the green stays).
  let gains = [1, 1, 1];
  if (m.mean.g >= 8) {
    const red = m.mean.r / m.mean.g;
    const blue = m.mean.b / m.mean.g;
    const wantedRed = clamp((RED_BASE + RED_SLOPE * red) / Math.max(red, 0.05), GAIN_MIN, GAIN_MAX);
    const wantedBlue = clamp((BLUE_BASE + BLUE_SLOPE * blue) / Math.max(blue, 0.05), GAIN_MIN, GAIN_MAX);
    gains = [1 + (wantedRed - 1) * k, 1, 1 + (wantedBlue - 1) * k];
  }
  const changed = gains.some((gain) => Math.abs(gain - 1) > 0.005) || curve.some((value, v) => Math.abs(value - v) > 0.5);
  return { curve, gains, changed };
}

/**
 * The saturation, from a measurement of the picture after the tone pass (the curve and the gains change how colourful it is).
 * @param {ReturnType<typeof measure>} m the picture after the tone pass
 * @param {number} strength 0 to 1
 * @param {ReturnType<typeof measure>} before the picture as it was: Google's colour strength is a function of that
 * @param {number} longSide size of the picture in pixels, for the sharpening radius
 */
export function planFinish(m, strength = 1, before = m, longSide = 1440) {
  const s = clamp(Number.isFinite(strength) ? strength : 1, 0, 1);
  let saturation = 1;
  if (before.saturation >= SAT_NONE && m.saturation >= SAT_NONE) {
    const wanted = tableValue(SAT_TABLE, before.saturation);
    saturation = 1 + (clamp(wanted / m.saturation, SAT_FACTOR_MIN, SAT_FACTOR_MAX) - 1) * s;
  }
  const sharpen = s >= 0.05 ? { sigma: clamp(longSide / 2200, 0.5, 1.2), m1: SHARPEN_M1 * s, m2: SHARPEN_M2 * s } : null;
  // the mean saturation the picture should end with: the wanted one, moved only as far as the strength says
  const target = saturation === 1 ? m.saturation : m.saturation + (clamp(tableValue(SAT_TABLE, before.saturation), m.saturation * SAT_FACTOR_MIN, m.saturation * SAT_FACTOR_MAX) - m.saturation) * s;
  return { saturation, target, colourChanged: Math.abs(saturation - 1) > 0.01, sharpen };
}

/** How much a pixel of each brightness is multiplied by: the brightness curve applied to the pixel's brightness, so its colours keep their proportions. */
function ratioTable(curve) {
  const table = new Float32Array(256);
  table[0] = 1;
  for (let v = 1; v < 256; v++) table[v] = Math.min(4, curve[v] / v);
  return table;
}

/**
 * Enhances a picture and returns it as raw RGB (3 bytes a pixel), so the caller picks the format it is written in.
 * @param {import('sharp')} sharp the sharp function (from `getSharp()`)
 * @param {Buffer | string} input an image, or the path of one
 * @param {number} strength 0 to 1
 * @param {{ shortSide?: number }} [options] shortSide: shrink the picture first until its shorter side is this many pixels
 *   (never enlarged), for thumbnails and previews that are made smaller anyway
 * @returns {Promise<{ data: Buffer, width: number, height: number, channels: 3 }>}
 */
export async function enhanceRaw(sharp, input, strength = 1, { shortSide } = {}) {
  let start = sharp(input, { failOn: 'none', sequentialRead: true }).rotate(); // rotate(): the way up the camera recorded
  if (shortSide) start = start.resize({ width: shortSide, height: shortSide, fit: 'outside', withoutEnlargement: true });
  // flatten: a transparent picture is put on white, so what is measured is what is seen
  const first = await start.flatten({ background: '#ffffff' }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const { width, height } = first.info;
  if (first.info.channels !== 3) throw new Error(`expected 3 channels, got ${first.info.channels}`);

  const data = first.data;
  const before = measure(data, width, height);
  const tone = planTone(before, strength);
  if (tone.changed) {
    const ratio = ratioTable(tone.curve);
    const [gainR, , gainB] = tone.gains;
    for (let i = 0; i < data.length; i += 3) {
      const r = data[i] * gainR;
      const g = data[i + 1];
      const b = data[i + 2] * gainB;
      const k = ratio[Math.min(255, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b))];
      data[i] = Math.min(255, Math.round(r * k));
      data[i + 1] = Math.min(255, Math.round(g * k));
      data[i + 2] = Math.min(255, Math.round(b * k));
    }
  }

  const finish = planFinish(measure(data, width, height), strength, before, Math.max(width, height));
  if (finish.colourChanged) {
    // each channel moves away from (or towards) the pixel's own brightness, so the colour is stronger or weaker and the brightness stays
    const f = solveColourFactor(data, width, height, finish.target, Math.min(finish.saturation, 1) * 0.9, Math.max(finish.saturation, 1) * 1.1);
    const out = [0, 0, 0];
    for (let i = 0; i < data.length; i += 3) {
      scaleColour(data[i], data[i + 1], data[i + 2], f, out);
      data[i] = out[0];
      data[i + 1] = out[1];
      data[i + 2] = out[2];
    }
  }
  if (finish.sharpen) {
    const out = await sharp(data, { raw: { width, height, channels: 3 } }).sharpen(finish.sharpen).raw().toBuffer();
    return { data: out, width, height, channels: 3 };
  }
  return { data, width, height, channels: 3 };
}
