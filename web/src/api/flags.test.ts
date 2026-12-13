import { describe, expect, it } from 'vitest';
import { FLAG_KEYS, reviveFlags } from './flags';
import { parseJson } from './dates';

describe('yes/no values as 1 and 0', () => {
  it('turns a 1 or 0 under a flag name back into a boolean', () => {
    expect(reviveFlags('isFavorite', 1)).toBe(true);
    expect(reviveFlags('isFavorite', 0)).toBe(false);
    expect(reviveFlags('enabled', 1)).toBe(true);
  });

  it('leaves every other 1 or 0, text and real booleans alone', () => {
    expect(reviveFlags('count', 1)).toBe(1);
    expect(reviveFlags('duration', 0)).toBe(0);
    expect(reviveFlags('isFavorite', true)).toBe(true);
    expect(reviveFlags('isFavorite', 'x')).toBe('x');
    expect(reviveFlags('password', null)).toBeNull();
    expect(reviveFlags('password', 'secret')).toBe('secret');
  });

  it('reads a whole answer: flags, dates and plain numbers together', () => {
    const answer = parseJson('[{"id":"a","isFavorite":1,"isImage":0,"fileCreatedAt":1718446830,"count":1,"stack":null,"ratio":1}]') as any[];
    expect(answer).toEqual([{ id: 'a', isFavorite: true, isImage: false, fileCreatedAt: '2024-06-15T10:20:30.000Z', count: 1, stack: null, ratio: 1 }]);
  });

  it('reads an answer that still has true and false (an older server, or one saved earlier)', () => {
    expect(parseJson('{"isFavorite":true,"isTrashed":false}')).toEqual({ isFavorite: true, isTrashed: false });
  });

  it('has no name twice that is also a date', () => {
    expect([...FLAG_KEYS].every((k) => !/At$/.test(k))).toBe(true);
  });
});
