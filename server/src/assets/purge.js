// Permanent deletion of assets: the database row (its album / tag / stack links go with it), the stored file and thumbnails.
import fs from 'node:fs';
import path from 'node:path';
import { nowIso, tidyStacks } from '../auth/access.js';
import { db } from '../core/db.js';
import { LIBRARY_DIR, removeThumbs } from '../core/paths.js';
import { getAdminConfig } from '../core/system-config.js';
import { chunks, placeholders } from '../core/util.js';
import { regroupAround } from './similar.js';

const TAKEN = db.prepare('SELECT owner_id, local_date_time FROM assets WHERE id = ?');

/** @param {{ id: string, original_path: string }[]} rows */
export function purgeAssets(rows) {
  const touched = []; // the days that lose a photo: a group may fall apart without it
  for (const row of rows) {
    const taken = TAKEN.get(row.id);
    if (taken) touched.push({ ownerId: taken.owner_id, localDateTime: taken.local_date_time });
    // files imported in place (absolute path) belong to the user and are never deleted
    if (!path.isAbsolute(row.original_path)) fs.rmSync(path.join(LIBRARY_DIR, row.original_path), { force: true });
    removeThumbs(row);
    db.prepare('UPDATE albums SET thumbnail_asset_id = NULL WHERE thumbnail_asset_id = ?').run(row.id);
    db.prepare('UPDATE people SET thumbnail_asset_id = NULL WHERE thumbnail_asset_id = ?').run(row.id);
    db.prepare('DELETE FROM assets WHERE id = ?').run(row.id);
  }
  if (rows.length) tidyStacks();
  regroupAround(touched);
}

/**
 * What "delete" does to photos the caller already checked belong to them: they go to the trash, or are deleted for good when
 * `force` is set or the trash is switched off (System settings > Trash).
 * @param {string[]} ids
 * @param {{ force?: boolean }} [options]
 */
export function removeAssets(ids, { force = false } = {}) {
  if (force || !getAdminConfig().trash.enabled) {
    for (const part of chunks(ids)) purgeAssets(db.prepare(`SELECT id, owner_id, original_path FROM assets WHERE id IN (${placeholders(part)})`).all(...part));
    return;
  }
  const deletedAt = nowIso();
  db.transaction(() => {
    for (const part of chunks(ids)) db.prepare(`UPDATE assets SET deleted_at = ? WHERE id IN (${placeholders(part)}) AND deleted_at IS NULL`).run(deletedAt, ...part);
  });
}
