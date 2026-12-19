// A request limit per KIND of request, counted in the long-lived front (server.js, next to limitLoginByIp) before any child starts:
// a flood of refused requests never wakes the app or transfer child and costs no memory. Every number is appsettings.json rateLimit.*.
//
//   class         what                                                    counted per      setting
//   anonymous     open GETs nobody signed in for (/public, /server/config ...)      address          anonymousPerMinute
//   errorReport   POST /error-logs (the web page reports errors, signed in or not)   address          errorReportPerMinute
//   heavy         the costly searches (POST /search/smart, /search/metadata)   user            heavyPerMinute
//   uploadFile    a file arriving: POST /assets, /assets/chunked, .../complete, bulk-upload-check   user   uploadFilesPerMinute
//   uploadPiece   one piece of a chunked upload (PUT .../chunks/:n)        user             uploadPiecesPerMinute
//   download      originals and zips (/download/**, GET /assets/:id/original, .../video/playback)   user   downloadPerMinute
//   admin         everything under /admin                                  user             adminPerMinute
//
// Everything else is the ordinary API: it is counted per user in requireAuth (user-budget.js, userRequestsPerMinute). Not counted at
// all: thumbnails (an <img> cannot try again), /api/health and /api/server/ping (answered before this runs), and sign-in, which has its
// own, stricter rule (attempts.js).
// A request that carries no valid session is counted under its address instead, in the same class. The counts are in memory on purpose:
// this only has to stop a flood, so a restart that forgives it costs nothing.
import { appSettings } from '../core/app-settings.js';
import { logEvent } from '../core/log.js';
import { HttpError, authenticate } from './auth.js';
import { clientIp } from './attempts.js';
import { createBudget, isThumbnailRequest } from './user-budget.js';

const { rateLimit } = appSettings;

/** The classes: what a refusal calls them, and how many requests a minute. `by` is who is counted. */
export const CLASSES = {
  anonymous: { what: 'requests', by: 'ip', perMinute: rateLimit.anonymousPerMinute },
  errorReport: { what: 'error reports', by: 'ip', perMinute: rateLimit.errorReportPerMinute },
  heavy: { what: 'searches', by: 'user', perMinute: rateLimit.heavyPerMinute },
  uploadFile: { what: 'uploads', by: 'user', perMinute: rateLimit.uploadFilesPerMinute },
  uploadPiece: { what: 'upload pieces', by: 'user', perMinute: rateLimit.uploadPiecesPerMinute },
  download: { what: 'downloads', by: 'user', perMinute: rateLimit.downloadPerMinute },
  admin: { what: 'administration requests', by: 'user', perMinute: rateLimit.adminPerMinute },
};

// The parts of /server that need no sign-in (the others, storage and statistics, are the ordinary API)
const OPEN_SERVER_PATHS = new Set(['/server/config', '/server/features', '/server/version', '/server/about', '/server/media-types']);

const trimSlash = (path) => (path.length > 1 ? path.replace(/\/+$/, '') : path);

/**
 * Which class a request belongs to, or null when this layer leaves it alone (the ordinary API, thumbnails, sign-in).
 * @param {string} method
 * @param {string} rawPath the path below /api, as Express gives it in req.path
 */
export function classify(method, rawPath) {
  const path = trimSlash(String(rawPath).toLowerCase()); // the router accepts any letter case and a closing slash: so does this
  const m = method.toUpperCase();
  if (m === 'GET' && /^\/assets\/[^/]+\/thumbnail$/.test(path)) return null;
  if (/^\/auth(\/|$)/.test(path)) return null; // sign-in has its own rule; the rest of /auth is the ordinary API
  if (/^\/admin(\/|$)/.test(path)) return 'admin';
  if (m === 'POST' && (path === '/search/smart' || path === '/search/metadata')) return 'heavy';
  if (path === '/error-logs') return m === 'POST' ? 'errorReport' : null; // reading them is for the admin: the ordinary API
  if (/^\/assets\/chunked\/[^/]+\/chunks\/[^/]+$/.test(path) && m === 'PUT') return 'uploadPiece';
  if (m === 'POST' && (path === '/assets' || path === '/assets/bulk-upload-check' || path === '/assets/chunked')) return 'uploadFile';
  if (m === 'POST' && /^\/assets\/chunked\/[^/]+\/complete$/.test(path)) return 'uploadFile';
  if (path === '/download' || path.startsWith('/download/')) return 'download';
  if (m === 'GET' && /^\/assets\/[^/]+\/(original|video\/playback)$/.test(path)) return 'download';
  if (m === 'GET' && (path.startsWith('/public/') || OPEN_SERVER_PATHS.has(path))) return 'anonymous';
  return null;
}

const budgets = Object.fromEntries(Object.entries(CLASSES).map(([name, c]) => [name, createBudget(c.perMinute)]));
const WARN_EVERY_MS = 60_000;
const warned = new Map(); // "class|key" -> when the last warning of the error log was written
let enabled = true;

/** Switch the limiter off (tests that hammer one route) or on again. */
export const setRouteLimitsEnabled = (on) => {
  enabled = on;
};

/** Who is counted: the signed-in user for a per-user class (their address when the session is missing or wrong), else the address. */
function whoIs(req, by) {
  if (by === 'user') {
    try {
      const row = authenticate(req);
      if (row) return `u:${row.id}`;
    } catch {
      // a database that cannot be read must not turn into a refusal for everybody: count the address
    }
  }
  return `i:${clientIp(req)}`;
}

/**
 * Express middleware for /api, mounted in server.js before the request is handed to a child (and before express.json: nothing is read).
 * A refusal is 429 with Retry-After and RateLimit-Limit (the most the class allows a minute); it is NOT one line per request in the
 * error log, only the first of each minute for each class and caller.
 */
export function limitByClass(req, res, next) {
  if (!enabled) return next();
  const name = classify(req.method, req.path);
  if (!name || isThumbnailRequest(req)) return next();
  const rule = CLASSES[name];
  const who = whoIs(req, rule.by);
  const wait = budgets[name](who);
  if (!wait) return next();

  const now = Date.now();
  const mark = `${name}|${who}`;
  if (now - (warned.get(mark) ?? 0) > WARN_EVERY_MS) {
    if (warned.size > 1000) warned.clear();
    warned.set(mark, now);
    logEvent({
      level: 'warn',
      source: 'api',
      section: 'rate-limit',
      status: 429,
      method: req.method,
      path: `/api${req.path}`,
      message: `${who} went over ${rule.perMinute} ${rule.what} a minute (class ${name}): more are refused for a while`,
    });
  }
  res.set('RateLimit-Limit', String(rule.perMinute));
  next(new HttpError(429, `Too many ${rule.what}. Try again in ${wait} second${wait === 1 ? '' : 's'}.`, { log: false, retryAfter: wait }));
}
