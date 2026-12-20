// "Similar photos": shots taken close together that also look alike share one tile in the timeline.
//
// The server decides, once, and stores it: assets.similar_id is the id of the first photo of the group (newest first), NULL for
// a photo that is alone. The timeline sends it (routes/timeline.js `similarId`), so the web app and the phone app show the
// same groups and none of them has to decode thumbhashes or keep them in memory. Display only: nothing else is changed.
//
// The rules (the same ones the apps used to apply themselves):
//  - same owner, same day (the photographer's wall clock, `local_date_time`), photos only: a video ends a group;
//  - a photo joins a group when it was taken at most GAP_MS after (or before) the previous photo of the group...
//  - ...and differs at most MAX_DIFFERENCE from the FIRST photo of the group (mean difference per colour channel, 0-255, of
//    the two thumbhash previews), so a group cannot drift from one scene into another;
//  - whether a photo is in the trash, archived or in a stack does not matter here: the timeline hides what it must
//    (a photo in a stack has no similarId), so a state change never needs a regroup. A change of time, of picture (edit) or
//    a deletion does: see regroupDay / regroupAround.
import { thumbHashToRGBA } from 'thumbhash';
import { restoreThumbhash } from '../media/thumbhash-short.js';
import { db } from '../core/db.js';

export const GAP_MS = 60_000;
export const MAX_DIFFERENCE = 30;

const MIN_HASH_BYTES = 5;

/** Decodes thumbhashes once each; returns how different two pictures look, Infinity when that cannot be told or the shapes differ. */
export function differenceOf(decode = thumbHashToRGBA) {
  const cache = new Map();
  const pixels = (hash) => {
    if (!hash) return null;
    let value = cache.get(hash);
    if (value === undefined) {
      try {
        const bytes = restoreThumbhash(Buffer.from(hash, 'base64'));
        value = bytes.length >= MIN_HASH_BYTES ? decode(bytes) : null;
      } catch {
        value = null;
      }
      cache.set(hash, value);
    }
    return value;
  };
  return (a, b) => {
    const x = pixels(a);
    const y = pixels(b);
    if (!x || !y || x.w !== y.w || x.h !== y.h) return Infinity;
    let sum = 0;
    for (let i = 0; i < x.rgba.length; i += 4) for (let c = 0; c < 3; c++) sum += Math.abs(x.rgba[i + c] - y.rgba[i + c]);
    return sum / (x.w * x.h * 3);
  };
}

/**
 * Splits photos (in timeline order) into runs of similar ones. Pure: no database.
 * @param {{ id: string, owner: string, ms: number, image: boolean, hash: string | null }[]} rows
 * @param {(a: string | null, b: string | null) => number} difference
 * @returns {object[][]} the rows of every run; most runs hold one photo
 */
export function groupRows(rows, difference = differenceOf()) {
  const groups = [];
  for (const row of rows) {
    const group = groups[groups.length - 1];
    const previous = group?.[group.length - 1];
    if (
      previous &&
      previous.image &&
      row.image &&
      previous.owner === row.owner &&
      Math.abs(previous.ms - row.ms) <= GAP_MS && // false for an unreadable time (NaN)
      difference(group[0].hash, row.hash) <= MAX_DIFFERENCE
    ) {
      group.push(row);
    } else groups.push([row]);
  }
  return groups;
}

// local_date_time is the wall clock where the photo was taken counted as UTC seconds (1760894484 = 2025-10-19 17:21:24), so a day
// is a range of 86,400 seconds that starts at its UTC midnight.
const DAY_SECONDS = 86_400;
const dayOf = (localDateTime) => (Number.isFinite(localDateTime) ? new Date(localDateTime * 1000).toISOString().slice(0, 10) : '');
const dayStart = (day) => Date.parse(`${day}T00:00:00Z`) / 1000;

const DAY = db.prepare(
  `SELECT id, type, local_date_time, thumbhash, similar_id FROM assets
   WHERE owner_id = ? AND local_date_time >= ? AND local_date_time < ?
   ORDER BY local_date_time DESC, id DESC`, // the order of the timeline
);
const SAVE = db.prepare('UPDATE assets SET similar_id = ? WHERE id = ?');

/**
 * Works the groups of one owner's day out again and saves what changed. Cheap: it reads the day's rows and decodes a
 * thumbhash only for photos taken within GAP_MS of each other.
 * @param {string} ownerId
 * @param {string} day "2025-10-19"
 * @returns {{ photos: number, groups: number, changed: number }}
 */
export function regroupDay(ownerId, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { photos: 0, groups: 0, changed: 0 };
  const rows = DAY.all(ownerId, dayStart(day), dayStart(day) + DAY_SECONDS);
  const groups = groupRows(
    rows.map((r) => ({ id: r.id, owner: ownerId, ms: r.local_date_time * 1000, image: r.type === 'IMAGE', hash: r.thumbhash, saved: r.similar_id })),
  );
  let changed = 0;
  let similar = 0;
  for (const group of groups) {
    const id = group.length > 1 ? group[0].id : null;
    if (id) similar++;
    for (const row of group) {
      if ((row.saved ?? null) === id) continue;
      SAVE.run(id, row.id);
      changed++;
    }
  }
  return { photos: rows.length, groups: similar, changed };
}

/**
 * After photos changed (a new one, another time, an edit, a deletion): regroups every day they touch. Give the owner and
 * the `local_date_time` (seconds) they had before and after; a day that is not valid is skipped. Never throws: a photo that could not
 * be regrouped is put right by the daily job.
 * @param {{ ownerId: string, localDateTime: number | null | undefined }[]} touched
 */
export function regroupAround(touched) {
  const days = new Set();
  for (const { ownerId, localDateTime } of touched) if (ownerId && Number.isFinite(localDateTime)) days.add(`${ownerId}|${dayOf(localDateTime)}`);
  for (const key of days) {
    const [ownerId, day] = key.split('|');
    try {
      regroupDay(ownerId, day);
    } catch (error) {
      console.error(`[similar] could not regroup ${day}: ${error.message}`);
    }
  }
}

const OWNER_DAYS = db.prepare(
  `SELECT DISTINCT owner_id, strftime('%Y-%m-%d', local_date_time, 'unixepoch') AS day FROM assets WHERE type = 'IMAGE' ORDER BY owner_id, day`,
);

/**
 * Every photo of the library again, day by day (the daily job: fills in a library from before the groups were stored, and
 * puts right whatever a crash or an older server left behind).
 * @param {(daysDone: number, daysTotal: number) => Promise<void>} [yieldNow] called after every day, so requests can be answered
 *   meanwhile; it is told how many days are done of how many there are
 */
export async function regroupAll(yieldNow = async () => {}) {
  let photos = 0;
  let groups = 0;
  let changed = 0;
  const days = OWNER_DAYS.all();
  let done = 0;
  for (const { owner_id: ownerId, day } of days) {
    const result = regroupDay(ownerId, day);
    photos += result.photos;
    groups += result.groups;
    changed += result.changed;
    await yieldNow(++done, days.length);
  }
  return { photos, groups, changed };
}
