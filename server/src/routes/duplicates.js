import { Router } from 'express';
import { HttpError, requireAuth } from '../auth/auth.js';
import { toAssetDtos } from '../assets/assets.js';
import { dismissPairs, duplicateGroups, groupMembers, releaseGroup } from '../assets/duplicates.js';
import { removeAssets } from '../assets/purge.js';
import { stringList } from '../core/util.js';

// "Review duplicates" (Utilities): the groups of photos that look the same (found by the job "Find duplicate photos", see
// assets/duplicates.js), and what the user decides about them: keep some and trash the rest, or "not duplicates".
export const router = Router();
router.use(requireAuth);

const MAX_GROUPS = 200; // a page; the next ones appear as these are resolved
const MAX_RESOLVE = 1000; // groups in one request

// The groups, the ones that were taken last first; inside a group the biggest file first (the best quality, what the page keeps).
router.get('/', (req, res) => {
  const groups = duplicateGroups(req.user.id, MAX_GROUPS);
  const dtos = toAssetDtos(groups.flatMap((g) => g.rows));
  let at = 0;
  res.json(groups.map((g) => ({ duplicateId: g.duplicateId, assets: dtos.slice(at, (at += g.rows.length)) })));
});

// Body: { groups: [{ duplicateId, keepAssetIds, trashAssetIds }] }. Everything is checked before anything is trashed; at least one
// photo of a group is kept, so a request can never empty a group. Trashed photos go where every deleted photo goes (the trash,
// or away for good when the trash is switched off).
router.post('/resolve', (req, res) => {
  const groups = Array.isArray(req.body?.groups) ? req.body.groups : [];
  if (groups.length > MAX_RESOLVE) throw new HttpError(400, `at most ${MAX_RESOLVE} groups at a time`);
  const plan = groups.map((g) => {
    const duplicateId = String(g?.duplicateId ?? '');
    const members = new Set(groupMembers(req.user.id, duplicateId));
    const keep = stringList(g?.keepAssetIds);
    const trash = stringList(g?.trashAssetIds);
    if (!keep.length) throw new HttpError(400, 'keepAssetIds should hold at least one photo');
    if (![...keep, ...trash].every((id) => members.has(id))) throw new HttpError(400, 'a photo is not in that group of duplicates');
    if (keep.some((id) => trash.includes(id))) throw new HttpError(400, 'a photo cannot be kept and trashed');
    return { members: [...members], trash };
  });
  for (const { members, trash } of plan) {
    removeAssets(trash);
    releaseGroup(members);
  }
  res.status(204).end();
});

// "Not duplicates": the group goes away and its photos are never grouped together again.
router.delete('/:id', (req, res) => {
  const members = groupMembers(req.user.id, req.params.id);
  dismissPairs(members);
  releaseGroup(members);
  res.status(204).end();
});
