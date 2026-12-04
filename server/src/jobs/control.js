// How a running job learns that the admin pressed Stop. The admin page writes 'stopping' into the jobs status (jobs/status.js);
// a job calls checkStop() at its safe points (between two photos, two batches, two folders: wherever it can end without leaving
// anything half done) and that throws JobStopped, which jobs/index.js turns into a "Stopped" job. A job that never calls it
// runs to the end. The status is read at most every CHECK_MS, so calling this for every photo costs nothing.
import { stopRequested } from './status.js';

const CHECK_MS = 250;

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

/** jobs/index.js tells which job runs now (null: none). */
export function setCurrentJob(id) {
  current = id;
  lastCheck = 0;
  stopping = false;
}

/**
 * A safe point: ends the job here when the admin asked it to stop.
 * @param {() => string} [progress] what to tell the admin about the work done so far; only called when it stops
 * @throws {JobStopped}
 */
export function checkStop(progress) {
  if (!current) return;
  const time = Date.now();
  if (!stopping && time - lastCheck >= CHECK_MS) {
    lastCheck = time;
    stopping = stopRequested(current);
  }
  if (stopping) throw new JobStopped(progress?.());
}
