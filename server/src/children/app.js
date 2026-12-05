// PARENT SIDE of the app child (child side: app-worker.js). ONE child process answers the API AND the web app, by the same
// rules: every request that is not an upload or a download (login and users, albums, the timeline, search, sharing, thumbnails,
// the admin pages... and the built React app, web/build) is forwarded here (proxy.js). Whatever the transfer child (transfer.js)
// answers does not come here. The server itself is then only a thin front: socket.io, /api/health and the housekeeping jobs.
// The child starts on the first request and exits after APP_CHILD_IDLE_SECONDS (default 120; 0 = never) without any (see
// service.js). APP_CHILD=0 answers all of it inside the server (index.js).
import { fileURLToPath } from 'node:url';
import { GROUPS } from '../routes/index.js';
import { proxyToChild } from './proxy.js';
import { createChildService, secondsFromEnv } from './service.js';
import { TRANSFER_CHILD } from './transfer.js';

export const APP_CHILD = process.env.APP_CHILD !== '0';

/** The router groups of the API that is not handled by the transfer child: all of them, or all but "upload". */
export const API_GROUPS = Object.keys(GROUPS).filter((group) => !(TRANSFER_CHILD && group === 'upload'));

const app = createChildService({
  name: 'app',
  file: fileURLToPath(new URL('./app-worker.js', import.meta.url)),
  idleSeconds: secondsFromEnv('APP_CHILD_IDLE_SECONDS', 120),
  env: { ROUTE_GROUPS: API_GROUPS.join(',') },
  keepAlive: true, // many small requests (the web app's files, API calls): connections to the child are reused
});

/** Express middleware: hand the request, /api or the web app, to the app child. Mount it BEFORE express.json(), after serveTransfer. */
export const serveApp = (req, res, next) => proxyToChild(app, req, res, next);

/** Stop the child; called when the server shuts down. */
export const closeAppChild = () => app.close();
