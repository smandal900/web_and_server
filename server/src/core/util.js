// Small helpers shared by the routes. Its only imports (wire.js, which holds the JSON replacers, and app-settings.js) need nothing else of ours, so anything can load it for free.
import { wireReplacer } from './wire.js';
import { appSettings } from './app-settings.js';

/** Lets an async route handler throw: the rejection goes to Express' error handler. */
export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** The strings in a request-body array ([] when it is missing or not an array). */
export const stringList = (value) => (Array.isArray(value) ? value.filter((x) => typeof x === 'string') : []);

// Every moment the database keeps is a Unix timestamp: whole seconds since 1970-01-01 UTC, an INTEGER (for example 1781284542).
// The answers of the API use the same number (core/dates.js), so nothing is converted on the way out; what a client SENDS is still
// ISO text ("2026-12-16T17:31:30.516Z"), which toEpoch reads. A calendar date with no time of day (a person's birth date) stays text.

/** Now, as whole seconds since 1970: what a timestamp column holds. */
export const nowSec = () => Math.floor(Date.now() / 1000);

/** Whole seconds for an ISO date text or a Date; a finite number is taken as seconds already. null when it is none of these. */
export const toEpoch = (value) => {
  let ms;
  if (typeof value === 'number') ms = Number.isFinite(value) ? value * 1000 : Number.NaN;
  else if (typeof value === 'string') ms = Date.parse(value);
  else if (value instanceof Date) ms = value.getTime();
  else return null;
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
};

/** ISO text ("2026-12-16T17:31:30.000Z") for a stored timestamp, for the few answers that are text; null for anything else. */
export const epochToIso = (seconds) => (Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null);

/** SQL placeholders for a list: "?,?,?". */
export const placeholders = (list) => list.map(() => '?').join(',');

/** A list cut into pieces of `size`: SQL "IN (...)" lists stay short and memory stays flat however many ids arrive. */
export const chunks = (list, size = 500) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/** Biggest JSON request body (appsettings.json api.jsonBodyLimit). The shipped 1mb is roughly 25,000 asset ids: enough for "select all" on a big library, small enough for a 48 MB heap. */
export const BODY_LIMIT = appSettings.api.jsonBodyLimit;

/** Largest number of rows one page of a streamed response holds in memory. */
export const PAGE_SIZE = 500;

/**
 * Sends a big list as JSON without ever holding all of it in memory (the server keeps a small heap).
 * `nextPage(offset)` returns the next page of JSON-able items, or [] when there are no more.
 *   head === null  ->  [ ...items ]
 *   head = {...}   ->  { ...head, [key]: [ ...items ] }
 * It waits when the client reads slowly and stops when the client goes away.
 */
export async function streamJsonList(res, head, key, nextPage) {
  const flush = (chunk) => {
    if (res.write(chunk) || res.destroyed) return null;
    // wait for the client to catch up; whichever event comes first removes the other listener (no build-up per page)
    return new Promise((resolve) => {
      const done = () => (res.off('drain', done), res.off('close', done), resolve());
      res.once('drain', done);
      res.once('close', done);
    });
  };
  try {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (head === null) await flush('[');
    else {
      const json = JSON.stringify(head, wireReplacer);
      await flush(`${json.slice(0, -1)}${json.length > 2 ? ',' : ''}${JSON.stringify(key)}:[`);
    }
    let sent = 0;
    while (!res.destroyed) {
      const items = nextPage(sent);
      if (items.length === 0) break;
      await flush(`${sent ? ',' : ''}${JSON.stringify(items, wireReplacer).slice(1, -1)}`);
      sent += items.length;
    }
    res.end(head === null ? ']' : ']}');
  } catch (error) {
    // the status line is already out, so the only honest signal left is a cut connection, and a line in the error log
    import('./log.js').then(({ logRequestFailure }) => logRequestFailure(res.req, 500, error));
    res.destroy(error);
  }
}

const numberFromEnv = (name, fallback) => (Number.isFinite(Number(process.env[name])) && Number(process.env[name]) > 0 ? Number(process.env[name]) : fallback);

/**
 * How strongly a picture looks like a document, 0-100 (assets.document_score), from its margin: how much closer (cosine) it is to the
 * best document sentence than to the best other sentence. This is CLIP's own softmax between the two, 100 / (1 + e^(-100 * margin)):
 * a margin of 0 is 50, 0.0085 is 70 and 0.03 is 95.
 */
export const scoreOfMargin = (margin) => Math.round(100 / (1 + Math.exp(-100 * margin)));

/** A picture is a document only when its margin is above this AND its best document sentence matches at least DOCUMENT_MIN_POSITIVE (documents/classify.js). Both can be changed in the environment (DOCUMENT_MIN_MARGIN, DOCUMENT_MIN_POSITIVE). */
export const DOCUMENT_MIN_MARGIN = numberFromEnv('DOCUMENT_MIN_MARGIN', 0.03);
export const DOCUMENT_MIN_POSITIVE = numberFromEnv('DOCUMENT_MIN_POSITIVE', 0.22);

/** From this document score (0-100, assets.document_score) a picture counts as a document: Utilities > Documents, the Photos "Documents" chip, the job's tally. It is the score of DOCUMENT_MIN_MARGIN (95 for 0.03). */
export const DOCUMENT_MIN_SCORE = scoreOfMargin(DOCUMENT_MIN_MARGIN);

/** The score of a picture the user took out of Utilities > Documents by hand ("not a document"). Below every level the list offers, and not NULL, so the "Find documents" job leaves it alone. */
export const DOCUMENT_DISMISSED = -2;

/** Where an asset can be shown. */
export const VISIBILITIES = new Set(['archive', 'timeline', 'hidden', 'locked']);

/** SQL expression for "now" in the format every timestamp column uses (whole seconds since 1970, the same as nowSec()). */
export const NOW_SQL = 'unixepoch()';

// assets.original_file_name holds the name without its extension and assets.extension the extension without the dot ("IMG_1" + "HEIC").
// The API still talks about one file name ("IMG_1.HEIC"), so these two turn one into the other. Joining what splitFileName gave back
// always gives the original text again: a name with no dot, a leading dot (".hidden") or a trailing dot ("name.") has no extension.

/** "IMG_1.HEIC" -> { name: 'IMG_1', extension: 'HEIC' }. The case of the extension is kept. */
export function splitFileName(fileName) {
  const text = String(fileName ?? '');
  const dot = text.lastIndexOf('.');
  if (dot <= 0 || dot === text.length - 1) return { name: text, extension: '' };
  return { name: text.slice(0, dot), extension: text.slice(dot + 1) };
}

/** { name: 'IMG_1', extension: 'HEIC' } (or a database row's two columns) -> "IMG_1.HEIC". */
export const joinFileName = (name, extension) => (extension ? `${name}.${extension}` : name);

/** SQL for the whole file name of an asset row (`prefix` is a table alias such as 'a.'): the two columns put back together. */
export const fullNameSql = (prefix = '') =>
  `(${prefix}original_file_name || CASE WHEN ${prefix}extension = '' THEN '' ELSE '.' || ${prefix}extension END)`;
