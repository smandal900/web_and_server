// Housekeeping job (run by jobs/index.js once a day, or by the admin): finds the photos that look the same, for Utilities > Review
// duplicates (assets/duplicates.js). A photo is fingerprinted once, from its small thumbnail, so the first run on a big library is
// a few minutes of work and the next ones only take the new photos; the groups themselves are worked out again every time
// (the fingerprints are all it needs, no picture is read), so a changed setting counts the next night. It can be stopped at any
// photo and picks up where it ended.
import { countUnfingerprinted, fingerprintNewPhotos, regroupAll } from '../assets/duplicates.js';
import { getAdminConfig } from '../core/system-config.js';
import { checkStop, reportProgress } from './control.js';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function findDuplicates() {
  const settings = getAdminConfig().machineLearning.duplicateDetection;
  if (!settings.enabled) return 'Skipped: duplicate detection is off (System settings > Duplicate detection).';

  const { getSharp } = await import('../media/media.js');
  const sharp = await getSharp();
  const stats = { made: 0, unreadable: 0, firstFailure: '' };
  // between two photos: let waiting requests run, and end here if the admin pressed Stop
  const tick = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    checkStop(() => `Looked at ${plural(stats.made + stats.unreadable, 'new photo')} before it was stopped`);
  };

  // the progress is counted in new photos (the step that takes the time); with none, grouping again is quick and shows no bar
  const newPhotos = countUnfingerprinted();
  const fingerprintTick = async () => {
    reportProgress(stats.made + stats.unreadable, newPhotos);
    await tick();
  };
  await fingerprintNewPhotos({ sharp, tick: fingerprintTick, stats });
  reportProgress(stats.made + stats.unreadable, newPhotos);
  const { photos, groups, changed } = await regroupAll({ maxDifference: settings.maxDifference, tick });

  const found = `${plural(groups, 'group')} of duplicates among ${plural(photos, 'photo')}`;
  const parts = [changed ? `${found}; ${plural(changed, 'photo')} updated` : `${found}; nothing needed an update`];
  if (stats.made) parts.unshift(`Looked at ${plural(stats.made, 'new photo')}`);
  if (stats.unreadable) throw new Error(`${plural(stats.unreadable, 'photo')} could not be read (${stats.firstFailure}); ${parts.join('; ')}`);
  return parts.join('; ');
}
