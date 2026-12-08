// Finding faces: SCRFD, the detector of InsightFace (what Immich runs). The picture is shrunk to fit a 640 x 640 square,
// the network answers, for three grids of "anchors" (every 8, 16 and 32 pixels), how likely a face is at each one, how far the
// box edges are from it and where the five landmarks are. This file turns those numbers back into boxes and removes doubles.

const SIZE = 640;
const STRIDES = [8, 16, 32];
const ANCHORS = 2; // anchors per grid cell
const NMS_IOU = 0.4;

/**
 * @param {{ detector: any, ort: any }} models
 * @param {{ data: Buffer, width: number, height: number }} rgb the picture, 3 bytes per pixel
 * @param {{ sharp: any, minScore: number }} options
 * @returns {Promise<{ box: number[], score: number, points: number[][] }[]>} boxes in pixels of `rgb`
 */
export async function detectFaces(models, rgb, { sharp, minScore }) {
  const scale = SIZE / Math.max(rgb.width, rgb.height);
  const width = Math.max(1, Math.round(rgb.width * scale));
  const height = Math.max(1, Math.round(rgb.height * scale));
  const small = await sharp(rgb.data, { raw: { width: rgb.width, height: rgb.height, channels: 3 } })
    .resize(width, height, { fit: 'fill' })
    .raw()
    .toBuffer();

  // planar RGB, (value - 127.5) / 128; the empty part of the square is black, as InsightFace does it
  const input = new Float32Array(3 * SIZE * SIZE).fill(-127.5 / 128);
  const plane = SIZE * SIZE;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 3;
      const to = y * SIZE + x;
      input[to] = (small[from] - 127.5) / 128;
      input[plane + to] = (small[from + 1] - 127.5) / 128;
      input[2 * plane + to] = (small[from + 2] - 127.5) / 128;
    }
  }
  const output = await models.detector.run({ [models.detector.inputNames[0]]: new models.ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) });

  // The nine outputs are told apart by their size: scores have 1 number per anchor, boxes 4, landmarks 10.
  const byKind = new Map();
  for (const name of models.detector.outputNames) {
    const tensor = output[name];
    const anchors = tensor.dims.length === 3 ? tensor.dims[1] : tensor.dims[0];
    const per = tensor.data.length / anchors;
    byKind.set(`${anchors}:${per}`, tensor.data);
  }

  const found = [];
  for (const stride of STRIDES) {
    const cells = SIZE / stride;
    const anchors = cells * cells * ANCHORS;
    const scores = byKind.get(`${anchors}:1`);
    const boxes = byKind.get(`${anchors}:4`);
    const points = byKind.get(`${anchors}:10`);
    if (!scores || !boxes) throw new Error('The detection model has an output this server does not know');
    for (let i = 0; i < anchors; i++) {
      if (scores[i] < minScore) continue;
      const cell = Math.floor(i / ANCHORS);
      const cx = (cell % cells) * stride;
      const cy = Math.floor(cell / cells) * stride;
      found.push({
        score: scores[i],
        box: [
          (cx - boxes[i * 4] * stride) / scale,
          (cy - boxes[i * 4 + 1] * stride) / scale,
          (cx + boxes[i * 4 + 2] * stride) / scale,
          (cy + boxes[i * 4 + 3] * stride) / scale,
        ],
        points: points ? Array.from({ length: 5 }, (_, p) => [(cx + points[i * 10 + p * 2] * stride) / scale, (cy + points[i * 10 + p * 2 + 1] * stride) / scale]) : null,
      });
    }
  }
  return nonMaxSuppression(found);
}

const iou = (a, b) => {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter);
};

/** The same face is found by several anchors: keep the surest box and drop the ones that cover it. */
function nonMaxSuppression(list) {
  const kept = [];
  for (const face of list.sort((a, b) => b.score - a.score)) {
    if (kept.every((other) => iou(face.box, other.box) < NMS_IOU)) kept.push(face);
  }
  return kept;
}
