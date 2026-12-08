// The two neural networks behind face recognition, run with ONNX Runtime (the `onnxruntime-node` package):
//   detection    finds the faces in a picture and five landmarks on each (eyes, nose, mouth corners)
//   recognition  turns an aligned face into 512 numbers; the same person gives numbers that point the same way
// They are the models Immich uses (`buffalo_s` by default: 2.5 MB + 13 MB, made for a small computer; `buffalo_l` is more exact
// and ten times bigger). The files are fetched once into `data/models/<name>/` the first time the job needs them; copy them
// there by hand to work without internet. Nothing else leaves the server: no photo is ever sent anywhere.
//
// Only the jobs child loads this: onnxruntime is imported when a session is opened, never at start-up, and `release()` frees
// the models' memory when the job is done.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DATA_DIR } from '../core/paths.js';

export const MODELS_DIR = path.join(DATA_DIR, 'models');
const BASE_URL = (process.env.FACE_MODELS_URL || 'https://huggingface.co/immich-app').replace(/\/$/, '');
const KINDS = ['detection', 'recognition'];
const MIN_BYTES = 1_000_000; // a real model is megabytes; anything smaller is an error page saved by mistake

/** Where a model name is allowed to point: a folder name, not a path. */
const safeName = (name) => (/^[\w.-]+$/.test(name) ? name : 'buffalo_s');

export const modelFile = (name, kind) => path.join(MODELS_DIR, safeName(name), kind, 'model.onnx');

async function download(url, file) {
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15 * 60_000) });
  if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.part`;
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(part));
  if (fs.statSync(part).size < MIN_BYTES) {
    fs.rmSync(part, { force: true });
    throw new Error(`${url} did not return a model`);
  }
  fs.renameSync(part, file); // whole or not at all
}

/** Fetches the model files that are not on disk yet. */
export async function ensureModelFiles(name) {
  for (const kind of KINDS) {
    const file = modelFile(name, kind);
    if (fs.existsSync(file) && fs.statSync(file).size >= MIN_BYTES) continue;
    const url = `${BASE_URL}/${safeName(name)}/resolve/main/${kind}/model.onnx`;
    try {
      console.log(`[faces] downloading ${kind} model of ${safeName(name)}`);
      await download(url, file);
    } catch (error) {
      throw new Error(`The ${kind} model of "${safeName(name)}" is missing and could not be downloaded (${error.message}). Download it by hand to ${file}`);
    }
  }
}

let runtime;
/** onnxruntime-node, imported on first use. It is a normal dependency, but a server that does not run the job never loads it. */
export async function loadRuntime() {
  if (runtime) return runtime;
  try {
    const module = await import('onnxruntime-node');
    runtime = module.default?.InferenceSession ? module.default : module;
  } catch (error) {
    throw new Error(`onnxruntime-node cannot be loaded (${error.message}). Run "npm install" in the server folder.`);
  }
  return runtime;
}

/**
 * Opens both models. The caller must `release()` the result.
 * @returns {Promise<{ name: string, ort: any, detector: any, recognizer: any, release: () => Promise<void> }>}
 */
export async function openFaceModels(name) {
  const modelName = safeName(name);
  await ensureModelFiles(modelName);
  const ort = await loadRuntime();
  // Few threads, and no pool of spare memory: the Pi has 1 GB and the web server must stay responsive while this runs.
  const options = {
    executionProviders: ['cpu'],
    intraOpNumThreads: Number(process.env.FACE_THREADS) || 2,
    interOpNumThreads: 1,
    graphOptimizationLevel: 'all',
    enableCpuMemArena: false,
    enableMemPattern: false,
    logSeverityLevel: 3,
  };
  const detector = await ort.InferenceSession.create(modelFile(modelName, 'detection'), options);
  const recognizer = await ort.InferenceSession.create(modelFile(modelName, 'recognition'), options);
  return {
    name: modelName,
    ort,
    detector,
    recognizer,
    release: async () => {
      await Promise.allSettled([detector.release?.(), recognizer.release?.()]);
    },
  };
}
