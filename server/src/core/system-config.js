import { db } from './db.js';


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
  trash: { enabled: true, days: 30 },
  upload: { chunkSizeMiB: 10, resumeWindowMinutes: 60 },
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
