import { describe, expect, it } from 'vitest';
import type { Asset } from '../api/types';
import { advantages, stepPhoto } from './compare';

const photo = (width: number | null, height: number | null, fileSizeInByte?: number): Asset =>
  ({ id: 'a', width, height, exifInfo: fileSizeInByte === undefined ? undefined : { fileSizeInByte } }) as Asset;

describe('advantages', () => {
  it('marks the bigger picture and the bigger file', () => {
    const big = photo(4000, 3000, 5_000_000);
    const small = photo(1000, 750, 90_000);
    expect(advantages(big, small)).toEqual({ resolution: true, size: true });
    expect(advantages(small, big)).toEqual({ resolution: false, size: false });
  });

  it('can differ between the two: more pixels but a smaller file', () => {
    expect(advantages(photo(4000, 3000, 1_000_000), photo(2000, 1500, 3_000_000))).toEqual({ resolution: true, size: false });
  });

  it('marks nothing when they are equal or when a size is unknown', () => {
    expect(advantages(photo(100, 100, 5), photo(100, 100, 5))).toEqual({ resolution: false, size: false });
    expect(advantages(photo(null, null), photo(100, 100, 5))).toEqual({ resolution: false, size: false });
    expect(advantages(photo(100, 100, 5), photo(null, null))).toEqual({ resolution: true, size: true });
  });
});

describe('stepPhoto', () => {
  const ids = ['a', 'b', 'c', 'd'];

  it('steps through the group and wraps around', () => {
    expect(stepPhoto(ids, 'a', 'z', 1)).toBe('b');
    expect(stepPhoto(ids, 'd', 'z', 1)).toBe('a');
    expect(stepPhoto(ids, 'a', 'z', -1)).toBe('d');
  });

  it('skips the photo the other side shows', () => {
    expect(stepPhoto(ids, 'a', 'b', 1)).toBe('c');
    expect(stepPhoto(ids, 'c', 'b', -1)).toBe('a');
    expect(stepPhoto(ids, 'd', 'a', 1)).toBe('b');
  });

  it('stays put with only two photos, and when the current one is unknown', () => {
    expect(stepPhoto(['a', 'b'], 'a', 'b', 1)).toBe('a');
    expect(stepPhoto(ids, 'x', 'a', 1)).toBe('x');
  });
});
