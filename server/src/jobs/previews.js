import fsp from 'node:fs/promises';
import path from 'node:path';
import { db } from '../core/db.js';
import { THUMB_DIR, PREVIEW_FORMATS, isWritten, storedBase, thumbFile } from '../core/paths.js';
import { getAdminConfig, previewFormat } from '../core/system-config.js';
import { checkStop, reportProgress } from './control.js';

const PREVIEW_SUFFIXES = Object.values(PREVIEW_FORMATS).map((f) => `_${f.file}`);

/**
 * With previews on demand, delete the previews that were not viewed for `retentionDays` (a view refreshes the file's
 * modified time, see the thumbnail route). They are rendered again the next time someone opens the photo.
 */
export async function sweepOldPreviews() {
  const { enabled, retentionDays } = getAdminConfig().image.previewOnDemand;
  if (!enabled) return;
  const cutoff = Date.now() - retentionDays * 86_400_000;

  const walk = async (dir) => {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      checkStop(); // safe point: nothing is half done between two files
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (PREVIEW_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))) {
        const stat = await fsp.stat(file).catch(() => null);
        if (stat && stat.mtimeMs < cutoff) await fsp.rm(file, { force: true });
      }
    }
  };
  await walk(THUMB_DIR);
}

const BATCH = 500;
const nextAssets = db.prepare(
  `SELECT rowid AS rid, id, owner_id, original_path, original_file_name, extension, type, duration_ms, edits FROM assets WHERE deleted_at IS NULL AND rowid > ? ORDER BY rowid LIMIT ?`,
);

// a preview kept in the other format counts: the thumbnail route serves it as it is (routes/assets.js)
const hasPreview = (asset) => Object.keys(PREVIEW_FORMATS).some((format) => isWritten(thumbFile(asset, 'preview', format)));

/**
 * Render the preview of every photo and video (not in the trash) that has none, one at a time, the same way the thumbnail route
 * does when someone opens a photo. Only when previews on demand is off: with it on, previews are made when first viewed and
 * the job above removes them again when nobody looks at them, so making them all here would be undone. An item that cannot be
 * rendered (a missing file, a format sharp cannot read) does not stop the others; it is reported when the job ends.
 * @returns {Promise<string>} what the admin sees under the job
 */
export async function createMissingPreviews() {
  if (getAdminConfig().image.previewOnDemand.enabled) {
    return 'Skipped: previews are made when first viewed. Turn off "previews on demand" in Image settings to create them all.';
  }
  const format = previewFormat();
  const { generateThumbnails } = await import('../media/media.js');
  const { absolutePath } = await import('../assets/assets.js');
  let created = 0;
  let failed = 0;
  let firstFailure = '';
  // every photo and video is looked at (most of them already have a preview), so that is the total
  const total = db.prepare('SELECT COUNT(*) AS n FROM assets WHERE deleted_at IS NULL').get().n;
  let looked = 0;
  reportProgress(0, total);
  for (let after = 0; ; ) {
    const rows = nextAssets.all(after, BATCH);
    if (!rows.length) break;
    after = rows.at(-1).rid;
    for (const row of rows) {
      // safe point: a preview is written whole or not at all, so stopping between two photos leaves nothing half done
      checkStop(() => `Created ${created} ${created === 1 ? 'preview' : 'previews'} before it was stopped`);
      if (hasPreview(row)) {
        reportProgress(++looked, total);
        continue;
      }
      try {
        const job = { id: row.id, ownerId: row.owner_id, originalPath: storedBase(row), type: row.type, filePath: absolutePath(row), durationMs: row.duration_ms, edits: row.edits ? JSON.parse(row.edits) : null, previewFormat: format };
        await generateThumbnails(job, ['preview'], false);
        created++;
      } catch (error) {
        failed++;
        firstFailure ||= `${row.original_file_name}: ${error.message}`;
      }
      reportProgress(++looked, total);
    }
  }
  if (failed) throw new Error(`${failed} could not be created (${firstFailure})${created ? `; ${created} were created` : ''}`);
  return created ? `Created ${created} ${created === 1 ? 'preview' : 'previews'}` : 'Every photo and video already has a preview';
}
