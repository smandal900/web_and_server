import { db } from './db.js';

/** A number from an environment variable: the value when it is set to a number (never negative), else the fallback. */
const envNumber = (name, fallback) => {
  const value = Number.parseFloat(process.env[name] ?? '');
  return Number.isNaN(value) ? fallback : Math.max(0, value);
};

export const DEFAULT_ADMIN_CONFIG = {
  ffmpeg: {
    accel: 'disabled',
    accelDecode: false,
    acceptedAudioCodecs: ['aac', 'mp3', 'opus'],
    acceptedContainers: ['mov', 'ogg', 'webm'],
    acceptedVideoCodecs: ['h264'],
    bframes: -1,
    cqMode: 'auto',
    crf: 28, // crf, maxBitrate and targetResolution are the 720 row of SIZE_DEFAULTS in the admin page (web/.../sections/Ffmpeg.tsx)
    gopSize: 0,
    maxBitrate: '2500k',
    preferredHwDevice: 'auto',
    preset: 'ultrafast',
    // bufferSeconds: how much of a converted video the web and Android players have ready before they start, and again after
    // they ran dry (one of STREAM_BUFFER_CHOICES; see streamBufferSeconds)
    realtime: { bufferSeconds: 20, enabled: false, resolutions: [480, 720, 1080], videoCodecs: ['h264'] },
    refs: 0,
    targetAudioCodec: 'aac',
    targetResolution: '720',
    targetVideoCodec: 'h264',
    temporalAQ: false,
    threads: 0,
    tonemap: 'hable',
    transcode: 'required',
    twoPass: false,
  },
  image: {
    preview: { format: 'webp', progressive: false, quality: 80, size: 1440 },
    // on by default (a fresh install): uploads only render the small thumbnail, a preview is made when it is first viewed
    // and deleted again when it has not been viewed for retentionDays. An admin can turn it off in the Image settings.
    previewOnDemand: { enabled: true, retentionDays: 5 },
    thumbnail: { format: 'webp', progressive: false, quality: 80, size: 250 },
  },
  // when the daily housekeeping jobs run: "HH:MM", the server's local time (jobs/schedule.js)
  jobs: { startTime: '02:00' },
  logging: { enabled: true, level: 'log' },
  machineLearning: {
    availabilityChecks: { enabled: true, interval: 30_000, timeout: 2000 },
    clip: { enabled: false, modelName: 'ViT-B-32__openai' },
    // "Review duplicates" (assets/duplicates.js): on, because the job only reads small thumbnails. maxDifference is how many of the
    // 128 fingerprint bits two photos may differ in and still count as one picture (0 = only the same, 32 = very loose).
    duplicateDetection: { enabled: true, maxDifference: 8 },
    enabled: true,
    // Face recognition runs here, in the "Recognize faces" job (faces/), not in a separate service. buffalo_s is the small
    // model made for a Raspberry Pi; buffalo_l is more exact and needs about 200 MB more memory.
    facialRecognition: {
      enabled: true,
      maxDistance: 0.5,
      minFaces: 3,
      minScore: 0.7,
      modelName: 'buffalo_s',
    },
    ocr: {
      enabled: false,
      maxResolution: 736,
      minDetectionScore: 0.5,
      minRecognitionScore: 0.8,
      modelName: 'PP-OCRv5_mobile',
    },
    urls: [],
  },
  map: {
    enabled: false,
    darkStyle: 'https://tiles.immich.cloud/v1/style/dark.json',
    lightStyle: 'https://tiles.immich.cloud/v1/style/light.json',
  },
  newVersionCheck: { channel: 'stable', enabled: false },
  oauth: {
    allowInsecureRequests: false,
    autoLaunch: false,
    autoRegister: true,
    buttonText: 'Login with OAuth',
    clientId: '',
    clientSecret: '',
    defaultStorageQuota: null,
    enabled: false,
    endSessionEndpoint: '',
    issuerUrl: '',
    mobileOverrideEnabled: false,
    mobileRedirectUri: '',
    profileSigningAlgorithm: 'none',
    prompt: '',
    roleClaim: 'immich_role',
    scope: 'openid email profile',
    signingAlgorithm: 'RS256',
    storageQuotaClaim: 'immich_quota',
    timeout: 30_000,
    tokenEndpointAuthMethod: 'client_secret_post',
  },
  passkey: { additionalDomains: [], domain: null, enabled: false },
  passwordLogin: { enabled: true },
  // The server's child processes (children/): the app child (API and web app) and the transfer child (uploads and downloads) start when
  // a request needs them and stop by themselves after idleSeconds without a request (0 = never), which gives their memory back. One
  // setting for both. The housekeeping jobs child is not in it: it exits when its run is done. The environment variables
  // TRANSFER_CHILD_IDLE_SECONDS / APP_CHILD_IDLE_SECONDS (the first one that is set) only give the starting value; what the admin saves wins.
  processes: { idleSeconds: envNumber('TRANSFER_CHILD_IDLE_SECONDS', envNumber('APP_CHILD_IDLE_SECONDS', 120)) },
  trash: { enabled: true, days: 30 },
  upload: {
    chunkSizeMiB: 10,
    // The transfer child process (children/transfer.js, the one that receives uploads): it is replaced after this many finished
    // FILES (not chunks; 0 = never). The environment variable TRANSFER_CHILD_RESTART_AFTER only sets the starting value; what the
    // admin saves wins.
    transferRestartAfter: Math.floor(envNumber('TRANSFER_CHILD_RESTART_AFTER', 10)),
  },
  user: { deleteDelay: 7 },
};

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Whether a value is a clock time like "02:00" or "23:45". */
export const isTimeOfDay = (v) => typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);

/** Deep-merge `override` onto `base`, keeping only keys that exist in `base`. */
function merge(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) return override === undefined ? base : override;
  const out = {};
  for (const key of Object.keys(base)) out[key] = merge(base[key], override[key]);
  return out;
}

/** What the admin can choose as the buffer of a converted video (System settings > FFmpeg > Buffer before playing), in seconds. */
export const STREAM_BUFFER_CHOICES = [5, 10, 15, 20, 25, 30];

/** The buffer of a converted video, in seconds: the admin's choice, or 20 when the stored value is not one of the choices. */
export const streamBufferSeconds = (c = getAdminConfig()) => {
  const value = c.ffmpeg?.realtime?.bufferSeconds;
  return STREAM_BUFFER_CHOICES.includes(value) ? value : DEFAULT_ADMIN_CONFIG.ffmpeg.realtime.bufferSeconds;
};

/** Whether a value is an allowed "restart the transfer process after N files": a whole number, 0 (never) to 1000. */
export const isTransferRestartAfter = (v) => Number.isInteger(v) && v >= 0 && v <= 1000;
/** Whether a value is an allowed "stop a child process after N idle seconds": 0 (never) to one day. */
export const isChildIdleSeconds = (v) => Number.isFinite(v) && v >= 0 && v <= 86_400;

/** Files the transfer child finishes before it is replaced (0 = never): the admin's choice, or the default when the stored value is not allowed. */
export const transferRestartAfter = (c = getAdminConfig()) =>
  isTransferRestartAfter(c.upload?.transferRestartAfter) ? c.upload.transferRestartAfter : DEFAULT_ADMIN_CONFIG.upload.transferRestartAfter;

// The idle time is asked at the end of EVERY request the app child and the transfer child answer (children/service.js), which is
// hundreds a second while a timeline loads its thumbnails, in the server's front process. So without a config at hand it is read from
// the database at most this often; a change saved by another process (the admin page saves in the app child) counts within this time.
const CHILD_IDLE_CACHE_MS = 5000;
let childIdleCache = { at: -Infinity, value: 0 };

/**
 * Seconds without a request after which a child process stops (0 = never), the same for the app child and the transfer child: the
 * admin's choice (System settings > Server processes), or the default when the stored value is not allowed.
 * @param {object} [config] a config to read it from; without one, the saved config, at most every few seconds
 */
export const childIdleSeconds = (config) => {
  const pick = (c) => (isChildIdleSeconds(c.processes?.idleSeconds) ? c.processes.idleSeconds : DEFAULT_ADMIN_CONFIG.processes.idleSeconds);
  if (config) return pick(config);
  const now = Date.now();
  if (now - childIdleCache.at >= CHILD_IDLE_CACHE_MS) childIdleCache = { at: now, value: pick(getAdminConfig()) };
  return childIdleCache.value;
};

/** Ask the database again at the next childIdleSeconds(): the admin has just saved a config in another process. */
export const forgetChildIdle = () => {
  childIdleCache.at = -Infinity;
};

/** The format new previews are saved in: 'webp' (default) or 'jpeg' (System settings > Image settings > Preview format). */
export const previewFormat = () => (getAdminConfig().image.preview.format === 'jpeg' ? 'jpeg' : 'webp');

// Face recognition used to be off, with the big model. The admin page saves the whole config, so a server that saved its settings
// once holds those old values although nobody chose them. They count as "not set", so the defaults of today (on, the small
// model) apply. The sign of such a dump is machineLearning.enabled = false, which the settings page of today never writes (it
// saves true): a setting saved after the update is kept, even when it equals the old defaults.
const OLD_FACE_DEFAULTS = { enabled: false, maxDistance: 0.5, minFaces: 3, minScore: 0.7, modelName: 'buffalo_l' };
function withoutOldFaceDefaults(stored) {
  const ml = stored?.machineLearning;
  if (ml?.enabled !== false || !isPlainObject(ml.facialRecognition) || !Object.entries(OLD_FACE_DEFAULTS).every(([key, value]) => ml.facialRecognition[key] === value)) return stored;
  const { facialRecognition: _faces, enabled: _enabled, ...rest } = ml; // both would switch the job off again
  return { ...stored, machineLearning: rest };
}

// Duplicate detection was a switch without an engine (off, with a distance for a model that was never here). The admin page saves
// the whole config, so a server that saved its settings once holds those old values although nobody chose them. They count as
// "not set": only a setting saved after the update has maxDifference, and that one is kept, whatever it is.
function withoutOldDuplicateDefaults(stored) {
  const ml = stored?.machineLearning;
  if (!isPlainObject(ml?.duplicateDetection) || ml.duplicateDetection.maxDifference !== undefined) return stored;
  const { duplicateDetection: _old, ...rest } = ml;
  return { ...stored, machineLearning: rest };
}

export function getAdminConfig() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'admin-config'").get();
  return merge(structuredClone(DEFAULT_ADMIN_CONFIG), row ? withoutOldDuplicateDefaults(withoutOldFaceDefaults(JSON.parse(row.value))) : {});
}

export function setAdminConfig(update) {
  const next = merge(structuredClone(DEFAULT_ADMIN_CONFIG), update);
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('admin-config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(JSON.stringify(next));
  childIdleCache.at = -Infinity; // this process asks the database again at once; another one within CHILD_IDLE_CACHE_MS
  return next;
}

/** Subset of the admin config visible to any logged-in user (GET /api/config). */
export function getUserConfig(c = getAdminConfig()) {
  const ml = c.machineLearning;
  return {
    ffmpeg: { realtime: { ...c.ffmpeg.realtime } },
    image: {
      preview: { size: c.image.preview.size },
      thumbnail: { size: c.image.thumbnail.size },
    },
    machineLearning: {
      clip: { enabled: ml.clip.enabled },
      duplicateDetection: { enabled: ml.duplicateDetection.enabled },
      enabled: ml.enabled,
      facialRecognition: { enabled: ml.facialRecognition.enabled, minFaces: ml.facialRecognition.minFaces },
      ocr: { enabled: ml.ocr.enabled },
    },
    map: { ...c.map },
    oauth: {
      autoLaunch: c.oauth.autoLaunch,
      buttonText: c.oauth.buttonText,
      enabled: c.oauth.enabled,
    },
    passkey: { enabled: c.passkey.enabled },
    passwordLogin: { ...c.passwordLogin },
    trash: { ...c.trash },
    user: { ...c.user },
  };
}

/** Unauthenticated config (GET /api/public/config). */
export function getPublicConfig(c = getAdminConfig()) {
  return {
    ffmpeg: { realtime: { enabled: c.ffmpeg.realtime.enabled } },
    map: { ...c.map },
    oauth: { autoLaunch: c.oauth.autoLaunch, buttonText: c.oauth.buttonText, enabled: c.oauth.enabled },
    passkey: { enabled: c.passkey.enabled },
    passwordLogin: { ...c.passwordLogin },
  };
}
