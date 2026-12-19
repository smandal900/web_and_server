// Layer 1 against SQL injection: every request to /api is looked at before any route sees it. The URL path, the query string and the
// JSON body are searched for what an SQL injection is made of (a stacked statement, UNION SELECT, "' OR 1=1", a comment that cuts
// the rest of a query off, SQLite's time / file functions, a peek at sqlite_master). A request that has one is refused with a 400
// and written to the error log (the value itself is not: it is the attacker's text).
//
// This is a net, not the wall. The wall is that the routes only pass request values as "?" parameters (core/sql-guard.js checks the
// SQL text itself as the second net). So the patterns are narrow on purpose: an album called "Rock; update later" or a search for
// "select photos from trip" must still work, and nothing here is ever tried on a password.
import { logRequestFailure } from '../core/log.js';
import { HttpError } from './auth.js';

const RULES = [
  // after a ";": a whole statement's opening words, not just a word ("Rock; update later" is a title, "; update users set" is not)
  ['a stacked statement', /;\s*(?:drop\s+(?:table|view|index|trigger)|delete\s+from|insert\s+(?:or\s+\w+\s+)?into|update\s+\S+\s+set|alter\s+table|create\s+(?:temp\w*\s+)?(?:table|view|index|trigger)|(?:attach|detach)\s+(?:database\s+)?\S|pragma\s+\w|replace\s+into|vacuum\b|reindex\b)/i],
  ['UNION SELECT', /\bunion\b(?:\s+all)?\s+select\b/i],
  ['an always-true test', /['"`)]\s*(?:or|and|\|\||&&)\s*['"`(]?\s*[\w.]+['"`)]?\s*(?:=|<>|!=|\blike\b|\bis\b)\s*['"`(]?\s*[\w.]+/i],
  ['an always-true test', /\b(?:or|and)\s+(['"]?)(\d+)\1\s*=\s*\1\2\1(?![\w.])/i], // 1 OR 1=1 (a number, no quote needed)
  ['a comment that cuts the query', /['"`)]\s*(?:--(?:\s|$)|\/\*|#\s*$)/],
  ['a stolen look at the schema', /\b(?:sqlite_master|sqlite_schema|sqlite_temp_master|information_schema|pragma_table_info)\b/i],
  ['a SQLite function', /\b(?:load_extension|randomblob|zeroblob|sqlite_compileoption_used|readfile|writefile)\s*\(/i],
  ['a time-delay probe', /\b(?:sleep|benchmark|pg_sleep|waitfor\s+delay)\b\s*[('"]/i],
  ['ATTACH DATABASE', /\battach\s+(?:database\s+)?['"`\w]/i],
];

/** Keys whose value is a secret the user chose: any text can be a password, so these are never judged. */
const NEVER_JUDGED = /pass(?:word|phrase)?$|secret|token|^key$|apikey|otp|pin$/i;

const MAX_TEXT = 20_000; // longest piece of one value that is searched (the patterns are bounded, this bounds the work)
const MAX_DEPTH = 10;
const MAX_NODES = 5000; // a body with more values than this is searched up to here (BODY_LIMIT already caps its size)

/** The text as SQL would read it: URL-decoded again, up to three times (%2527), inline comments (/**\/) read as a space, spaces folded. */
function normalise(text) {
  let s = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text;
  for (let i = 0; i < 3 && s.includes('%'); i++) {
    // %27 -> ', and %2527 -> %27 -> ' (a client that encodes twice); three rounds is more than any honest client does
    try {
      s = decodeURIComponent(s);
    } catch {
      break; // not valid percent-encoding: judge it as it is
    }
  }
  return s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ');
}

/** The reason a piece of text looks like an injection, or null. */
export function injectionIn(text) {
  if (typeof text !== 'string' || text.length < 4) return null;
  // The raw text is tried too: normalising turns "'/**/" into "' " and would hide the comment rule.
  for (const candidate of new Set([text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text, normalise(text)])) {
    for (const [reason, pattern] of RULES) if (pattern.test(candidate)) return reason;
  }
  return null;
}

/** Walk a value (text, list, object) and return { reason, where } for the first piece of text that looks like an injection, or null. */
export function findInjection(value, where = 'request') {
  let seen = 0;
  const walk = (node, at, depth) => {
    if (++seen > MAX_NODES || depth > MAX_DEPTH || node == null) return null;
    if (typeof node === 'string') {
      const reason = injectionIn(node);
      return reason ? { reason, where: at } : null;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const hit = walk(node[i], `${at}[${i}]`, depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    if (typeof node === 'object') {
      for (const [key, inner] of Object.entries(node)) {
        const keyHit = injectionIn(key); // a key is text too ({"id; DROP TABLE x": 1})
        if (keyHit) return { reason: keyHit, where: `${at}.<key>` };
        if (NEVER_JUDGED.test(key)) continue;
        const hit = walk(inner, `${at}.${key}`, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(value, where, 0);
}

/**
 * Express middleware for /api: refuses a request whose path, query string or JSON body looks like an SQL injection.
 * Mount it AFTER express.json() (it reads req.body when there is one; an upload's body is a stream and is not read here).
 */
export function rejectSqlInjection(req, _res, next) {
  const path = (() => {
    try {
      return decodeURIComponent(req.path);
    } catch {
      return req.path;
    }
  })();
  const hit =
    findInjection(path, 'path') ||
    findInjection(req.query, 'query') ||
    (req.body && typeof req.body === 'object' ? findInjection(req.body, 'body') : null);
  if (!hit) return next();

  logRequestFailure(req, 400, new Error(`Refused: the ${hit.where} looks like an SQL injection (${hit.reason})`));
  next(new HttpError(400, 'The request was refused', { log: false })); // log: false, the error log already has it, with the reason
}
