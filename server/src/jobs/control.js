// How a running job learns that the admin pressed Stop. The admin page writes 'stopping' into the jobs status (jobs/status.js);
// a job calls checkStop() at its safe points (between two photos, two batches, two folders: wherever it can end without leaving
// anything half done) and that throws JobStopped, which jobs/index.js turns into a "Stopped" job. A job that never calls it
// runs to the end. The status is read at most every CHECK_MS, so calling this for every photo costs nothing.
import { getAdminConfig } from '../core/system-config.js';
import { setProgress, stopRequested } from './status.js';
import { uploadsBusy } from './upload-activity.js';

const CHECK_MS = 250;
const PROGRESS_MS = 1000;

/**
 * Thrown by checkStop when a file is being uploaded: the job ends at this safe point like a stopped one, but is marked 'paused', and
 * jobs/resume.js starts it again once the uploads are over. Carries what the job had done so far, like JobStopped.
 */
export class JobPaused extends Error {
  /** @param {string} [note] */
  constructor(note) {
    super('The job was paused for an upload');
    this.name = 'JobPaused';
    this.note = note;
  }
}

/** Should the jobs step aside now: the admin wants that (jobs.pauseForUploads, on unless switched off) and a file is being uploaded. */
export const pauseWanted = () => uploadsBusy() && getAdminConfig().jobs.pauseForUploads !== false;

/** Thrown by checkStop; carries what the job had done so far, for the admin to read ("Created 12 previews before it was stopped"). */
export class JobStopped extends Error {
  /** @param {string} [note] */
  constructor(note) {
    super('The job was stopped');
    this.name = 'JobStopped';
    this.note = note;
  }
}

let current = null; // the id of the job that runs now
let lastCheck = 0;
let stopping = false;
let pausing = false;
let lastProgress = 0; // when the progress was last written

/** jobs/index.js tells which job runs now (null: none). */
export function setCurrentJob(id) {
  current = id;
  lastCheck = 0;
  stopping = false;
  pausing = false;
  lastProgress = 0;
}

/**
 * Tells the admin page how far the running job is: `done` of `total` (a total of 0 shows nothing). It is written to the status at
 * most once a second, so calling it for every photo costs nothing. It is only for a job that runs: the status drops it when the
 * job ends (jobs/status.js `endJob`).
 * Do not call it while a database transaction of the job is open (the status is written in a transaction of its own).
 * @param {number} done
 * @param {number} total
 */
export function reportProgress(done, total) {
  if (!current) return;
  const time = Date.now();
  if (time - lastProgress < PROGRESS_MS) return;
  lastProgress = time;
  setProgress(current, done, total);
}

/**
 * A safe point: ends the job here when the admin asked it to stop, or pauses it while a file is being uploaded.
 * @param {() => string} [progress] what to tell the admin about the work done so far; only called when it stops or pauses
 * @throws {JobStopped | JobPaused}
 */
export function checkStop(progress) {
  if (!current) return;
  const time = Date.now();
  if (!stopping && !pausing && time - lastCheck >= CHECK_MS) {
    lastCheck = time;
    stopping = stopRequested(current);
    pausing = !stopping && pauseWanted();
  }
  if (stopping) throw new JobStopped(progress?.());
  if (pausing) throw new JobPaused(progress?.());
}
