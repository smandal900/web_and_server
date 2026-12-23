// The limit per kind of request (src/auth/route-limits.js): which class a URL belongs to, and what a refusal looks like.
// The database is a throwaway file: importing the auth code opens one, and this must never be the real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'route-limits-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { classify, limitByClass, CLASSES } = await import('../src/auth/route-limits.js');
const { db } = await import('../src/core/db.js');
test.after(() => {
  db.close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('every kind of request lands in its class, and the ordinary API in none', () => {
  const cases = [
    ['POST', '/assets', 'uploadFile'],
    ['POST', '/assets/', 'uploadFile'], // a closing slash
    ['post', '/ASSETS', 'uploadFile'], // any letter case
    ['POST', '/assets/bulk-upload-check', 'uploadFile'],
    ['POST', '/assets/chunked', 'uploadFile'],
    ['POST', '/assets/chunked/abc/complete', 'uploadFile'],
    ['PUT', '/assets/chunked/abc/chunks/7', 'uploadPiece'],
    ['GET', '/assets/chunked/abc', null], // asking how far an upload is: the ordinary API
    ['POST', '/download/link', 'download'],
    ['GET', '/download/zip/0123456789abcdef0123456789abcdef0123456789abcdef', 'download'],
    ['POST', '/download/info', 'download'],
    ['GET', '/assets/abc/original', 'download'],
    ['GET', '/assets/abc/video/playback', 'download'],
    ['GET', '/assets/abc/thumbnail', null], // never counted: an <img> cannot try again
    ['GET', '/assets/abc', null],
    ['POST', '/search/smart', 'heavy'],
    ['POST', '/search/metadata', 'heavy'],
    ['GET', '/search/suggestions', null], // type-ahead stays ordinary
    ['GET', '/admin/jobs', 'admin'],
    ['POST', '/admin/users', 'admin'],
    ['POST', '/error-logs', 'errorReport'],
    ['GET', '/error-logs', null], // reading them is the admin's, signed in
    ['GET', '/public/config', 'anonymous'],
    ['GET', '/server/config', 'anonymous'],
    ['GET', '/server/version', 'anonymous'],
    ['GET', '/server/storage', null], // signed in: ordinary
    ['GET', '/server/statistics', null],
    ['POST', '/auth/login', null], // its own, stricter rule (attempts.js)
    ['POST', '/auth/validateToken', null],
    ['GET', '/timeline/buckets', null],
    ['GET', '/albums', null],
  ];
  for (const [method, url, want] of cases) assert.equal(classify(method, url), want, `${method} ${url}`);
});

test('the numbers come from appsettings.json and every class has one', () => {
  for (const [name, rule] of Object.entries(CLASSES)) {
    assert.ok(Number.isInteger(rule.perMinute) && rule.perMinute > 0, name);
    assert.ok(rule.by === 'ip' || rule.by === 'user', name);
  }
});

/** Run the middleware like Express would: `next` is called with nothing (let through) or an error (refused). */
function ask(method, url, address) {
  const req = { method, path: url, headers: {}, socket: { remoteAddress: address }, query: {} };
  const headers = {};
  const res = { set: (k, v) => (headers[k] = v) };
  let outcome = 'passed';
  let error;
  limitByClass(req, res, (err) => {
    if (err) {
      outcome = 'refused';
      error = err;
    }
  });
  return { outcome, error, headers };
}

test('an address that goes over a class is refused with 429, Retry-After and RateLimit-Limit; another address is not', () => {
  const max = CLASSES.errorReport.perMinute;
  for (let i = 0; i < max; i++) assert.equal(ask('POST', '/error-logs', '10.0.0.1').outcome, 'passed', `request ${i + 1}`);
  const over = ask('POST', '/error-logs', '10.0.0.1');
  assert.equal(over.outcome, 'refused');
  assert.equal(over.error.status, 429);
  assert.ok(over.error.retryAfter >= 1);
  assert.equal(over.error.log, false); // one line of the error log a minute, not one per refusal (written by the limiter itself)
  assert.equal(over.headers['RateLimit-Limit'], String(max));
  assert.equal(ask('POST', '/error-logs', '10.0.0.2').outcome, 'passed');
  assert.equal(ask('GET', '/public/config', '10.0.0.1').outcome, 'passed'); // classes do not share a count
});

test('a class of its own does not touch the ordinary API, thumbnails, or sign-in', () => {
  for (let i = 0; i < 5; i++) {
    assert.equal(ask('GET', '/timeline/buckets', '10.0.0.9').outcome, 'passed');
    assert.equal(ask('GET', '/assets/abc/thumbnail', '10.0.0.9').outcome, 'passed');
    assert.equal(ask('POST', '/auth/login', '10.0.0.9').outcome, 'passed'); // counted by limitLoginByIp, not here
  }
});

test('an upload class counts without a valid session too, under the caller\'s address', () => {
  const max = CLASSES.uploadFile.perMinute;
  for (let i = 0; i < max; i++) assert.equal(ask('POST', '/assets', '10.0.1.1').outcome, 'passed');
  assert.equal(ask('POST', '/assets', '10.0.1.1').outcome, 'refused');
  assert.equal(ask('PUT', '/assets/chunked/x/chunks/1', '10.0.1.1').outcome, 'passed'); // the pieces have a count of their own
});
