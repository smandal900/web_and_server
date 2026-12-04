// PARENT SIDE of the API child (child side: api-worker.js). Every API request that is not an upload or a download runs in
// ONE child process: login and users, albums, the timeline, search, sharing, thumbnails, the admin pages... Whatever the
// transfer child (transfer.js) does not answer is forwarded here (proxy.js). The server itself is then only a thin front:
// socket.io, /api/health, the web child and the housekeeping jobs. The child starts on the first request and exits after
// API_CHILD_IDLE_SECONDS (default 120; 0 = never) without any (see service.js). API_CHILD=0 answers these requests inside
// the server (index.js).
import { fileURLToPath } from 'node:url';
import { GROUPS } from '../routes/index.js';
import { proxyToChild } from './proxy.js';
import { createChildService, secondsFromEnv } from './service.js';
import { TRANSFER_CHILD } from './transfer.js';

export const API_CHILD = process.env.API_CHILD !== '0';

/** The router groups of the API that is not handled by the transfer child: all of them, or all but "upload". */
export const API_GROUPS = Object.keys(GROUPS).filter((group) => !(TRANSFER_CHILD && group === 'upload'));

const api = createChildService({
  name: 'api',
  file: fileURLToPath(new URL('./api-worker.js', import.meta.url)),
  idleSeconds: secondsFromEnv('API_CHILD_IDLE_SECONDS', 120),
  env: { ROUTE_GROUPS: API_GROUPS.join(',') },
});

/** Express middleware for /api: hand the request to the API child. Mount it BEFORE express.json(), after serveTransfer. */
export const serveApi = (req, res, next) => proxyToChild(api, req, res, next);

/** Stop the child; called when the server shuts down. */
export const closeApiChild = () => api.close();
