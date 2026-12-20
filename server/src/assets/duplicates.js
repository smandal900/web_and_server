// "Review duplicates" (Utilities): finds photos that look the same, so the user can keep the best one and trash the rest.
//
// There is no machine-learning model behind it (a Raspberry Pi with 1 GB has no room for one next to the face models). A photo is
// reduced to a 128-bit fingerprint instead, a "difference hash": the picture is shrunk to 9 x 9 grey pixels, and each bit says
// whether a pixel is darker than its right neighbour (64 bits) or than the one below it (64 bits). A copy that was resized, saved
// again, sent through a messenger or lightly colour-corrected keeps almost every bit; a different picture differs in about half.
// Exact copies of one file cannot exist (an upload with the same checksum is refused), so what is found here are re-encoded,
// resized or lightly edited copies of one picture.
//
// The server decides, once a day (jobs/duplicates.js), and stores it: assets.dup_hash is the fingerprint, assets.duplicate_id the
// id of the oldest photo of the group (NULL when the photo has no duplicate). Display only: nothing is changed until the user
// resolves a group (routes/duplicates.js). Photos in the trash, the locked folder or hidden are not looked at.
import { db } from '../core/db.js';
import { isWritten, thumbFile } from '../core/paths.js';
import { absolutePath } from './assets.js';
import { differenceOf } from './similar.js';

export const FINGERPRINT_BITS = 128;
/** The most bits that may differ, whatever the admin sets. */
export const MAX_DIFFERENCE_LIMIT = 32;
/** Two alike-looking fingerprints must also have thumbhash colours this close (mean per channel, 0-255) and the same shape. */
export const MAX_COLOUR_DIFFERENCE = 20;

const SIDE = 9;
const HASH_PATTERN = /^[0-9a-f]{32}$/;
const GROUP_SQL_STATES = "visibility IN ('timeline', 'archive')";

/** The fingerprint (32 hex characters) of a 9 x 9 grey picture, row by row. */
export function fingerprintOfGrey(grey) {
  if (grey.length !== SIDE * SIDE) throw new Error('the picture was not shrunk to 9 x 9');
  const bytes = Buffer.alloc(FINGERPRINT_BITS / 8);
  let bit = 0;
  const put = (on) => {
    if (on) bytes[bit >> 3] |= 0x80 >> (bit & 7);
    bit++;
  };
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) put(grey[y * SIDE + x] > grey[y * SIDE + x + 1]);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) put(grey[y * SIDE + x] > grey[(y + 1) * SIDE + x]);
  return bytes.toString('hex');
}

/** The fingerprint of a picture file (any format sharp reads). Squeezed to a square on purpose: only the look matters, not the shape. */
export async function fingerprintOfFile(source, sharp) {
  const grey = await sharp(source, { failOn: 'none', sequentialRead: true })
    .rotate() // the way up the camera recorded (a thumbnail is already upright: nothing to turn)
    .removeAlpha()
    .resize(SIDE, SIDE, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer();
  return fingerprintOfGrey(grey);
}

/** The small thumbnail when there is one (cheap to read), otherwise the original file. @param {{ id: string, owner_id: string, original_path: string, original_file_name: string, extension: string }} asset */
export function sourceOf(asset) {
  const thumbnail = thumbFile(asset, 'thumbnail');
  return isWritten(thumbnail) ? thumbnail : absolutePath(asset);
}

/** How many of the 128 bits differ between two fingerprints. */
export function bitsApart(a, b) {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  let n = 0;
  for (let i = 0; i < x.length; i += 4) n += popcount(x.readInt32BE(i) ^ y.readInt32BE(i));
  return n;
}

const popcount = (x) => {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
};

/** A pair of photo ids as one string, the smaller id first (as stored in duplicate_dismissals). */
export const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Splits photos into groups that look the same. Pure: no database. A photo joins the group of the first photo it is close to
 * (and only that one is compared with), so a group cannot drift from one picture into another through a chain of near copies.
 * @param {{ id: string, hash: string, thumbhash?: string | null }[]} items oldest first: the oldest photo leads its group
 * @param {{ maxDifference: number, dismissed?: Set<string>, difference?: (a: string, b: string) => number, tick?: () => Promise<void> }} options
 *   `dismissed`: pairKey()s of photos the user said are not duplicates
 * @returns {Promise<string[][]>} the ids of every group of two or more, the leader first
 */
export async function groupFingerprints(items, { maxDifference, dismissed = new Set(), difference = differenceOf(), tick = async () => {} }) {
  const max = Math.max(0, Math.min(MAX_DIFFERENCE_LIMIT, Math.floor(Number(maxDifference)) || 0));
  const n = items.length;
  const words = new Int32Array(n * 4);
  const taken = new Uint8Array(n); // already in a group, or without a usable fingerprint
  items.forEach((item, i) => {
    if (!HASH_PATTERN.test(item.hash)) return void (taken[i] = 1);
    const bytes = Buffer.from(item.hash, 'hex');
    for (let k = 0; k < 4; k++) words[i * 4 + k] = bytes.readInt32BE(k * 4);
  });

  const groups = [];
  for (let i = 0; i < n; i++) {
    if (i % 200 === 0) await tick();
    if (taken[i]) continue;
    const [w0, w1, w2, w3] = words.subarray(i * 4, i * 4 + 4);
    let group;
    for (let j = i + 1; j < n; j++) {
      if (taken[j]) continue;
      const at = j * 4;
      // the words are added one at a time so that most pairs, which differ a lot, are left after the first
      let apart = popcount(w0 ^ words[at]);
      if (apart > max) continue;
      apart += popcount(w1 ^ words[at + 1]);
      if (apart > max) continue;
      apart += popcount(w2 ^ words[at + 2]);
      if (apart > max) continue;
      apart += popcount(w3 ^ words[at + 3]);
      if (apart > max) continue;
      const a = items[i];
      const b = items[j];
      if (dismissed.size && dismissed.has(pairKey(a.id, b.id))) continue;
      if (a.thumbhash && b.thumbhash && !(difference(a.thumbhash, b.thumbhash) <= MAX_COLOUR_DIFFERENCE)) continue; // another shape or other colours
      (group ??= [a.id]).push(b.id);
      taken[j] = 1;
    }
    if (group) {
      taken[i] = 1;
      groups.push(group);
    }
  }
  return groups;
}

// ---- the database -----------------------------------------------------------------------------------------------------------

// photos only: a video has no fingerprint; the trash and the locked folder do not belong in anybody's review
const FINGERPRINTABLE = "type = 'IMAGE' AND deleted_at IS NULL AND visibility != 'locked' AND dup_hash IS NULL";
const nextPhotos = db.prepare(`SELECT rowid AS rid, id, owner_id, original_path, original_file_name, extension FROM assets WHERE ${FINGERPRINTABLE} AND rowid > ? ORDER BY rowid LIMIT ?`);
const saveHash = db.prepare('UPDATE assets SET dup_hash = ? WHERE id = ?');
const BATCH = 100;

/** How many photos have no fingerprint yet (what `fingerprintNewPhotos` will work through). */
export const countUnfingerprinted = () => db.prepare(`SELECT COUNT(*) AS n FROM assets WHERE ${FINGERPRINTABLE}`).get().n;

/**
 * Makes the fingerprint of every photo that has none. A photo sharp cannot read is marked (an empty fingerprint) so that it is
 * not tried again every night.
 * @param {{ sharp: Function, tick?: () => Promise<void>, stats?: { made: number, unreadable: number, firstFailure: string } }} options
 *   `tick` is called before every photo (a safe point to stop at); `stats` is filled as it goes, so a caller can tell the progress
 * @returns {Promise<{ made: number, unreadable: number, firstFailure: string }>}
 */
export async function fingerprintNewPhotos({ sharp, tick = async () => {}, stats = { made: 0, unreadable: 0, firstFailure: '' } }) {
  for (let after = 0; ; ) {
    const rows = nextPhotos.all(after, BATCH);
    if (!rows.length) break;
    after = rows.at(-1).rid;
    for (const row of rows) {
      await tick();
      try {
        saveHash.run(await fingerprintOfFile(sourceOf(row), sharp), row.id);
        stats.made++;
      } catch (error) {
        saveHash.run('', row.id);
        stats.unreadable++;
        stats.firstFailure ||= `${row.original_file_name}: ${error.message}`;
      }
    }
  }
  return stats;
}

const CANDIDATES = db.prepare(
  `SELECT id, dup_hash AS hash, thumbhash, duplicate_id FROM assets
   WHERE owner_id = ? AND type = 'IMAGE' AND deleted_at IS NULL AND ${GROUP_SQL_STATES} AND dup_hash IS NOT NULL AND dup_hash != ''
   ORDER BY file_created_at, id`,
);
const DISMISSED = db.prepare('SELECT asset_a, asset_b FROM duplicate_dismissals WHERE asset_a IN (SELECT id FROM assets WHERE owner_id = ?)');
const setGroup = db.prepare('UPDATE assets SET duplicate_id = ? WHERE id = ?');

/**
 * Works the groups of one owner's photos out again and saves what changed.
 * @param {string} ownerId
 * @param {{ maxDifference: number, tick?: () => Promise<void> }} options
 * @returns {Promise<{ photos: number, groups: number, changed: number }>}
 */
export async function regroupOwner(ownerId, { maxDifference, tick }) {
  const rows = CANDIDATES.all(ownerId);
  const dismissed = new Set(DISMISSED.all(ownerId).map((r) => pairKey(r.asset_a, r.asset_b)));
  const groups = await groupFingerprints(rows, { maxDifference, dismissed, tick });
  const leader = new Map();
  for (const group of groups) for (const id of group) leader.set(id, group[0]);
  let changed = 0;
  db.transaction(() => {
    for (const row of rows) {
      const want = leader.get(row.id) ?? null;
      if ((row.duplicate_id ?? null) === want) continue;
      setGroup.run(want, row.id);
      changed++;
    }
  });
  return { photos: rows.length, groups: groups.length, changed };
}

/** Every owner's photos again. @param {{ maxDifference: number, tick?: () => Promise<void> }} options */
export async function regroupAll(options) {
  const total = { photos: 0, groups: 0, changed: 0 };
  for (const { owner_id: ownerId } of db.prepare("SELECT DISTINCT owner_id FROM assets WHERE dup_hash IS NOT NULL AND dup_hash != ''").all()) {
    const result = await regroupOwner(ownerId, options);
    for (const key of Object.keys(total)) total[key] += result[key];
  }
  return total;
}

// ---- what the Review duplicates page reads and changes -----------------------------------------------------------------------

/** The newest groups of duplicates of a user: [{ duplicateId, ids }], a group has at least two photos that are still there. */
export function duplicateGroups(ownerId, limit) {
  const heads = db
    .prepare(
      `SELECT duplicate_id FROM assets
       WHERE owner_id = ? AND duplicate_id IS NOT NULL AND deleted_at IS NULL AND ${GROUP_SQL_STATES}
       GROUP BY duplicate_id HAVING COUNT(*) > 1 ORDER BY MAX(file_created_at) DESC, duplicate_id LIMIT ?`,
    )
    .all(ownerId, limit);
  const members = db.prepare(
    `SELECT * FROM assets WHERE owner_id = ? AND duplicate_id = ? AND deleted_at IS NULL AND ${GROUP_SQL_STATES} ORDER BY file_size DESC, id`,
  );
  return heads.map((h) => ({ duplicateId: h.duplicate_id, rows: members.all(ownerId, h.duplicate_id) }));
}

/** The ids of a user's photos that are in one group of duplicates (also those in the trash: the group is still whole). */
export const groupMembers = (ownerId, duplicateId) =>
  db.prepare('SELECT id FROM assets WHERE owner_id = ? AND duplicate_id = ?').all(ownerId, String(duplicateId)).map((r) => r.id);

/** The group is done with (resolved or dismissed): its photos have no duplicates any more. */
export function releaseGroup(ids) {
  db.transaction(() => ids.forEach((id) => setGroup.run(null, id)));
}

/** "Not duplicates": these photos are never put in one group again. */
export function dismissPairs(ids) {
  const insert = db.prepare('INSERT OR IGNORE INTO duplicate_dismissals (asset_a, asset_b) VALUES (?, ?)');
  db.transaction(() => {
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) insert.run(...[ids[i], ids[j]].sort());
  });
}
