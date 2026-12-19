import { Router } from 'express';
import { HttpError, requireAdmin, requireAuth } from '../auth/auth.js';
import { db } from '../core/db.js';
import { wrap } from '../core/util.js';
import { importFolderFile } from '../assets/import-files.js';

// Upload group, mounted at /admin/import-files: adding a file of the import folder to a library is an upload (hashing, thumbnails),
// so it runs in the transfer child like one. The folder listing (GET) only reads and stays in admin.js.
export const router = Router();
router.use(requireAuth, requireAdmin);

// one file per request, so the page can show each file's result as it happens
router.post(
  '/',
  wrap(async (req, res) => {
    const { userId, name } = req.body ?? {};
    if (typeof userId !== 'string' || !userId) throw new HttpError(400, 'userId should not be empty');
    if (typeof name !== 'string' || !name) throw new HttpError(400, 'name should not be empty');
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) throw new HttpError(404, 'User not found');
    if (user.deleted_at) throw new HttpError(400, 'This user is deleted');
    res.json(await importFolderFile({ ownerId: user.id, name }));
  }),
);
