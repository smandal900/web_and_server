import { Router } from 'express';
import multer from 'multer';
import { newId } from '../core/ids.js';
import fsp from 'node:fs/promises';
import { HttpError, requireAuth } from '../auth/auth.js';
import { db } from '../core/db.js';
import { ingestAsset, normalizeChecksum, toAssetDto } from '../assets/assets.js';
import { TMP_DIR } from '../core/paths.js';
import { emitToUser } from '../realtime/notify.js';
import { wrap } from '../core/util.js';
import { appSettings } from '../core/app-settings.js';
import { albumNameOf, putInAlbum } from '../assets/album-membership.js';
import { wasDeleted } from '../assets/deleted.js';
import { parallelUploads } from '../core/system-config.js';

// Upload group: POST /assets and POST /assets/bulk-upload-check. Everything that only reads lives in assets.js.
export const router = Router();
router.use(requireAuth);

// Uploads stream straight to disk, so large videos never sit in memory.
const upload = multer({
  storage: multer.diskStorage({ destination: TMP_DIR, filename: (_req, _file, cb) => cb(null, newId()) }),
});

// Browsers send UTF-8 file names, multer decodes them as latin1.
const fixFileName = (name) => {
  if (!/[\u0080-ÿ]/.test(name)) return name;
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('�') ? name : decoded;
};

router.post(
  '/',
  upload.single('assetData'),
  wrap(async (req, res) => {
    const file = req.file;
    if (!file) throw new HttpError(400, 'assetData should not be empty');
    try {
      const result = await ingestAsset({
        ownerId: req.user.id,
        filePath: file.path,
        originalName: fixFileName(file.originalname),
        mode: 'move',
        fileCreatedAt: req.body.fileCreatedAt,
        fileModifiedAt: req.body.fileModifiedAt,
        isFavorite: req.body.isFavorite === 'true',
        visibility: req.body.visibility,
      });
      const albumName = albumNameOf(req.body.albumName);
      if (result.deleted) return res.status(200).json({ status: 'deleted' });
      if (result.duplicate) {
        if (albumName) putInAlbum(req.user.id, albumName, result.id);
        return res.status(200).json({ id: result.id, status: 'duplicate' });
      }

      if (albumName) putInAlbum(req.user.id, albumName, result.row.id);
      emitToUser(req.user.id, 'on_upload_success', toAssetDto(result.row));
      res.status(201).json({ id: result.row.id, status: 'created' });
    } finally {
      await fsp.rm(file.path, { force: true }); // no-op once the file was moved into the library
    }
  }),
);

router.post('/bulk-upload-check', (req, res) => {
  const assets = Array.isArray(req.body?.assets) ? req.body.assets : [];
  const find = db.prepare('SELECT id, deleted_at FROM assets WHERE owner_id = ? AND checksum = ?');
  res.json({
    // clients send a file that fits in one chunk as a single plain request: this saves them asking GET /server/config (the app child)
    chunkSize: appSettings.upload.chunkSizeMiB * 1024 * 1024,
    parallelUploads: parallelUploads(), // how many files the phone sends at once
    results: assets.map(({ id, checksum }) => {
      const hex = normalizeChecksum(checksum);
      const existing = hex && find.get(req.user.id, hex);
      if (existing) return { id, action: 'reject', reason: 'duplicate', assetId: existing.id, isTrashed: !!existing.deleted_at };
      return hex && wasDeleted(req.user.id, hex) ? { id, action: 'reject', reason: 'deleted' } : { id, action: 'accept' };
    }),
  });
});
