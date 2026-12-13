import { describe, expect, it } from 'vitest';
import { parseJson, reviveDates } from './dates';

describe('parseJson', () => {
  it('turns the seconds the server sends into ISO text, wherever the field sits', () => {
    const answer = parseJson(
      '[{"id":"a","createdAt":1797095742,"fileCreatedAt":1797095742,"localDateTime":1797115542,"owner":{"profileChangedAt":1797095742},"days":[{"day":"2026-12-12","count":2}]}]',
    ) as any[];
    expect(answer[0].createdAt).toBe('2026-12-12T17:15:42.000Z');
    expect(answer[0].fileCreatedAt).toBe('2026-12-12T17:15:42.000Z');
    expect(answer[0].localDateTime).toBe('2026-12-12T22:45:42.000Z'); // the wall clock, written as if UTC, round-trips
    expect(answer[0].owner.profileChangedAt).toBe('2026-12-12T17:15:42.000Z');
    expect(answer[0].days[0].day).toBe('2026-12-12');
  });

  it('leaves text dates (an older server, an answer saved earlier), nulls and other numbers alone', () => {
    const answer = parseJson('{"createdAt":"2026-12-12T17:15:42.696Z","deletedAt":null,"duration":3000,"ratio":1.5,"birthDate":"2020-05-01"}') as any;
    expect(answer).toEqual({ createdAt: '2026-12-12T17:15:42.696Z', deletedAt: null, duration: 3000, ratio: 1.5, birthDate: '2020-05-01' });
  });

  it('does not touch a number under a name that is not a date field, and survives an impossible one', () => {
    expect(reviveDates('count', 1797095742)).toBe(1797095742);
    expect(reviveDates('createdAt', 1e20)).toBe(1e20);
  });
});
