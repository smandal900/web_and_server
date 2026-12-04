// CHILD SIDE, shared by api-worker.js and transfer-worker.js: an Express app with the routers of some groups (routes/index.js,
// so there is no second copy of any route). The groups come from ROUTE_GROUPS, which the parent file (api.js / transfer.js)
// sets. The server decides which requests it forwards. It opens the same SQLite database (WAL, built for several processes).
import express from 'express';
import { closeDb } from '../core/db.js';
import { apiErrorHandler, apiNotFound } from '../core/error-handler.js';
import { loadRoutes, mountRoutes } from '../routes/index.js';
import { BODY_LIMIT } from '../core/util.js';
import { logEvent } from '../core/log.js';
import { setEmitter } from '../realtime/notify.js';
import { runChildWorker } from './worker.js';

/**
 * Run this process as a route child. `name` is the section of its entries in the error log.
 * @param {string} name api | transfer
 */
export async function startRouteWorker(name) {
  const groups = (process.env.ROUTE_GROUPS || '').split(',').filter(Boolean);
  if (groups.length === 0) {
    console.error(`The ${name} worker is started by the server (children/${name}.js), not on its own.`);
    process.exit(1);
  }

  // socket.io lives in the server: events (on_upload_success) go there to be pushed to the user's tabs.
  setEmitter((userId, event, ...args) => process.send({ type: 'emit', userId, event, args }));

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: BODY_LIMIT }));
  const api = express.Router();
  mountRoutes(api, await loadRoutes(groups));
  api.use(apiNotFound);
  app.use('/api', api);
  app.use(apiErrorHandler);

  runChildWorker({
    name,
    handler: app,
    configure(server) {
      server.requestTimeout = 0; // big uploads / downloads may take long
      server.headersTimeout = 30_000;
      server.keepAliveTimeout = 1000; // the server opens a connection per request
    },
    onClose: closeDb,
    log: logEvent,
  });
}
