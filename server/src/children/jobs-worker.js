// CHILD SIDE of the jobs child, started by jobs.js: runs the housekeeping jobs named on its command line (all of them when it has
// none) once (jobs/index.js), then exits. It opens the same SQLite database (WAL, built for several processes).
import { closeDb } from '../core/db.js';
import { logEvent } from '../core/log.js';
import { runJobs } from '../jobs/index.js';
import { exitOnCrash, nameProcess } from './worker.js';

if (!process.send) {
  console.error('The jobs worker is started by the server (children/jobs.js), not on its own.');
  process.exit(1);
}
nameProcess('jobs');

const end = () => {
  closeDb();
  process.exit(0);
};
// The server is gone, or is shutting down.
process.on('disconnect', end);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, end);
exitOnCrash('jobs', logEvent);

const ids = process.argv.slice(2);
await runJobs(ids.length ? ids : undefined);
end();
