// Tells a picture of a document (a scanned page, a receipt, an ID card, a whiteboard...) from an ordinary photo.
// It uses the image half of CLIP (ViT-B/32, quantized, 89 MB), run with ONNX Runtime like the face models. CLIP puts a picture and a
// sentence in the same space, so a picture is a document when it is closer to sentences such as "a photo of a receipt" than to
// "a photo of a beach". The sentences were turned into numbers once (prompts.json; the text half of CLIP is not needed on the
// server) and the score (0 to 100) says how much closer the picture is to the best document sentence than to the best other one.
// The model file is fetched once into data/models/clip-b32/vision.onnx; copy it there by hand to work without internet.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { MODELS_DIR, loadRuntime } from '../faces/models.js';

const DIR = path.join(MODELS_DIR, 'clip-b32');
export const VISION_FILE = path.join(DIR, 'vision.onnx');
const VISION_URL = process.env.DOCUMENT_MODEL_URL || 'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/vision_model_quantized.onnx';
const MIN_BYTES = 10_000_000; // anything smaller is an error page saved by mistake
const SIDE = 224;
const MEAN = [0.48145466, 0.4578275, 0.40821073];
const STD = [0.26862954, 0.26130258, 0.27577711];

const prompts = JSON.parse(fs.readFileSync(new URL('./prompts.json', import.meta.url), 'utf8'));
const TEXTS = [...prompts.document.embeddings, ...prompts.other.embeddings];
const DOCUMENTS = prompts.document.embeddings.length;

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

  /** @returns {Promise<number>} 0 to 100: how much the picture looks like a document */
  const score = async (file, sharp) => {
    // the whole picture is squeezed into the square (no crop): a page cut off at the sides is a worse hint than a stretched one
    const { data } = await sharp(file, { failOn: 'none', sequentialRead: true })
      .rotate()
      .resize({ width: SIDE, height: SIDE, fit: 'fill', kernel: 'cubic' })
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
    const image = out.image_embeds.data;
    const norm = Math.hypot(...image);
    const logits = TEXTS.map((text) => (prompts.logitScale * text.reduce((sum, x, i) => sum + x * image[i], 0)) / norm);
    // the best-matching document sentence against the best-matching other sentence: a photo that matches nothing well is not pushed
    // towards "document" just because there are many sentences about documents
    const best = Math.max(...logits.slice(0, DOCUMENTS));
    const rest = Math.max(...logits.slice(DOCUMENTS));
    const share = 1 / (1 + Math.exp(rest - best));
    return Math.round(share * 100);
  };
  return { score, release: async () => session.release?.() };
}
