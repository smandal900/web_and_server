// Housekeeping job: gives every photo a "looks like a document" score (assets.document_score, 0-100) for Utilities > Documents.
// Every photo is looked at once, from its preview; the model is documents/classify.js. The job can be stopped at any photo and
// picks up where it ended. Locked and trashed photos are left alone.
import { db } from '../core/db.js';
import { DOCUMENT_MIN_SCORE } from '../core/util.js';
import { pictureSource } from '../faces/picture.js';
import { openDocumentModel } from '../documents/classify.js';
import { checkStop, reportProgress } from './control.js';

const BATCH = 100;
const SCANNABLE = "type = 'IMAGE' AND deleted_at IS NULL AND visibility != 'locked' AND document_score IS NULL";
const nextPhotos = db.prepare(`SELECT rowid AS rid, id, owner_id, original_path, original_file_name, extension FROM assets WHERE ${SCANNABLE} AND rowid > ? ORDER BY rowid LIMIT ?`);
const save = db.prepare('UPDATE assets SET document_score = ? WHERE id = ?');

export async function findDocuments() {
  const waiting = db.prepare(`SELECT COUNT(*) AS n FROM assets WHERE ${SCANNABLE}`).get().n;
  if (!waiting) return 'Every photo has been looked at';
  const { getSharp } = await import('../media/media.js');
  const sharp = await getSharp();
  const stats = { photos: 0, documents: 0, unreadable: 0 };
  let firstFailure = '';
  const progress = () => `Looked at ${stats.photos} of ${waiting} photos (${stats.documents} look like documents) before it was stopped`;

  reportProgress(0, waiting);
  const model = await openDocumentModel();
  try {
    for (let after = 0; ; ) {
      const rows = nextPhotos.all(after, BATCH);
      if (!rows.length) break;
      after = rows.at(-1).rid;
      for (const row of rows) {
        checkStop(progress); // safe point: a score is saved whole or not at all
        await new Promise((resolve) => setImmediate(resolve)); // let waiting requests run
        let score;
        try {
          score = await model.score(pictureSource(row), sharp);
        } catch (error) {
          // a photo that cannot be read is not tried again every night
          stats.unreadable++;
          firstFailure ||= `${row.original_file_name}: ${error.message}`;
          score = -1;
        }
        save.run(score, row.id);
        stats.photos++;
        if (score >= DOCUMENT_MIN_SCORE) stats.documents++;
        reportProgress(stats.photos, waiting);
      }
    }
  } finally {
    await model.release();
  }
  const text = `Looked at ${stats.photos} photos: ${stats.documents} look like documents`;
  if (stats.unreadable) throw new Error(`${stats.unreadable} photo(s) could not be read (${firstFailure}); ${text}`);
  return text;
}
