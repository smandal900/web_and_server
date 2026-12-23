// The housekeeping jobs step aside while a file is being uploaded and start again when the uploads are over:
// jobs/upload-activity.js (the signal), jobs/control.js (pause at a safe point), jobs/index.js (the run ends 'paused'),
// jobs/resume.js (starts the paused jobs again). Uses a database of its own (a temp folder), set before the modules that open it load.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'job-pause-'));
process.env.DB_PATH = path.join(folder, 'test.db');
const { db } = await import('../src/core/db.js');
const activity = await import('../src/jobs/upload-activity.js');
const status = await import('../src/jobs/status.js');
const control = await import('../src/jobs/control.js');
const { JOBS } = await import('../src/jobs/list.js');
const { resumePausedJobs } = await import('../src/jobs/resume.js');
const { isUploadRequest } = await import('../src/children/transfer.js');
const { setAdminConfig } = await import('../src/core/system-config.js');

test.after(() => {
  db.close();
  fs.rmSync(folder, { recursive: true, force: true });
});

const setActivity = (value) =>
  db.prepare("INSERT INTO settings (key, value) VALUES ('uploads-activity', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(value));
const ago = (seconds) => Math.floor(Date.now() / 1000) - seconds;
const reset = () => {
  status.abortRun('test reset');
  setAdminConfig({ jobs: { pauseForUploads: true } });
  setActivity({ busy: false, at: ago(3600) });
  for (const id of status.pausedJobIds()) status.requestStop([id]);
};

test('only the requests that put a file on the server count as an upload', () => {
  assert.ok(isUploadRequest('POST', '/assets'));
  assert.ok(isUploadRequest('POST', '/assets/bulk-upload-check'));
  assert.ok(isUploadRequest('POST', '/assets/chunked'));
  assert.ok(isUploadRequest('PUT', '/assets/chunked/abc/chunks/3'));
  assert.ok(isUploadRequest('POST', '/assets/chunked/abc/complete'));
  assert.ok(isUploadRequest('POST', '/admin/import-files'));
  assert.ok(!isUploadRequest('GET', '/assets/chunked/abc'));
  assert.ok(!isUploadRequest('GET', '/download/zip/0123456789abcdef0123456789abcdef0123456789abcdef'));
  assert.ok(!isUploadRequest('POST', '/download/link'));
  assert.ok(!isUploadRequest('GET', '/admin/import-files'));
});

test('busy while a request is in flight (also nested ones), quiet again when the last one ends', () => {
  reset();
  assert.equal(activity.uploadsBusy(), false);
  activity.uploadStarted();
  activity.uploadStarted();
  assert.equal(activity.uploadsBusy(), true);
  assert.equal(activity.uploadsQuietFor(), 0);
  activity.uploadEnded();
  assert.equal(activity.uploadsBusy(), true); // one is still going
  activity.uploadEnded();
  assert.equal(activity.uploadsBusy(), false);
  assert.ok(activity.uploadsQuietFor() < 5);
});

test('a "busy" that nobody refreshed any more (the server died) counts as quiet', () => {
  reset();
  setActivity({ busy: true, at: ago(120) });
  assert.equal(activity.uploadsBusy(), false);
  assert.ok(activity.uploadsQuietFor() >= 120);
});

test('checkStop pauses the running job while a file is uploaded, and not when the admin switched it off', () => {
  reset();
  status.claimRun(['faces']);
  status.startJob('faces');
  control.setCurrentJob('faces');
  control.checkStop(); // nothing is uploading
  setActivity({ busy: true, at: ago(0) });
  control.setCurrentJob('faces'); // forgets the last look (it is read at most every 250 ms)
  assert.throws(() => control.checkStop(() => 'did 5'), (error) => error instanceof control.JobPaused && error.note === 'did 5');

  setAdminConfig({ jobs: { pauseForUploads: false } });
  control.setCurrentJob('faces');
  control.checkStop(); // the setting is off: it carries on
  control.setCurrentJob(null);
  status.abortRun('test reset');
});

test('a paused job and the jobs that waited are paused, and Stop takes a paused job out for good', () => {
  reset();
  status.claimRun(['places', 'trash', 'similar']);
  status.startJob('places');
  status.endJob('places', { paused: true, note: 'Paused for an upload' });
  status.pauseWaiting();
  status.finishRun();
  assert.deepEqual(status.pausedJobIds(), ['places', 'trash', 'similar']);
  assert.equal(status.getJobsStatus().running, false);

  assert.ok(status.requestStop(['trash'])); // works with no run going
  assert.equal(status.getJobsStatus().jobs.trash.state, 'stopped');
  assert.deepEqual(status.pausedJobIds(), ['places', 'similar']);
  assert.equal(status.requestStop(['uploads']), false); // nothing to stop
  reset();
});

test('the paused jobs start again only after a quiet minute, and at once when pausing is switched off', () => {
  reset();
  status.claimRun(['places', 'trash']);
  status.pauseWaiting();
  status.finishRun();
  const started = [];
  const run = (ids) => (started.push(ids), true);

  setActivity({ busy: true, at: ago(0) });
  assert.equal(resumePausedJobs(run), false);
  setActivity({ busy: false, at: ago(20) }); // the last upload ended 20 s ago: a backup may send the next file any moment
  assert.equal(resumePausedJobs(run), false);
  setActivity({ busy: false, at: ago(61) });
  assert.equal(resumePausedJobs(run), true);
  assert.deepEqual(started, [['places', 'trash']]);

  setActivity({ busy: true, at: ago(0) });
  setAdminConfig({ jobs: { pauseForUploads: false } });
  assert.equal(resumePausedJobs(run), true);
  assert.equal(started.length, 2);

  status.claimRun(['faces']); // a run is going: nothing to start again
  assert.equal(resumePausedJobs(run), false);
  reset();
});

test('every job of the list can be paused: the ids are known to the status', () => {
  assert.ok(JOBS.length > 0);
  reset();
  status.claimRun(JOBS.map((job) => job.id));
  status.pauseWaiting();
  status.finishRun();
  assert.deepEqual(status.pausedJobIds().sort(), JOBS.map((job) => job.id).sort()); // requestJobs puts them back in their usual order
  reset();
});

test('runJobs: with an upload going no job starts and all are paused; once it is quiet the same jobs run to the end', async () => {
  const { runJobs } = await import('../src/jobs/index.js');
  reset();
  setActivity({ busy: true, at: ago(0) });
  assert.ok(status.claimRun(['places', 'trash']));
  await runJobs(['places', 'trash']);
  let now = status.getJobsStatus();
  assert.equal(now.running, false);
  assert.equal(now.jobs.places.state, 'paused');
  assert.equal(now.jobs.trash.state, 'paused');

  setActivity({ busy: false, at: ago(120) });
  const started = [];
  assert.equal(resumePausedJobs((ids) => (started.push(ids), status.claimRun(ids))), true);
  await runJobs(started[0]);
  now = status.getJobsStatus();
  assert.equal(now.jobs.places.state, 'done');
  assert.equal(now.jobs.trash.state, 'done');
  assert.equal(now.running, false);
  reset();
});
