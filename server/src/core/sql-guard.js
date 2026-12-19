// Layer 2 against SQL injection: a check on the SQL TEXT of every statement the server prepares (used by Db.prepare in db.js).
//
// The first defence is that no value from a request is ever written into SQL text: values go through "?" placeholders, and the few
// pieces that are spliced in (a column list, ASC / DESC, a quoted table name) are fixed strings or come from a whitelist. This guard
// is the safety net for the day someone breaks that rule: a value spliced into the text almost always brings a quote, a ";" or a
// comment with it, and none of those belongs in a statement this server writes. It also refuses the few SQLite features that turn a
// read into something worse (ATTACH, load_extension), whatever their source.
//
// Not covered here, on purpose: db.exec (the migrations in schema.js write comments and several statements) and db.pragma.

/** Why a statement was refused; the message never contains the SQL (it may hold the very value that was injected). */
export class UnsafeSqlError extends Error {
  constructor(reason) {
    super(`Refused an unsafe SQL statement: ${reason}`);
    this.name = 'UnsafeSqlError';
    this.status = 500; // a server bug, not a bad request: the caller never sees which rule fired
  }
}

// String literals ('it''s') and quoted names ("a""b") come out first: what is inside them is data, not SQL.
const LITERALS = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]\r\n]*\]/g;

const RULES = [
  [/--|\/\*|\*\//, 'a comment'],
  [/;\s*\S/, 'more than one statement'],
  [/\battach\b|\bdetach\b/i, 'ATTACH / DETACH'],
  [/\bload_extension\b/i, 'load_extension'],
  [/\bwritable_schema\b/i, 'writable_schema'],
  [/\b(?:drop|alter|create|vacuum|reindex)\b/i, 'a schema change'], // migrations use db.exec; no request-time statement changes the schema
  // only the PRAGMAs that read (the migrations ask these); one that sets something (journal_mode = ..., writable_schema = 1) is refused
  [/^\s*pragma\b(?!\s+(?:table_info\s*\(\s*_\s*\)|table_info\s*\(\s*\w+\s*\)|(?:database_list|foreign_keys|foreign_key_check)\s*;?\s*$))/i, 'a PRAGMA that is not a read'],
];

// A statement that passed once passes again: the same text is prepared on every request. Bounded, so a flood of different texts
// (the very thing an injection makes) cannot grow it.
const checked = new Set();
const MAX_CHECKED = 2000;

/** The SQL with every string literal and quoted name replaced by a neutral token: what is left is the statement's own words. */
export const withoutLiterals = (sql) => sql.replace(LITERALS, ' _ ');

/** Throws UnsafeSqlError when `sql` is not a statement this server would write; returns `sql` when it is fine. */
export function assertSafeSql(sql) {
  if (typeof sql !== 'string') throw new UnsafeSqlError('the statement is not text');
  if (checked.has(sql)) return sql;

  const bare = withoutLiterals(sql); // a neutral token, so a quote left over below can only be an unclosed one
  if (/['"`]/.test(bare)) throw new UnsafeSqlError('a quote that is never closed'); // a spliced value opened a literal, or closed one early
  for (const [pattern, reason] of RULES) if (pattern.test(bare)) throw new UnsafeSqlError(reason);

  if (checked.size >= MAX_CHECKED) checked.clear();
  checked.add(sql);
  return sql;
}
