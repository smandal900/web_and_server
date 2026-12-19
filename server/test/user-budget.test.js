// The per-user request budget (src/auth/user-budget.js): the bucket itself, and which requests it leaves out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBudget, isThumbnailRequest } from '../src/auth/user-budget.js';

test('a bucket of 60 allows 60 requests at once, then says how long to wait, and refills one a second', () => {
  const charge = createBudget(60);
  for (let i = 0; i < 60; i++) assert.equal(charge('u1', 0), 0);
  assert.equal(charge('u1', 0), 1); // the 61st: wait one second
  assert.equal(charge('u2', 0), 0); // another user has a bucket of their own
  assert.equal(charge('u1', 1000), 0); // one second later one token is back
  assert.equal(charge('u1', 1000), 1);
});

test('thumbnails are not counted, everything else is', () => {
  const req = (method, path) => ({ method, path });
  assert.equal(isThumbnailRequest(req('GET', '/abc123/thumbnail')), true); // a photo (assets router, path relative to the mount)
  assert.equal(isThumbnailRequest(req('GET', '/p1/thumbnail')), true); // a person
  assert.equal(isThumbnailRequest(req('GET', '/abc123/original')), false);
  assert.equal(isThumbnailRequest(req('GET', '/abc123/video/playback')), false);
  assert.equal(isThumbnailRequest(req('GET', '/months')), false);
  assert.equal(isThumbnailRequest(req('POST', '/abc123/thumbnail')), false); // only reading is free
  assert.equal(isThumbnailRequest(req('GET', '/thumbnail-settings')), false);
});
