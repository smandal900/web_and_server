import { Router } from 'express';
import { db } from '../core/db.js';
import { HttpError, requireAuth } from '../auth/auth.js';
import { albumFor } from '../auth/access.js';
import { AssetFilter } from '../assets/asset-filter.js';
import { VISIBILITIES, placeholders, streamJsonList, wrap } from '../core/util.js';

export const router = Router();
router.use(requireAuth);
// The answers change with every upload, edit or delete, so a client may keep a copy but must ask again before it uses it.
// Express adds an ETag to each JSON answer; a client that sends it back (the browser, the Android app's TimelineCache) gets an
// empty 304 when nothing changed, so an unchanged month costs a few hundred bytes instead of its whole list.
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-cache');
  next();
});

/** WHERE clause shared by the bucket list and a single bucket. */
function filter(req) {
  const q = req.query;
  const uid = req.user.id;
  const f = new AssetFilter();

  if (q.albumId) {
    // an album can hold photos of several people, so it is not limited to the caller's own assets
    const { album } = albumFor(String(q.albumId), uid);
    f.add('id IN (SELECT asset_id FROM album_assets WHERE album_id = ?)', album.id);
  } else if (q.userId && String(q.userId) !== uid) {
    // one partner's library (the partner page): only for someone who shares with the caller, and only the ordinary timeline of it
    const partnerId = String(q.userId);
    if (!db.prepare('SELECT 1 FROM partners WHERE shared_by_id = ? AND shared_with_id = ?').get(partnerId, uid)) {
      throw new HttpError(403, 'This person does not share their photos with you');
    }
    f.add('owner_id = ?', partnerId).trashed(false).add("visibility = 'timeline'").favorite(q.isFavorite).type(q.type);
    if (q.personId) f.people([String(q.personId)]);
    if (q.tagId) f.tags([String(q.tagId)]);
    if (q.withStacked === 'true') f.collapseStacks();
    return { clause: f.clause, params: f.params, desc: q.order !== 'asc' };
  } else {
    // partners who chose to show the shared photos in the timeline: only the ordinary timeline (the apps ask for it with
    // visibility=timeline), never their archive, locked folder or trash. Everything else stays the caller's own.
    const ordinary = q.isTrashed !== 'true' && (q.visibility === 'timeline' || !VISIBILITIES.has(q.visibility));
    const partnerIds =
      q.withPartners === 'true' && ordinary
        ? db.prepare('SELECT shared_by_id FROM partners WHERE shared_with_id = ? AND in_timeline = 1').all(uid).map((r) => r.shared_by_id)
        : [];
    if (partnerIds.length) f.add(`(owner_id = ? OR owner_id IN (${placeholders(partnerIds)}))`, uid, ...partnerIds);
    else f.add('owner_id = ?', uid);
  }

  f.trashed(q.isTrashed === 'true').favorite(q.isFavorite).type(q.type);
  // without a visibility: the ordinary timeline, or inside an album everything except the locked folder
  f.visibility(req, q.visibility, q.albumId ? "visibility != 'locked'" : q.isTrashed !== 'true' ? "visibility = 'timeline'" : null);
  if (q.personId) f.people([String(q.personId)]);
  if (q.tagId) f.tags([String(q.tagId)]);
  if (q.withStacked === 'true') f.collapseStacks(); // only the cover of each stack

  return { clause: f.clause, params: f.params, desc: q.order !== 'asc' };
}

// The outline of the timeline: one entry per month with its number of photos (no photos are sent).
router.get('/months', (req, res) => {
  const { clause, params, desc } = filter(req);
  // one query per day; the months are made from the days, so a month's count is always the sum of its days
  const rows = db
    .prepare(
      `SELECT strftime('%Y-%m-%d', local_date_time, 'unixepoch') AS day, COUNT(*) AS count,
         AVG(CAST(COALESCE(edit_width, width) AS REAL) / NULLIF(COALESCE(edit_height, height), 0)) AS ratio,
         SUM(stack_id IS NULL AND similar_id IS NOT NULL) AS similar_rows,
         COUNT(DISTINCT CASE WHEN stack_id IS NULL THEN similar_id END) AS similar_groups
       FROM assets WHERE ${clause} GROUP BY day ORDER BY day ${desc ? 'DESC' : 'ASC'}`,
    )
    .all(...params);
  const byMonth = new Map();
  for (const r of rows) {
    if (!r.day) continue;
    const month = r.day.slice(0, 7);
    let entry = byMonth.get(month);
    if (!entry) byMonth.set(month, (entry = { timeBucket: `${month}-01T00:00:00.000Z`, count: 0, days: [] }));
    entry.count += r.count;
    // the days a month has, so a client can size the month before loading it: how many photos each holds, their average shape
    // (width / height) and how many tiles they make when similar photos share one tile
    entry.days.push({
      day: r.day,
      count: r.count,
      ratio: r.ratio ? Math.round(r.ratio * 100) / 100 : 1,
      tiles: r.count - r.similar_rows + r.similar_groups,
    });
  }
  res.json([...byMonth.values()]);
});

// One month of assets: a list with one object per photo, in display order.
router.get('/bucket', (req, res) => {
  const month = String(req.query.timeBucket ?? '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, 'timeBucket should be a date');

  const { clause, params, desc } = filter(req);
  const dir = desc ? 'DESC' : 'ASC';
  // local_date_time is a timestamp (the wall clock counted as UTC): a month is the seconds from its first midnight to the next one's
  const [year, monthNumber] = month.split('-').map(Number);
  const first = Date.UTC(year, monthNumber - 1, 1) / 1000;
  const next = Date.UTC(year, monthNumber, 1) / 1000;
  const rows = db
    .prepare(
      `SELECT assets.*, CASE WHEN stack_id IS NULL THEN NULL ELSE
         stack_id || ',' || (SELECT COUNT(*) FROM assets x WHERE x.stack_id = assets.stack_id AND x.deleted_at IS NULL) END AS stack_info
       FROM assets WHERE ${clause} AND local_date_time >= ? AND local_date_time < ?
       ORDER BY local_date_time ${dir}, id ${dir}`,
    )
    .all(...params, first, next);

  res.json(
    rows.map((r) => {
      const w = r.edit_width ?? r.width;
      const h = r.edit_height ?? r.height;
      // A field that has no value (undefined) is left out of the answer: both apps read a missing one as null / "timeline", so a photo
      // costs only what it has. (The upload time, createdAt, is not sent: no client reads it here.)
      return {
        id: r.id,
        ownerId: r.owner_id,
        fileCreatedAt: r.file_created_at,
        localOffsetHours: r.local_offset_hours,
        duration: r.duration_ms ?? undefined, // photos have none
        isFavorite: !!r.is_favorite,
        isImage: r.type === 'IMAGE',
        isTrashed: !!r.deleted_at,
        ratio: w && h ? Math.round((w / h) * 100) / 100 : 1, // two decimals, like the day summary above
        stack: r.stack_info ? [r.stack_info.split(',')[0], Number(r.stack_info.split(',')[1])] : undefined,
        // photos of one group of similar ones (assets/similar.js) share this id; left out when alone. A photo in a stack keeps its own tile.
        similarId: (r.stack_id ? null : r.similar_id) ?? undefined,
        updatedAt: r.updated_at, // tells a client that a cached thumbnail is out of date: an edit changes it
        visibility: r.visibility === 'timeline' ? undefined : r.visibility, // the archive and the locked folder say so
      };
    }),
  );
});

// "Select all": every photo of the current view, as one small row each: [id, flags].
// The grid only holds the months near the screen, so it cannot select what it has not loaded. This is a few dozen
// bytes per photo, sent in pages, so even a very large library costs the server almost nothing.
//   flags: 1 favorite, 2 archived, 4 locked, 8 video, 16 trashed
const SELECTION_PAGE = 2000;

router.get(
  '/selection',
  wrap(async (req, res) => {
    const { clause, params } = filter(req);
    const page = db.prepare(
      `SELECT rowid AS rid, id, is_favorite, visibility, type, deleted_at FROM assets WHERE ${clause} AND rowid > ? ORDER BY rowid LIMIT ?`,
    );
    let after = 0;
    await streamJsonList(res, null, '', () => {
      const rows = page.all(...params, after, SELECTION_PAGE);
      if (rows.length) after = rows[rows.length - 1].rid;
      return rows.map((r) => [
        r.id,
        (r.is_favorite ? 1 : 0) | (r.visibility === 'archive' ? 2 : 0) | (r.visibility === 'locked' ? 4 : 0) | (r.type === 'VIDEO' ? 8 : 0) | (r.deleted_at ? 16 : 0),
      ]);
    });
  }),
);
