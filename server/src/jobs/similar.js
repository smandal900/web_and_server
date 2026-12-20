// Housekeeping job (run by jobs/index.js once a day, or by the admin): works out the groups of similar photos of the whole
// library again (assets/similar.js). New, edited and deleted photos are regrouped as they happen, so this mostly finds nothing
// to change; it fills in a library from before the groups were stored and puts right what a crash left behind. The groups are
// made from the thumbhashes, so first the ones stored short are completed (media/thumbhash-short.js).
import { sourceOf } from '../assets/duplicates.js';
import { regroupAll } from '../assets/similar.js';
import { db } from '../core/db.js';
import { thumbhashOf } from '../media/media.js';
import { isShortThumbhash } from '../media/thumbhash-short.js';
import { checkStop, reportProgress } from './control.js';

// between two photos or days: let waiting requests run, and end here if the admin pressed Stop (each one is saved whole, so nothing is half done)
// The progress is counted in days (the grouping step tells how many are done), so the bar moves with the part that takes the time.
const tick = async (daysDone, daysTotal) => {
  await new Promise((resolve) => setImmediate(resolve));
  if (daysTotal) reportProgress(daysDone, daysTotal);
  checkStop();
};

/** Makes the short thumbhashes again, from the thumbnail (the original when there is none). One that cannot be read stays short. */
async function completeThumbhashes() {
  const short = db
    .prepare('SELECT id, owner_id, original_file_name, thumbhash FROM assets WHERE thumbhash IS NOT NULL')
    .all()
    .filter((row) => isShortThumbhash(Buffer.from(row.thumbhash, 'base64')));
  const save = db.prepare('UPDATE assets SET thumbhash = ? WHERE id = ? AND thumbhash = ?'); // not over one an edit made meanwhile
  let made = 0;
  for (const row of short) {
    await tick();
    try {
      save.run(await thumbhashOf(sourceOf(row)), row.id, row.thumbhash);
      made++;
    } catch (error) {
      console.warn(`[jobs] no thumbhash for ${row.original_file_name}: ${error.message}`);
    }
  }
  return { made, unreadable: short.length - made };
}

const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

export async function groupSimilarPhotos() {
  const { made, unreadable } = await completeThumbhashes();
  const { photos, groups, changed } = await regroupAll(tick);
  return [
    `${count(groups, 'group')} of similar photos among ${count(photos, 'photo')}`,
    changed ? `${count(changed, 'photo')} updated` : 'nothing needed an update',
    made && `${made} thumbhash${made === 1 ? '' : 'es'} made again`,
    unreadable && `${unreadable} could not be read`,
  ]
    .filter(Boolean)
    .join('; ');
}
