// Starts the jobs that stepped aside for an upload (state 'paused', jobs/status.js) once the uploads are over: no upload request for
// QUIET_SECONDS (jobs/upload-activity.js), so a backup of many files, with short gaps between them, is not mistaken for the end.
// It is the server's own timer, like jobs/schedule.js: the server is the one process that is always there, and the jobs run
// (the jobs child, or scripts/run-jobs.js from cron) has already ended when it pauses. Stop on a paused job (status.js) cancels it.
import { getAdminConfig } from '../core/system-config.js';
import { pausedJobIds, getJobsStatus } from './status.js';
import { QUIET_SECONDS, uploadsQuietFor } from './upload-activity.js';

const CHECK_EVERY_MS = 15_000;

/**
 * One look: start the paused jobs when it is time. `run` is requestJobs (jobs/trigger.js).
 * @param {(ids: string[]) => boolean} run
 * @returns {boolean} whether a run was started
 */
export function resumePausedJobs(run) {
  if (getJobsStatus().running) return false; // a run is going (the admin started one): the paused jobs wait for the next look
  const ids = pausedJobIds();
  if (!ids.length) return false;
  // with the setting off nothing steps aside any more, so they need not wait for the uploads either
  if (getAdminConfig().jobs.pauseForUploads !== false && uploadsQuietFor() < QUIET_SECONDS) return false;
  console.log(`[jobs] the uploads are over: starting ${ids.join(', ')} again`);
  return run(ids);
}

/** Look every CHECK_EVERY_MS for the rest of the process's life. */
export function watchPausedJobs(run) {
  setInterval(() => {
    try {
      resumePausedJobs(run);
    } catch (error) {
      console.warn(`[jobs] could not start the paused jobs again: ${error.message}`); // the next look tries again
    }
  }, CHECK_EVERY_MS).unref();
}
