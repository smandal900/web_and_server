// Reads and checks server/appsettings.json. The file is MANDATORY: there are no built-in values behind it. A missing file, a missing
// key, a value that is not allowed, a key nobody knows (a typo) are all errors, and nothing is replaced by a guess. The code that
// uses the settings (app-settings.js) refuses to load when there is any error, and the launcher (src/index.js) then serves nothing but
// a page that lists the errors (settings-error.js).
//
// This file only reads and checks: it prints nothing, throws nothing and imports nothing of ours, so the launcher can use it before
// anything else is loaded. A key that starts with "_" is a note (JSON has no comments) and is ignored.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A whole number from `min` to `max`. */
const whole = (min, max) => ({
  expects: `a whole number from ${min} to ${max}`,
  ok: (v) => Number.isInteger(v) && v >= min && v <= max,
});

const SIZE_UNITS = { kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };
/** "1mb", "500kb", "1.5 mb" in bytes (what express.json accepts), NaN for anything else. */
const sizeBytes = (v) => {
  const m = typeof v === 'string' ? /^(\d+(?:\.\d+)?) *(kb|mb|gb)$/i.exec(v.trim()) : null;
  return m ? Number(m[1]) * SIZE_UNITS[m[2].toLowerCase()] : Number.NaN;
};
/** A size as text ("1mb") from `min` to `max`. */
const size = (min, max) => ({
  expects: `a size from "${min}" to "${max}", like "1mb"`,
  ok: (v) => sizeBytes(v) >= sizeBytes(min) && sizeBytes(v) <= sizeBytes(max),
});

/**
 * Every setting the file must hold and what it may be (the range, never a value to fall back on). What each one does:
 * server/MEMORY.md, section appsettings.json.
 */
const SCHEMA = {
  session: {
    idleMinutes: whole(2, 10_080), // at least 2: the web page tells the server it is in use at most once a minute
    rememberDays: whole(1, 400), // 400 days is the longest a browser keeps a cookie
    elevatedMinutes: whole(1, 1440),
  },
  rateLimit: {
    loginAttemptsPerIp: whole(1, 1000), // sign-in attempts one address may make inside loginWindowMinutes
    loginWindowMinutes: whole(1, 1440),
    secretAttemptsPerUser: whole(1, 1000), // password / PIN checks one signed-in user may fail inside secretWindowMinutes
    secretWindowMinutes: whole(1, 1440),
    userRequestsPerMinute: whole(60, 600_000), // how many API requests one signed-in user may make per minute (the ordinary API; the classes below are counted on their own)
    // Per kind of request (auth/route-limits.js): how many one caller may make per minute. "Address" classes count the IP, the others the signed-in user.
    anonymousPerMinute: whole(10, 600_000), // open GETs: /public/*, /server/config ... (per address)
    errorReportPerMinute: whole(1, 600_000), // POST /error-logs (per address)
    heavyPerMinute: whole(1, 600_000), // the costly searches: POST /search/smart and /search/metadata (per user)
    uploadFilesPerMinute: whole(1, 600_000), // files arriving: POST /assets, /assets/chunked, .../complete, bulk-upload-check (per user)
    uploadPiecesPerMinute: whole(1, 600_000), // the pieces of a chunked upload (per user)
    downloadPerMinute: whole(1, 600_000), // originals, video playback and zips (per user)
    adminPerMinute: whole(1, 600_000), // everything under /admin (per user)
  },
  errorLog: {
    maxEntries: whole(100, 1_000_000),
    repeatWindowSeconds: whole(0, 3600),
  },
  api: {
    jsonBodyLimit: size('100kb', '50mb'),
  },
  children: {
    startTimeoutSeconds: whole(1, 600),
    idleSeconds: whole(0, 86_400), // the app child and the transfer child stop after this long without a request, which gives their memory back (0 = never); one value for both
  },
  importFiles: {
    settleSeconds: whole(0, 3600),
  },
  places: {
    keepInMemorySeconds: whole(5, 3600),
  },
  upload: {
    chunkSizeMiB: whole(1, 100), // a file bigger than this is sent in pieces of this size (clients read it from GET /server/config); a smaller one in one request
    transferRestartAfter: whole(0, 1000), // the transfer child is replaced after this many finished FILES (the pieces of a big file do not count); 0 = never
    abandonedAfterMinutes: whole(1, 10_080), // the daily "Clean up abandoned uploads" job deletes an unfinished upload that received nothing for this long (up to one week); an upload that is receiving data is kept
  },
  download: {
    maxMiBPerSecond: whole(0, 1000), // a zip is sent no faster than this, so one big download cannot fill a small server's network and starve everything else; 0 = no limit
    chunkMiB: whole(16, 102400), // a request for a range of a zip (a download manager, a resumed download) is answered with at most this much; the client asks again for the next chunk
    maxStreams: whole(1, 64), // zips sent at the same time (they share maxMiBPerSecond); a download manager opens many connections for one zip, more than this wait their turn
    linkValidHours: whole(1, 720), // how long the link of a zip works (a download manager or a resumed download can come back to it)
  },
  memories: {
    assetsPerYear: whole(1, 200),
    yearsBack: whole(1, 60),
  },
};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNote = (key) => key.startsWith('_');
const shown = (v) => JSON.stringify(v)?.slice(0, 60);

function deepFreeze(value) {
  for (const inner of Object.values(value)) if (isObject(inner)) deepFreeze(inner);
  return Object.freeze(value);
}

/**
 * Check the text of an appsettings.json.
 * @returns {{ settings: object | null, problems: string[] }} `settings` is the frozen, complete set when the file is right, and null
 *   when there is any problem (never a partial set). Every problem is one sentence that says what is wrong.
 */
export function checkAppSettings(text) {
  let given;
  try {
    given = JSON.parse(String(text).replace(/^﻿/, '')); // a Windows editor may save a byte order mark in front
  } catch (error) {
    return { settings: null, problems: [`The file is not valid JSON: ${error.message}`] };
  }
  if (!isObject(given)) return { settings: null, problems: ['The file must hold one JSON object.'] };

  const problems = [];
  for (const section of Object.keys(given)) {
    if (!isNote(section) && !Object.hasOwn(SCHEMA, section)) problems.push(`"${section}" is not a setting section this server knows (a misspelling?).`);
  }
  const settings = {};
  for (const [section, keys] of Object.entries(SCHEMA)) {
    if (!Object.hasOwn(given, section)) {
      problems.push(`The section "${section}" is missing.`);
      continue;
    }
    const values = given[section];
    if (!isObject(values)) {
      problems.push(`"${section}" must be an object holding ${Object.keys(keys).join(', ')}.`);
      continue;
    }
    for (const key of Object.keys(values)) {
      if (!isNote(key) && !Object.hasOwn(keys, key)) problems.push(`"${section}.${key}" is not a setting this server knows (a misspelling?).`);
    }
    settings[section] = {};
    for (const [key, rule] of Object.entries(keys)) {
      if (!Object.hasOwn(values, key)) problems.push(`"${section}.${key}" is missing. It must be ${rule.expects}.`);
      else if (!rule.ok(values[key])) problems.push(`"${section}.${key}" must be ${rule.expects} (it is ${shown(values[key])}).`);
      else settings[section][key] = typeof values[key] === 'string' ? values[key].trim() : values[key];
    }
  }
  return problems.length ? { settings: null, problems } : { settings: deepFreeze(settings), problems };
}

/** The file the settings are in: server/appsettings.json, or APPSETTINGS_PATH (environment, relative to src/ like DB_PATH; the tests use it). */
export const appSettingsFile = () => path.resolve(SRC_DIR, process.env.APPSETTINGS_PATH || '../appsettings.json');

/** Read and check the file. @returns {{ file: string, settings: object | null, problems: string[] }} */
export function loadAppSettings() {
  const file = appSettingsFile();
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    const why = error.code === 'ENOENT' ? `${path.basename(file)} was not found. The server cannot run without it: put it next to .env (the copy in the repository lists every setting).` : `${path.basename(file)} cannot be read (${error.message}).`;
    return { file, settings: null, problems: [why] };
  }
  return { file, ...checkAppSettings(text) };
}

/** The errors as text for a console or a log: the file, then one line each. */
export const describeProblems = (file, problems) =>
  `The server settings are not right (${file}):\n${problems.map((p) => `  - ${p}`).join('\n')}\nFix the file, then start the server again.`;
