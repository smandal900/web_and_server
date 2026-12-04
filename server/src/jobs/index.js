// The housekeeping jobs (jobs/list.js), one at a time: abandoned chunked uploads are deleted; photos with GPS but no place name
// yet (older uploads) get one from the offline list; old trash and old on-demand previews are removed. A job that fails is
// written to the error log and the next one still runs. They run in the jobs child (children/jobs-worker.js), or in the server
// (JOBS_CHILD=0), after a run was reserved (trigger.js): every job's progress is saved for the admin page (status.js).
// The admin can stop a job (control.js): it ends at its next safe point and the run goes on with the next job; a job that was
// still waiting and was stopped is skipped.
import { logEvent } from '../core/log.js';
import { JobStopped, setCurrentJob } from './control.js';
import { JOBS } from './list.js';
import { endJob, finishRun, startJob } from './status.js';

const runJob = async ({ id, name, run }) => {
  if (!startJob(id)) return; // taken out of the run while it waited
  setCurrentJob(id);
  try {
    const note = await run();
    endJob(id, { note: typeof note === 'string' ? note : undefined });
  } catch (error) {
    if (error instanceof JobStopped) {
      console.log(`[jobs] ${name} stopped`);
      endJob(id, { stopped: true, note: error.note });
    } else {
      console.warn(`[jobs] ${name} failed: ${error.message}`);
      logEvent({ level: 'warn', source: 'service', section: 'jobs', message: `${name} failed: ${error.message}` });
      endJob(id, { error: error.message });
    }
  } finally {
    setCurrentJob(null);
  }
};

/** Each job starts when the one before it has finished. `ids`: only these jobs (still in their usual order); all when left out. */
export async function runJobs(ids) {
  try {
    for (const job of JOBS) if (!ids || ids.includes(job.id)) await runJob(job);
  } finally {
    finishRun();
  }
}
