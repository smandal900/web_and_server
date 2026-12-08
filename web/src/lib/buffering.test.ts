import { describe, expect, it } from 'vitest';
import { DEFAULT_LEAD_SECONDS, hasEnough, leadSeconds, secondsAhead } from './buffering';

const ranges = (...r: Array<[number, number]>) => ({ length: r.length, start: (i: number) => r[i][0], end: (i: number) => r[i][1] });

describe('secondsAhead', () => {
  it('counts what is buffered in front of the playhead', () => {
    expect(secondsAhead(ranges([0, 12]), 5)).toBe(7);
    expect(secondsAhead(ranges([0, 12]), 12)).toBe(0);
  });

  it('looks only at the range the playhead is in', () => {
    expect(secondsAhead(ranges([0, 6], [20, 40]), 25)).toBe(15);
    expect(secondsAhead(ranges([0, 6], [20, 40]), 10)).toBe(0); // in the gap between two ranges
  });

  it('is 0 when nothing is buffered', () => {
    expect(secondsAhead(ranges(), 0)).toBe(0);
  });

  it('forgives a playhead that sits a hair before the first range (the first frame is not at exactly 0)', () => {
    expect(secondsAhead(ranges([0.04, 6]), 0)).toBeCloseTo(6);
    expect(secondsAhead(ranges([1, 6]), 0)).toBe(0);
  });
});

describe('leadSeconds', () => {
  it('is what the server says, which is the choice of the admin', () => {
    for (const seconds of [5, 10, 15, 20, 25, 30]) expect(leadSeconds(seconds)).toBe(seconds);
  });

  it('is 20 s when the server does not say (an older server) or says nonsense', () => {
    expect(DEFAULT_LEAD_SECONDS).toBe(20);
    for (const value of [undefined, null, 'abc', NaN, Infinity]) expect(leadSeconds(value)).toBe(20);
  });

  it('stays between 5 and 30 s', () => {
    expect(leadSeconds(0)).toBe(5);
    expect(leadSeconds(-3)).toBe(5);
    expect(leadSeconds(120)).toBe(30);
  });
});

describe('hasEnough', () => {
  it('is true once the lead is there', () => {
    expect(hasEnough(20, 60, 20)).toBe(true);
    expect(hasEnough(19.9, 60, 20)).toBe(false);
  });

  it('is true when everything that is left is buffered, however little that is', () => {
    expect(hasEnough(4, 4.1, 20)).toBe(true); // the end of a short video
    expect(hasEnough(15, 40, 20)).toBe(false);
  });
});
