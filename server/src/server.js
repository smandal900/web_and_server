// Started by index.js, and only when appsettings.json is complete and right (otherwise index.js serves the list of errors instead).
// The server: a thin front. It runs socket.io (/api/socket.io) and /api/health itself, starts the housekeeping jobs in a child
// process of their own (children/jobs.js), and hands every request to one of two child processes (children/service.js): uploads /
// downloads to the transfer child (children/transfer.js), and every other request, the API and the built React app (web/build),
// to the app child (children/app.js). A child can be switched off (TRANSFER_CHILD=0, APP_CHILD=0, JOBS_CHILD=0): its work is
// then done here, or by the app child. ffmpeg / ffprobe are separate programs (media.js). No gateway.
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { closeDb } from './core/db.js'; // importing db.js creates / upgrades the database before anything else runs
import { WEB_BUILD_DIR } from './core/paths.js';
import { clearTmp } from './assets/chunk-sweep.js';
import { attachSocket } from './realtime/socket.js';
import { apiErrorHandler, apiNotFound } from './core/error-handler.js';
import { loadRoutes } from './routes/index.js';
import { BODY_LIMIT } from './core/util.js';
import { wireReplacer } from './core/wire.js';
import { logEvent } from './core/log.js';
import { limitLoginByIp } from './auth/attempts.js';
import { limitByClass } from './auth/route-limits.js';
import { enableUserBudget } from './auth/user-budget.js';
import { rejectSqlInjection } from './auth/injection-guard.js';
import { TRANSFER_CHILD, serveTransfer, trackUploads, closeTransferChild } from './children/transfer.js';
import { APP_CHILD, API_GROUPS, serveApp, closeAppChild } from './children/app.js';
import { startJobs, closeJobsChild } from './children/jobs.js';
import { verifyOsSchedule } from './jobs/os-schedule.js';
import { watchPausedJobs } from './jobs/resume.js';
import { scheduleDailyJobs } from './jobs/schedule.js';
import { abortRun } from './jobs/status.js';
import { requestJobs, setJobsStarter } from './jobs/trigger.js';
import { setEmitter } from './realtime/notify.js';

const PORT = process.env.PORT || 3000;

const app = express();
app.disable('x-powered-by');
app.set('json replacer', wireReplacer); // dates leave as seconds and yes/no values as 1/0, see core/wire.js

// First task of the server: empty tmp/ (whatever its age) before the routes load or anything listens. It only holds work in flight
// (uploads being received, frames and edits being made), and nothing is in flight yet: what is there was left by a stop or a crash.
// Done here, in the front process, never in paths.js (every child loads it).
const clearedTmp = await clearTmp();
if (clearedTmp) console.log(`Removed ${clearedTmp} leftover entr${clearedTmp === 1 ? 'y' : 'ies'} from tmp/`);

// --- API (Immich-compatible paths consumed by @immich/sdk in ../web) ---
app.get('/api/health', (req, res) => {
  const body = { status: 'ok', uptime: process.uptime() };
  if (process.env.STATUS_TOKEN && req.query.token === process.env.STATUS_TOKEN) {
    body.rssMb = +(process.memoryUsage.rss() / 1048576).toFixed(1);
  }
  res.json(body);
});
// The mobile app calls this every few seconds while it runs. Answered here, never by a child: a child that gets a request every
// 4 seconds is never idle, so it would never exit and give back its memory.
app.get('/api/server/ping', (req, res) => res.json({ res: 'pong' }));
const webBuilt = fs.existsSync(WEB_BUILD_DIR);
if (!webBuilt) console.warn(`Web build not found at ${WEB_BUILD_DIR} - serving API only.`);

// Uploads and downloads go to the transfer child, every other request (the API and the web app, web/build) to the app child. Both
// come before express.json(): the child reads the body. (With a child switched off, its routes are answered by the next one, or
// in this process.)
// Signing in is limited per address here, in the long-lived front: before any child starts and before any password is hashed.
app.use('/api/auth', limitLoginByIp);
// Every other kind of request has its own count (uploads, downloads, searches, admin, anonymous): auth/route-limits.js
app.use('/api', limitByClass);
app.use('/api', trackUploads); // tells the housekeeping jobs that a file is arriving, so they step aside (jobs/upload-activity.js)
if (TRANSFER_CHILD) app.use('/api', serveTransfer);
if (APP_CHILD) {
  app.use(serveApp);
} else {
  enableUserBudget(); // the app child does this when there is one
  app.use(express.json({ limit: BODY_LIMIT }));
  app.use('/api', rejectSqlInjection); // after express.json: it reads the body too
  const api = express.Router();
  for (const [prefix, router] of await loadRoutes(API_GROUPS)) api.use(prefix, router);
  api.use(apiNotFound);
  app.use('/api', api);
}

// --- Static SPA (web/build), when this process answers everything (APP_CHILD=0); otherwise the app child serves it ---
if (!APP_CHILD && webBuilt) {
  app.use(
    express.static(WEB_BUILD_DIR, {
      index: false,
      // Vite names files assets/<name>-<hash>.js, so they never change under the same URL.
      setHeaders: (res, file) => {
        const hashed = file.includes(`${path.sep}assets${path.sep}`);
        res.setHeader('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    }),
  );
  // Any other GET is a client-side route (/photos, /albums/123): send the app. A missing FILE (has an extension) is a real 404.
  app.get('/{*splat}', (req, res, next) => {
    if (path.extname(req.path)) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(WEB_BUILD_DIR, 'index.html'));
  });
}

app.use(apiErrorHandler);

const server = app.listen(PORT, () => console.log(`Server listening on http://localhost:${PORT}`));
server.headersTimeout = 30_000;
server.requestTimeout = 0; // big uploads / video streams may take long; Node's default (5 min) would cut them off
server.keepAliveTimeout = 5_000;
const io = attachSocket(server);
setEmitter((userId, event, ...args) => io.to(userId).emit(event, ...args)); // routes call emitToUser (notify.js)

// --- Housekeeping (jobs/index.js): once a day at the time the admin set (jobs/schedule.js), and whenever the admin presses a
// "run" button (routes/admin.js); jobs/trigger.js reserves a run and calls startJobs: the jobs child, or here when JOBS_CHILD=0.
// A run that was going when the server last stopped can never finish: it is marked as failed first. ---
setJobsStarter(startJobs);
abortRun('The server stopped while this was running');
scheduleDailyJobs(requestJobs);
watchPausedJobs(requestJobs); // jobs that stepped aside for an upload start again when the uploads are over (jobs/resume.js)
// When the system scheduler (cron, Task Scheduler) was set up to start the jobs (jobs/os-schedule.js), this timer stays quiet;
// make sure its entry is still there, or the timer takes over again.
verifyOsSchedule().catch((error) => console.warn(`[jobs] could not check the system schedule: ${error.message}`));

// --- A bug nothing caught: write it to the error log (with its stack). An unhandled rejection is logged and the server keeps
// running; an uncaught exception leaves the process in an unknown state, so it exits (let a service manager restart it). ---
const report = (title, fatal) => (error) => {
  logEvent({ level: fatal ? 'fatal' : 'error', source: 'service', section: 'server', message: `${title}: ${error?.message ?? error}`, stack: error?.stack });
  console.error(`[server] ${title}:`, error);
  if (fatal) process.exit(1);
};
process.on('uncaughtException', report('Uncaught exception', true));
process.on('unhandledRejection', report('Unhandled promise rejection', false));

let shuttingDown = false;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    setTimeout(() => process.exit(0), 4000).unref(); // never hang on open connections
    server.close(() => {
      closeTransferChild();
      closeAppChild();
      closeJobsChild();
      closeDb();
      process.exit(0);
    });
    server.closeIdleConnections?.();
  });
}
