// PARENT SIDE of the transfer child (child side: transfer-worker.js). Uploads and downloads run in ONE child process (the groups
// "media" and "upload"): big files, zips and the work they cause (hashing, thumbnails, joining chunks) stay out of the server
// process. The server forwards these requests to the child (proxy.js):
//   uploads     POST /api/assets, POST /api/assets/bulk-upload-check, /api/assets/chunked/**
//   downloads   /api/download/** (zip). Single files (GET /api/assets/:id/original, .../video/playback) stay in the app child.
// The child starts on the first such request and exits after TRANSFER_CHILD_IDLE_SECONDS (default 120; 0 = never) without
// any (see service.js). TRANSFER_CHILD=0 runs these routes in the app child, or in the server (index.js).
import { fileURLToPath } from 'node:url';
import { HttpError, extractToken } from '../auth/auth.js';
import { TRANSFER_GROUPS } from '../routes/index.js';
import { proxyToChild } from './proxy.js';
import { createChildService, secondsFromEnv } from './service.js';

export const TRANSFER_CHILD = process.env.TRANSFER_CHILD !== '0';

const transfer = createChildService({
  name: 'transfer',
  file: fileURLToPath(new URL('./transfer-worker.js', import.meta.url)),
  idleSeconds: secondsFromEnv('TRANSFER_CHILD_IDLE_SECONDS', 120),
  env: { ROUTE_GROUPS: TRANSFER_GROUPS.join(',') },
});

/** Whether the transfer child answers this request. `path` is the URL path below /api. */
export function isTransferRequest(method, path) {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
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
  proxyToChild(transfer, req, res, next);
}

/** Stop the child; called when the server shuts down. */
export const closeTransferChild = () => transfer.close();
