import { Router } from 'express';
import { HttpError, extractToken, isElevated, requireAuth, requireElevated } from '../auth/auth.js';
import { db } from '../core/db.js';
import { absolutePath, normalizeChecksum, toAssetDto } from '../assets/assets.js';
import { deletedChecksums, deviceDeletes, forgetDeleted, tickedCount, trashedChecksums } from '../assets/deleted.js';
import { AssetFilter } from '../assets/asset-filter.js';
import { linkByKey, linkHasAsset, ownedIds, viewableAsset } from '../auth/access.js';
import { NOW_SQL, VISIBILITIES, chunks, joinFileName, placeholders, toEpoch, wrap } from '../core/util.js';
import { removeAssets } from '../assets/purge.js';
import { regroupAround } from '../assets/similar.js';
import { PREVIEW_FORMATS, THUMB_SIZES, isWritten, storedBase, thumbFile } from '../core/paths.js';
import { getAdminConfig, previewFormat } from '../core/system-config.js';

// "media" group: metadata, thumbnails, original files, video playback, and the changes made to existing assets
// (favorite, archive, trash, delete, edits, download). Uploads live in assets-upload.js.
// sharp is only imported when a thumbnail has to be rendered (see below).
export const router = Router();

/** A signed-in user, or a visitor holding the key of a shared link (only for reading assets that the link contains). */
function authOrKey(req, res, next) {
  if (extractToken(req)) return requireAuth(req, res, next);
  const key = req.query.key ?? req.query.slug;
  if (key) {
    const link = linkByKey(String(key), req.query.password);
    if (link) {
      req.sharedLink = link;
      return next();
    }
  }
  next(new HttpError(401, 'Authentication required'));
}
router.use(authOrKey);

const needUser = (req, _res, next) => next(req.user ? undefined : new HttpError(401, 'Authentication required'));

/** An asset the caller may look at. Locked-folder assets also need an unlocked session. */
const getReadable = (req) => {
  const id = req.params.id;
  let row;
  if (req.user) row = viewableAsset(id, req.user.id);
  else if (req.sharedLink && linkHasAsset(req.sharedLink, id)) row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id);
  if (!row) throw new HttpError(404, 'Asset not found');
  // a shared-link visitor has no session to unlock, so never sees a locked photo
  if (row.visibility === 'locked' && !(req.user && isElevated(req))) throw new HttpError(401, 'Elevated session required');
  return row;
};

const getOwned = (id, userId) => {
  const row = db.prepare('SELECT * FROM assets WHERE id = ? AND owner_id = ?').get(id, userId);
  if (!row) throw new HttpError(404, 'Asset not found');
  return row;
};

const sendOriginal = (res, next, row) =>
  res.sendFile(
    absolutePath(row),
    {
      headers: {
        'Content-Type': row.mime_type,
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(joinFileName(row.original_file_name, row.extension))}`,
        'Cache-Control': 'private, max-age=86400',
      },
    },
    (err) => {
      if (err && !res.headersSent) next(err.code === 'ENOENT' ? new HttpError(404, 'Original file is missing') : err);
    },
  );

router.get('/statistics', needUser, (req, res) => {
  const f = new AssetFilter().add('owner_id = ?', req.user.id).trashed(req.query.isTrashed === 'true').favorite(req.query.isFavorite).visibility(req, req.query.visibility);
  const rows = db.prepare(`SELECT type, COUNT(*) AS n FROM assets WHERE ${f.clause} GROUP BY type`).all(...f.params);
  const count = (type) => rows.find((r) => r.type === type)?.n ?? 0;
  res.json({ images: count('IMAGE'), videos: count('VIDEO'), total: count('IMAGE') + count('VIDEO') });
});

// Files deleted for good (assets/deleted.js). The phone asks for the list to know which of its files not to send, and
// "Back up again" / "Upload again" takes a file off it. Here and not with the uploads, so asking does not start the transfer child.
router.get('/deleted', needUser, (req, res) => res.json({ checksums: deletedChecksums(req.user.id), trashed: trashedChecksums(req.user.id) }));
// What the phone has to remove because "also delete from my phone" was ticked on the web.
router.get('/device-deletes', needUser, (req, res) => res.json(deviceDeletes(req.user.id)));
// How many of these photos already have the box ticked, so the "Delete permanently" popup can show it.
router.post('/device-deletes/count', needUser, (req, res) => res.json({ count: tickedCount(ownedIds(req.body?.ids, req.user.id)) }));
router.post('/deleted/forget', needUser, (req, res) => {
  const given = Array.isArray(req.body?.checksums) ? req.body.checksums : [];
  forgetDeleted(req.user.id, given.map(normalizeChecksum).filter(Boolean));
  res.status(204).end();
});

// ---- changing assets ----------------------------------------------------------------------------------------------

/** Wall-clock part and UTC instant (both as timestamps, whole seconds) and the offset of a date the user typed (with or without a UTC offset). */
function parseTakenAt(value) {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/.exec(String(value));
  if (!m) throw new HttpError(400, 'dateTimeOriginal should be a valid date');
  const zone = m[3] && m[3] !== 'Z' ? m[3].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2') : 'Z';
  const instant = new Date(`${m[1]}T${m[2]}${zone}`);
  if (Number.isNaN(instant.getTime())) throw new HttpError(400, 'dateTimeOriginal should be a valid date');
  const offset = zone === 'Z' ? 0 : (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) + Number(zone.slice(4, 6)) / 60);
  return { fileCreatedAt: toEpoch(instant), localDateTime: toEpoch(`${m[1]}T${m[2]}Z`), offset };
}

function applyUpdate(req, ids, body) {
  // check the request first, so a bad one is refused (and logged) even when none of the ids belong to the caller
  if (body.visibility !== undefined) {
    if (!VISIBILITIES.has(body.visibility)) throw new HttpError(400, 'visibility must be one of: archive, timeline, hidden, locked');
    if (body.visibility === 'locked') requireElevated(req);
  }
  const taken = body.dateTimeOriginal !== undefined ? parseTakenAt(body.dateTimeOriginal) : null;

  const owned = ownedIds(ids, req.user.id);
  if (owned.length === 0) return owned;
  const touched = `updated_at = ${NOW_SQL}`;
  const exifChanges = {};
  if (body.description !== undefined) exifChanges.description = String(body.description ?? '') || null;
  if (body.latitude !== undefined && body.longitude !== undefined) {
    const lat = Number(body.latitude);
    const lon = Number(body.longitude);
    if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) throw new HttpError(400, 'latitude / longitude are out of range');
    exifChanges.latitude = lat;
    exifChanges.longitude = lon;
  }
  const write = db.prepare(`UPDATE assets SET exif = ?, ${touched} WHERE id = ?`);
  // a piece at a time: the id list can be as long as the whole library, the SQL and memory use must not grow with it
  const updatePart = (part) => {
    const marks = placeholders(part);
    if (typeof body.isFavorite === 'boolean') {
      db.prepare(`UPDATE assets SET is_favorite = ?, ${touched} WHERE id IN (${marks})`).run(body.isFavorite ? 1 : 0, ...part);
    }
    if (body.visibility !== undefined) db.prepare(`UPDATE assets SET visibility = ?, ${touched} WHERE id IN (${marks})`).run(body.visibility, ...part);
    if (taken) {
      const before = db.prepare(`SELECT owner_id, local_date_time FROM assets WHERE id IN (${marks})`).all(...part);
      db.prepare(`UPDATE assets SET file_created_at = ?, local_date_time = ?, local_offset_hours = ?, ${touched} WHERE id IN (${marks})`).run(
        taken.fileCreatedAt,
        taken.localDateTime,
        taken.offset,
        ...part,
      );
      // the photos leave the groups of their old day and may join those of the new one
      regroupAround(before.flatMap((r) => [
        { ownerId: r.owner_id, localDateTime: r.local_date_time },
        { ownerId: r.owner_id, localDateTime: taken.localDateTime },
      ]));
    }
    if (Object.keys(exifChanges).length) {
      for (const row of db.prepare(`SELECT id, exif FROM assets WHERE id IN (${marks})`).all(...part)) {
        write.run(JSON.stringify({ ...(row.exif ? JSON.parse(row.exif) : {}), ...exifChanges }), row.id);
      }
    }
  };
  db.transaction(() => chunks(owned).forEach(updatePart)); // one disk sync for the whole batch
  return owned;
}

router.put('/', needUser, (req, res) => {
  applyUpdate(req, req.body?.ids, req.body ?? {});
  res.status(204).end();
});

router.delete('/', needUser, (req, res) => {
  // with the trash switched off (System settings > Trash) a delete is always for good
  const fromDevice = typeof req.body?.deleteFromDevice === 'boolean' ? req.body.deleteFromDevice : undefined;
  removeAssets(ownedIds(req.body?.ids, req.user.id), { force: !!req.body?.force, deleteFromDevice: fromDevice });
  res.status(204).end();
});

// ---- reading ---------------------------------------------------------------------------------------------------------

router.get('/:id', (req, res) => res.json(toAssetDto(getReadable(req))));

router.put('/:id', needUser, (req, res) => {
  getOwned(req.params.id, req.user.id);
  applyUpdate(req, [req.params.id], req.body ?? {});
  res.json(toAssetDto(getOwned(req.params.id, req.user.id)));
});

router.get(
  '/:id/thumbnail',
  wrap(async (req, res, next) => {
    const row = getReadable(req);
    const wanted = req.query.size === 'preview' || req.query.size === 'fullsize' ? 'preview' : 'thumbnail';

    // a browser can show most photos as they are (edited photos go through the rendered preview)
    if (req.query.size === 'fullsize' && row.type === 'IMAGE' && !row.edits && /^image\/(jpeg|png|webp|gif|avif)$/.test(row.mime_type)) {
      return sendOriginal(res, next, row);
    }

    const format = previewFormat();
    let file = thumbFile(row, wanted, format);
    let mime = wanted === 'preview' ? PREVIEW_FORMATS[format].mime : THUMB_SIZES.thumbnail.mime;
    if (wanted === 'preview' && !isWritten(file)) {
      // a preview made in the other format (before webp became the default, or before the setting changed) is served as it is
      for (const [other, info] of Object.entries(PREVIEW_FORMATS)) {
        const old = thumbFile(row, 'preview', other);
        if (other !== format && isWritten(old)) [file, mime] = [old, info.mime];
      }
    }
    if (!isWritten(file)) {
      try {
        // Loaded on first use only: most requests are served from disk and never pay for sharp.
        const { generateThumbnails } = await import('../media/media.js');
        await generateThumbnails(
          { id: row.id, ownerId: row.owner_id, originalPath: storedBase(row), type: row.type, filePath: absolutePath(row), durationMs: row.duration_ms, edits: row.edits ? JSON.parse(row.edits) : null },
          [wanted],
          false,
        );
      } catch (error) {
        throw new HttpError(404, `Thumbnail is not available: ${error.message}`);
      }
    }
    res.sendFile(file, { headers: { 'Content-Type': mime, 'Cache-Control': 'private, max-age=86400' } }, (err) => {
      if (err && !res.headersSent) next(err);
    });
  }),
);

// OCR and face detection need the machine-learning service, which is not part of this server.
router.get('/:id/ocr', (req, res) => {
  getReadable(req);
  res.json([]);
});

router.get('/:id/original', (req, res, next) => {
  const row = getReadable(req);
  if (req.sharedLink && !req.sharedLink.allow_download) throw new HttpError(403, 'Downloads are not allowed for this link');
  sendOriginal(res, next, row);
});

// Range requests are handled by sendFile, so seeking works in the video player.
router.get('/:id/video/playback', (req, res, next) => {
  const row = getReadable(req);
  if (row.type !== 'VIDEO') throw new HttpError(400, 'Asset is not a video');
  sendOriginal(res, next, row);
});

// Real-time transcoding (admin: FFmpeg > Real-time transcoding): the video as a playlist of short segments, each one made by
// ffmpeg when the player asks for it. Nothing is stored and the original is not touched; see media/stream.js.
// 404 when this video is played as it is (the setting is off, or it is already small): the player then uses /video/playback.
router.get(
  '/:id/video/stream/:file',
  wrap(async (req, res) => {
    const row = getReadable(req);
    if (row.type !== 'VIDEO') throw new HttpError(400, 'Asset is not a video');
    const { streamPlan, segmentCount, playlist, pipeSegment } = await import('../media/stream.js');
    const plan = streamPlan(row, getAdminConfig().ffmpeg);
    if (!plan) throw new HttpError(404, 'This video is played as it is');

    if (req.params.file === 'index.m3u8') {
      // a relative segment address does not inherit the playlist's query: a visitor of a shared link needs the key in each one
      const query = new URLSearchParams({ v: plan.version });
      for (const name of ['key', 'slug', 'password']) if (req.query[name]) query.set(name, String(req.query[name]));
      res.set({ 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-cache' }).send(playlist(plan, `?${query}`));
      return;
    }
    const segment = /^(\d+)\.ts$/.exec(req.params.file);
    if (!segment || Number(segment[1]) >= segmentCount(plan)) throw new HttpError(404, 'No such segment');
    try {
      await pipeSegment(res, absolutePath(row), Number(segment[1]), plan);
    } catch (error) {
      throw new HttpError(500, `The video could not be converted: ${error.message}`);
    }
  }),
);

// ---- edits (crop / rotate / mirror / enhance / shadow), applied to the thumbnails and the preview -------------------------------

const EDIT_ACTIONS = {
  crop: (p) => ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(p?.[k])) && p.width > 0 && p.height > 0 && p.x >= 0 && p.y >= 0,
  rotate: (p) => [90, 180, 270].includes(p?.angle),
  mirror: (p) => p?.axis === 'horizontal' || p?.axis === 'vertical',
  // automatic correction of exposure, contrast and colour (media/enhance.js); strength 1 is the full correction
  enhance: (p) => Number.isFinite(p?.strength) && p.strength >= 0 && p.strength <= 1,
  // a shadow to lift (media/shadow.js): the area painted over it is round stamps of `radius` (a fraction of the long side of the
  // picture) at `points` ([x, y], 0 to 1000 across and down the whole picture); strength 1 is the full correction
  shadow: (p) =>
    Number.isFinite(p?.strength) &&
    p.strength >= 0 &&
    p.strength <= 1 &&
    Number.isFinite(p?.radius) &&
    p.radius >= 0.005 &&
    p.radius <= 0.25 &&
    Array.isArray(p?.points) &&
    p.points.length >= 1 &&
    p.points.length <= 400 &&
    p.points.every((q) => Array.isArray(q) && q.length === 2 && q.every((v) => Number.isFinite(v) && v >= 0 && v <= 1000)),
};

/** The edits as they are kept, or a 400 for a list that is not made of known edits (and at most one enhance). */
function checkEdits(edits) {
  if (!Array.isArray(edits) || edits.length > 16) throw new HttpError(400, 'edits should be a list of at most 16');
  for (const e of edits) {
    if (!Object.hasOwn(EDIT_ACTIONS, e?.action) || !EDIT_ACTIONS[e.action](e.parameters)) throw new HttpError(400, `Invalid edit: ${JSON.stringify(e)}`);
  }
  if (edits.filter((e) => e.action === 'enhance').length > 1) throw new HttpError(400, 'Only one enhance edit is allowed');
  if (edits.filter((e) => e.action === 'shadow').length > 1) throw new HttpError(400, 'Only one shadow edit is allowed');
  return edits.map((e) => ({ action: e.action, parameters: e.parameters }));
}

const readEdits = (row) => (row.edits ? JSON.parse(row.edits) : []);

router.get('/:id/edits', needUser, (req, res) => {
  const row = getOwned(req.params.id, req.user.id);
  res.json({ assetId: row.id, edits: readEdits(row) });
});

async function storeEdits(row, edits) {
  const { generateThumbnails, editedSize } = await import('../media/media.js');
  const job = { id: row.id, ownerId: row.owner_id, originalPath: storedBase(row), type: row.type, filePath: absolutePath(row), durationMs: row.duration_ms, edits };
  const thumbhash = await generateThumbnails(job, ['thumbnail', 'preview'], true);
  const size = edits.length ? await editedSize(job.filePath, edits, row.id) : { width: null, height: null };
  db.prepare(
    `UPDATE assets SET edits = ?, edit_width = ?, edit_height = ?, thumbhash = COALESCE(?, thumbhash),
     updated_at = ${NOW_SQL} WHERE id = ?`,
  ).run(edits.length ? JSON.stringify(edits) : null, size.width, size.height, thumbhash, row.id);
  // the boxes of the faces were measured in the old picture: forget them, the faces job looks at the new one (people stay)
  db.prepare('DELETE FROM asset_faces WHERE asset_id = ?').run(row.id);
  db.prepare('UPDATE assets SET faces_scanned_at = NULL WHERE id = ?').run(row.id);
  regroupAround([{ ownerId: row.owner_id, localDateTime: row.local_date_time }]); // the picture changed: so may its group
}

router.put(
  '/:id/edits',
  needUser,
  wrap(async (req, res) => {
    const row = getOwned(req.params.id, req.user.id);
    if (row.type !== 'IMAGE') throw new HttpError(400, 'Only photos can be edited');
    const edits = req.body?.edits;
    if (!Array.isArray(edits) || edits.length === 0) throw new HttpError(400, 'edits should not be empty');
    const clean = checkEdits(edits);
    await storeEdits(row, clean);
    res.json({ assetId: row.id, edits: clean });
  }),
);

// What the photo would look like with the edits in the query (`edits` is JSON, as in the body of PUT), as a small JPEG. Nothing is
// saved: it is what the editor of the app shows while the user chooses. `size` is the longest side in pixels.
router.get(
  '/:id/edits/preview',
  needUser,
  wrap(async (req, res) => {
    const row = getOwned(req.params.id, req.user.id);
    if (row.type !== 'IMAGE') throw new HttpError(400, 'Only photos can be edited');
    let edits;
    try {
      edits = req.query.edits ? JSON.parse(String(req.query.edits)) : [];
    } catch {
      throw new HttpError(400, 'edits should be JSON');
    }
    edits = checkEdits(edits);
    const maxSide = Math.min(2048, Math.max(200, Number(req.query.size) || 1080));
    // the app drops a request when the user moves the slider on: do not spend a turn on a picture nobody waits for
    let dropped = false;
    res.on('close', () => {
      if (!res.writableFinished) dropped = true;
    });
    const { renderPreview } = await import('../media/media.js');
    let jpeg;
    try {
      jpeg = await renderPreview(absolutePath(row), edits, { maxSide, cancelled: () => dropped });
    } catch (error) {
      if (dropped) return;
      throw error;
    }
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=300' }).send(jpeg);
  }),
);

router.delete(
  '/:id/edits',
  needUser,
  wrap(async (req, res) => {
    const row = getOwned(req.params.id, req.user.id);
    if (readEdits(row).length) await storeEdits(row, []);
    res.status(204).end();
  }),
);
