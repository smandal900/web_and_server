#!/usr/bin/env node
// Runs the housekeeping jobs once and exits. This is what the system scheduler starts every day (cron on Linux, Task Scheduler on
// Windows; scripts/jobs-schedule.js sets it up, src/jobs/os-schedule.js is the code). It can also be run by hand:
//
//   node scripts/run-jobs.js [jobId ...]       all jobs, or only the ones named (ids: src/jobs/list.js)
//
// It works like the jobs child the server forks (children/jobs-worker.js): it reserves the run in the database (jobs/status.js), so
// only one run goes at a time, and the admin page shows its progress and can stop it. Unlike the child it needs no running server.
// A run that is cut off for good (power loss, the PC shut down) stays marked as running until the server starts: it clears it then.
import './load-env.js';
import { nameProcess } from '../src/children/worker.js';
import { closeDb } from '../src/core/db.js';
import { logEvent } from '../src/core/log.js';
import { runJobs } from '../src/jobs/index.js';
import { JOBS, isJobId } from '../src/jobs/list.js';
import { abortRun, claimRun } from '../src/jobs/status.js';

nameProcess('jobs');
const stamp = () => new Date().toISOString();

const wanted = process.argv.slice(2);
const unknown = wanted.filter((id) => !isJobId(id));
if (unknown.length) {
  console.error(`Unknown job: ${unknown.join(', ')}. The jobs are: ${JOBS.map((job) => job.id).join(', ')}`);
  process.exit(2);
}
const ids = JOBS.map((job) => job.id).filter((id) => !wanted.length || wanted.includes(id));

if (!claimRun(ids)) {
  console.log(`${stamp()} A run is already going: nothing to do.`);
  closeDb();
  process.exit(0);
}

// From here on the run is reserved: whatever ends this process must say so, or the page would show it running for ever.
const giveUp = (reason) => {
  try {
    abortRun(reason);
  } finally {
    closeDb();
    process.exit(1);
  }
};
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => giveUp(`The jobs run was ended (${sig})`));
for (const event of ['uncaughtException', 'unhandledRejection']) {
  process.on(event, (error) => {
    logEvent({ level: 'fatal', source: 'service', section: 'jobs', message: `${event}: ${error?.message ?? error}`, stack: error?.stack });
    console.error(`[jobs] ${event}:`, error);
    giveUp(`The jobs run crashed: ${error?.message ?? error}`);
  });
}

console.log(`${stamp()} Jobs start: ${ids.join(', ')}`);
await runJobs(ids); // a job that fails is written to the error log and the next one still runs
closeDb();
console.log(`${stamp()} Jobs finished`);
