import { db } from '../core/db.js';
import { purgeAssets } from '../assets/purge.js';
import { getAdminConfig } from '../core/system-config.js';
import { nowSec } from '../core/util.js';
import { checkStop } from './control.js';

const BATCH = 200;
const tick = () => new Promise((resolve) => setImmediate(resolve)); // let waiting requests run between batches

/**
 * Empty the trash of everything that has waited there longer than `trash.days` (System settings > Trash): the original file,
 * thumbnail and preview are deleted for good (see purgeAssets). With the trash switched off nothing waits there, so there is
 * nothing to do (the DELETE route deletes at once then). A batch at a time, so the admin can stop it between two batches.
 */
export async function emptyOldTrash() {
  const { enabled, days } = getAdminConfig().trash;
  if (!enabled) return;
  const cutoff = nowSec() - days * 86_400; // deleted_at is a timestamp in seconds
  const next = db.prepare('SELECT id, owner_id, original_path, original_file_name, extension FROM assets WHERE deleted_at IS NOT NULL AND deleted_at < ? LIMIT ?');
  let removed = 0;
  for (;;) {
    checkStop(() => `Deleted ${removed} ${removed === 1 ? 'item' : 'items'} before it was stopped`);
    const rows = next.all(cutoff, BATCH);
    if (!rows.length) break;
    purgeAssets(rows); // a deleted row is gone from the next query, so every batch is a new one
    removed += rows.length;
    await tick();
  }
  return removed ? `Deleted ${removed} ${removed === 1 ? 'item' : 'items'} from the trash` : undefined;
}
