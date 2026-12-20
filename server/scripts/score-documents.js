#!/usr/bin/env node
// Shows what the document model thinks of some pictures, to tune the two limits (DOCUMENT_MIN_MARGIN and DOCUMENT_MIN_POSITIVE):
//
//   node scripts/score-documents.js photo1.jpg photo2.jpg ...
//
// For every file it prints isDoc, margin (best document sentence minus best other sentence), maxPos, maxNeg and the stored score.
// It only reads the files; it does not touch the database. Try other limits without changing code:
//   DOCUMENT_MIN_MARGIN=0.04 node scripts/score-documents.js ...
import './load-env.js';
import { openDocumentModel } from '../src/documents/classify.js';
import { getSharp } from '../src/media/media.js';
import { DOCUMENT_MIN_MARGIN, DOCUMENT_MIN_POSITIVE } from '../src/core/util.js';

const files = process.argv.slice(2);
if (!files.length) {
  console.error('Usage: node scripts/score-documents.js <picture> [<picture> ...]');
  process.exit(2);
}

const sharp = await getSharp();
const model = await openDocumentModel(); // one session, pictures one after the other
console.log(`limits: margin > ${DOCUMENT_MIN_MARGIN}, maxPos > ${DOCUMENT_MIN_POSITIVE}`);
try {
  for (const file of files) {
    try {
      const { isDoc, margin, maxPos, maxNeg, score } = await model.inspect(file, sharp);
      console.log(`${isDoc ? 'DOCUMENT' : 'no      '}  margin ${margin.toFixed(4).padStart(8)}  maxPos ${maxPos.toFixed(4)}  maxNeg ${maxNeg.toFixed(4)}  score ${String(score).padStart(3)}  ${file}`);
    } catch (error) {
      console.log(`unreadable  ${file}: ${error.message}`);
    }
  }
} finally {
  await model.release();
}
