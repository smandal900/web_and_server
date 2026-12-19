// A thumbhash (https://evanw.github.io/thumbhash/) is a tiny blurred picture of a photo, stored for every photo. The server uses it to
// group similar photos (assets/similar.js) and to compare duplicates (assets/duplicates.js); the apps are not sent it.
// It is stored whole, as the `thumbhash` library writes it:
//   5 header bytes (the average colour L, P, Q, the scales and the shape), then 4-bit numbers: the brightness detail (luma AC),
//   then 5 numbers of colour detail for P and 5 for Q (a picture with transparency has more after those, and one extra header byte).
// For a few days (from 13 December 2026) new hashes were stored without the colour detail. Comparing those went wrong (the colour
// is much of what tells two pictures apart), so the job "Group similar photos" makes them again (jobs/similar.js). Until it has,
// restoreThumbhash lets them be read.

const HEADER_BYTES = 5;
const CHROMA_NIBBLES = 10; // 5 for P + 5 for Q
const NEUTRAL_BYTE = 0x87; // the numbers 7 and 8: a colour coefficient of about +-0.07 of its scale, in effect none

/** How many 4-bit brightness numbers follow the header: the triangle of lx x ly cosine coefficients without the average. */
function lumaNibbles(hash) {
  const header24 = hash[0] | (hash[1] << 8) | (hash[2] << 16);
  const header16 = hash[3] | (hash[4] << 8);
  const hasAlpha = header24 >> 23 !== 0;
  const landscape = header16 >> 15 !== 0;
  const lx = Math.max(3, landscape ? (hasAlpha ? 5 : 7) : header16 & 7);
  const ly = Math.max(3, landscape ? header16 & 7 : hasAlpha ? 5 : 7);
  let count = 0;
  for (let cy = 0; cy < ly; cy++) for (let cx = cy > 0 ? 0 : 1; cx * ly < lx * (ly - cy); cx++) count++;
  return { hasAlpha, count };
}

/** A hash the library can decode: a short one gets neutral colour detail back, a whole one is returned as it is. */
export function restoreThumbhash(hash) {
  if (hash.length <= HEADER_BYTES) return hash;
  const { hasAlpha, count } = lumaNibbles(hash);
  if (hasAlpha) return hash;
  const full = HEADER_BYTES + Math.ceil((count + CHROMA_NIBBLES) / 2);
  if (hash.length >= full) return hash;
  const out = new Uint8Array(full);
  out.set(hash);
  out.fill(NEUTRAL_BYTE, hash.length);
  return out;
}

/** Was this hash stored without its colour detail? */
export const isShortThumbhash = (hash) => restoreThumbhash(hash) !== hash;
