// The picture the faces are looked for in, and the round "photo" of a person cut out of it.
// A photo is read from its preview (at most 1440 px, already turned the right way up) when there is one, otherwise from the
// original, shrunk while it is decoded. Boxes of faces are measured in this picture; every client scales them by
// image_width / image_height, so it does not matter that it is smaller than the original.
import fs from 'node:fs';
import path from 'node:path';
import { THUMB_DIR, isWritten, thumbFile, PREVIEW_FORMATS } from '../core/paths.js';
import { absolutePath } from '../assets/assets.js';
import { nowSec } from '../core/util.js';

export const MAX_SIDE = 1440;
export const PEOPLE_DIR = path.join(THUMB_DIR, 'people');
export const PERSON_PX = 250; // the same size as a photo's thumbnail
export const personThumbFile = (personId) => path.join(PEOPLE_DIR, `${personId}.webp`);

/** The file a photo is read from: its preview when there is one (small, upright), otherwise the original. Throws when it is missing. */
export function pictureSource(asset) {
  const preview = Object.keys(PREVIEW_FORMATS).map((format) => thumbFile(asset, 'preview', format)).find(isWritten);
  const source = preview ?? absolutePath(asset);
  if (!fs.existsSync(source)) throw new Error('the file is missing');
  return source;
}

/** The picture as raw RGB, 3 bytes a pixel. @param {{ id: string, owner_id: string, original_path: string, original_file_name: string, extension: string }} asset */
export async function loadPicture(asset, sharp) {
  const source = pictureSource(asset);
  const { data, info } = await sharp(source, { failOn: 'none', sequentialRead: true })
    .rotate() // the way up the camera recorded (a preview is already upright: nothing to turn)
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * A square around a face with room for hair and chin, kept inside the picture.
 * @param {{ x1: number, y1: number, x2: number, y2: number, image_width: number, image_height: number }} face
 */
export function cropAround(face, width, height) {
  const sx = width / face.image_width;
  const sy = height / face.image_height;
  const cx = ((face.x1 + face.x2) / 2) * sx;
  const cy = ((face.y1 + face.y2) / 2) * sy;
  const side = Math.min(Math.max((face.x2 - face.x1) * sx, (face.y2 - face.y1) * sy) * 1.5, width, height);
  const left = Math.round(Math.min(Math.max(cx - side / 2, 0), width - side));
  const top = Math.round(Math.min(Math.max(cy - side / 2, 0), height - side));
  return { left, top, width: Math.floor(side), height: Math.floor(side) };
}

/**
 * Cuts the face out of its photo and saves it as the person's picture (data/thumbs/people/<id>.webp).
 * @returns {Promise<boolean>} false when the person has no usable face
 */
export async function makePersonThumbnail(db, personId, sharp) {
  const face = db
    .prepare(
      `SELECT f.x1, f.y1, f.x2, f.y2, f.image_width, f.image_height, a.id, a.owner_id, a.original_path, a.original_file_name, a.extension
       FROM people p JOIN asset_faces f ON f.id = p.face_id JOIN assets a ON a.id = f.asset_id WHERE p.id = ?`,
    )
    .get(personId);
  if (!face) return false;
  const picture = await loadPicture(face, sharp);
  const area = cropAround(face, picture.width, picture.height);
  fs.mkdirSync(PEOPLE_DIR, { recursive: true });
  const target = personThumbFile(personId);
  const part = `${target}.part`;
  await sharp(picture.data, { raw: { width: picture.width, height: picture.height, channels: 3 } })
    .extract(area)
    .resize(PERSON_PX, PERSON_PX, { fit: 'cover' })
    .webp({ quality: 80 })
    .toFile(part);
  fs.renameSync(part, target);
  db.prepare('UPDATE people SET updated_at = ? WHERE id = ?').run(nowSec(), personId);
  return true;
}
