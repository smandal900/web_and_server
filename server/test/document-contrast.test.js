// The document decision (documents/classify.js contrast + core/util.js scoreOfMargin) without the model: made-up sentence vectors.
// The database path is a throwaway: importing the model code reads core/paths.js, which makes the data folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'document-contrast-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { contrast } = await import('../src/documents/classify.js');
const { scoreOfMargin, DOCUMENT_MIN_MARGIN, DOCUMENT_MIN_POSITIVE, DOCUMENT_MIN_SCORE } = await import('../src/core/util.js');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('scoreOfMargin is the softmax of the margin on CLIP scale: 0 is 50, 0.0085 is 70, 0.03 is 95', () => {
  assert.equal(scoreOfMargin(0), 50);
  assert.equal(scoreOfMargin(0.0085), 70);
  assert.equal(scoreOfMargin(0.03), 95);
  assert.equal(scoreOfMargin(-0.1), 0);
  assert.equal(scoreOfMargin(0.2), 100);
});

test('the defaults are margin 0.03, best document match 0.22 and so a stored score of 95', () => {
  assert.equal(DOCUMENT_MIN_MARGIN, 0.03);
  assert.equal(DOCUMENT_MIN_POSITIVE, 0.22);
  assert.equal(DOCUMENT_MIN_SCORE, 95);
});

// Two flat directions in a 4-number space; a picture is a mix of them. cos(picture, sentence) is easy to set.
const doc = [1, 0, 0, 0];
const other = [0, 1, 0, 0];
const picture = (cosDoc, cosOther) => {
  // a vector with the wanted cosines with `doc` and `other` (the rest goes to an unrelated third axis)
  const rest = Math.sqrt(Math.max(0, 1 - cosDoc ** 2 - cosOther ** 2));
  return [cosDoc, cosOther, rest, 0];
};

test('contrast returns the best document match, the best other match and their difference', () => {
  const result = contrast(picture(0.3, 0.2), [doc], [other]);
  assert.ok(Math.abs(result.maxPos - 0.3) < 1e-9);
  assert.ok(Math.abs(result.maxNeg - 0.2) < 1e-9);
  assert.ok(Math.abs(result.margin - 0.1) < 1e-9);
  assert.equal(result.isDoc, true);
  assert.equal(result.score, 100);
});

test('contrast takes the best of several sentences on each side', () => {
  const second = [0, 0, 1, 0];
  const result = contrast(picture(0.1, 0.1), [doc, second], [other]); // the leftover axis is the second document sentence
  assert.ok(result.maxPos > 0.9);
});

test('contrast normalises the picture first, so its length does not matter', () => {
  const a = contrast(picture(0.3, 0.2), [doc], [other]);
  const b = contrast(picture(0.3, 0.2).map((x) => x * 17), [doc], [other]);
  assert.ok(Math.abs(a.margin - b.margin) < 1e-9);
});

test('a margin at or below the limit is not a document, however strong the document match', () => {
  assert.equal(contrast(picture(0.4, 0.38), [doc], [other]).isDoc, false); // margin 0.02
  assert.equal(contrast(picture(0.4, 0.36), [doc], [other]).isDoc, true); // margin 0.04
});

test('a weak best document match is not a document even with a big margin, and its score is 0', () => {
  const result = contrast(picture(0.2, -0.1), [doc], [other]); // margin 0.3 but maxPos 0.2 <= 0.22
  assert.equal(result.isDoc, false);
  assert.equal(result.score, 0);
});
