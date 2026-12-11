// Auto enhance: looks at a picture and corrects what is plainly off, like the one-tap "Enhance" of a photo app:
//   exposure    lifts a dark picture, or tames a bright one, towards a middle grey that looks right
//   levels      stretches the tones so the darkest and the brightest parts come close to black and white (a hazy picture gets contrast)
//   colour      takes out a colour cast (judged from the grey-ish parts of the picture) and gives back a little colour
//   detail      a touch of sharpening
// It is not a neural network: every number comes from the histogram of the picture itself, so it is fast, needs no model file,
// and the same picture always gives the same result. `strength` (0 to 1) is how much of the correction is applied.
//
// The work is split so that each part is simple and testable:
//   measure()     what the picture looks like (from a sample of its pixels)
//   planTone()    exposure, levels and colour cast for that (plain numbers, no pixels)
//   planFinish()  saturation and sharpening, worked out on the picture as it is after the tone pass
//   enhanceRaw()  applies them with sharp. sharp always runs its operations in its own fixed order (gamma, recomb, modulate, sharpen,
//                 linear, ...), not the order they are written in, so the order that matters here is kept by running two passes
//                 over a raw pixel buffer: first exposure + levels + colour cast, then saturation + sharpening.

/** The middle grey an exposure is aimed at (an 18 % grey is about 118 in sRGB). */
const TARGET_MEDIAN = 118;
/** Samples taken for a measurement: plenty for a histogram, and a fixed cost whatever the size of the picture. */
const SAMPLES = 90_000;
/** Levels: the darkest pixels are taken down at most to this value, the brightest taken up at least to this one... */
const BLACK_LIMIT = 45;
const WHITE_LIMIT = 175;
/** ...and only this part of the way, so a picture that is hazy or high key on purpose is not made harsh. */
const STRETCH = 0.65;

/** The power of the average that estimates the colour of the light (1 is the plain average, 6 follows the bright parts). */
const SHADES_OF_GREY = 6;
/** Highlights (95th percentile) at or above this are well exposed: the dark parts are shadow, not a fault... */
const HIGHLIGHTS_OK = 205;
/** ...and at or below this, the whole picture is underexposed. In between, the lift grows with a curve of this power. */
const HIGHLIGHTS_DIM = 115;
const HEADROOM_CURVE = 2;

/** A scene whose average colour is tinted by more than this (0 grey, 1 a single colour) is judged to have a cast... */
const SCENE_CAST_FROM = 0.2;
/** Only a picture whose middle brightness is at most this (0 to 255) is a candidate: daylight subjects (sky, sea, forest) are bright. */
const SCENE_CAST_MAX_MEDIAN = 110;
/** ...and is corrected by this power of the grey-world gain (1 would make the average exactly grey). */
const SCENE_CAST_PART = 0.8;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/**
 * What a picture looks like, from raw RGB (3 bytes a pixel).
 * `neutral` collects the pixels that are neither dark, bright nor strongly coloured: they should be grey, so their average
 * colour is the colour cast. `scene` is the average colour of every pixel that is not dark or clipped, for a cast so strong
 * (stage lights, a coloured room) that nothing grey is left to judge by.
 * @param {Uint8Array} rgb
 */
export function measure(rgb, width, height) {
  const hist = new Uint32Array(256);
  const neutral = { count: 0, r: 0, g: 0, b: 0 };
  const scene = { count: 0, r: 0, g: 0, b: 0 }; // sums of (value / 255) ** SHADES_OF_GREY, see below
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / SAMPLES)));
  let pixels = 0;
  let saturationSum = 0;
  let coloured = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 3;
      const r = rgb[i];
      const g = rgb[i + 1];
      const b = rgb[i + 2];
      hist[Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)]++;
      pixels++;
      const max = Math.max(r, g, b);
      if (max < 40) continue; // too dark to say what colour it is
      const saturation = (max - Math.min(r, g, b)) / max;
      saturationSum += saturation;
      coloured++;
      if (max < 235) {
        scene.count++;
        scene.r += (r / 255) ** SHADES_OF_GREY;
        scene.g += (g / 255) ** SHADES_OF_GREY;
        scene.b += (b / 255) ** SHADES_OF_GREY;
      }
      if (saturation < 0.3 && max < 235) {
        neutral.count++;
        neutral.r += r;
        neutral.g += g;
        neutral.b += b;
      }
    }
  }
  return { hist, pixels, saturation: coloured ? saturationSum / coloured : 0, neutral, scene };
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

const lifted = (value, gamma) => 255 * (Math.max(value, 0) / 255) ** (1 / gamma);

/**
 * Exposure, levels and colour cast. Applied as: brightness curve (`gamma`), then `(value - black) * 255 / (white - black)` with each
 * channel multiplied by its gain. Every part moves towards "no change" as `strength` goes to 0.
 * @param {ReturnType<typeof measure>} m
 * @param {number} strength 0 to 1
 */
export function planTone(m, strength = 1) {
  const s = clamp(Number.isFinite(strength) ? strength : 1, 0, 1);
  const median = Math.max(percentile(m.hist, m.pixels, 0.5), 1);
  const dark = percentile(m.hist, m.pixels, 0.005);
  const light = percentile(m.hist, m.pixels, 0.995);

  // The exposure aim: the median goes part of the way to a middle grey (a night scene or a snow field is meant to be dark or bright;
  // a dark picture is lifted more than a bright one is tamed).
  const full = Math.log(median / 255) / Math.log(TARGET_MEDIAN / 255); // above 1: too dark, below 1: too bright
  let aimGamma = clamp(1 + (full - 1) * (full > 1 ? 0.55 : 0.3), 0.75, 1.9);
  // A frame whose brightest pixels are dark has nothing in it to bring out, only noise: it is lifted and stretched less, and not
  // at all when it is black (`content` goes from 0 to 1 as its brightest pixels go from 25 to 80).
  const content = clamp((light - 25) / 55, 0, 1);
  if (aimGamma > 1) aimGamma = 1 + (aimGamma - 1) * content;
  // Whether the darkness is a fault or the mood is read from the picture itself: when its bright parts (the 95th percentile) are
  // already bright, the picture is exposed for them and the dark parts are shadow (a stage at night, a dim room), so it is lifted only a
  // little; when even its bright parts are dim, the whole picture is underexposed and gets the full lift.
  const headroom = clamp((HIGHLIGHTS_OK - percentile(m.hist, m.pixels, 0.95)) / (HIGHLIGHTS_OK - HIGHLIGHTS_DIM), 0, 1);
  if (aimGamma > 1) aimGamma = 1 + (aimGamma - 1) * headroom ** HEADROOM_CURVE;
  aimGamma = 1 + (aimGamma - 1) * s;
  const aim = lifted(median, aimGamma);

  // Levels for a given brightness curve: the 0.5 % darkest and brightest pixels go (part of the way) to black and white.
  const levelsFor = (gamma) => ({
    black: Math.min(lifted(dark, gamma), BLACK_LIMIT) * STRETCH * s * content,
    white: 255 - (255 - Math.max(lifted(light, gamma), WHITE_LIMIT)) * STRETCH * s * content,
  });
  const medianAfter = (gamma) => {
    const { black, white } = levelsFor(gamma);
    return clamp(((lifted(median, gamma) - black) * 255) / Math.max(white - black, 1), 0, 255);
  };

  // The levels move the median too, so the curve is chosen such that the median ends where the aim is (found by bisection:
  // the higher the gamma, the brighter the result).
  let low = 0.75;
  let high = 1.9;
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2;
    if (medianAfter(mid) < aim) low = mid;
    else high = mid;
  }
  const gamma = (low + high) / 2;
  const { black, white } = levelsFor(gamma);

  // Colour cast: what should be grey is made grey, with the brightness kept. Careful on purpose, because a wrong correction (taking
  // the warmth out of skin or a sunset) is worse than a missed one: not for pictures that are (nearly) black and white or toned on
  // purpose, nor when less than a sixth of the picture is grey-ish to judge by, and the stronger the tint of the grey-ish parts the
  // less it is believed (a faint tint is a cast, a strong one is the subject).
  let gains = [1, 1, 1];
  const n = m.neutral;
  if (m.saturation >= 0.1 && n.count >= 0.15 * m.pixels) {
    const average = [n.r, n.g, n.b].map((total) => lifted(total / n.count, gamma));
    const mean = (average[0] + average[1] + average[2]) / 3;
    const tint = (Math.max(...average) - Math.min(...average)) / Math.max(...average);
    const trust = clamp(1 - (tint - 0.2) / 0.1, 0, 1);
    const wanted = average.map((value) => clamp(mean / Math.max(value, 1), 0.87, 1.15));
    const brightness = 0.2126 * wanted[0] + 0.7152 * wanted[1] + 0.0722 * wanted[2];
    gains = wanted.map((gain) => 1 + (gain / brightness - 1) * 0.75 * trust * s);
  }

  // A cast over the whole scene (a stage lit blue): no grey is left to judge by, so the average colour of everything is pulled part of
  // the way to grey instead, and only when it is far from grey, so a picture that is merely colourful is left alone. Only when the
  // careful rule above did not act, never all the way (some of the colour is the subject: a blue stage still looks blue), and only for
  // dim scenes (artificial light), not bright ones.
  if (gains.every((gain) => gain === 1) && m.scene.count >= 0.3 * m.pixels && median <= SCENE_CAST_MAX_MEDIAN) {
    // "Shades of grey": the average of the 6th powers, so the bright parts count most. They show the colour of the light (a white
    // curtain under blue light is blue) better than the plain average, which is dominated by whatever colour the scene has most of.
    const average = [m.scene.r, m.scene.g, m.scene.b].map((total) => lifted(255 * (total / m.scene.count) ** (1 / SHADES_OF_GREY), gamma));
    const mean = (average[0] + average[1] + average[2]) / 3;
    const tint = (Math.max(...average) - Math.min(...average)) / Math.max(...average);
    // Warm light (a sunset, candles, a room of skin tones) is mostly meant: only a cast that is not red-dominated is corrected.
    const warm = average[0] >= average[1] && average[0] >= average[2];
    const confidence = warm ? 0 : clamp((tint - SCENE_CAST_FROM) / 0.15, 0, 1);
    if (confidence > 0) {
      const wanted = average.map((value) => clamp((mean / Math.max(value, 1)) ** SCENE_CAST_PART, 0.65, 1.5));
      const brightness = 0.2126 * wanted[0] + 0.7152 * wanted[1] + 0.0722 * wanted[2];
      gains = wanted.map((gain) => 1 + (gain / brightness - 1) * confidence * s);
    }
  }

  const changed = Math.abs(gamma - 1) > 0.01 || black > 1 || white < 254 || gains.some((gain) => Math.abs(gain - 1) > 0.01);
  return { gamma, black, white, gains, changed };
}

/**
 * Saturation and sharpening, from a measurement of the picture after the tone pass (taking the black point out makes colours
 * stronger by itself, so what is left to add depends on that).
 * @param {ReturnType<typeof measure>} m
 * @param {number} strength 0 to 1
 * @param {number} longSide size of the picture in pixels, for the sharpening radius
 */
export function planFinish(m, strength = 1, longSide = 1440) {
  const s = clamp(Number.isFinite(strength) ? strength : 1, 0, 1);
  // A little more colour when the picture is dull; none when it is vivid already or has no colour to speak of.
  let saturation = 1;
  if (m.saturation >= 0.1 && m.saturation <= 0.6) saturation = 1.03 + clamp((0.32 - m.saturation) * 0.35, 0, 0.09);
  saturation = 1 + (saturation - 1) * s;
  // Gentle, and less on flat areas (m1) than on edges (m2), so grain does not grow.
  const sharpen = s >= 0.05 ? { sigma: clamp(longSide / 2200, 0.5, 1.2), m1: 0.3 * s, m2: 1.0 * s } : null;
  return { saturation, colourChanged: Math.abs(saturation - 1) > 0.01, sharpen };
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
  const raw = { raw: { width, height, channels: 3 } };

  let data = first.data;
  const tone = planTone(measure(data, width, height), strength);
  if (tone.changed) {
    // sharp runs gamma (brighten) before linear, which is the order wanted here; darkening is the other gamma, which it runs first
    let pass = sharp(data, raw);
    pass = tone.gamma >= 1 ? pass.gamma(1, tone.gamma) : pass.gamma(1 / tone.gamma, 1);
    const scale = 255 / Math.max(tone.white - tone.black, 1);
    const a = tone.gains.map((gain) => scale * gain);
    const b = a.map((value) => -tone.black * value);
    data = await pass.linear(a, b).raw().toBuffer();
  }

  const finish = planFinish(measure(data, width, height), strength, Math.max(width, height));
  if (finish.colourChanged || finish.sharpen) {
    let pass = sharp(data, raw);
    if (finish.colourChanged) pass = pass.modulate({ saturation: finish.saturation });
    if (finish.sharpen) pass = pass.sharpen(finish.sharpen);
    data = await pass.raw().toBuffer();
  }
  return { data, width, height, channels: 3 };
}
