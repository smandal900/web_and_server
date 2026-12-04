// PARENT SIDE of the jobs child (child side: jobs-worker.js). All housekeeping jobs (jobs/index.js) run in ONE child process,
// so their file walks, database batches and ffprobe calls never hold up the server. Unlike the other children it answers no
// requests, so it does not use service.js: it is started for one run of the jobs (all of them, or the ones the admin picked)
// and exits when they are done, which gives back its memory. JOBS_CHILD=0 runs the jobs inside the server instead.
// A run is reserved before it starts (jobs/trigger.js), so startJobs is only called for a run that may go ahead.
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { logEvent } from '../core/log.js';
import { abortRun } from '../jobs/status.js';

export const JOBS_CHILD = process.env.JOBS_CHILD !== '0';

const FILE = fileURLToPath(new URL('./jobs-worker.js', import.meta.url));

let child = null; // the run in progress
let closed = false;

const warn = (message) => {
  console.warn(`[jobs] ${message}`);
  logEvent({ level: 'warn', source: 'service', section: 'jobs', message });
};

// The run ended without finishing its jobs: write that down (the child could not do it), unless the server itself is going away.
const failed = (message) => {
  warn(message);
  if (!closed) abortRun(message);
};

/** Run these (reserved) jobs in a new child process. */
function startJobsChild(ids) {
  if (child || closed) return;
  const proc = fork(FILE, ids);
  child = proc;
  console.log(`[jobs] child started (pid ${proc.pid}) to run ${ids.length ? ids.join(', ') : 'all jobs'}`);
  proc.on('error', (error) => {
    child = null;
    failed(`The jobs child could not run: ${error.message}`);
  });
  proc.on('exit', (code, signal) => {
    child = null;
    if (code !== 0 && !closed) failed(`The jobs child stopped (${signal ?? `exit code ${code}`}); run the jobs again from System settings > Jobs`);
    else if (!closed) console.log(`[jobs] child finished (pid ${proc.pid})`);
  });
}

/** Run these (reserved) jobs: in the jobs child, or here when JOBS_CHILD=0. */
export function startJobs(ids) {
  if (JOBS_CHILD) return startJobsChild(ids);
  import('../jobs/index.js')
    .then(({ runJobs }) => runJobs(ids))
    .catch((error) => failed(`The jobs could not run: ${error.message}`));
}

/** Stop a run in progress; called when the server shuts down. */
export const closeJobsChild = () => {
  closed = true;
  child?.kill();
};
