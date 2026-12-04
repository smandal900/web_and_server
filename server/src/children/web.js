// PARENT SIDE of the web child (child side: web-worker.js). The React app (web/build) is served by a child process; the API
// and socket.io stay in the server. Requests for anything that is not /api are forwarded to the child over localhost
// (proxy.js, on kept-alive connections: the app is many small files). The child starts on the first web request and exits
// after WEB_CHILD_IDLE_SECONDS (default 120; 0 = never) without requests (see service.js). WEB_CHILD=0 serves the app inside
// the server instead (index.js).
import { fileURLToPath } from 'node:url';
import { proxyToChild } from './proxy.js';
import { createChildService, secondsFromEnv } from './service.js';

export const WEB_CHILD = process.env.WEB_CHILD !== '0';

const web = createChildService({
  name: 'web',
  file: fileURLToPath(new URL('./web-worker.js', import.meta.url)),
  idleSeconds: secondsFromEnv('WEB_CHILD_IDLE_SECONDS', 120),
  keepAlive: true,
});

/** Express middleware: hand the request to the web child. Mount it after the /api routes. */
export const serveWeb = (req, res, next) => proxyToChild(web, req, res, next);

/** Stop the child; called when the server shuts down. */
export const closeWebChild = () => web.close();
