// Housekeeping job (run by jobs/index.js once a day): gives photos and videos that have GPS
// coordinates but no place yet their city / state / country (items uploaded before place names existed, or imported by
// other means).
// New uploads get their position and place when they are stored (assets.js), so this normally finds nothing to do.
//
//  1. Videos stored before their position was read: the GPS tag is read from the file (ffprobe) and saved. A video
//     that has none gets latitude: null, which is what stops it being read again.
//  2. Everything with a position and no city: the nearest place is looked up.
//     - An item that was never looked at has no "city" key at all. It is always written (null when no place is
//       near), and that key is what marks it as looked at.
//     - An item that has the key but no value (open sea, or a video whose position was read after it was stored)
//       is looked up again but written only when a place is found, so a run that finds nothing new writes nothing.
import { db } from '../core/db.js';
import { placeFields, releasePlaces } from '../media/geocode.js';
import { readVideoPosition } from '../media/media.js';
import { originalFile } from '../core/paths.js';
import { checkStop, reportProgress } from './control.js';

const BATCH = 500;
const VIDEO_BATCH = 50;

const nextVideos = db.prepare(
  `SELECT id, owner_id, original_path, original_file_name, extension FROM assets WHERE type = 'VIDEO' AND json_type(exif, '$.latitude') IS NULL ORDER BY rowid LIMIT ?`,
);
const savePosition = db.prepare(`UPDATE assets SET exif = json_set(exif, '$.latitude', ?, '$.longitude', ?) WHERE id = ?`);
const saveNoPosition = db.prepare(`UPDATE assets SET exif = json_set(exif, '$.latitude', NULL, '$.longitude', NULL) WHERE id = ?`);

const next = db.prepare(
  `SELECT rowid AS rid, id, json_type(exif, '$.city') AS marked, json_extract(exif, '$.latitude') AS lat, json_extract(exif, '$.longitude') AS lon
   FROM assets
   WHERE json_extract(exif, '$.latitude') IS NOT NULL AND json_extract(exif, '$.longitude') IS NOT NULL
     AND json_extract(exif, '$.city') IS NULL AND rowid > ? ORDER BY rowid LIMIT ?`,
);
const save = db.prepare(`UPDATE assets SET exif = json_set(exif, '$.city', ?, '$.state', ?, '$.country', ?) WHERE id = ?`);

// how many are left for each of the two steps, for the progress the admin sees (the same conditions as `nextVideos` and `next`)
const countVideos = db.prepare(`SELECT COUNT(*) AS n FROM assets WHERE type = 'VIDEO' AND json_type(exif, '$.latitude') IS NULL`);
const countPlaces = db.prepare(
  `SELECT COUNT(*) AS n FROM assets
   WHERE json_extract(exif, '$.latitude') IS NOT NULL AND json_extract(exif, '$.longitude') IS NOT NULL AND json_extract(exif, '$.city') IS NULL`,
);

const inTransaction = (work) => {
  db.exec('BEGIN');
  try {
    work();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
};

const tick = () => new Promise((resolve) => setImmediate(resolve)); // let waiting requests run between batches

export async function fillPlaces() {
  try {
    let videos = 0;
    let found = 0;
    let unreadable = 0;
    // one count for both steps: the videos to read, then the items to name (the second is counted again once the first is done)
    const videosToRead = countVideos.get().n;
    reportProgress(0, videosToRead + countPlaces.get().n);
    for (;;) {
      const rows = nextVideos.all(VIDEO_BATCH);
      if (!rows.length) break;
      const positions = [];
      for (const row of rows) {
        checkStop(); // safe point: what this batch has read so far is dropped (nothing is saved half way) and is read again next time
        const file = originalFile(row);
        let position = null;
        try {
          position = await readVideoPosition(file); // one ffprobe at a time; no database transaction is open meanwhile
        } catch {
          unreadable++; // missing or damaged file: marked as looked at, like a video without GPS
        }
        positions.push([row.id, position]);
      }
      inTransaction(() => {
        for (const [id, position] of positions) {
          if (position) savePosition.run(position.latitude, position.longitude, id);
          else saveNoPosition.run(id);
        }
      });
      videos += rows.length;
      reportProgress(videos, Math.max(videosToRead, videos));
      await tick();
      checkStop(); // safe point: the batch above is saved
      found += positions.filter(([, p]) => p).length;
    }
    if (videos) console.log(`[places] read the GPS position of ${videos} video${videos === 1 ? '' : 's'}: ${found} have one${unreadable ? `, ${unreadable} could not be read` : ''}`);

    let checked = 0;
    let named = 0;
    let after = 0;
    let looked = 0;
    const toName = countPlaces.get().n; // now including the videos that just got a position
    const total = videos + toName;
    reportProgress(videos, total);
    for (;;) {
      const rows = next.all(after, BATCH);
      if (!rows.length) break;
      after = rows[rows.length - 1].rid;
      inTransaction(() => {
        for (const row of rows) {
          const place = placeFields(row.lat, row.lon);
          if (place.city === null && row.marked !== null) continue; // looked at before and still no place: nothing to write
          save.run(place.city, place.state, place.country, row.id);
          checked++;
          if (place.city !== null) named++;
        }
      });
      looked += rows.length;
      reportProgress(videos + looked, Math.max(total, videos + looked));
      await tick();
      checkStop(); // safe point: the batch above is saved
    }
    if (checked) console.log(`[places] looked up the place of ${checked} item${checked === 1 ? '' : 's'}: ${named} named`);
  } finally {
    releasePlaces();
  }
}
