import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { TMP_DIR } from '../core/paths.js';

// A resumable (chunked) upload lives entirely in one folder inside tmp/, named by the upload id: its pieces (<n>.part, and
// <n>.part.tmp while one arrives) and session.json, what the device told when it started the upload. Nothing about an upload is
// kept in the database, so receiving a large file costs no database write, and a child that stops for being idle still knows its
// uploads: the folders are the memory. A server that restarts does not: it empties tmp/ at its start (clearTmp, below).

/** The folder of an upload. */
export const chunkDir = (id) => path.join(TMP_DIR, id);

const SESSION_FILE = 'session.json';
const UPLOAD_ID = /^(?:[0-9a-f]{16}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/; // newId() or an older UUID

/** An id is made by the server (newId, or crypto.randomUUID before ids got shorter). Anything else is refused before it can reach a path. */
export const isUploadId = (id) => typeof id === 'string' && UPLOAD_ID.test(id);

/**
 * Save the details of a new upload (owner, file name and size, chunk size and count, dates). The folder is made here. The file is
 * written under another name and renamed, so a crash never leaves half of it.
 */
export async function writeSession(id, session) {
  const folder = chunkDir(id);
  await fsp.mkdir(folder, { recursive: true });
  const partial = path.join(folder, `${SESSION_FILE}.tmp`);
  await fsp.writeFile(partial, JSON.stringify(session));
  await fsp.rename(partial, path.join(folder, SESSION_FILE));
}

/** The details saved by writeSession, or null when there is no such upload (never started, finished, deleted or swept). */
export async function readSession(id) {
  if (!isUploadId(id)) return null;
  try {
    return JSON.parse(await fsp.readFile(path.join(chunkDir(id), SESSION_FILE), 'utf8'));
  } catch {
    return null;
  }
}

export const discardUpload = (id) => fsp.rm(chunkDir(id), { recursive: true, force: true });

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

/** When an upload last made progress: the newest change of its folder or of a file in it (a piece that is arriving counts). */
async function lastProgress(folder) {
  let newest = (await fsp.stat(folder)).mtimeMs;
  for (const name of await fsp.readdir(folder)) {
    newest = Math.max(newest, (await fsp.stat(path.join(folder, name)).catch(() => null))?.mtimeMs ?? 0);
  }
  return newest;
}

/**
 * Empty tmp/ completely: every upload folder and every loose file, whatever its age (the server's start, index.js). Nothing can be
 * using tmp/ then, the children are not running yet, so an unfinished upload is dropped too: its device starts that file again. One
 * entry that cannot be removed (a bad sector on the drive, a file still open) is logged and skipped, it must not keep the server
 * from starting.
 * @returns {Promise<number>} how many entries were removed
 */
export async function clearTmp() {
  let removed = 0;
  for (const name of await fsp.readdir(TMP_DIR)) {
    try {
      await fsp.rm(path.join(TMP_DIR, name), { recursive: true, force: true });
      removed++;
    } catch (error) {
      console.warn(`[server] could not remove tmp/${name}: ${error.message}`);
    }
  }
  return removed;
}

/** A folder that changed this recently is an upload that is running, so the nightly sweep leaves it (not a setting). */
const ACTIVE_MS = 60 * 60_000;

/**
 * Drop the unfinished uploads (the daily job). The only one kept is an upload that is receiving data right now, so a backup that
 * runs at the hour of the job is not cut off. Every folder in tmp/ is an upload, so this also removes what a crash left (a
 * folder whose session.json was never written) and the folders of uploads that an older server kept in the database.
 * @param {() => void} [checkpoint] called between two uploads; it may throw to end the sweep there (the housekeeping job's Stop)
 */
export async function sweepExpiredUploads(checkpoint = () => {}) {
  const cutoff = Date.now() - ACTIVE_MS;
  // only folders count: the files in tmp/ belong to uploads that are being received or processed right now
  for (const entry of await fsp.readdir(TMP_DIR, { withFileTypes: true })) {
    checkpoint();
    if (!entry.isDirectory()) continue;
    const folder = path.join(TMP_DIR, entry.name);
    if (entry.name === 'chunked') {
      await fsp.rmdir(folder).catch(() => {}); // the old layout's folder: removed once it is empty
    } else if ((await lastProgress(folder).catch(() => Infinity)) < cutoff) {
      await fsp.rm(folder, { recursive: true, force: true });
    }
  }
}
