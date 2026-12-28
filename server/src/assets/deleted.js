// Files a user deleted for good (table deleted_assets): only the fingerprint and the file name are kept, never the photo. An upload of such a file is
// refused until the user asks for it back ("Back up again" on the phone, "Upload again" on the web), which forgets the row.
import { db } from '../core/db.js';
import { chunks, nowSec, placeholders } from '../core/util.js';

/** Call BEFORE the asset row is deleted: the checksum and the name are read from it. */
export const rememberDeleted = (assetId) =>
  db
    .prepare(
      `INSERT OR REPLACE INTO deleted_assets (owner_id, checksum, deleted_at, file_name, delete_from_device)
       SELECT owner_id, checksum, ?, original_file_name || CASE WHEN extension = '' THEN '' ELSE '.' || extension END, delete_from_device FROM assets WHERE id = ?`,
    )
    .run(nowSec(), assetId);

/** @param {string} checksum lowercase hex SHA-1 */
export const wasDeleted = (ownerId, checksum) => !!db.prepare('SELECT 1 FROM deleted_assets WHERE owner_id = ? AND checksum = ?').get(ownerId, checksum);

/** Every checksum (lowercase hex) the user deleted for good. */
export const deletedChecksums = (ownerId) => db.prepare('SELECT checksum FROM deleted_assets WHERE owner_id = ?').all(ownerId).map((r) => r.checksum);

/** Checksums of the photos in the trash that the phone keeps ("also delete from my phone" not ticked): it goes on showing its own file. */
export const trashedChecksums = (ownerId) =>
  db.prepare('SELECT checksum FROM assets WHERE owner_id = ? AND deleted_at IS NOT NULL AND delete_from_device = 0').all(ownerId).map((r) => r.checksum);

/**
 * The files the user asked to have removed from the phone too: `trashed` wait in the trash (the phone moves its copy to its
 * bin), `deleted` are gone for good (the phone deletes its copy).
 */
export const deviceDeletes = (ownerId) => ({
  trashed: db.prepare('SELECT checksum FROM assets WHERE owner_id = ? AND deleted_at IS NOT NULL AND delete_from_device = 1').all(ownerId).map((r) => r.checksum),
  deleted: db.prepare('SELECT checksum FROM deleted_assets WHERE owner_id = ? AND delete_from_device = 1').all(ownerId).map((r) => r.checksum),
});

/** How many of these photos (ids already checked to be the caller's) have "also delete from my phone" ticked. */
export const tickedCount = (ids) =>
  chunks(ids).reduce((n, part) => n + db.prepare(`SELECT COUNT(*) AS n FROM assets WHERE id IN (${placeholders(part)}) AND delete_from_device = 1`).get(...part).n, 0);

/** @param {string[]} checksums lowercase hex */
export function forgetDeleted(ownerId, checksums) {
  for (const part of chunks(checksums)) db.prepare(`DELETE FROM deleted_assets WHERE owner_id = ? AND checksum IN (${placeholders(part)})`).run(ownerId, ...part);
}
