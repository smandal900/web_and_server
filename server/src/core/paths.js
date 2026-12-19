// Folder layout. Pure path maths + mkdir: no heavy imports, so anything can load it for free.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeStoredPath, encodeStoredPath } from './stored-path.js';

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); // server/src: the paths below are relative to it

export const DB_PATH = path.resolve(SRC_DIR, process.env.DB_PATH || '../data/immich-web.db');
export const DATA_DIR = path.dirname(DB_PATH);
export const LIBRARY_DIR = path.join(DATA_DIR, 'library');
export const THUMB_DIR = path.join(DATA_DIR, 'thumbs');
export const TMP_DIR = path.join(DATA_DIR, 'tmp');
export const PROFILE_DIR = path.join(DATA_DIR, 'profile');
export const IMPORT_DIR = path.join(DATA_DIR, 'import-files'); // files dropped here by hand, see Administration > Import files
export const PLACES_FILE = path.resolve(SRC_DIR, '../geo/places.bin'); // offline place names, built by scripts/build-places.mjs
export const WEB_BUILD_DIR = path.resolve(SRC_DIR, process.env.WEB_BUILD_DIR || '../../web/build');

for (const dir of [LIBRARY_DIR, THUMB_DIR, TMP_DIR, PROFILE_DIR, IMPORT_DIR]) fs.mkdirSync(dir, { recursive: true });

export const THUMB_SIZES = {
  thumbnail: { px: 250, file: 'thumbnail.webp', mime: 'image/webp' },
  preview: { px: 1440 }, // its file name and type depend on the format, see PREVIEW_FORMATS
};

/** The formats a preview can be saved in (admin setting image.preview.format; webp is the default). */
export const PREVIEW_FORMATS = {
  webp: { file: 'preview.webp', mime: 'image/webp' },
  jpeg: { file: 'preview.jpg', mime: 'image/jpeg' },
};

/**
 * Every user has one folder, named by their user id, in both the library and the thumbs directory (library/<userId>/ and
 * thumbs/<userId>/). A photo's stored path ("base": "IMG_0001", the file is library/<userId>/IMG_0001.jpg) does not say which: the
 * owner is the `owner_id` column, the extension its own column and the name `original_file_name`; the `original_path` column holds only
 * what the name does not already say (see storedBase). Its thumbnails sit in the owner's thumbs folder
 * under the base: "IMG_0001_thumbnail.webp" and "IMG_0001_preview.webp" (_preview.jpg when the preview format is jpeg). Uploads
 * claim that name together with the library file name (see claimLibraryName in assets.js), so two photos that differ only by
 * extension (IMG_0001.HEIC and IMG_0001.MOV) never share thumbnails.
 * A photo imported in place (absolute path) has no file in the library, so its thumbnails go to the owner's folder
 * under its id, which keeps them unique.
 * @param {{ id: string, owner_id: string, original_path: string, original_file_name: string }} asset
 * @param {keyof typeof THUMB_SIZES} size
 * @param {keyof typeof PREVIEW_FORMATS} [format] only for previews
 */
export const thumbFile = (asset, size, format = 'webp') => thumbFileOfBase(asset.owner_id, asset.id, storedBase(asset), size, format);

/** thumbFile for a stored path that is already whole (the base): what claimLibraryName and the thumbnail maker have in hand. */
export const thumbFileOfBase = (ownerId, id, storedPath, size, format = 'webp') => {
  const { base } = path.parse(storedPath); // base, not name: a path like "photo.final" must keep its ".final"
  const inPlace = path.isAbsolute(storedPath);
  return path.join(THUMB_DIR, ownerId, `${inPlace ? `${id}_${base}` : base}_${size === 'preview' ? PREVIEW_FORMATS[format].file : THUMB_SIZES[size].file}`);
};

/** A stored path and an extension (without the dot, '' for none) as one path: "IMG_0001" + "jpg" = "IMG_0001.jpg". */
export const withExtension = (base, extension) => (extension ? `${base}.${extension}` : base);

// assets.original_path holds only the part of the stored path that original_file_name does not say: see stored-path.js
export { decodeStoredPath, encodeStoredPath };

/** The stored path of an asset row, without extension: relative to the owner's folder, or absolute when it was imported in place. @param {{ original_path: string, original_file_name: string }} row */
export const storedBase = (row) => decodeStoredPath(row.original_path, row.original_file_name);

/**
 * The path of an asset's file as stored: relative to the owner's folder in the library, or absolute when it was imported in place.
 * The row needs `original_path`, `original_file_name` and `extension` (assets.original_path has neither the extension nor the owner).
 * @param {{ original_path: string, original_file_name: string, extension?: string }} row
 */
export const storedFile = (row) => withExtension(storedBase(row), row.extension);

/**
 * The file of an asset row on disk. The row needs `owner_id`, `original_path`, `original_file_name` and `extension`.
 * @param {{ owner_id: string, original_path: string, original_file_name: string, extension?: string }} row
 */
export const originalFile = (row) => {
  const file = storedFile(row);
  return path.isAbsolute(file) ? file : path.join(LIBRARY_DIR, row.owner_id, file);
};

/** Whether a thumbnail file holds an image: an empty file is only the name claimed at upload time, the image itself was never written. */
export const isWritten = (file) => fs.existsSync(file) && fs.statSync(file).size > 0;

/** Deletes every thumbnail file of a stored path that is already whole (the base), a preview in any format. */
export const removeThumbsOfBase = (ownerId, id, storedPath) => {
  fs.rmSync(thumbFileOfBase(ownerId, id, storedPath, 'thumbnail'), { force: true });
  for (const format of Object.keys(PREVIEW_FORMATS)) fs.rmSync(thumbFileOfBase(ownerId, id, storedPath, 'preview', format), { force: true });
};

/** Deletes every thumbnail file of an asset row, a preview in any format. @param {{ id: string, owner_id: string, original_path: string, original_file_name: string }} asset */
export const removeThumbs = (asset) => removeThumbsOfBase(asset.owner_id, asset.id, storedBase(asset));
