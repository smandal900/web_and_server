import { newId } from '../core/ids.js';
import { db } from '../core/db.js';
import { viewableAssets } from '../auth/access.js';
import { logEvent } from '../core/log.js';
import { nowSec } from '../core/util.js';

// Which photos are in which album. Shared by the album routes (routes/albums.js, the app child) and by the upload routes (the
// transfer child), so a photo can be put in an album while it is uploaded and the phone needs no request to the app child.
// Kept in its own small file on purpose: the transfer child must not load the whole album router (the Pi has 1 GB of RAM).

export const touchAlbum = (albumId) => db.prepare('UPDATE albums SET updated_at = ? WHERE id = ?').run(nowSec(), albumId);

/** Add assets, returning one { id, success, error } per id like the official API. */
export function addAssets(albumId, userId, ids) {
  const insert = db.prepare('INSERT OR IGNORE INTO album_assets (album_id, asset_id) VALUES (?, ?)');
  const viewable = viewableAssets(ids, userId, 'a.id');
  const results = db.transaction(() =>
    ids.map((id) => {
      if (!viewable.has(id)) return { id, success: false, error: 'no_permission' };
      const { changes } = insert.run(albumId, id);
      return changes ? { id, success: true } : { id, success: false, error: 'duplicate' };
    }),
  );
  if (results.some((r) => r.success)) touchAlbum(albumId);
  return results;
}

/** The id of the album of this user with exactly this name (the oldest one when there are several), created when there is none. */
export function findOrCreateAlbum(userId, name) {
  const existing = db.prepare('SELECT id FROM albums WHERE owner_id = ? AND name = ? ORDER BY created_at, rowid LIMIT 1').get(userId, name);
  if (existing) return existing.id;
  const id = newId();
  db.prepare('INSERT INTO albums (id, owner_id, name, description) VALUES (?, ?, ?, ?)').run(id, userId, name, '');
  return id;
}

/** The album name a client sent with an upload, or null when there is none. */
export const albumNameOf = (value) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 255) : null);

/**
 * Put a stored photo in the album with this name, creating the album. Used by the upload routes: a photo that is stored must stay
 * stored when this fails, so a failure is written to the log and nothing is thrown.
 */
export function putInAlbum(userId, albumName, assetId) {
  try {
    addAssets(findOrCreateAlbum(userId, albumName), userId, [assetId]);
  } catch (error) {
    logEvent({ level: 'warn', source: 'service', section: 'upload', message: `Could not put ${assetId} in the album "${albumName}": ${error.message}` });
  }
}
