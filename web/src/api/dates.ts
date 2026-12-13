// The server sends dates as whole seconds since 1970 (server/src/core/dates.js lists the fields). They are turned back into the ISO
// text the rest of the app has always read ("2026-12-12T17:15:42.000Z") the moment an answer is parsed, so nothing else changes.
// Text dates are left as they are, so an answer from an older server (or one saved before) still works. Keep DATE_KEYS the same as
// the server's list.

import { reviveFlags } from './flags';

export const DATE_KEYS: ReadonlySet<string> = new Set([
  'createdAt',
  'updatedAt',
  'fileCreatedAt',
  'fileModifiedAt',
  'localDateTime',
  'deletedAt',
  'expiresAt',
  'profileChangedAt',
  'memoryAt',
  'seenAt',
  'readAt',
  'refreshedAt',
  'checkedAt',
  'startedAt',
  'finishedAt',
  'modifiedAt',
]);

/** JSON.parse reviver: a number under one of the DATE_KEYS is seconds, and becomes ISO text. */
export function reviveDates(key: string, value: unknown): unknown {
  if (typeof value === 'number' && DATE_KEYS.has(key)) {
    const date = new Date(value * 1000);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return value;
}

/** Parse an answer's JSON text, with its dates as ISO text and its yes/no values (1 and 0) as booleans. */
export const parseJson = (text: string): unknown => JSON.parse(text, (key, value) => reviveFlags(key, reviveDates(key, value)));
