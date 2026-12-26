// Files a user deleted for good (table deleted_assets): only the fingerprint and the file name are kept, never the photo. An upload of such a file is
// refused until the user asks for it back ("Back up again" on the phone, "Upload again" on the web), which forgets the row.
import { db } from '../core/db.js';
import { chunks, nowSec, placeholders } from '../core/util.js';

/** Call BEFORE the asset row is deleted: the checksum and the name are read from it. */
export const rememberDeleted = (assetId) =>
  db
    .prepare(
      `INSERT OR REPLACE INTO deleted_assets (owner_id, checksum, deleted_at, file_name)
       SELECT owner_id, checksum, ?, original_file_name || CASE WHEN extension = '' THEN '' ELSE '.' || extension END FROM assets WHERE id = ?`,
    )
    .run(nowSec(), assetId);

/** @param {string} checksum lowercase hex SHA-1 */
export const wasDeleted = (ownerId, checksum) => !!db.prepare('SELECT 1 FROM deleted_assets WHERE owner_id = ? AND checksum = ?').get(ownerId, checksum);

/** Every checksum (lowercase hex) the user deleted for good. */
export const deletedChecksums = (ownerId) => db.prepare('SELECT checksum FROM deleted_assets WHERE owner_id = ?').all(ownerId).map((r) => r.checksum);

/** @param {string[]} checksums lowercase hex */
export function forgetDeleted(ownerId, checksums) {
  for (const part of chunks(checksums)) db.prepare(`DELETE FROM deleted_assets WHERE owner_id = ? AND checksum IN (${placeholders(part)})`).run(ownerId, ...part);
}
