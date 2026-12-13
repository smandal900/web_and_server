// A thumbhash (https://evanw.github.io/thumbhash/) is a tiny blurred picture of a photo, stored for every photo. The `thumbhash` library writes
//   5 header bytes (the average colour L, P, Q, the scales and the shape), then 4-bit numbers: the brightness detail (luma AC),
//   then 5 numbers of colour detail for P and 5 for Q (a picture with transparency has more after those, and one extra header byte).
// The colour detail is the part nobody sees in a blur that is drawn at 32 pixels, so new hashes are stored without it: about a fifth
// shorter. Whoever draws or compares a hash puts neutral numbers back first (restoreThumbhash), so every full hash made earlier still
// works as it is. The apps are not sent thumbhashes (no blur is drawn); only the server uses them, to group similar photos (assets/similar.js)
// and to compare duplicates (assets/duplicates.js).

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

/** The bytes to store for a hash made by rgbaToThumbHash: without the colour detail (a picture with transparency is kept whole). */
export function shortenThumbhash(hash) {
  if (hash.length <= HEADER_BYTES) return hash;
  const { hasAlpha, count } = lumaNibbles(hash);
  return hasAlpha ? hash : hash.subarray(0, HEADER_BYTES + Math.ceil(count / 2));
}

/** A hash the library can decode: a shortened one gets neutral colour detail back, a full one is returned as it is. */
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
