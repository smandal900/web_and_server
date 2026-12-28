// Permanent deletion of assets: the database row (its album / stack links go with it), the stored file and thumbnails.
import fs from 'node:fs';
import path from 'node:path';
import { tidyStacks } from '../auth/access.js';
import { db } from '../core/db.js';
import { originalFile, removeThumbs, storedBase } from '../core/paths.js';
import { getAdminConfig } from '../core/system-config.js';
import { chunks, nowSec, placeholders } from '../core/util.js';
import { rememberDeleted } from './deleted.js';
import { regroupAround } from './similar.js';

const TAKEN = db.prepare('SELECT owner_id, local_date_time FROM assets WHERE id = ?');

/** @param {{ id: string, owner_id: string, original_path: string, original_file_name: string, extension: string }[]} rows */
export function purgeAssets(rows) {
  const touched = []; // the days that lose a photo: a group may fall apart without it
  for (const row of rows) {
    const taken = TAKEN.get(row.id);
    if (taken) touched.push({ ownerId: taken.owner_id, localDateTime: taken.local_date_time });
    // files imported in place (absolute path) belong to the user and are never deleted
    if (!path.isAbsolute(storedBase(row))) fs.rmSync(originalFile(row), { force: true });
    removeThumbs(row);
    db.prepare('UPDATE albums SET thumbnail_asset_id = NULL WHERE thumbnail_asset_id = ?').run(row.id);
    db.prepare('UPDATE people SET thumbnail_asset_id = NULL WHERE thumbnail_asset_id = ?').run(row.id);
    rememberDeleted(row.id); // so a phone or browser does not send the file again
    db.prepare('DELETE FROM assets WHERE id = ?').run(row.id);
  }
  if (rows.length) tidyStacks();
  regroupAround(touched);
}

/**
 * What "delete" does to photos the caller already checked belong to them: they go to the trash, or are deleted for good when
 * `force` is set or the trash is switched off (System settings > Trash). With `deleteFromDevice` the phone app removes its
 * copy too (see deviceDeletes). On a delete for good, leaving it out keeps the choice made when the photo was trashed, and
 * `false` takes that request back.
 * @param {string[]} ids
 * @param {{ force?: boolean, deleteFromDevice?: boolean }} [options]
 */
export function removeAssets(ids, { force = false, deleteFromDevice } = {}) {
  if (force || !getAdminConfig().trash.enabled) {
    for (const part of chunks(ids)) {
      if (deleteFromDevice !== undefined)
        db.prepare(`UPDATE assets SET delete_from_device = ? WHERE id IN (${placeholders(part)})`).run(deleteFromDevice ? 1 : 0, ...part);
      purgeAssets(db.prepare(`SELECT id, owner_id, original_path, original_file_name, extension FROM assets WHERE id IN (${placeholders(part)})`).all(...part));
    }
    return;
  }
  const deletedAt = nowSec();
  db.transaction(() => {
    for (const part of chunks(ids))
      db.prepare(`UPDATE assets SET deleted_at = ?, delete_from_device = ? WHERE id IN (${placeholders(part)}) AND deleted_at IS NULL`).run(deletedAt, deleteFromDevice ? 1 : 0, ...part);
  });
}
