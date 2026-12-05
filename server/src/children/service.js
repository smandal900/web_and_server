// PARENT SIDE (runs in the server). One long-lived child process that the server starts on demand: the lifecycle shared by
// app.js and transfer.js. The matching CHILD SIDE is worker.js.
//
//  - It starts when the first request needs it. The child listens on a random localhost port and sends
//    { type: 'ready', port }.
//  - A child that has had no request for `idleSeconds` (0 = never) is stopped, which gives back its memory. The next
//    request starts a new one. A request counts as active from begin() to end(), so a long download is never cut off.
//  - A child that dies is replaced by the next request; the requests it was serving fail.
import http from 'node:http';
import { fork } from 'node:child_process';
import { logEvent } from '../core/log.js';
import { startRequestedJobs } from '../jobs/trigger.js';
import { emitToUser } from '../realtime/notify.js';

const START_TIMEOUT_MS = 10_000;

/** Seconds from an environment variable (default when it is missing or not a number; never negative). */
export const secondsFromEnv = (name, fallback) => {
  const value = Number.parseFloat(process.env[name] ?? '');
  return Number.isNaN(value) ? fallback : Math.max(0, value);
};

/**
 * @param {{ name: string, file: string, idleSeconds: number, env?: Record<string, string>, keepAlive?: boolean }} options
 *   `env` is added to the child's environment. `keepAlive` reuses connections to the child (for many small requests).
 * @returns {{ name: string, agent: http.Agent | false, ensure: () => Promise<number>, begin: () => void, end: () => void, close: () => void }}
 */
export function createChildService({ name, file, idleSeconds, env = {}, keepAlive = false }) {
  const idleMs = idleSeconds * 1000;
  // false: a new connection per request. Kept alive: a connection that has been idle for 10 s is dropped here, before the child
  // (keepAliveTimeout 30 s, worker side) closes it, so a request is never sent on a connection that is closing (a POST cannot be sent again).
  const agent = keepAlive ? new http.Agent({ keepAlive: true, maxSockets: 32, timeout: 10_000 }) : false;
  let child = null; // { proc, port, stopping }, once it is ready
  let starting = null; // promise of the child that is starting
  let active = 0;
  let idleTimer;
  let closed = false;

  function start() {
    starting ??= new Promise((resolve, reject) => {
      const entry = { proc: fork(file, { env: { ...process.env, ...env } }), port: 0, stopping: false };
      const timer = setTimeout(() => entry.proc.kill(), START_TIMEOUT_MS);
      entry.proc.on('message', (message) => {
        // socket.io lives in this process: a child that wants to push an event to a user's tabs sends it here
        if (message?.type === 'emit') return emitToUser(message.userId, message.event, ...message.args);
        // the jobs child lives in this process: the app child asks for a run the admin started (jobs/trigger.js)
        if (message?.type === 'run-jobs') return startRequestedJobs(message.ids);
        if (message?.type !== 'ready' || entry.port) return;
        clearTimeout(timer);
        entry.port = message.port;
        child = entry;
        console.log(`[${name}] child started (pid ${entry.proc.pid})`); // which process is which: see also nameProcess in worker.js
        resolve(entry);
      });
      entry.proc.on('error', reject);
      entry.proc.on('exit', (code, signal) => {
        clearTimeout(timer);
        if (child === entry) child = null;
        const how = signal ?? `exit code ${code}`;
        if (!entry.port) return reject(new Error(`The ${name} child stopped before it was ready (${how})`));
        if (entry.stopping || closed) {
          if (!closed) console.log(`[${name}] child stopped, it was idle (pid ${entry.proc.pid})`);
          return;
        }
        const message = `The ${name} child stopped (${how}); a new one starts on the next request`;
        console.warn(`[${name}] ${message}`);
        logEvent({ level: 'warn', source: 'service', section: name, message });
      });
    }).finally(() => {
      starting = null;
    });
    return starting;
  }

  // Stop an idle child. It leaves the slot first, so a request is never sent to a child that is on its way out.
  function stopIdle() {
    if (active || !child) return;
    const { proc } = child;
    child.stopping = true;
    child = null;
    proc.disconnect(); // the child finishes what it has and exits by itself when its channel closes
  }

  function watchIdle() {
    clearTimeout(idleTimer);
    if (idleMs > 0 && !active && child) idleTimer = setTimeout(stopIdle, idleMs).unref();
  }

  return {
    name,
    agent,
    /** The port of the running child; one is started when there is none. */
    ensure: () => (closed ? Promise.reject(new Error('The server is shutting down')) : child ? Promise.resolve(child.port) : start().then((entry) => entry.port)),
    /** A request starts: the child must not be stopped for being idle. Call end() when it is over. */
    begin() {
      active++;
      clearTimeout(idleTimer);
    },
    end() {
      active--;
      watchIdle();
    },
    /** Stop the child; called when the server shuts down. */
    close() {
      closed = true;
      clearTimeout(idleTimer);
      if (agent) agent.destroy();
      if (child) {
        child.stopping = true;
        child.proc.kill();
      }
    },
  };
}
