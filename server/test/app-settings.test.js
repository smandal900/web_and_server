// The checks of appsettings.json (src/core/app-settings-check.js): the shipped file is complete and right, and every setting refuses
// what it must refuse. The three settings that moved here from the admin page (upload.chunkSizeMiB, upload.transferRestartAfter,
// children.idleSeconds) are covered edge by edge.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkAppSettings } from '../src/core/app-settings-check.js';

const shipped = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../appsettings.json', import.meta.url)), 'utf8'));
const check = (change) => {
  const s = structuredClone(shipped);
  change?.(s);
  return checkAppSettings(JSON.stringify(s));
};
const refuses = (change, mention) => {
  const r = check(change);
  assert.equal(r.settings, null);
  assert.ok(r.problems.some((p) => p.includes(mention)), `${mention} in ${JSON.stringify(r.problems)}`);
};
const accepts = (change) => {
  const r = check(change);
  assert.deepEqual(r.problems, []);
  assert.ok(r.settings);
};

test('the shipped appsettings.json is complete and right, with the moved settings at their old defaults', () => {
  const r = check();
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.settings.upload, { chunkSizeMiB: 10, transferRestartAfter: 10 });
  assert.equal(r.settings.children.idleSeconds, 120);
  assert.deepEqual(r.settings.download, { maxMiBPerSecond: 5, chunkMiB: 1024, maxStreams: 16, linkValidHours: 10 });
  assert.ok(Object.isFrozen(r.settings.upload));
});

test('download: speed 0 (no limit) to 1000, chunk 16 to 102400, streams 1 to 64, link hours 1 to 720', () => {
  for (const v of [0, 5, 1000]) accepts((s) => (s.download.maxMiBPerSecond = v));
  for (const v of [-1, 1001, 1.5, '5']) refuses((s) => (s.download.maxMiBPerSecond = v), 'download.maxMiBPerSecond');
  for (const v of [16, 1024, 102400]) accepts((s) => (s.download.chunkMiB = v));
  for (const v of [15, 102401]) refuses((s) => (s.download.chunkMiB = v), 'download.chunkMiB');
  for (const v of [1, 16, 64]) accepts((s) => (s.download.maxStreams = v));
  for (const v of [0, 65]) refuses((s) => (s.download.maxStreams = v), 'download.maxStreams');
  for (const v of [1, 10, 720]) accepts((s) => (s.download.linkValidHours = v));
  for (const v of [0, 721]) refuses((s) => (s.download.linkValidHours = v), 'download.linkValidHours');
  refuses((s) => delete s.download.linkValidHours, '"download.linkValidHours" is missing');
});

test('upload.chunkSizeMiB: a whole number from 1 to 100', () => {
  for (const v of [1, 10, 100]) accepts((s) => (s.upload.chunkSizeMiB = v));
  for (const v of [0, 101, -5, 2.5, '10', null, true]) refuses((s) => (s.upload.chunkSizeMiB = v), 'upload.chunkSizeMiB');
  refuses((s) => delete s.upload.chunkSizeMiB, '"upload.chunkSizeMiB" is missing');
});

test('upload.transferRestartAfter: a whole number from 0 (never) to 1000', () => {
  for (const v of [0, 1, 1000]) accepts((s) => (s.upload.transferRestartAfter = v));
  for (const v of [1001, -1, 1.5, '5', null, true]) refuses((s) => (s.upload.transferRestartAfter = v), 'upload.transferRestartAfter');
  refuses((s) => delete s.upload.transferRestartAfter, '"upload.transferRestartAfter" is missing');
});

test('children.idleSeconds: a whole number from 0 (never) to 86400', () => {
  for (const v of [0, 1, 120, 86_400]) accepts((s) => (s.children.idleSeconds = v));
  for (const v of [86_401, -1, 0.5, '120', null]) refuses((s) => (s.children.idleSeconds = v), 'children.idleSeconds');
  refuses((s) => delete s.children.idleSeconds, '"children.idleSeconds" is missing');
});

test('a missing section, a section that is not an object, a misspelt name and the old "processes" section are all errors', () => {
  refuses((s) => delete s.upload, 'The section "upload" is missing');
  refuses((s) => (s.upload = 5), '"upload" must be an object');
  refuses((s) => (s.upload.chunkSizeMib = 10), '"upload.chunkSizeMib" is not a setting');
  refuses((s) => (s.processes = { idleSeconds: 120 }), '"processes" is not a setting section');
});

test('a key that starts with "_" is a note and is ignored', () => {
  accepts((s) => (s.upload._note = 'anything'));
});

test('every mistake is listed, none is replaced by a guess', () => {
  const r = check((s) => {
    s.upload.chunkSizeMiB = 0;
    s.children.idleSeconds = 'x';
    delete s.upload.transferRestartAfter;
  });
  assert.equal(r.settings, null);
  assert.equal(r.problems.length, 3);
});

test('text that is not JSON is one clear error', () => {
  const r = checkAppSettings('{ not json');
  assert.equal(r.settings, null);
  assert.match(r.problems[0], /not valid JSON/);
});
