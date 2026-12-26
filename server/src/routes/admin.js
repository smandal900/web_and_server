import { Router } from 'express';
import { newId } from '../core/ids.js';
import { db } from '../core/db.js';
import { HttpError, SESSION_LIVE_SQL, hashPassword, requireAdmin, requireAuth, toUserDto } from '../auth/auth.js';
import { DEFAULT_PREFERENCES, emptyHeatmap } from './users.js';
import { toSessionDto } from './sessions.js';
import {
  DEFAULT_ADMIN_CONFIG,
  STREAM_BUFFER_CHOICES,
  getAdminConfig,
  isTimeOfDay,
  isParallelUploads,
  setAdminConfig,
} from '../core/system-config.js';
import { NOW_SQL, nowSec, wrap } from '../core/util.js';
import { listTables, readTable } from '../core/db-browser.js';
import { IMPORT_DIR } from '../core/paths.js';
import { listImportFiles } from '../assets/import-files.js';
import { JOBS, isJobId } from '../jobs/list.js';
import { getJobsStatus, requestStop } from '../jobs/status.js';
import { requestJobs } from '../jobs/trigger.js';
import { installOsSchedule, osScheduleTime } from '../jobs/os-schedule.js';

export const router = Router();
router.use(requireAuth, requireAdmin);


// --- system config ---
router.get('/config', (_req, res) => res.json(getAdminConfig()));
router.get('/config/defaults', (_req, res) => res.json(DEFAULT_ADMIN_CONFIG));
router.put('/config', async (req, res) => {
  const startTime = req.body?.jobs?.startTime;
  if (startTime !== undefined && !isTimeOfDay(startTime)) throw new HttpError(400, 'jobs.startTime must be a time like 02:00');
  const pause = req.body?.jobs?.pauseForUploads;
  if (pause !== undefined && typeof pause !== 'boolean') throw new HttpError(400, 'jobs.pauseForUploads must be true or false');
  const buffer = req.body?.ffmpeg?.realtime?.bufferSeconds;
  if (buffer !== undefined && !STREAM_BUFFER_CHOICES.includes(buffer)) {
    throw new HttpError(400, `ffmpeg.realtime.bufferSeconds must be one of ${STREAM_BUFFER_CHOICES.join(', ')}`);
  }
  const parallel = req.body?.upload?.parallelUploads;
  if (parallel !== undefined && !isParallelUploads(parallel)) {
    throw new HttpError(400, 'upload.parallelUploads must be a whole number of files from 1 to 6');
  }
  // When the system scheduler (cron, Task Scheduler) starts the jobs, its entry follows the time chosen here. It comes before the
  // save, so that when the system refuses, nothing was saved and the page still shows the time that is really used.
  if (startTime !== undefined && osScheduleTime() && startTime !== osScheduleTime()) {
    try {
      await installOsSchedule(startTime);
    } catch (error) {
      throw new HttpError(500, `The system schedule could not be moved to ${startTime}: ${error.message}`);
    }
  }
  res.json(setAdminConfig(req.body ?? {}));
});

// --- housekeeping jobs (jobs/list.js): where each one stands, and "run now" ---
const jobsView = () => {
  const { running, jobs } = getJobsStatus();
  return { running, jobs: JOBS.map(({ id, name, text }) => ({ id, name, text, state: 'idle', ...jobs[id] })) };
};

router.get('/jobs', (_req, res) => res.json(jobsView()));

// the run goes on in the background (jobs/trigger.js): the page asks for the status again until `running` is false
const runNow = (res, ids) => {
  if (!requestJobs(ids)) throw new HttpError(409, 'The jobs are already running');
  res.status(202).json(jobsView());
};
router.post('/jobs/run', (_req, res) => runNow(res));
router.post('/jobs/:id/run', (req, res) => {
  if (!isJobId(req.params.id)) throw new HttpError(404, 'Job not found');
  runNow(res, [req.params.id]);
});

// Stop: a job that waits is taken out of the run at once; the one that runs is asked to stop and ends at its next safe point
// (jobs/control.js), so the page sees it as 'stopping' for a moment. The run then goes on with the jobs that were not stopped.
const stopNow = (res, ids) => {
  if (!requestStop(ids)) throw new HttpError(409, ids ? 'This job is not running or waiting' : 'No jobs are running');
  res.json(jobsView());
};
router.post('/jobs/stop', (_req, res) => stopNow(res));
router.post('/jobs/:id/stop', (req, res) => {
  if (!isJobId(req.params.id)) throw new HttpError(404, 'Job not found');
  stopNow(res, [req.params.id]);
});

// --- maintenance ---
router.get('/integrity/summary', (_req, res) => res.json({ checksum_mismatch: 0, missing_file: 0, untracked_file: 0 }));

router.get('/database-backups', (_req, res) => res.json({ backups: [] }));

// --- the database, read-only (core/db-browser.js): every table, then the rows of one ---
router.get('/database/tables', (_req, res) => res.json({ tables: listTables(db) }));
router.get('/database/tables/:name', (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search : '';
  const table = readTable(db, req.params.name, Number.parseInt(req.query.page), Number.parseInt(req.query.size), search);
  if (!table) throw new HttpError(404, 'There is no such table');
  res.json(table);
});

// --- users ---
const getUser = (id) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!user) throw new HttpError(404, 'User not found');
  return user;
};

// --- import files (data/import-files) ---
router.get(
  '/import-files',
  wrap(async (_req, res) => res.json({ folder: IMPORT_DIR, files: await listImportFiles() })),
);

// adding one file (POST /import-files) is in admin-import.js: it runs in the transfer child, like an upload

const adminCount = () =>
  db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1 AND deleted_at IS NULL').get().n;

router.get('/users', (req, res) => {
  const withDeleted = req.query.withDeleted === 'true';
  const rows = db
    .prepare(`SELECT * FROM users ${withDeleted ? '' : 'WHERE deleted_at IS NULL'} ORDER BY created_at, rowid`)
    .all();
  res.json(rows.map(toUserDto));
});

router.post(
  '/users',
  wrap(async (req, res) => {
    const { email, name, password, isAdmin, shouldChangePassword } = req.body ?? {};
    for (const [k, v] of Object.entries({ email, name, password })) {
      if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `${k} should not be empty`);
    }
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email.trim())) {
      throw new HttpError(400, 'User exists');
    }
    const id = newId();
    db.prepare(
      'INSERT INTO users (id, cluster_group_id, email, name, password_hash, is_admin, should_change_password) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(id, id, email.trim(), name.trim(), await hashPassword(password), isAdmin ? 1 : 0, shouldChangePassword ? 1 : 0);
    res.status(201).json(toUserDto(getUser(id)));
  }),
);

router.get('/users/:id', (req, res) => res.json(toUserDto(getUser(req.params.id))));

router.put(
  '/users/:id',
  wrap(async (req, res) => {
    const user = getUser(req.params.id);
    const { email, name, password, isAdmin, shouldChangePassword } = req.body ?? {};
    if (isAdmin === false && user.is_admin && adminCount() <= 1) {
      throw new HttpError(400, 'The last admin cannot be demoted');
    }
    db.prepare(
      `UPDATE users SET email = ?, name = ?, password_hash = ?, is_admin = ?, should_change_password = ?, updated_at = ${NOW_SQL}
       WHERE id = ?`,
    ).run(
      typeof email === 'string' && email.trim() ? email.trim() : user.email,
      typeof name === 'string' && name.trim() ? name.trim() : user.name,
      typeof password === 'string' && password ? await hashPassword(password) : user.password_hash,
      isAdmin === undefined ? user.is_admin : isAdmin ? 1 : 0,
      shouldChangePassword === undefined ? user.should_change_password : shouldChangePassword ? 1 : 0,
      user.id,
    );
    res.json(toUserDto(getUser(user.id)));
  }),
);

router.delete('/users/:id', (req, res) => {
  const user = getUser(req.params.id);
  if (user.id === req.user.id) throw new HttpError(400, 'Admin users cannot delete themselves');
  if (req.body?.force) {
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  } else {
    db.prepare(`UPDATE users SET deleted_at = ${NOW_SQL}, updated_at = ${NOW_SQL} WHERE id = ?`).run(user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  }
  res.json(toUserDto(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) ?? { ...user, deleted_at: nowSec() }));
});

router.get('/users/:id/preferences', (req, res) => {
  getUser(req.params.id);
  res.json(DEFAULT_PREFERENCES);
});
router.put('/users/:id/preferences', (req, res) => {
  getUser(req.params.id);
  res.json(DEFAULT_PREFERENCES);
});
router.get('/users/:id/statistics', (req, res) => {
  getUser(req.params.id);
  res.json({ images: 0, total: 0, videos: 0 });
});
router.get('/users/:id/calendar-heatmap', (req, res) => {
  getUser(req.params.id);
  res.json(emptyHeatmap(req.query));
});
router.get('/users/:id/sessions', (req, res) => {
  const user = getUser(req.params.id);
  const rows = db.prepare(`SELECT * FROM sessions WHERE user_id = ? AND ${SESSION_LIVE_SQL} ORDER BY updated_at DESC, rowid DESC`).all(user.id);
  res.json(rows.map((s) => toSessionDto(s, null)));
});

router.post('/users/:id/restore', (req, res) => {
  const user = getUser(req.params.id);
  db.prepare(`UPDATE users SET deleted_at = NULL, updated_at = ${NOW_SQL} WHERE id = ?`).run(user.id);
  res.json(toUserDto(getUser(user.id)));
});
