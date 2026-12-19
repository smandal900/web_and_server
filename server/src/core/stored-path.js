// What assets.original_path holds. No imports, so the database code (schema.js) and the folder code (paths.js) can both load it.
//
// A photo's file is library/<owner_id>/<stored path>.<extension>. The stored path ("base") is the name of the file without extension,
// and most of the time that IS assets.original_file_name (the name without extension) already, so the column keeps only the part that
// the name does not say:
//   ''            the stored path is the name itself:                 name "IMG_1"  + ''          = "IMG_1"
//   ' (1)'        the name was taken, so a number was added:         name "IMG_1"  + ' (1)'      = "IMG_1 (1)"
//   'D:\photos\'  imported in place: the folder, the name follows it: 'D:\photos\' + name "IMG_1"  = "D:\photos\IMG_1"
//   '=<path>'     anything else (a name that had characters replaced), the whole stored path after the "=".
// The owner's folder and the extension are not in it (the owner_id and extension columns say them).

const NUMBER_ADDED = /^ \(\d+\)$/;
const ABSOLUTE = /^(?:[\\/]|[A-Za-z]:[\\/])/; // a posix or a Windows path, whatever system this runs on

/**
 * The value for assets.original_path of a file stored at `base` (without extension, relative to the owner's folder or absolute)
 * whose name is `name` (assets.original_file_name).
 */
export function encodeStoredPath(base, name) {
  let encoded = `=${base}`;
  if (base === name) encoded = '';
  else if (base.startsWith(name) && NUMBER_ADDED.test(base.slice(name.length))) encoded = base.slice(name.length);
  else if (ABSOLUTE.test(base) && base.endsWith(name) && /[\\/]$/.test(base.slice(0, base.length - name.length))) encoded = base.slice(0, base.length - name.length);
  if (decodeStoredPath(encoded, name) !== base) encoded = `=${base}`; // never let a lookalike be read as something else
  return encoded;
}

/** The stored path (the base) of a file from assets.original_path and the name; the opposite of encodeStoredPath. */
export function decodeStoredPath(stored, name) {
  if (typeof name !== 'string') throw new TypeError('the row has no original_file_name: it is needed to read original_path');
  if (stored === '') return name;
  if (stored.startsWith('=')) return stored.slice(1);
  if (NUMBER_ADDED.test(stored)) return name + stored;
  return stored + name;
}
