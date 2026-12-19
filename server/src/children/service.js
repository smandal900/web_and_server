// PARENT SIDE (runs in the server). One long-lived child process that the server starts on demand: the lifecycle shared by
// app.js and transfer.js. The matching CHILD SIDE is worker.js.
//
//  - It starts when the first request needs it. The child listens on a random localhost port and sends
//    { type: 'ready', port }.
//  - A child that has had no request for `idleSeconds` (0 = never) is stopped, which gives back its memory. The next
//    request starts a new one. A request counts as active from begin() to end(), so a long download is never cut off.
//  - A child that dies is replaced by the next request; the requests it was serving fail.
//  - With `restartAfter` the child is also replaced after that many finished files (the owner calls fileDone()), so a long run of
//    uploads that never lets it idle still gives its memory back. It is replaced the same way as an idle one: only at a moment
//    when no request is in flight, so nothing is ever cut off. Two uploads that overlap never leave such a moment by themselves, so
//    once a restart is due the NEW requests wait (ensure(), at most `holdMs`) until the running ones are over; then the child is
//    replaced and they go to the new one. If the running ones last longer (a big zip), the waiting requests go to the old child and
//    nobody waits again for `holdPauseMs`.
import http from 'node:http';
import { fork } from 'node:child_process';
import { logEvent } from '../core/log.js';
import { startRequestedJobs } from '../jobs/trigger.js';
import { emitToUser } from '../realtime/notify.js';
import { appSettings } from '../core/app-settings.js';

/** A child that has not said "ready" by then is stopped (appsettings.json children.startTimeoutSeconds). */
const START_TIMEOUT_MS = appSettings.children.startTimeoutSeconds * 1000;

/**
 * @param {{ name: string, file: string, idleSeconds: number, restartAfter?: number, holdMs?: number, holdPauseMs?: number, env?: Record<string, string>, keepAlive?: boolean }} options
 *   `idleSeconds`: stop the child after this long without a request (0 = never). `restartAfter`: replace it after this many
 *   fileDone() calls (0 = never). `holdMs`: how long a new request
 *   waits for a due restart, `holdPauseMs`: how long nobody waits after that gave up. `env` is added to the child's environment.
 *   `keepAlive` reuses connections to the child (for many small requests).
 * @returns {{ name: string, agent: http.Agent | false, ensure: (ticket?: object) => Promise<number>, begin: () => object, end: (ticket?: object) => void, fileDone: () => void, close: () => void }}
 */
export function createChildService({ name, file, idleSeconds, restartAfter = 0, holdMs = 4000, holdPauseMs = 30_000, env = {}, keepAlive = false }) {
  // false: a new connection per request. Kept alive: a connection that has been idle for 10 s is dropped here, before the child
  // (keepAliveTimeout 30 s, worker side) closes it, so a request is never sent on a connection that is closing (a POST cannot be sent again).
  const agent = keepAlive ? new http.Agent({ keepAlive: true, maxSockets: 32, timeout: 10_000 }) : false;
  let child = null; // { proc, port, stopping }, once it is ready
  let starting = null; // promise of the child that is starting
  let active = 0;
  let idleTimer;
  let idleSince = Date.now(); // when the last request ended
  let closed = false;
  let done = 0; // files the current child has finished (fileDone); a new child starts at 0
  let restartDue = false; // `restartAfter` files are done: the child goes at the next moment no request is in flight
  let held = 0; // requests (their tickets) that wait in ensure() for the restart; they are counted in `active` too but have not touched the child
  let waiters = []; // wake-ups of the held requests
  let holdTimer;
  let holdOffUntil = 0; // after a wait gave up: no new waiting until this time (ms)

  /** Let the waiting requests go on (to the new child after a restart, or to the old one when the wait gave up). */
  function release() {
    clearTimeout(holdTimer);
    holdTimer = undefined;
    const wake = waiters;
    waiters = [];
    for (const go of wake) go();
  }

  /** Something changed: swap the child when only waiting requests are left, and let them go once there is nothing to wait for. */
  function settle() {
    if (restartDue && child && active <= held) retire(finishedReason());
    if (!restartDue || !child) release();
  }

  /** Make this request wait for the restart. The ticket is how end() knows it was one of the waiting ones. */
  function hold(ticket) {
    return new Promise((resolve) => {
      ticket.held = true;
      held++;
      waiters.push(() => {
        if (ticket.held) {
          ticket.held = false;
          held--;
        }
        resolve();
      });
      holdTimer ??= setTimeout(() => {
        holdOffUntil = Date.now() + holdPauseMs; // the running requests are long: stop waiting for them, and do not ask again for a while
        release();
      }, holdMs).unref();
      settle(); // it may be the only request there is
    });
  }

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
        done = 0;
        restartDue = false;
        holdOffUntil = 0;
        console.log(`[${name}] child started (pid ${entry.proc.pid})`); // which process is which: see also nameProcess in worker.js
        resolve(entry);
      });
      entry.proc.on('error', reject);
      entry.proc.on('exit', (code, signal) => {
        clearTimeout(timer);
        if (child === entry) {
          child = null;
          release(); // requests that wait for a restart need not wait for a child that is gone
        }
        const how = signal ?? `exit code ${code}`;
        if (!entry.port) return reject(new Error(`The ${name} child stopped before it was ready (${how})`));
        if (entry.stopping || closed) {
          if (!closed) console.log(`[${name}] child stopped, ${entry.reason} (pid ${entry.proc.pid})`);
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

  // Stop the child, only while no request is in flight (`reason` goes in the log: "it was idle", "it finished 10 files"). Requests that
  // only wait for the restart (`held`) have not touched it. It leaves the slot first, so a request is never sent to a child that is on
  // its way out; the next request starts a new one.
  function retire(reason) {
    if (active > held || !child) return;
    const { proc } = child;
    child.stopping = true;
    child.reason = reason;
    child = null;
    restartDue = false;
    holdOffUntil = 0;
    proc.disconnect(); // the child finishes what it has and exits by itself when its channel closes
  }

  const stopIdle = () => retire('it was idle');
  const finishedReason = () => `it finished ${done} file${done === 1 ? '' : 's'}`;

  function watchIdle() {
    clearTimeout(idleTimer);
    const idleMs = idleSeconds * 1000;
    if (idleMs > 0 && !active && child) idleTimer = setTimeout(stopIdle, Math.max(0, idleMs - (Date.now() - idleSince))).unref();
  }

  const service = {
    name,
    agent,
    /**
     * The port of the running child; one is started when there is none. With the ticket of begin(), a request that comes while a
     * restart is due waits (see the top of this file) and gets the port of the new child.
     */
    ensure: function ensure(ticket) {
      if (closed) return Promise.reject(new Error('The server is shutting down'));
      if (ticket && child && restartDue && Date.now() >= holdOffUntil) return hold(ticket).then(() => ensure(ticket));
      return child ? Promise.resolve(child.port) : start().then((entry) => entry.port);
    },
    /** A request starts: the child must not be stopped for being idle. Call end() with the ticket it returns when it is over. */
    begin() {
      active++;
      clearTimeout(idleTimer);
      return { held: false };
    },
    end(ticket) {
      active--;
      idleSince = Date.now();
      if (ticket?.held) {
        ticket.held = false; // it left while it was waiting for the restart
        held--;
      }
      if (restartDue) settle(); // does nothing while a request that is not only waiting is still running
      else watchIdle();
    },
    /**
     * The child has finished one file (an upload that was stored, not one of its chunks). After `restartAfter` of them the child is
     * replaced, but only when no request is in flight: if one still is (this one is, until it closes), end() does it later, and the
     * requests that come meanwhile wait for it.
     */
    fileDone() {
      if (!restartAfter || !child || ++done < restartAfter) return;
      restartDue = true;
      settle();
    },
    /** Stop the child; called when the server shuts down. */
    close() {
      closed = true;
      clearTimeout(idleTimer);
      release(); // waiting requests go on and are told the server is shutting down
      if (agent) agent.destroy();
      if (child) {
        child.stopping = true;
        child.proc.kill();
      }
    },
  };
  return service;
}
