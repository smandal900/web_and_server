// Starting the housekeeping jobs: by the daily schedule (schedule.js, in the server) and on request from the admin page
// (routes/admin.js, in the app child). A run is reserved first (status.js claimRun), so only one goes at a time, whoever asks.
// Then it is started where the jobs child lives: the server registers how (setJobsStarter, server.js); a child that has no
// starter sends the server a { type: 'run-jobs' } message instead (handled in children/service.js), the way realtime/notify.js
// sends socket.io events.
import { JOBS, isJobId } from './list.js';
import { abortRun, claimRun } from './status.js';

let starter = null;

/** The server registers the function that starts an already reserved run: (ids) => void. */
export const setJobsStarter = (fn) => {
  starter = fn;
};

/**
 * Reserve a run and start it; it goes on in the background.
 * @param {string[]} [only] the jobs to run (they run in their usual order); all of them when left out
 * @returns {boolean} false when a run is already going
 */
export function requestJobs(only) {
  const ids = JOBS.map((job) => job.id).filter((id) => !only || only.includes(id));
  if (!ids.length || !claimRun(ids)) return false;
  try {
    if (starter) starter(ids);
    else if (process.send) process.send({ type: 'run-jobs', ids }, (error) => error && abortRun(error.message));
    else throw new Error('There is no server to run the jobs');
  } catch (error) {
    abortRun(error.message);
    throw error;
  }
  return true;
}

/** The server's side of the message above. */
export function startRequestedJobs(ids) {
  const known = Array.isArray(ids) ? ids.filter(isJobId) : [];
  if (!known.length) {
    // a jobs child started with no job names would run all of them. Reaching this means the app child knows jobs that this
    // (older) server does not: the run was reserved, so release it instead of leaving it waiting for ever
    abortRun('The server does not know this job: restart the server');
    return;
  }
  try {
    starter?.(known);
  } catch (error) {
    abortRun(error.message);
  }
}
