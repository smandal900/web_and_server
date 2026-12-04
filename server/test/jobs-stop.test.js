import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-stop-test-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { closeDb, db } = await import('../src/core/db.js');
const status = await import('../src/jobs/status.js');
const { JobStopped, checkStop, setCurrentJob } = await import('../src/jobs/control.js');

after(() => {
  closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  db.prepare("DELETE FROM settings WHERE key = 'jobs-status'").run();
  setCurrentJob(null);
});
const state = (id) => status.getJobsStatus().jobs[id]?.state;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('stopping jobs', () => {
  it('takes a waiting job out of the run, so it never starts', () => {
    assert.ok(status.claimRun(['a', 'b']));
    assert.ok(status.requestStop(['b']));
    assert.equal(state('b'), 'stopped');
    assert.match(status.getJobsStatus().jobs.b.note, /Taken out of the run/);
    assert.equal(status.startJob('b'), false);
    assert.equal(status.startJob('a'), true);
    assert.equal(state('a'), 'running');
  });
  it('asks the running job to stop, which ends it as stopped with what it had done', () => {
    status.claimRun(['a']);
    status.startJob('a');
    assert.ok(status.requestStop(['a']));
    assert.equal(state('a'), 'stopping');
    assert.equal(status.stopRequested('a'), true);
    setCurrentJob('a');
    assert.throws(() => checkStop(() => 'Created 3 previews'), (error) => error instanceof JobStopped && error.note === 'Created 3 previews');
    status.endJob('a', { stopped: true, note: 'Created 3 previews' });
    const job = status.getJobsStatus().jobs.a;
    assert.equal(job.state, 'stopped');
    assert.equal(job.note, 'Created 3 previews');
    assert.ok(job.startedAt && job.finishedAt);
  });
  it('stops everything of the run at once: the waiting are removed, the running one stops', () => {
    status.claimRun(['a', 'b', 'c']);
    status.startJob('a');
    assert.ok(status.requestStop());
    assert.deepEqual(['a', 'b', 'c'].map(state), ['stopping', 'stopped', 'stopped']);
  });
  it('has nothing to stop when no run goes, or the job is not in it', () => {
    assert.equal(status.requestStop(), false);
    status.claimRun(['a']);
    assert.equal(status.requestStop(['zzz']), false);
    status.endJob('a');
    status.finishRun();
    assert.equal(status.requestStop(['a']), false);
  });
  it('checkStop does nothing until the admin asks, and notices within a quarter of a second', async () => {
    status.claimRun(['a']);
    status.startJob('a');
    setCurrentJob('a');
    assert.doesNotThrow(() => checkStop());
    status.requestStop(['a']);
    await sleep(300);
    assert.throws(() => checkStop(), JobStopped);
  });
  it('a job that finishes before it looks is simply done', () => {
    status.claimRun(['a']);
    status.startJob('a');
    status.requestStop(['a']);
    status.endJob('a', { note: 'all done' });
    assert.equal(state('a'), 'done');
  });
  it('a crash during a stop marks the job failed, like any other', () => {
    status.claimRun(['a', 'b']);
    status.startJob('a');
    status.requestStop(['a']);
    status.abortRun('The jobs child stopped');
    assert.equal(state('a'), 'failed');
    assert.equal(state('b'), 'failed');
    assert.equal(status.getJobsStatus().running, false);
  });
  it('a new run starts clean after a stopped one', () => {
    status.claimRun(['a']);
    status.requestStop();
    status.finishRun();
    assert.ok(status.claimRun(['a']));
    assert.equal(state('a'), 'waiting');
  });
});
