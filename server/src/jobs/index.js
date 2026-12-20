// The housekeeping jobs (jobs/list.js), one at a time: abandoned chunked uploads are deleted; photos with GPS but no place name
// yet (older uploads) get one from the offline list; old trash and old on-demand previews are removed. A job that fails is
// written to the error log and the next one still runs. They run in the jobs child (children/jobs-worker.js), or in the server
// (JOBS_CHILD=0), after a run was reserved (trigger.js): every job's progress is saved for the admin page (status.js).
// The admin can stop a job (control.js): it ends at its next safe point and the run goes on with the next job; a job that was
// still waiting and was stopped is skipped.
// While a file is being uploaded the jobs step aside (control.js, upload-activity.js): the job that runs ends at its next safe point
// as 'paused', the jobs that still wait are paused too, and the run ends. jobs/resume.js starts them again when the uploads are over.
import { logEvent } from '../core/log.js';
import { JobPaused, JobStopped, pauseWanted, setCurrentJob } from './control.js';
import { JOBS } from './list.js';
import { endJob, finishRun, pauseWaiting, startJob } from './status.js';

/** @returns {Promise<boolean>} true when the job stepped aside for an upload (the rest of the run must wait too) */
const runJob = async ({ id, name, run }) => {
  if (!startJob(id)) return false; // taken out of the run while it waited
  setCurrentJob(id);
  try {
    const note = await run();
    endJob(id, { note: typeof note === 'string' ? note : undefined });
  } catch (error) {
    if (error instanceof JobPaused) {
      console.log(`[jobs] ${name} paused for an upload`);
      // the jobs word their note for a stop ("... before it was stopped"); the admin page says by itself that it is paused
      endJob(id, { paused: true, note: error.note?.replace('before it was stopped', 'before it paused') });
      return true;
    }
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
  return false;
};

/** Each job starts when the one before it has finished. `ids`: only these jobs (still in their usual order); all when left out. */
export async function runJobs(ids) {
  try {
    for (const job of JOBS) {
      if (ids && !ids.includes(job.id)) continue;
      // checked before the job starts, so a job that loads a model first does not load it for nothing
      if (pauseWanted() || (await runJob(job))) {
        pauseWaiting();
        break;
      }
    }
  } finally {
    finishRun();
  }
}
