// PARENT SIDE of the transfer child (child side: transfer-worker.js). Uploads and downloads run in ONE child process (the groups
// "media" and "upload"): big files, zips and the work they cause (hashing, thumbnails, joining chunks) stay out of the server
// process. The server forwards these requests to the child (proxy.js):
//   uploads     POST /api/assets, POST /api/assets/bulk-upload-check, /api/assets/chunked/**
//   downloads   /api/download/** (zip). Single files (GET /api/assets/:id/original, .../video/playback) stay in the app child.
// The child starts on the first such request and exits after the admin setting processes.idleSeconds (System settings > Server
// processes, default 120; 0 = never; the same for the app child) without any (see service.js). TRANSFER_CHILD=0 runs these routes in
// the app child, or in the server (index.js).
// It is also replaced after upload.transferRestartAfter finished files (System settings > Uploads, default 10; 0 = never), so a long
// backup that never lets it idle still gives its memory back. Only files count (isFileUpload), never the chunks of a big one; the swap
// happens when no request is in flight, and the pieces of a half-received chunked upload are files in tmp/, so the next child carries
// on with them. Both settings are read when they are needed (core/system-config.js); the environment variables
// TRANSFER_CHILD_IDLE_SECONDS / APP_CHILD_IDLE_SECONDS and TRANSFER_CHILD_RESTART_AFTER only give the starting values.
import { fileURLToPath } from 'node:url';
import { HttpError, extractToken } from '../auth/auth.js';
import { childIdleSeconds, transferRestartAfter } from '../core/system-config.js';
import { TRANSFER_GROUPS } from '../routes/index.js';
import { proxyToChild } from './proxy.js';
import { createChildService } from './service.js';

export const TRANSFER_CHILD = process.env.TRANSFER_CHILD !== '0';

const transfer = createChildService({
  name: 'transfer',
  file: fileURLToPath(new URL('./transfer-worker.js', import.meta.url)),
  idleSeconds: childIdleSeconds,
  restartAfter: transferRestartAfter,
  env: { ROUTE_GROUPS: TRANSFER_GROUPS.join(',') },
});

/** The path without a trailing slash (a lone "/" stays). */
const trimSlash = (path) => (path.length > 1 ? path.replace(/\/+$/, '') : path);

/**
 * Whether this request stores a whole file: a single upload (POST /assets) or the end of a chunked one (POST /assets/chunked/:id/complete).
 * The pieces of a chunked upload (PUT .../chunks/:n), its creation and the checksum checks are not files.
 */
export function isFileUpload(method, path) {
  if (method !== 'POST') return false;
  const p = trimSlash(path);
  return p === '/assets' || /^\/assets\/chunked\/[^/]+\/complete$/.test(p);
}

/** Whether the transfer child answers this request. `path` is the URL path below /api. */
export function isTransferRequest(method, path) {
  const p = trimSlash(path);
  if (p === '/assets') return method === 'POST';
  if (p === '/assets/bulk-upload-check' || p === '/assets/chunked' || p.startsWith('/assets/chunked/')) return true;
  // Single files are NOT here on purpose: /assets/:id/original and /assets/:id/video/playback are answered by the app child.
  return p === '/download' || p.startsWith('/download/');
}

// Anonymous traffic is answered here with 401, so it can never start the child (and pay its memory).
// A visitor of a shared link carries the link's key instead of a login.
const hasCredentials = (req) => !!(extractToken(req) || req.query.key || req.query.slug);

/** Express middleware for /api. Mount it BEFORE express.json(): the child reads the body. */
export function serveTransfer(req, res, next) {
  if (!isTransferRequest(req.method, req.path)) return next();
  if (!hasCredentials(req)) return next(new HttpError(401, 'Authentication required'));
  // counted when the answer has gone out and it was a success (201 stored, 200 already there): a refused or failed upload is not a file
  if (isFileUpload(req.method, req.path)) res.once('finish', () => res.statusCode < 300 && transfer.fileDone());
  proxyToChild(transfer, req, res, next);
}

/** Stop the child; called when the server shuts down. */
export const closeTransferChild = () => transfer.close();
