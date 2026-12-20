// Tells a picture of a document (a scanned page, a receipt, an ID card, a whiteboard...) from an ordinary photo.
// It uses the image half of CLIP (ViT-B/32, quantized, 89 MB), run with ONNX Runtime like the face models. CLIP puts a picture and a
// sentence in the same space, so a picture is a document when it is closer to sentences such as "a scanned paper document" than to
// "an outdoor landscape". The sentences were turned into numbers once, on a PC (tools/clip-embeddings, written to prompts.json; the
// text half of CLIP is never loaded on the server). `contrast` compares the picture with every sentence (cosine similarity) and keeps
// the best document match (maxPos) and the best other match (maxNeg). A picture is a document only when margin = maxPos - maxNeg is
// above DOCUMENT_MIN_MARGIN (0.03) AND maxPos is above DOCUMENT_MIN_POSITIVE (0.22), so a picture that matches nothing well is not
// pushed towards "document". The score (0 to 100) stored for the picture is the margin on CLIP's softmax scale (util.js scoreOfMargin).
// The model file is fetched once into data/models/clip-b32/vision.onnx; copy it there by hand to work without internet.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DOCUMENT_MIN_MARGIN, DOCUMENT_MIN_POSITIVE, scoreOfMargin } from '../core/util.js';
import { MODELS_DIR, loadRuntime } from '../faces/models.js';

const DIR = path.join(MODELS_DIR, 'clip-b32');
export const VISION_FILE = path.join(DIR, 'vision.onnx');
const VISION_URL = process.env.DOCUMENT_MODEL_URL || 'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/vision_model_quantized.onnx';
const MIN_BYTES = 10_000_000; // anything smaller is an error page saved by mistake
const SIDE = 224;
const MEAN = [0.48145466, 0.4578275, 0.40821073];
const STD = [0.26862954, 0.26130258, 0.27577711];

// Padding for the square: the colour that CLIP's normalisation turns into zero, so the grey bars add no signal of their own.
const PAD = { r: Math.round(MEAN[0] * 255), g: Math.round(MEAN[1] * 255), b: Math.round(MEAN[2] * 255), alpha: 1 };

const prompts = JSON.parse(fs.readFileSync(new URL('./prompts.json', import.meta.url), 'utf8'));
const POSITIVE = prompts.document.embeddings; // sentences about documents
const NEGATIVE = prompts.other.embeddings; // sentences about everything else

const dot = (a, b) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
};
const bestMatch = (texts, image) => texts.reduce((best, text) => Math.max(best, dot(text, image)), -Infinity);

/**
 * Compares a picture's CLIP embedding (512 numbers, any length: it is normalised here) with the document sentences and the other ones.
 * @returns {{ isDoc: boolean, margin: number, maxPos: number, maxNeg: number, score: number }} score is 0 when maxPos is too low to be a document
 */
export function contrast(embedding, positives = POSITIVE, negatives = NEGATIVE) {
  const norm = Math.hypot(...embedding);
  const image = Array.from(embedding, (x) => x / norm);
  const maxPos = bestMatch(positives, image);
  const maxNeg = bestMatch(negatives, image);
  const margin = maxPos - maxNeg;
  const matchesADocument = maxPos > DOCUMENT_MIN_POSITIVE;
  return { isDoc: matchesADocument && margin > DOCUMENT_MIN_MARGIN, margin, maxPos, maxNeg, score: matchesADocument ? scoreOfMargin(margin) : 0 };
}

export async function ensureVisionModel() {
  if (fs.existsSync(VISION_FILE) && fs.statSync(VISION_FILE).size >= MIN_BYTES) return;
  console.log('[documents] downloading the image model (89 MB)');
  try {
    const response = await fetch(VISION_URL, { redirect: 'follow', signal: AbortSignal.timeout(15 * 60_000) });
    if (!response.ok || !response.body) throw new Error(`answered ${response.status}`);
    fs.mkdirSync(DIR, { recursive: true });
    const part = `${VISION_FILE}.part`;
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(part));
    if (fs.statSync(part).size < MIN_BYTES) {
      fs.rmSync(part, { force: true });
      throw new Error('it did not return a model');
    }
    fs.renameSync(part, VISION_FILE); // whole or not at all
  } catch (error) {
    throw new Error(`The document model is missing and could not be downloaded (${error.message}). Download ${VISION_URL} by hand to ${VISION_FILE}`);
  }
}

/** Opens the model. The caller must `release()` the result. */
export async function openDocumentModel() {
  await ensureVisionModel();
  const ort = await loadRuntime();
  const session = await ort.InferenceSession.create(VISION_FILE, {
    executionProviders: ['cpu'],
    intraOpNumThreads: Number(process.env.FACE_THREADS) || 2,
    interOpNumThreads: 1,
    graphOptimizationLevel: 'all',
    enableCpuMemArena: false,
    enableMemPattern: false,
    logSeverityLevel: 3,
  });

  /** @returns {Promise<{ isDoc: boolean, margin: number, maxPos: number, maxNeg: number, score: number }>} what `contrast` says about the picture; log it to tune the two limits */
  const inspect = async (file, sharp) => {
    // The whole picture is fitted into the square with grey bars (no crop, no stretching): a tall receipt keeps its header and footer
    // and its letters keep their shape. Pictures with see-through parts are put on the same grey first.
    const { data } = await sharp(file, { failOn: 'none', sequentialRead: true })
      .rotate()
      .flatten({ background: PAD })
      .resize({ width: SIDE, height: SIDE, fit: 'contain', background: PAD, kernel: 'cubic' })
      .removeAlpha()
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pixels = SIDE * SIDE;
    const input = new Float32Array(3 * pixels);
    for (let i = 0; i < pixels; i++) {
      for (let c = 0; c < 3; c++) input[c * pixels + i] = (data[i * 3 + c] / 255 - MEAN[c]) / STD[c];
    }
    const out = await session.run({ pixel_values: new ort.Tensor('float32', input, [1, 3, SIDE, SIDE]) });
    return contrast(out.image_embeds.data);
  };
  /** @returns {Promise<number>} 0 to 100: how much the picture looks like a document */
  const score = async (file, sharp) => (await inspect(file, sharp)).score;
  return { score, inspect, release: async () => session.release?.() };
}
