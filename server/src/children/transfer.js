// PARENT SIDE of the transfer child (child side: transfer-worker.js). Uploads and downloads run in ONE child process (the groups
// "media" and "upload"): big files, zips and the work they cause (hashing, thumbnails, joining chunks) stay out of the server
// process. The server forwards these requests to the child (proxy.js):
//   uploads     POST /api/assets, POST /api/assets/bulk-upload-check, /api/assets/chunked/**
//   downloads   /api/download/** (zip). Single files (GET /api/assets/:id/original, .../video/playback) stay in the app child.
// The child starts on the first such request and exits after children.idleSeconds of appsettings.json (shipped 120; 0 = never; the
// same for the app child) without any (see service.js). TRANSFER_CHILD=0 runs these routes in
// the app child, or in the server (server.js).
// It is also replaced after upload.transferRestartAfter finished files (appsettings.json, shipped 10; 0 = never), so a long
// backup that never lets it idle still gives its memory back. Only files count (isFileUpload), never the chunks of a big one; the swap
// happens when no request is in flight, and the pieces of a half-received chunked upload are files in tmp/, so the next child carries
// on with them. Both numbers are read once, at start.
import { fileURLToPath } from 'node:url';
import { HttpError, extractToken } from '../auth/auth.js';
import { appSettings } from '../core/app-settings.js';
import { db } from '../core/db.js';
import { nowSec } from '../core/util.js';
import { uploadEnded, uploadStarted } from '../jobs/upload-activity.js';
import { TRANSFER_GROUPS } from '../routes/index.js';
import { proxyToChild } from './proxy.js';
import { createChildService } from './service.js';

export const TRANSFER_CHILD = process.env.TRANSFER_CHILD !== '0';

const transfer = createChildService({
  name: 'transfer',
  file: fileURLToPath(new URL('./transfer-worker.js', import.meta.url)),
  idleSeconds: appSettings.children.idleSeconds,
  restartAfter: appSettings.upload.transferRestartAfter,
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
  return p === '/assets' || p === '/admin/import-files' || /^\/assets\/chunked\/[^/]+\/complete$/.test(p);
}

/** Whether the transfer child answers this request. `path` is the URL path below /api. */
export function isTransferRequest(method, path) {
  const p = trimSlash(path);
  if (p === '/assets' || p === '/admin/import-files') return method === 'POST'; // GET /admin/import-files (the listing) stays in the app child
  if (p === '/assets/bulk-upload-check' || p === '/assets/chunked' || p.startsWith('/assets/chunked/')) return true;
  // Single files are NOT here on purpose: /assets/:id/original and /assets/:id/video/playback are answered by the app child.
  return p === '/download' || p.startsWith('/download/');
}

// Anonymous traffic is answered here with 401, so it can never start the child (and pay its memory).
// A visitor of a shared link carries the link's key instead of a login.
const hasCredentials = (req) => !!(extractToken(req) || req.query.key || req.query.slug);

// The zip of a download link (routes/downloads.js) is fetched with its token and no login, by a download manager for instance. The
// token is looked up here, in the long-lived front, so a made-up one is a 404 that never starts the child either.
const ZIP_LINK = /^\/download\/zip\/([0-9a-f]{48})$/i;
const zipLinkToken = (path) => ZIP_LINK.exec(trimSlash(path))?.[1].toLowerCase();
const zipLinkWorks = (token) => !!db.prepare('SELECT 1 FROM download_links WHERE token = ? AND expires_at > ?').get(token, nowSec());

/**
 * Whether this request is part of putting a file on the server: the upload itself, the pieces of a chunked one and its creation and
 * end, the checksum check before a backup file. Downloads and the status of a chunked upload (GET) are not.
 */
export function isUploadRequest(method, path) {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  const p = trimSlash(path);
  return p === '/assets' || p === '/admin/import-files' || p === '/assets/bulk-upload-check' || p === '/assets/chunked' || p.startsWith('/assets/chunked/');
}

/**
 * Express middleware for /api (mount it in the server, whichever process answers the upload): while an upload request is in flight the
 * housekeeping jobs step aside (jobs/upload-activity.js). Only a request with credentials counts, so anonymous traffic cannot keep them waiting.
 */
export function trackUploads(req, res, next) {
  if (isUploadRequest(req.method, req.path) && hasCredentials(req)) {
    uploadStarted();
    res.once('close', uploadEnded); // 'close' comes once, whether the answer went out or the client left
  }
  next();
}

/** Express middleware for /api. Mount it BEFORE express.json(): the child reads the body. */
export function serveTransfer(req, res, next) {
  if (!isTransferRequest(req.method, req.path)) return next();
  const zipToken = req.method === 'GET' || req.method === 'HEAD' ? zipLinkToken(req.path) : undefined;
  if (zipToken) {
    if (!zipLinkWorks(zipToken)) return next(new HttpError(404, 'This download link does not exist, has run out or has already been used. Start the download again.', { log: false }));
  } else if (!hasCredentials(req)) return next(new HttpError(401, 'Authentication required'));
  // counted when the answer has gone out and it was a success (201 stored, 200 already there): a refused or failed upload is not a file
  if (isFileUpload(req.method, req.path)) res.once('finish', () => res.statusCode < 300 && transfer.fileDone());
  proxyToChild(transfer, req, res, next);
}

/** Stop the child; called when the server shuts down. */
export const closeTransferChild = () => transfer.close();
