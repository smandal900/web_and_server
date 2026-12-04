import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { db } from '../core/db.js';
import { TMP_DIR } from '../core/paths.js';
import { getAdminConfig } from '../core/system-config.js';

/** The pieces of a resumable upload wait in a folder named by the upload id, directly inside tmp/. */
export const chunkDir = (id) => path.join(TMP_DIR, id);

export const discardUpload = async (id) => {
  db.prepare('DELETE FROM chunked_uploads WHERE id = ?').run(id);
  await fsp.rm(chunkDir(id), { recursive: true, force: true });
};

/** Join the pieces of a chunked upload, in order, into one file. Streamed, so the size of the file does not matter. */
export async function assembleChunks(parts, out) {
  const output = fs.createWriteStream(out);
  try {
    for (const part of parts) await pipeline(fs.createReadStream(part), output, { end: false });
    await new Promise((resolve, reject) => output.end((error) => (error ? reject(error) : resolve())));
  } catch (error) {
    output.destroy();
    throw error;
  }
}

/**
 * Drop uploads that made no progress for longer than the resume window.
 * @param {() => void} [checkpoint] called between two uploads / folders; it may throw to end the sweep there (the housekeeping job's Stop)
 */
export async function sweepExpiredUploads(checkpoint = () => {}) {
  const minutes = getAdminConfig().upload.resumeWindowMinutes;
  const cutoff = new Date(Date.now() - minutes * 60_000).toISOString();
  for (const { id } of db.prepare('SELECT id FROM chunked_uploads WHERE updated_at < ?').all(cutoff)) {
    checkpoint();
    await discardUpload(id);
  }
  // chunk folders whose session is gone (e.g. after a crash). Only folders count: the files in tmp/ belong to uploads
  // that are being received or processed right now.
  for (const entry of await fsp.readdir(TMP_DIR, { withFileTypes: true })) {
    checkpoint();
    if (!entry.isDirectory()) continue;
    if (entry.name === 'chunked') {
      await fsp.rmdir(chunkDir(entry.name)).catch(() => {}); // the old layout's folder: removed once it is empty
    } else if (!db.prepare('SELECT 1 FROM chunked_uploads WHERE id = ?').get(entry.name)) {
      await fsp.rm(chunkDir(entry.name), { recursive: true, force: true });
    }
  }
}
