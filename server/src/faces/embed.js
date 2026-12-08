// Telling faces apart. A face is first turned (rotated, scaled, moved) so the eyes, nose and mouth sit where ArcFace expects
// them in a 112 x 112 picture; the recognition network then answers with 512 numbers. They are scaled to length 1, so the
// "distance" between two faces is 1 - (the dot product): 0 for the same direction, about 0.4 and more for two people.

const SIZE = 112;
// where the five landmarks (left eye, right eye, nose, left and right mouth corner) are in the aligned picture
const TEMPLATE = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

/**
 * The turn + scale + move that brings the landmarks closest to the template (least squares), as the picture's inverse map:
 * for a pixel (u, v) of the aligned face, the place in the source picture.
 */
function inverseMap(points) {
  const mean = (list, axis) => list.reduce((sum, p) => sum + p[axis], 0) / list.length;
  const sx = mean(points, 0);
  const sy = mean(points, 1);
  const dx = mean(TEMPLATE, 0);
  const dy = mean(TEMPLATE, 1);
  let dot = 0;
  let cross = 0;
  let norm = 0;
  for (let i = 0; i < points.length; i++) {
    const x = points[i][0] - sx;
    const y = points[i][1] - sy;
    const u = TEMPLATE[i][0] - dx;
    const v = TEMPLATE[i][1] - dy;
    dot += x * u + y * v;
    cross += x * v - y * u;
    norm += x * x + y * y;
  }
  // aligned = [[a, -b], [b, a]] * source + (tx, ty)
  const a = dot / norm;
  const b = cross / norm;
  const tx = dx - (a * sx - b * sy);
  const ty = dy - (b * sx + a * sy);
  const det = a * a + b * b;
  return (u, v) => [(a * (u - tx) + b * (v - ty)) / det, (-b * (u - tx) + a * (v - ty)) / det];
}

/** The aligned face as the network wants it: planar RGB, (value - 127.5) / 127.5, bilinear sampling. */
export function alignFace(rgb, points) {
  const { data, width, height } = rgb;
  const back = inverseMap(points);
  const out = new Float32Array(3 * SIZE * SIZE);
  const plane = SIZE * SIZE;
  const px = (x, y, c) => data[(Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))) * 3 + c];
  for (let v = 0; v < SIZE; v++) {
    for (let u = 0; u < SIZE; u++) {
      const [x, y] = back(u, v);
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const fx = x - x0;
      const fy = y - y0;
      for (let c = 0; c < 3; c++) {
        const top = px(x0, y0, c) * (1 - fx) + px(x0 + 1, y0, c) * fx;
        const bottom = px(x0, y0 + 1, c) * (1 - fx) + px(x0 + 1, y0 + 1, c) * fx;
        out[c * plane + v * SIZE + u] = (top * (1 - fy) + bottom * fy - 127.5) / 127.5;
      }
    }
  }
  return out;
}

/** The 512 numbers of an aligned face, scaled to length 1 and kept as signed bytes (+-127: 0.008 steps are fine at a 0.5 limit). */
export async function embedFace(models, aligned) {
  const output = await models.recognizer.run({ [models.recognizer.inputNames[0]]: new models.ort.Tensor('float32', aligned, [1, 3, SIZE, SIZE]) });
  const raw = output[models.recognizer.outputNames[0]].data;
  let length = 0;
  for (const value of raw) length += value * value;
  length = Math.sqrt(length) || 1;
  const bytes = new Int8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = Math.round((raw[i] / length) * 127);
  return bytes;
}

/** Distance between two stored faces: 0 = the same direction, 1 = at right angles. */
export function distance(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return 1 - dot / (127 * 127);
}
