// Housekeeping job (run by jobs/index.js once a day, or by the admin): works out the groups of similar photos of the whole
// library again (assets/similar.js). New, edited and deleted photos are regrouped as they happen, so this mostly finds nothing
// to change; it fills in a library from before the groups were stored and puts right what a crash left behind.
import { regroupAll } from '../assets/similar.js';
import { checkStop } from './control.js';

// between two days: let waiting requests run, and end here if the admin pressed Stop (a day is saved whole, so nothing is half done)
const tick = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  checkStop();
};

export async function groupSimilarPhotos() {
  const { photos, groups, changed } = await regroupAll(tick);
  const found = `${groups} group${groups === 1 ? '' : 's'} of similar photos among ${photos} photo${photos === 1 ? '' : 's'}`;
  return changed ? `${found}; ${changed} photo${changed === 1 ? '' : 's'} updated` : `${found}; nothing needed an update`;
}
