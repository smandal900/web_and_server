// CHILD SIDE (runs in the child process). What every serving child has in common, whatever it serves (the entries are web-worker.js,
// and api-worker.js / transfer-worker.js through route-worker.js; jobs-worker.js serves nothing and only uses exitOnCrash): an HTTP server on a random localhost port, the `ready`
// message to the server, and a clean end. The matching PARENT SIDE is service.js.
import http from 'node:http';

/**
 * Give this child a name a process list shows: `photo:api`, `photo:transfer`, `photo:web`, `photo:jobs` (top, htop, `ps`, systemd), where
 * they would all be plain "node". The prefix is short on purpose: the kernel keeps 15 characters of the name (`top`), and
 * "photo:transfer" is 14.
 *  - Not on Windows: there the title only renames the console window every process of the server shares, and Task Manager ignores
 *    it. The Command line column of its Details tab shows the worker file (api-worker.js ...), and the server logs each child's pid.
 *  - Only children: the main server keeps `node src/index.js`, which deploy/pi-fresh-install.sh finds with `pkill -f`.
 * @param {string} name web | transfer | api | jobs
 */
export function nameProcess(name, { platform = process.platform, target = process } = {}) {
  if (platform !== 'win32') target.title = `photo:${name}`;
}

/**
 * Run this process as a child of the server.
 * @param {object} options
 * @param {string} options.name the child's name: web | transfer | api (the section of its entries in the error log)
 * @param {import('node:http').RequestListener} options.handler an Express app or a plain request listener
 * @param {(server: http.Server) => void} [options.configure] set the timeouts of the server
 * @param {() => void} [options.onClose] free what the child opened (the database), when the server has closed
 * @param {(entry: object) => void} [options.log] writes a crash to the error log; it is optional so that a child that never
 *   imports the database (web) stays small, and its crash only goes to the console
 */
export function runChildWorker({ name, handler, configure, onClose, log }) {
  if (!process.send) {
    console.error(`The ${name} worker is started by the server (children/${name}.js), not on its own.`);
    process.exit(1);
  }
  nameProcess(name);

  const server = http.createServer(handler);
  configure?.(server);
  server.listen(0, '127.0.0.1', () => process.send({ type: 'ready', port: server.address().port }));

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(0), 4000).unref(); // never hang on a slow transfer
    server.close(() => {
      onClose?.();
      process.exit(0);
    });
    server.closeIdleConnections?.();
  };
  // The server is gone, or stopped this child because it was idle.
  process.on('disconnect', shutdown);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, shutdown);

  exitOnCrash(name, log);
}

/**
 * A bug nothing caught: write it to the error log, then end this process; the server starts a new one when it needs one.
 * @param {string} name the child's name
 * @param {(entry: object) => void} [log] see runChildWorker
 */
export function exitOnCrash(name, log) {
  for (const event of ['uncaughtException', 'unhandledRejection']) {
    process.on(event, (error) => {
      log?.({ level: 'fatal', source: 'service', section: name, message: `${event}: ${error?.message ?? error}`, stack: error?.stack });
      console.error(`[${name}-worker] ${event}:`, error);
      process.exit(1);
    });
  }
}
