import { Router } from 'express';
import { newId } from '../core/ids.js';
import fs from 'node:fs';
import { HttpError, requireAuth } from '../auth/auth.js';
import { db } from '../core/db.js';
import { dissolveStack, ownedIds, tidyStacks, viewableAsset } from '../auth/access.js';
import { chunks, nowSec, placeholders, stringList } from '../core/util.js';
import { personDto, toAssetDtos } from '../assets/assets.js';
import { THUMB_SIZES, thumbFile } from '../core/paths.js';
import { makePersonThumbnail, personThumbFile } from '../faces/picture.js';
import { getSharp } from '../media/media.js';

// People (with their faces) and stacks: two ways to organise assets besides albums.
export const peopleRouter = Router();
export const stacksRouter = Router();
export const facesRouter = Router();
for (const r of [peopleRouter, stacksRouter, facesRouter]) r.use(requireAuth);

// ---- people -------------------------------------------------------------------------------------------------------
// Faces are found by the "Recognize faces" job (jobs/faces.js, faces/): every night, or when the admin runs it. It saves
// the faces (asset_faces) and groups them into people. People can also be created, renamed, hidden, favourited, merged and
// deleted here, and faces moved between them or drawn by hand (below, /faces). person_assets is kept right by triggers.

const getPerson = (id, userId) => {
  const p = db.prepare('SELECT * FROM people WHERE id = ? AND owner_id = ?').get(id, userId);
  if (!p) throw new HttpError(404, 'Person not found');
  return p;
};

// a person is listed when it has a name or at least one photo: a person left with nothing is removed by the job
const LISTED = "(name <> '' OR EXISTS (SELECT 1 FROM person_assets pa WHERE pa.person_id = people.id))";

peopleRouter.get('/', (req, res) => {
  const withHidden = req.query.withHidden === 'true';
  const page = Math.max(1, Number(req.query.page) || 1);
  const size = Math.max(1, Math.min(1000, Number(req.query.size) || 500));
  const where = (withHidden ? 'owner_id = ?' : 'owner_id = ? AND is_hidden = 0') + ' AND ' + LISTED;
  // favourites first, then the ones with a name, then the one in most photos (like Immich)
  const rows = db
    .prepare(
      `SELECT * FROM people WHERE ${where}
       ORDER BY is_favorite DESC, name = '', (SELECT COUNT(*) FROM person_assets pa WHERE pa.person_id = people.id) DESC, name COLLATE NOCASE
       LIMIT ? OFFSET ?`,
    )
    .all(req.user.id, size + 1, (page - 1) * size);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM people WHERE owner_id = ? AND ${LISTED}`).get(req.user.id).n;
  const hidden = db.prepare(`SELECT COUNT(*) AS n FROM people WHERE owner_id = ? AND is_hidden = 1 AND ${LISTED}`).get(req.user.id).n;
  res.json({ people: rows.slice(0, size).map(personDto), hasNextPage: rows.length > size, total, hidden });
});

peopleRouter.post('/', (req, res) => {
  const id = newId();
  db.prepare('INSERT INTO people (id, owner_id, name, birth_date, is_hidden, is_favorite) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    req.user.id,
    String(req.body?.name ?? '').trim(),
    req.body?.birthDate ?? null,
    req.body?.isHidden ? 1 : 0,
    req.body?.isFavorite ? 1 : 0,
  );
  res.status(201).json(personDto(db.prepare('SELECT * FROM people WHERE id = ?').get(id)));
});

/** Applies the fields a client may change. featureFaceAssetId: use the face this person has in that photo as the round picture. */
async function changePerson(p, b) {
  db.prepare('UPDATE people SET name = ?, birth_date = ?, is_hidden = ?, is_favorite = ?, updated_at = ? WHERE id = ?').run(
    typeof b.name === 'string' ? b.name.trim() : p.name,
    b.birthDate !== undefined ? b.birthDate : p.birth_date,
    typeof b.isHidden === 'boolean' ? +b.isHidden : p.is_hidden,
    typeof b.isFavorite === 'boolean' ? +b.isFavorite : p.is_favorite,
    nowSec(),
    p.id,
  );
  if (typeof b.featureFaceAssetId === 'string') {
    const face = db
      .prepare('SELECT id FROM asset_faces WHERE person_id = ? AND asset_id = ? ORDER BY score * MIN(x2 - x1, y2 - y1) DESC LIMIT 1')
      .get(p.id, b.featureFaceAssetId);
    if (!face) throw new HttpError(400, 'This person is not in that photo');
    db.prepare('UPDATE people SET face_id = ?, thumbnail_asset_id = ? WHERE id = ?').run(face.id, b.featureFaceAssetId, p.id);
    await makePersonThumbnail(db, p.id, await getSharp());
  }
}

// every person in one request: the "Show & hide people" page saves all its changes at once
peopleRouter.put('/', async (req, res) => {
  const results = [];
  for (const item of Array.isArray(req.body?.people) ? req.body.people : []) {
    try {
      await changePerson(getPerson(String(item?.id), req.user.id), item);
      results.push({ id: item.id, success: true });
    } catch (error) {
      results.push({ id: item?.id, success: false, error: error instanceof HttpError && error.status === 404 ? 'no_permission' : 'unknown' });
    }
  }
  res.json(results);
});

peopleRouter.get('/:id', (req, res) => res.json(personDto(getPerson(req.params.id, req.user.id))));

peopleRouter.get('/:id/statistics', (req, res) => {
  getPerson(req.params.id, req.user.id);
  const n = db
    .prepare('SELECT COUNT(*) AS n FROM person_assets pa JOIN assets a ON a.id = pa.asset_id WHERE pa.person_id = ? AND a.deleted_at IS NULL')
    .get(req.params.id).n;
  res.json({ assets: n });
});

peopleRouter.get('/:id/thumbnail', (req, res, next) => {
  const person = getPerson(req.params.id, req.user.id);
  const done = (err) => err && !res.headersSent && next(err);
  // the face cut out of its photo; "no-cache" because the picture can change under the same address (another face chosen)
  const crop = personThumbFile(person.id);
  if (fs.existsSync(crop)) return res.sendFile(crop, { headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-cache' } }, done);
  // a person made by hand has no face yet: the whole photo they were given
  const assetId =
    person.thumbnail_asset_id ??
    db.prepare('SELECT asset_id FROM person_assets WHERE person_id = ? LIMIT 1').get(person.id)?.asset_id;
  if (!assetId) throw new HttpError(404, 'This person has no photo yet', { log: false });
  const asset = db.prepare('SELECT id, owner_id, original_path, original_file_name FROM assets WHERE id = ?').get(assetId);
  const file = asset && thumbFile(asset, 'thumbnail');
  if (!file || !fs.existsSync(file)) throw new HttpError(404, 'Thumbnail is not available');
  res.sendFile(file, { headers: { 'Content-Type': THUMB_SIZES.thumbnail.mime, 'Cache-Control': 'private, max-age=3600' } }, done);
});

peopleRouter.put('/:id', async (req, res) => {
  const p = getPerson(req.params.id, req.user.id);
  await changePerson(p, req.body ?? {});
  res.json(personDto(getPerson(p.id, req.user.id)));
});

peopleRouter.post('/:id/merge', (req, res) => {
  const target = getPerson(req.params.id, req.user.id);
  const results = stringList(req.body?.ids).map((id) => {
    if (id === target.id) return { id, success: false, error: 'unknown' };
    const source = db.prepare('SELECT * FROM people WHERE id = ? AND owner_id = ?').get(id, req.user.id);
    if (!source) return { id, success: false, error: 'no_permission' };
    db.transaction(() => {
      db.prepare('UPDATE asset_faces SET person_id = ? WHERE person_id = ?').run(target.id, source.id); // person_assets follows (trigger)
      if (!target.name && source.name) db.prepare('UPDATE people SET name = ? WHERE id = ?').run(source.name, target.id);
      db.prepare('DELETE FROM people WHERE id = ?').run(source.id);
    });
    fs.rmSync(personThumbFile(source.id), { force: true });
    return { id, success: true };
  });
  db.prepare('UPDATE people SET updated_at = ? WHERE id = ?').run(nowSec(), target.id);
  res.json(results);
});

const deletePeople = (req, ids) => {
  for (const id of ids) {
    getPerson(id, req.user.id);
    // the faces stay but are not grouped into a new person the next night: the user said this person is not wanted
    db.transaction(() => {
      db.prepare('UPDATE asset_faces SET excluded = 1 WHERE person_id = ?').run(id);
      db.prepare('DELETE FROM people WHERE id = ?').run(id);
    });
    fs.rmSync(personThumbFile(id), { force: true });
  }
};
peopleRouter.delete('/', (req, res) => (deletePeople(req, stringList(req.body?.ids)), res.status(204).end()));
peopleRouter.delete('/:id', (req, res) => (deletePeople(req, [req.params.id]), res.status(204).end()));

// ---- faces --------------------------------------------------------------------------------------------------------
// The faces of one photo, for the picture boxes and the "tag a person" editor of the web app. Only the owner of the photo
// changes them: people belong to their owner.

const faceDto = (f) => ({
  id: f.id,
  imageWidth: f.image_width,
  imageHeight: f.image_height,
  boundingBoxX1: f.x1,
  boundingBoxY1: f.y1,
  boundingBoxX2: f.x2,
  boundingBoxY2: f.y2,
  person: f.person_id ? personDto({ id: f.person_id, name: f.name, birth_date: f.birth_date, is_hidden: f.is_hidden, is_favorite: f.is_favorite, updated_at: f.updated_at }) : null,
  sourceType: f.source,
});

facesRouter.get('/', (req, res) => {
  const assetId = String(req.query.id ?? '');
  if (!viewableAsset(assetId, req.user.id, 'a.id')) throw new HttpError(404, 'Asset not found');
  res.json(
    db
      .prepare('SELECT f.*, p.name, p.birth_date, p.is_hidden, p.is_favorite, p.updated_at FROM asset_faces f LEFT JOIN people p ON p.id = f.person_id WHERE f.asset_id = ? ORDER BY f.x1')
      .all(assetId)
      .map(faceDto),
  );
});

facesRouter.post('/', (req, res) => {
  const b = req.body ?? {};
  const asset = db.prepare('SELECT id FROM assets WHERE id = ? AND owner_id = ?').get(String(b.assetId), req.user.id);
  if (!asset) throw new HttpError(404, 'Asset not found');
  const person = getPerson(String(b.personId), req.user.id);
  const [width, height, x, y, w, h] = ['imageWidth', 'imageHeight', 'x', 'y', 'width', 'height'].map((k) => Math.round(Number(b[k])));
  if (![width, height, x, y, w, h].every(Number.isFinite) || width < 1 || height < 1 || w < 1 || h < 1) throw new HttpError(400, 'The face box is not valid');
  db.prepare('INSERT INTO asset_faces (id, asset_id, person_id, image_width, image_height, x1, y1, x2, y2, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    newId(),
    asset.id,
    person.id,
    width,
    height,
    Math.max(0, x),
    Math.max(0, y),
    Math.min(width, x + w),
    Math.min(height, y + h),
    'manual',
  );
  res.status(201).end();
});

const ownFace = (id, userId) => {
  const face = db.prepare('SELECT f.* FROM asset_faces f JOIN assets a ON a.id = f.asset_id WHERE f.id = ? AND a.owner_id = ?').get(id, userId);
  if (!face) throw new HttpError(404, 'Face not found');
  return face;
};

// who this face is: the person gets it (body.id), and the face is never grouped by the job again
facesRouter.put('/:id', (req, res) => {
  const face = ownFace(req.params.id, req.user.id);
  const person = getPerson(String(req.body?.id), req.user.id);
  db.prepare('UPDATE asset_faces SET person_id = ?, excluded = 0 WHERE id = ?').run(person.id, face.id);
  res.json(personDto(getPerson(person.id, req.user.id)));
});

facesRouter.delete('/:id', (req, res) => {
  const face = ownFace(req.params.id, req.user.id);
  // a face the machine found is only taken off its person (so it comes back as nobody's, not as a new person); one drawn by hand is removed
  if (face.source === 'manual') db.prepare('DELETE FROM asset_faces WHERE id = ?').run(face.id);
  else db.prepare('UPDATE asset_faces SET person_id = NULL, excluded = 1 WHERE id = ?').run(face.id);
  res.status(204).end();
});

// ---- stacks -------------------------------------------------------------------------------------------------------

const stackDto = (stack) => {
  const rows = db.prepare('SELECT * FROM assets WHERE stack_id = ? AND deleted_at IS NULL ORDER BY (id = ?) DESC, local_date_time DESC').all(stack.id, stack.primary_asset_id);
  return { id: stack.id, primaryAssetId: stack.primary_asset_id, assets: toAssetDtos(rows) };
};

const getStack = (id, userId) => {
  const s = db.prepare('SELECT * FROM stacks WHERE id = ? AND owner_id = ?').get(id, userId);
  if (!s) throw new HttpError(404, 'Stack not found');
  return s;
};

stacksRouter.get('/', (req, res) => {
  const rows = req.query.primaryAssetId
    ? db.prepare('SELECT * FROM stacks WHERE owner_id = ? AND primary_asset_id = ?').all(req.user.id, String(req.query.primaryAssetId))
    : db.prepare('SELECT * FROM stacks WHERE owner_id = ?').all(req.user.id);
  res.json(rows.map(stackDto));
});

stacksRouter.post('/', (req, res) => {
  const ids = ownedIds(stringList(req.body?.assetIds), req.user.id);
  if (ids.length < 2) throw new HttpError(400, 'A stack needs at least two of your assets');
  // the first id sent becomes the cover
  const primary = stringList(req.body.assetIds).find((id) => ids.includes(id));
  const id = newId();
  db.prepare('INSERT INTO stacks (id, owner_id, primary_asset_id) VALUES (?, ?, ?)').run(id, req.user.id, primary);
  for (const part of chunks(ids)) db.prepare(`UPDATE assets SET stack_id = ? WHERE id IN (${placeholders(part)})`).run(id, ...part);
  tidyStacks(); // an old stack that lost members is dissolved when it is down to one
  res.status(201).json(stackDto(getStack(id, req.user.id)));
});

stacksRouter.delete('/', (req, res) => {
  for (const id of stringList(req.body?.ids)) {
    dissolveStack(getStack(id, req.user.id).id);
  }
  res.status(204).end();
});

stacksRouter.get('/:id', (req, res) => res.json(stackDto(getStack(req.params.id, req.user.id))));

stacksRouter.put('/:id', (req, res) => {
  const s = getStack(req.params.id, req.user.id);
  const primary = req.body?.primaryAssetId;
  if (!db.prepare('SELECT 1 FROM assets WHERE id = ? AND stack_id = ?').get(primary, s.id)) throw new HttpError(400, 'The cover must be part of the stack');
  db.prepare('UPDATE stacks SET primary_asset_id = ?, updated_at = ? WHERE id = ?').run(primary, nowSec(), s.id);
  res.json(stackDto(getStack(s.id, req.user.id)));
});

stacksRouter.delete('/:id', (req, res) => {
  dissolveStack(getStack(req.params.id, req.user.id).id);
  res.status(204).end();
});

stacksRouter.delete('/:id/assets/:assetId', (req, res) => {
  const s = getStack(req.params.id, req.user.id);
  const { changes } = db.prepare('UPDATE assets SET stack_id = NULL WHERE id = ? AND stack_id = ?').run(req.params.assetId, s.id);
  if (!changes) throw new HttpError(404, 'That asset is not in the stack');
  tidyStacks();
  res.status(204).end();
});

