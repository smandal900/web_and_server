// What assets.original_path holds (src/core/stored-path.js): only the part the file name does not say, and always reversible.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeStoredPath, encodeStoredPath } from '../src/core/stored-path.js';

const CASES = [
  // [stored path without extension, name without extension, what original_path holds]
  ['IMG_1', 'IMG_1', ''], //                                 a plain upload: nothing to add
  ['IMG_1 (1)', 'IMG_1', ' (1)'], //                         the name was taken: only the number
  ['IMG_1 (12)', 'IMG_1', ' (12)'],
  ['/data/photos/abs', 'abs', '/data/photos/'], //           imported in place: only the folder
  ['D:\\photos\\win', 'win', 'D:\\photos\\'],
  ['D:\\photos\\other', 'win', '=D:\\photos\\other'], //     the file is not called like the name: whole path
  ['a_b', 'a:b', '=a_b'], //                                 characters were replaced: whole path
  [' (3)', ' (3). ', '= (3)'], //                            looks like a number suffix but is not one: whole path
  ['IMG_1 (x)', 'IMG_1', '=IMG_1 (x)'],
  ['', '', ''],
];

test('original_path keeps only what the name does not say', () => {
  for (const [base, name, stored] of CASES) assert.equal(encodeStoredPath(base, name), stored, `${base} + ${name}`);
});

test('what is stored always reads back as the same path', () => {
  for (const [base, name] of CASES) assert.equal(decodeStoredPath(encodeStoredPath(base, name), name), base, `${base} + ${name}`);
});

test('a row without original_file_name is refused, not read as a wrong path', () => {
  assert.throws(() => decodeStoredPath('', undefined), /original_file_name/);
});
