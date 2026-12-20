// The progress of a running housekeeping job ("1,234 of 5,000"): jobs/status.js keeps it only while the job runs, jobs/control.js
// limits how often it is written. Uses a database of its own (a temp folder), set before the modules that open it are loaded.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'job-progress-'));
process.env.DB_PATH = path.join(folder, 'test.db');
const status = await import('../src/jobs/status.js');
const control = await import('../src/jobs/control.js');
const { db } = await import('../src/core/db.js');

test.after(() => {
  db.close();
  fs.rmSync(folder, { recursive: true, force: true });
});

const progressOf = (id) => status.getJobsStatus().jobs[id]?.progress;
const start = (id) => {
  status.abortRun('test reset');
  assert.ok(status.claimRun([id]));
  assert.ok(status.startJob(id));
  control.setCurrentJob(id);
};

test('the first report is written at once, the ones within the next second are not', () => {
  start('faces');
  control.reportProgress(1, 100);
  assert.deepEqual(progressOf('faces'), { done: 1, total: 100 });
  control.reportProgress(2, 100);
  control.reportProgress(50, 100);
  assert.deepEqual(progressOf('faces'), { done: 1, total: 100 }); // held back: less than a second since the last write
});

test('the progress is gone when the job ends (done, stopped or failed), and a new start begins without it', () => {
  for (const result of [undefined, { stopped: true, note: 'Stopped' }, { error: 'boom' }]) {
    start('documents');
    control.reportProgress(7, 10);
    assert.deepEqual(progressOf('documents'), { done: 7, total: 10 });
    status.endJob('documents', result);
    assert.equal(progressOf('documents'), undefined);
    assert.notEqual(status.getJobsStatus().jobs.documents.state, 'running');
    status.finishRun();
  }
  assert.ok(status.claimRun(['documents']));
  assert.ok(status.startJob('documents'));
  assert.equal(progressOf('documents'), undefined);
  status.abortRun('test reset');
});

test('a run that is aborted drops the progress of the job that was running', () => {
  start('trash');
  control.reportProgress(3, 9);
  assert.deepEqual(progressOf('trash'), { done: 3, total: 9 });
  status.abortRun('the server stopped');
  assert.equal(status.getJobsStatus().jobs.trash.state, 'failed');
  assert.equal(progressOf('trash'), undefined);
});

test('progress is ignored for a job that is not running (waiting, not in the status, already ended)', () => {
  status.abortRun('test reset');
  assert.ok(status.claimRun(['places']));
  status.setProgress('places', 1, 2); // still waiting
  assert.equal(progressOf('places'), undefined);
  status.setProgress('nobody', 1, 2); // not in the status at all
  assert.equal(progressOf('nobody'), undefined);
  status.abortRun('test reset');
  status.setProgress('places', 1, 2); // ended (failed by the reset)
  assert.equal(progressOf('places'), undefined);
});

test('reportProgress does nothing while no job runs', () => {
  start('similar');
  status.endJob('similar');
  control.setCurrentJob(null);
  control.reportProgress(1, 2);
  assert.equal(progressOf('similar'), undefined);
  status.abortRun('test reset');
});
