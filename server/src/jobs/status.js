// Where the housekeeping jobs stand: which wait for their turn, which is running, and how each one's last run ended. It is
// saved in the settings table (key "jobs-status") because three processes need it: the app child that shows it on the admin
// page, starts a run and stops one, the server that starts the jobs child, and the jobs child that does the work.
//
//   { running: boolean, jobs: { [jobId]: { state, startedAt?, finishedAt? (timestamps, seconds), error?, note? } } }
//   state: 'waiting' (in the run, its turn has not come) | 'running' | 'stopping' (the admin pressed Stop; it ends at its next safe
//          point, jobs/control.js) | 'done' | 'failed' | 'stopped' (ended because the admin stopped it, or taken out of the run)
//
// A job that is not in `jobs` has never run. Only one run goes at a time (claimRun). The app child (Stop) and the jobs child
// (progress) can write at the same moment, so every change is one transaction that holds the write lock from the read to the write.
import { db } from '../core/db.js';
import { nowSec } from '../core/util.js';

const KEY = 'jobs-status';

const read = () => {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY);
  return row ? JSON.parse(row.value) : { running: false, jobs: {} };
};

const write = (status) =>
  db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(KEY, JSON.stringify(status));

/** Read, change and write the status as one step, safe against another process doing the same. Returns what `update` returns. */
const change = (update) => {
  db.exec('BEGIN IMMEDIATE'); // takes the write lock now: nobody else can read the old status and overwrite this change
  try {
    const status = read();
    const result = update(status);
    write(status);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
};

const now = nowSec; // the moments in the status are timestamps (seconds), like every time the database keeps

export const getJobsStatus = read;

/** Reserve a run of these jobs: they now wait for their turn. False, and nothing changes, when a run is already going. */
export const claimRun = (ids) =>
  change((status) => {
    if (status.running) return false;
    status.running = true;
    for (const id of ids) status.jobs[id] = { state: 'waiting' };
    return true;
  });

const clip = (text) => String(text).slice(0, 500);
const ended = ({ error, note, stopped } = {}) => ({
  state: error ? 'failed' : stopped ? 'stopped' : 'done',
  finishedAt: now(),
  ...(error && { error: clip(error) }),
  ...(note && { note: clip(note) }),
});

/**
 * A job of the run starts. False when it must not: it was taken out of the run meanwhile (Stop on a job that was waiting).
 * @returns {boolean}
 */
export const startJob = (id) =>
  change((status) => {
    if (status.jobs[id]?.state !== 'waiting') return false;
    status.jobs[id] = { state: 'running', startedAt: now() };
    return true;
  });

/**
 * A job of the run ends: well (with a short `note` for the admin, if it has one), because it was stopped, or with this `error`.
 * @param {string} id
 * @param {{ error?: string, note?: string, stopped?: boolean }} [result]
 */
export const endJob = (id, result) => change((status) => void (status.jobs[id] = { ...status.jobs[id], ...ended(result) }));

/** The run is over. */
export const finishRun = () => change((status) => void (status.running = false));

/**
 * The admin presses Stop. A job that still waits is taken out of the run at once; the job that is running is asked to stop
 * ('stopping') and ends at its next safe point (jobs/control.js `checkStop`), after which the run goes on with the jobs that
 * were not stopped. `ids` limits it to these jobs; every job of the run when left out.
 * @param {string[]} [ids]
 * @returns {boolean} false when there was nothing to stop
 */
export const requestStop = (ids) =>
  change((status) => {
    if (!status.running) return false;
    let any = false;
    for (const [id, job] of Object.entries(status.jobs)) {
      if (ids && !ids.includes(id)) continue;
      if (job.state === 'waiting') {
        status.jobs[id] = { state: 'stopped', finishedAt: now(), note: 'Taken out of the run before it started' };
        any = true;
      } else if (job.state === 'running') {
        job.state = 'stopping';
        any = true;
      }
    }
    return any;
  });

/** Has the admin asked this running job to stop? */
export const stopRequested = (id) => read().jobs[id]?.state === 'stopping';

/**
 * The run ended without finishing (the jobs child crashed, the server stopped during it): what was still waiting, running or
 * stopping is marked failed. Does nothing when no run is going.
 */
export const abortRun = (reason) =>
  change((status) => {
    if (!status.running) return;
    for (const job of Object.values(status.jobs)) {
      if (job.state === 'waiting' || job.state === 'running' || job.state === 'stopping') Object.assign(job, ended({ error: reason }));
    }
    status.running = false;
  });
