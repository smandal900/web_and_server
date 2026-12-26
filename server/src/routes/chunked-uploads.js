import { Router } from 'express';
import { newId } from '../core/ids.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { HttpError, requireAuth } from '../auth/auth.js';
import { ingestAsset, toAssetDto } from '../assets/assets.js';
import { TMP_DIR } from '../core/paths.js';
import { emitToUser } from '../realtime/notify.js';
import { assembleChunks, chunkDir as dirOf, discardUpload as discard, readSession, writeSession } from '../assets/chunk-sweep.js';
import { appSettings } from '../core/app-settings.js';
import { albumNameOf, putInAlbum } from '../assets/album-membership.js';
import { wrap } from '../core/util.js';

const chunkPath = (id, index) => path.join(dirOf(id), `${index}.part`);

// Pieces being received right now ("<uploadId>:<index>"). A piece is written to <index>.part.tmp and renamed when complete.
// A request for a piece that is already arriving REPLACES the earlier request instead of being refused: the earlier sender is
// gone (a phone or browser that lost its network leaves a request that never ends: uploads have no timeout and no close reaches
// the server), and the retry must not wait for it. `abort()` stops that request, `done` resolves once it removed its .tmp file,
// so two requests never write into that one file together. The server is a single process, so a map in memory is enough.
const receiving = new Map();

export const router = Router();
router.use(requireAuth);

// An upload is its folder in tmp/ (assets/chunk-sweep.js): the details are in the folder's session.json, not in the database.
const getUpload = async (id, userId) => {
  const session = await readSession(id);
  if (!session || session.ownerId !== userId) throw new HttpError(404, 'Upload not found');
  return { id, ...session };
};

const receivedChunks = async (id) => {
  try {
    return (await fsp.readdir(dirOf(id)))
      .filter((f) => f.endsWith('.part'))
      .map((f) => Number.parseInt(f, 10))
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
};

async function toDto(upload) {
  return {
    uploadId: upload.id,
    chunkSize: upload.chunkSize,
    totalChunks: upload.totalChunks,
    receivedChunks: await receivedChunks(upload.id),
  };
}

// Abandoned uploads are cleaned by a housekeeping job (jobs/index.js, chunk-sweep.js).

router.post(
  '/',
  wrap(async (req, res) => {
    const { filename, size, fileCreatedAt, fileModifiedAt, isFavorite, visibility, albumName } = req.body ?? {};
    if (typeof filename !== 'string' || !filename.trim()) throw new HttpError(400, 'filename should not be empty');
    if (!Number.isInteger(size) || size <= 0) throw new HttpError(400, 'size should be a positive integer');

    const chunkSize = appSettings.upload.chunkSizeMiB * 1024 * 1024;
    const id = newId();
    const now = new Date().toISOString();
    await writeSession(id, {
      ownerId: req.user.id,
      filename,
      size,
      chunkSize,
      totalChunks: Math.ceil(size / chunkSize),
      fileCreatedAt: fileCreatedAt ?? now,
      fileModifiedAt: fileModifiedAt ?? now,
      isFavorite: !!isFavorite,
      visibility: visibility ?? null,
      albumName: albumNameOf(albumName), // the photo goes in this album when the upload is complete
    });
    res.status(201).json(await toDto(await getUpload(id, req.user.id)));
  }),
);

router.get(
  '/:id',
  wrap(async (req, res) => res.json(await toDto(await getUpload(req.params.id, req.user.id)))),
);

router.delete(
  '/:id',
  wrap(async (req, res) => {
    await discard((await getUpload(req.params.id, req.user.id)).id);
    res.status(204).end();
  }),
);

// A chunk arrives as the raw request body, optionally gzip-compressed by the browser.
router.put(
  '/:id/chunks/:index',
  wrap(async (req, res) => {
    const upload = await getUpload(req.params.id, req.user.id);
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || index < 0 || index >= upload.totalChunks) throw new HttpError(400, 'Invalid chunk index');

    const expected = index === upload.totalChunks - 1 ? upload.size - upload.chunkSize * index : upload.chunkSize;
    const target = chunkPath(upload.id, index);
    const partial = `${target}.tmp`;
    const key = `${upload.id}:${index}`;
    // no await between the end of this loop and receiving.set(), so only one request can take the piece over
    for (let earlier; (earlier = receiving.get(key)); ) {
      earlier.abort();
      await earlier.done;
    }
    const controller = new AbortController();
    const { socket } = req; // req.socket is gone once the request is destroyed
    let finished;
    receiving.set(key, {
      abort: () => (controller.abort(), socket.destroy()), // also hang up on the dead connection, it would stay open until its idle timeout
      done: new Promise((resolve) => (finished = resolve)),
    });

    try {
      const body = req.headers['content-encoding'] === 'gzip' ? [req, zlib.createGunzip()] : [req];
      await pipeline(...body, fs.createWriteStream(partial), { signal: controller.signal });
      const { size } = await fsp.stat(partial);
      if (size !== expected) throw new HttpError(400, `Chunk ${index} has ${size} bytes, expected ${expected}`);
      await fsp.rename(partial, target);
    } catch (error) {
      await fsp.rm(partial, { force: true });
      if (controller.signal.aborted) throw new HttpError(409, `Chunk ${index} was sent again`, { log: false }); // nobody is listening
      throw error;
    } finally {
      receiving.delete(key);
      finished();
    }

    res.status(204).end(); // no database write: the new piece in the folder is the upload's progress (chunk-sweep.js)
  }),
);

router.post(
  '/:id/complete',
  wrap(async (req, res) => {
    const upload = await getUpload(req.params.id, req.user.id);
    const have = new Set(await receivedChunks(upload.id));
    const missing = Array.from({ length: upload.totalChunks }, (_, i) => i).filter((i) => !have.has(i));
    if (missing.length > 0) throw new HttpError(400, `Missing chunks: ${missing.slice(0, 20).join(', ')}`);

    const assembled = path.join(TMP_DIR, `${upload.id}.assembled`);
    try {
      await assembleChunks(
        Array.from({ length: upload.totalChunks }, (_, i) => chunkPath(upload.id, i)),
        assembled,
      );

      if ((await fsp.stat(assembled)).size !== upload.size) throw new HttpError(400, 'Assembled file has the wrong size');

      const result = await ingestAsset({
        ownerId: req.user.id,
        filePath: assembled,
        originalName: upload.filename,
        mode: 'move',
        fileCreatedAt: upload.fileCreatedAt,
        fileModifiedAt: upload.fileModifiedAt,
        isFavorite: upload.isFavorite,
        visibility: upload.visibility,
      });

      await discard(upload.id);
      if (result.deleted) return res.status(200).json({ status: 'deleted' });
      if (result.duplicate) {
        if (upload.albumName) putInAlbum(req.user.id, upload.albumName, result.id);
        return res.status(200).json({ id: result.id, status: 'duplicate' });
      }

      if (upload.albumName) putInAlbum(req.user.id, upload.albumName, result.row.id);
      emitToUser(req.user.id, 'on_upload_success', toAssetDto(result.row));
      res.status(201).json({ id: result.row.id, status: 'created' });
    } finally {
      await fsp.rm(assembled, { force: true });
    }
  }),
);
