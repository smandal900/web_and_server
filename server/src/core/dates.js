// Dates leave the server as whole seconds since 1970 (for example 1781284542) instead of text ("2026-12-12T17:15:42.696Z"): shorter,
// and nothing has to be parsed. The database keeps the same number (a Unix timestamp in an INTEGER column, core/schema.js), so a
// stored date goes out as it is; what clients send stays ISO text, which core/util.js toEpoch reads: only the
// answers change, and only for the fields named here, so a calendar date ("birthDate", a day, a month) is left as text.
// web/src/api/client.ts and the Android models turn the numbers back into ISO text as they read an answer, and accept text as well.

export const DATE_KEYS = new Set([
  'createdAt',
  'updatedAt',
  'fileCreatedAt',
  'fileModifiedAt',
  'localDateTime', // the clock on the wall where the photo was taken, written as if it were UTC: it stays that way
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

const ISO_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** JSON.stringify replacer: an ISO date under one of the DATE_KEYS becomes whole seconds; everything else is kept. */
export function dateReplacer(key, value) {
  if (typeof value === 'string' && DATE_KEYS.has(key) && ISO_TEXT.test(value)) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  return value;
}
