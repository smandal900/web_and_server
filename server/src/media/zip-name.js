// The file name of a download zip (routes/downloads.js): the album's name for an album, "all-images" for "select all" on the main
// Photos page, otherwise the range of dates the photos were taken ("2024-01-05_to_2024-03-10", one day: "2024-01-05").

/** The name of the zip of "select all" on the main Photos page. */
export const ALL_IMAGES_NAME = 'all-images';

const MAX_NAME_CHARS = 100;
// Names Windows will not make a file of (with or without an extension)
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Text made into something every system accepts as a file name (without the extension): no characters Windows cannot store, no control
 * characters, no dots or spaces at the end, at most 100 characters, not a reserved Windows name. '' when nothing is left.
 * @param {unknown} text
 */
export function safeFileName(text) {
  const cleaned = String(text ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = Array.from(cleaned).slice(0, MAX_NAME_CHARS).join('').replace(/[. ]+$/, '').replace(/^\.+/, '').trim();
  return RESERVED.test(cut) ? `${cut}_` : cut;
}

const day = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10); // local_date_time counts the wall-clock time as if it were UTC

/**
 * "2024-01-05_to_2024-03-10" from the days the photos were taken (their local date and time, as the timeline shows them); one day: "2024-01-05".
 * @param {{ local_date_time: number }[]} rows at least one
 */
export function dateRangeName(rows) {
  let first = Infinity;
  let last = -Infinity;
  for (const row of rows) {
    first = Math.min(first, row.local_date_time);
    last = Math.max(last, row.local_date_time);
  }
  const from = day(first);
  const to = day(last);
  return from === to ? from : `${from}_to_${to}`;
}

/**
 * The name (without ".zip") for a download: the album's name when it is an album's, "all-images" when it is "select all" of the main
 * page, otherwise the range of dates. An album name with nothing usable in it falls back to the date range.
 * @param {{ albumName?: string | null, kind?: unknown, rows: { local_date_time: number }[] }} what
 */
export function zipBaseName({ albumName, kind, rows }) {
  if (albumName != null) {
    const name = safeFileName(albumName);
    if (name) return name;
  } else if (kind === 'all') {
    return ALL_IMAGES_NAME;
  }
  return dateRangeName(rows);
}

/**
 * The Content-Disposition of the zip. The plain filename is ASCII only (other characters become "_") and `filename*` carries the real
 * name in UTF-8 (RFC 5987), which every current browser and download manager reads, so an album named in any language keeps its name.
 * @param {string} baseName without ".zip"
 */
export function zipContentDisposition(baseName) {
  const file = `${baseName}.zip`;
  const ascii = file.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_').replace(/%/g, '_');
  const encoded = encodeURIComponent(file).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
