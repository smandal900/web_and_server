// The type filter of AssetFilter (the Photos / Videos / Documents chips of the web Photos page send type=IMAGE, VIDEO or DOCUMENT).
// The database is a throwaway file: importing the filter code opens one, and this must never be the real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-filter-type-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { AssetFilter } = await import('../src/assets/asset-filter.js');
const { db } = await import('../src/core/db.js');
const { DOCUMENT_MIN_SCORE } = await import('../src/core/util.js');
test.after(() => {
  db.close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('type() adds a bound parameter for IMAGE and VIDEO', () => {
  const photos = new AssetFilter().type('IMAGE');
  assert.equal(photos.clause, 'type = ?');
  assert.deepEqual(photos.params, ['IMAGE']);
  const videos = new AssetFilter().type('VIDEO');
  assert.deepEqual(videos.params, ['VIDEO']);
});

test('type() asks for pictures scored as documents for DOCUMENT, with the shared cutoff as a bound parameter', () => {
  const f = new AssetFilter().type('DOCUMENT');
  assert.equal(f.clause, "type = 'IMAGE' AND document_score >= ?");
  assert.deepEqual(f.params, [DOCUMENT_MIN_SCORE]);
  assert.equal(DOCUMENT_MIN_SCORE, 70);
});

test('type() leaves the filter alone for anything else (All, a missing or a wrong value)', () => {
  for (const value of [undefined, '', 'ALL', 'image', 'document', 'AUDIO', "IMAGE' OR '1'='1", ['IMAGE'], null]) {
    const f = new AssetFilter().type(value);
    assert.equal(f.clause, '', `value ${JSON.stringify(value)}`);
    assert.deepEqual(f.params, []);
  }
});

test('type() combines with the other conditions', () => {
  const f = new AssetFilter().trashed(false).favorite('true').type('VIDEO');
  assert.equal(f.clause, 'deleted_at IS NULL AND is_favorite = 1 AND type = ?');
  assert.deepEqual(f.params, ['VIDEO']);
});
