// The file name of a download zip (src/media/zip-name.js): album name, all-images, or the range of dates; safe on every system.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_IMAGES_NAME, dateRangeName, safeFileName, zipBaseName, zipContentDisposition } from '../src/media/zip-name.js';

// local_date_time: the wall-clock time counted as if it were UTC
const at = (iso) => ({ local_date_time: Date.parse(`${iso}Z`) / 1000 });

test('safeFileName removes what Windows cannot store and keeps the rest', () => {
  assert.equal(safeFileName('Goa trip 2024'), 'Goa trip 2024');
  assert.equal(safeFileName('a/b\\c:d*e?f"g<h>i|j'), 'abcdefghij');
  assert.equal(safeFileName('  many   spaces \t here  '), 'many spaces here');
  assert.equal(safeFileName('line\nbreak\u0000'), 'linebreak');
  assert.equal(safeFileName('Holiday...'), 'Holiday');
  assert.equal(safeFileName('.hidden'), 'hidden');
  assert.equal(safeFileName('???'), '');
  assert.equal(safeFileName(''), '');
  assert.equal(safeFileName(null), '');
  assert.equal(safeFileName('CON'), 'CON_');
  assert.equal(safeFileName('lpt1'), 'lpt1_');
  assert.equal(safeFileName('Console'), 'Console');
  assert.equal(safeFileName('../../etc/passwd'), 'etcpasswd');
});

test('safeFileName keeps other languages and emoji, and cuts at 100 characters without splitting one', () => {
  assert.equal(safeFileName('গোয়া ভ্রমণ'), 'গোয়া ভ্রমণ');
  assert.equal(safeFileName('Café été 日本'), 'Café été 日本');
  const long = safeFileName('😀'.repeat(150));
  assert.equal(Array.from(long).length, 100);
  assert.ok(!long.includes('\ufffd'));
  assert.equal(Array.from(safeFileName('x'.repeat(300))).length, 100);
});

test('dateRangeName: one day, or first to last day the photos were taken, whatever the order', () => {
  assert.equal(dateRangeName([at('2024-01-05T10:00:00')]), '2024-01-05');
  assert.equal(dateRangeName([at('2024-01-05T01:00:00'), at('2024-01-05T23:59:59')]), '2024-01-05');
  assert.equal(dateRangeName([at('2024-03-10T08:00:00'), at('2024-01-05T09:00:00'), at('2024-02-01T00:00:00')]), '2024-01-05_to_2024-03-10');
  assert.equal(dateRangeName([at('2023-12-31T23:59:59'), at('2024-01-01T00:00:00')]), '2023-12-31_to_2024-01-01');
});

test('zipBaseName: album name first, then all-images, then the date range', () => {
  const rows = [at('2024-01-05T10:00:00'), at('2024-03-10T10:00:00')];
  assert.equal(zipBaseName({ albumName: 'Goa: trip?', kind: 'all', rows }), 'Goa trip');
  assert.equal(zipBaseName({ albumName: null, kind: 'all', rows }), ALL_IMAGES_NAME);
  assert.equal(zipBaseName({ kind: 'all', rows }), 'all-images');
  assert.equal(zipBaseName({ rows }), '2024-01-05_to_2024-03-10');
  assert.equal(zipBaseName({ kind: 'something else', rows }), '2024-01-05_to_2024-03-10'); // only "all" means all-images
  assert.equal(zipBaseName({ kind: { all: 1 }, rows }), '2024-01-05_to_2024-03-10');
  assert.equal(zipBaseName({ albumName: '???', rows }), '2024-01-05_to_2024-03-10'); // nothing usable in the album's name
  assert.equal(zipBaseName({ albumName: '', rows }), '2024-01-05_to_2024-03-10');
});

test('zipContentDisposition: ASCII filename plus the UTF-8 one, nothing that could break the header', () => {
  assert.equal(zipContentDisposition('all-images'), `attachment; filename="all-images.zip"; filename*=UTF-8''all-images.zip`);
  assert.equal(zipContentDisposition('2024-01-05_to_2024-03-10'), `attachment; filename="2024-01-05_to_2024-03-10.zip"; filename*=UTF-8''2024-01-05_to_2024-03-10.zip`);
  const bangla = zipContentDisposition('গোয়া');
  assert.match(bangla, /^attachment; filename="_+\.zip"; filename\*=UTF-8''%E0%A6%97/);
  assert.ok(!/[^\x20-\x7e]/.test(bangla), 'the header itself is ASCII');
  const odd = zipContentDisposition(`it's (a) 100% "trip"; x*`);
  assert.ok(!/[^\x20-\x7e]/.test(odd));
  assert.equal(odd.split('"').length, 3, 'one quoted filename only');
  assert.match(odd, /filename\*=UTF-8''it%27s%20%28a%29%20100%25%20%22trip%22%3B%20x%2A\.zip$/);
});
