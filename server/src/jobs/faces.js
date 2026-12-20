// Housekeeping job: looks for faces in the photos that were not looked at yet and groups the faces into people (faces/).
// New photos are not scanned when they arrive (that would slow the upload and the Pi's 1 GB would have the models open next to
// the server): the daily run, or "Run job" on the admin page, takes them in. Every photo is scanned once; the faces and the
// numbers that tell them apart are stored, so grouping again never needs the picture. The job can be stopped at any photo and
// picks up where it ended. People appear as it goes (every GROUP_EVERY photos), not only at the end.
import { newId } from '../core/ids.js';
import fs from 'node:fs';
import { db } from '../core/db.js';
import { getAdminConfig } from '../core/system-config.js';
import { nowSec } from '../core/util.js';
import { detectFaces } from '../faces/detect.js';
import { alignFace, embedFace } from '../faces/embed.js';
import { openFaceModels } from '../faces/models.js';
import { groupFaces } from '../faces/people.js';
import { loadPicture, makePersonThumbnail, personThumbFile } from '../faces/picture.js';
import { checkStop, reportProgress } from './control.js';

const BATCH = 100;
const GROUP_EVERY = 150; // photos between two groupings
const MIN_FACE_PX = 36; // a face smaller than this (in a picture of at most 1440 px) is too blurred to tell from another

// photos only: a video has no face to look at, the trash and the locked folder do not belong in anybody's people
const SCANNABLE = "type = 'IMAGE' AND deleted_at IS NULL AND visibility != 'locked' AND faces_scanned_at IS NULL";
const nextPhotos = db.prepare(`SELECT rowid AS rid, id, owner_id, original_path, original_file_name, extension FROM assets WHERE ${SCANNABLE} AND rowid > ? ORDER BY rowid LIMIT ?`);
const waiting = () => db.prepare(`SELECT COUNT(*) AS n FROM assets WHERE ${SCANNABLE}`).get().n;
const OWNERS_TO_GROUP = `SELECT DISTINCT a.owner_id FROM asset_faces f JOIN assets a ON a.id = f.asset_id
  WHERE f.grouped = 0 AND f.person_id IS NULL AND f.excluded = 0 AND length(f.embedding) = 512 AND f.model = ?`;

// between two photos: let waiting requests run, and end here if the admin pressed Stop
const tick = (progress) => async () => {
  await new Promise((resolve) => setImmediate(resolve));
  checkStop(progress);
};

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function recognizeFaces() {
  const ml = getAdminConfig().machineLearning;
  const settings = ml.facialRecognition;
  if (!ml.enabled || !settings.enabled) return 'Skipped: face recognition is off (System settings > Face recognition).';
  const modelName = settings.modelName;

  const { getSharp } = await import('../media/media.js');
  const sharp = await getSharp();
  const stats = { photos: 0, faces: 0, unreadable: 0, people: 0, joined: 0 };
  let firstFailure = '';
  const progress = () => `Looked at ${plural(stats.photos, 'photo')} (${plural(stats.faces, 'face')}) and made ${plural(stats.people, 'person', 'people')} before it was stopped`;

  let sinceGrouping = 0;
  const group = async () => {
    for (const { owner_id: ownerId } of db.prepare(OWNERS_TO_GROUP).all(modelName)) {
      const { attached, created } = await groupFaces({
        ownerId,
        model: modelName,
        maxDistance: settings.maxDistance,
        minFaces: settings.minFaces,
        tick: tick(progress),
      });
      stats.joined += attached;
      stats.people += created.length;
      for (const id of created) await makePersonThumbnail(db, id, sharp).catch((error) => console.warn(`[faces] no picture for a new person: ${error.message}`));
    }
    sinceGrouping = 0;
  };

  const toScan = waiting();
  if (toScan) {
    reportProgress(0, toScan);
    const models = await openFaceModels(modelName);
    try {
      const scan = async (row) => {
        let picture;
        try {
          picture = await loadPicture(row, sharp);
        } catch (error) {
          // a photo sharp cannot read (a format it does not know, a missing file) is not tried again every night
          stats.unreadable++;
          firstFailure ||= `${row.original_file_name}: ${error.message}`;
          db.prepare('UPDATE assets SET faces_scanned_at = ? WHERE id = ?').run(nowSec(), row.id);
          return;
        }
        const found = await detectFaces(models, picture, { sharp, minScore: settings.minScore });
        const faces = [];
        for (const face of found) {
          const [x1, y1, x2, y2] = face.box.map(Math.round);
          if (!face.points || Math.min(x2 - x1, y2 - y1) < MIN_FACE_PX) continue;
          const embedding = await embedFace(models, alignFace(picture, face.points));
          faces.push({
            id: newId(),
            box: [Math.max(0, x1), Math.max(0, y1), Math.min(picture.width, x2), Math.min(picture.height, y2)],
            score: face.score,
            embedding: Buffer.from(embedding.buffer),
          });
        }
        db.transaction(() => {
          for (const f of faces) {
            db.prepare(
              `INSERT INTO asset_faces (id, asset_id, image_width, image_height, x1, y1, x2, y2, score, embedding, model) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            ).run(f.id, row.id, picture.width, picture.height, ...f.box, f.score, f.embedding, models.name);
          }
          db.prepare('UPDATE assets SET faces_scanned_at = ? WHERE id = ?').run(nowSec(), row.id);
        });
        stats.faces += faces.length;
      };

      for (let after = 0; ; ) {
        const rows = nextPhotos.all(after, BATCH);
        if (!rows.length) break;
        after = rows.at(-1).rid;
        for (const row of rows) {
          checkStop(progress); // safe point: a photo is saved whole or not at all
          await scan(row);
          stats.photos++;
          reportProgress(stats.photos, toScan);
          if (++sinceGrouping >= GROUP_EVERY) await group();
        }
      }
    } finally {
      await models.release();
    }
  }
  await group();
  const tidied = await tidyPeople(sharp);

  const parts = [];
  if (stats.photos) parts.push(`Looked at ${plural(stats.photos, 'photo')}: ${plural(stats.faces, 'face')} found`);
  if (stats.people || stats.joined) parts.push(`${plural(stats.people, 'new person', 'new people')}, ${plural(stats.joined, 'face')} added to people already known`);
  if (tidied) parts.push(`${plural(tidied, 'empty person', 'empty people')} removed`);
  if (stats.unreadable) throw new Error(`${plural(stats.unreadable, 'photo')} could not be read (${firstFailure})${parts.length ? `; ${parts.join('; ')}` : ''}`);
  return parts.length ? parts.join('; ') : 'Every photo has been looked at';
}

/**
 * People nobody named whose photos are all gone are removed; a person whose picture is missing gets one made (the face that
 * was used may be deleted, or the people folder cleaned).
 * @returns {Promise<number>} how many people were removed
 */
async function tidyPeople(sharp) {
  const gone = db
    .prepare(`DELETE FROM people WHERE name = '' AND NOT EXISTS (SELECT 1 FROM person_assets WHERE person_id = people.id)`)
    .run().changes;
  const rows = db.prepare('SELECT id, face_id FROM people').all();
  for (const person of rows) {
    const faceExists = person.face_id && db.prepare('SELECT 1 FROM asset_faces WHERE id = ? AND person_id = ?').get(person.face_id, person.id);
    if (faceExists && fs.existsSync(personThumbFile(person.id))) continue;
    if (!faceExists) {
      const best = db
        .prepare('SELECT id FROM asset_faces WHERE person_id = ? ORDER BY score * MIN(x2 - x1, y2 - y1) DESC LIMIT 1')
        .get(person.id);
      db.prepare('UPDATE people SET face_id = ? WHERE id = ?').run(best?.id ?? null, person.id);
      if (!best) continue;
    }
    await makePersonThumbnail(db, person.id, sharp).catch((error) => console.warn(`[faces] no picture for a person: ${error.message}`));
    checkStop();
  }
  return Number(gone);
}
