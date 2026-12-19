// A tripwire for SQL built from pieces: every `${...}` inside SQL text in the server's code has to be on the reviewed list below, and
// SQL is never joined with "+". A new interpolation fails this test until someone reads it and adds it (or, better, uses a "?").
// It reads the source files, it does not run them, and it needs no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- 1. A small JavaScript scanner: finds every template literal (with its ${} expressions) and every plain string ----

/** @returns {{ templates: {line:number, text:string, exprs:string[]}[], strings: {line:number, text:string, before:string, after:string}[], clean: boolean }} */
function scan(src) {
  const templates = [];
  const strings = [];
  let i = 0;
  let clean = true;
  const lineAt = (pos) => src.slice(0, pos).split('\n').length;
  const REGEX_AFTER = /[(,=:[!&|?{};+\-*%<>~^]$/;
  const REGEX_WORD_AFTER = /(?:return|typeof|case|in|of|delete|void|throw|new|else|do)$/;

  // Code up to `stop` ('}' closes a ${...}; null reads to the end). Returns the source text of what it read.
  function code(stop) {
    const start = i;
    let depth = 0;
    let last = ''; // the last meaningful characters, to tell a regex from a division
    while (i < src.length) {
      const c = src[i];
      const n = src[i + 1];
      if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
      if (c === '/' && n === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 2; continue; }
      if (c === '"' || c === "'") {
        const open = i;
        i++;
        while (i < src.length && src[i] !== c && src[i] !== '\n') i += src[i] === '\\' ? 2 : 1;
        i++;
        strings.push({ line: lineAt(open), text: src.slice(open + 1, i - 1), before: src.slice(Math.max(0, open - 3), open).trim(), after: src.slice(i, i + 3).trim() });
        last = 'x';
        continue;
      }
      if (c === '`') { template(); last = 'x'; continue; }
      if (c === '/' && (last === '' || REGEX_AFTER.test(last) || REGEX_WORD_AFTER.test(last))) {
        i++; // a regular expression: skip to its closing "/", minding \ escapes and [...] classes
        let inClass = false;
        while (i < src.length && src[i] !== '\n') {
          if (src[i] === '\\') i += 2;
          else if (src[i] === '[') (inClass = true, i++);
          else if (src[i] === ']') (inClass = false, i++);
          else if (src[i] === '/' && !inClass) break;
          else i++;
        }
        i++;
        while (/[a-z]/i.test(src[i] ?? '')) i++;
        last = 'x';
        continue;
      }
      if (c === '{') depth++;
      if (c === '}') {
        if (stop === '}' && depth === 0) return src.slice(start, i);
        depth--;
      }
      if (!/\s/.test(c)) last = (last + c).slice(-12);
      i++;
    }
    if (stop) clean = false;
    return src.slice(start, i);
  }

  function template() {
    const open = i;
    i++; // the opening backtick
    let text = '';
    const exprs = [];
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') { text += src.slice(i, i + 2); i += 2; continue; }
      if (src[i] === '$' && src[i + 1] === '{') {
        i += 2;
        exprs.push(code('}').replace(/\s+/g, ' ').trim());
        i++; // the closing }
        text += '\u0000';
        continue;
      }
      text += src[i++];
    }
    if (i >= src.length) clean = false;
    i++; // the closing backtick
    templates.push({ line: lineAt(open), text, exprs });
  }

  code(null);
  return { templates, strings, clean };
}

// ---- 2. Which text is SQL ----

const SQL_SHAPES = [
  /^\s*(?:select|with|insert|replace|delete|update|pragma|create|alter|drop)\b[^]*?(?:\bfrom\b|\binto\b|\bset\b|\btable\b|\bpragma\b|\bas\b|\bwhere\b|\bvalues\b)/i, // a statement
  /\b(?:select|exists)\s*\(?\s*(?:\*|\d|\w+\.\w+|count\()[^]*?\bfrom\b/i, // a sub-select
  /(?:^|[\s(])(?:[\w.]+|\u0000)\s*(?:=|<|>|<=|>=|<>|!=|\bLIKE\b|\bIN\b|\bIS\b)\s*(?:\?|\(\?|NULL\b)/i, // a condition: x = ?, ${column} >= ?, y IS NULL
  /\b(?:json_extract|COALESCE|unixepoch|ORDER BY|GROUP BY|COLLATE|LIMIT)\b/i, // SQL words
  /\bIN \(\u0000\)/i,
  // a piece of a statement built apart and added later: "AND x = ${..}", "SET y = ${..}", "PRAGMA z = ${..}", "updated_at = ${..}"
  /^\s*(?:and|or|where|set|pragma)\b[^\n]*?(?:=|<|>|\blike\b|\bin\b|\bis\b)\s*\(?\s*\u0000/i,
  /\b\w+_(?:at|id|by|name|path)\s*(?:=|<|>)\s*\u0000/i,
];
const looksLikeSql = (text) => SQL_SHAPES.some((shape) => shape.test(text));

// ---- 3. The reviewed list: file -> the ${} expressions that may sit inside SQL text there, and why they are safe ----
// Every one is a fixed string, a number the code made, or a name from a whitelist: never a value that came from a request.
// A new line here is a decision that someone read it. Prefer a "?" parameter to a new line.

const REVIEWED = {
  // column / table are checked against DATE_COLUMNS / LINKS in the same file before they are used
  'src/assets/asset-filter.js': [
    'column',
    'placeholders(ids)',
    'table',
  ],
  // marks = placeholders(ids): only "?,?,?"
  'src/assets/assets.js': [
    'marks',
  ],
  // constants of this file
  'src/assets/duplicates.js': [
    'FINGERPRINTABLE',
    'GROUP_SQL_STATES',
  ],
  // placeholders(): only "?,?,?"
  'src/assets/purge.js': [
    'placeholders(part)',
  ],
  // columns is chosen by the callers from fixed lists; ALBUM_ACCESS_SQL is a constant
  'src/auth/access.js': [
    'ALBUM_ACCESS_SQL',
    'columns',
    'placeholders(part)',
  ],
  // constants (NOW_SQL, SESSION_LIVE_SQL)
  'src/auth/auth.js': [
    'NOW_SQL',
    'SESSION_LIVE_SQL',
  ],
  // quote() of a table name that sqlite_master itself listed; order is a fixed string
  'src/core/db-browser.js': [
    'order',
    'quote(name)',
    'quote(table.name)',
  ],
  // migrations: table, column and ddl come from lists written in this file; nothing from a request; foreignKeys is a boolean, so only ON or OFF
  'src/core/schema.js': [
    'columns.join(\', \')',
    'column',
    'ddl',
    'foreignKeys ? \'ON\' : \'OFF\'',
    'names.join(\', \')',
    'ownRowid ? \'\' : \'rowid, \'',
    'picked.join(\', \')',
    'seconds',
    'table',
  ],
  // DIM is a number constant
  'src/faces/people.js': [
    'DIM',
  ],
  // SCANNABLE is a constant
  'src/jobs/faces.js': [
    'SCANNABLE',
  ],
  // a fixed string chosen by a boolean; NOW_SQL / SESSION_LIVE_SQL are constants
  'src/routes/admin.js': [
    'NOW_SQL',
    'SESSION_LIVE_SQL',
    'withDeleted ? \'\' : \'WHERE deleted_at IS NULL\'',
  ],
  // ASC / DESC chosen by comparing a stored value; where is a list of fixed fragments (the values are in params); IS_SHARED_SQL is a constant
  'src/routes/albums.js': [
    'IS_SHARED_SQL',
    'album.sort_order === \'asc\' ? \'ASC\' : \'DESC\'',
    'placeholders(ids)',
    'where.join(\' AND \')',
  ],
  // f.clause: fixed fragments of AssetFilter (values in params); touched is a fixed SET fragment; marks = placeholders()
  'src/routes/assets.js': [
    'NOW_SQL',
    'f.clause',
    'marks',
    'touched',
  ],
  // NOW_SQL is a constant
  'src/routes/auth.js': [
    'NOW_SQL',
  ],
  // exifOf() accepts only letters (key, and the field names callers pass are constants or a whitelist); LIKE(expr) wraps a fixed column expression; the other names are constants of this file; dir is ASC / DESC chosen by a comparison
  'src/routes/discover.js': [
    'FOLDER',
    'LIKE(\'al.name\')',
    'LIKE(\'name\')',
    'LIKE(\'t.value\')',
    'MONTH_DAY_OF',
    'SLASHED',
    'STORED',
    'YEAR_OF',
    'clause',
    'dir',
    'exifOf(\'city\')',
    'exifOf(\'country\')',
    'exifOf(\'latitude\')',
    'exifOf(\'longitude\')',
    'exifOf(\'rating\')',
    'exifOf(\'state\')',
    'exifOf(field)',
    'exifOf(key)',
    'exifOf(narrowing)',
    'expr',
    'f.clause',
    'filter.clause',
    'fullNameSql()',
    'key',
    'placeholders(part)',
    'placeholders(partnerIds)',
  ],
  // clause is built from fixed fragments (the values are in params)
  'src/routes/error-logs.js': [
    'clause',
  ],
  // where is two fixed strings joined; LISTED is a constant
  'src/routes/organize.js': [
    'LISTED',
    'placeholders(part)',
    'where',
  ],
  // extra is a fixed string written at each call
  'src/routes/server.js': [
    'extra',
  ],
  // SESSION_LIVE_SQL is a constant
  'src/routes/sessions.js': [
    'SESSION_LIVE_SQL',
  ],
  // placeholders(): only "?,?,?"
  'src/routes/sharing.js': [
    'placeholders(part)',
  ],
  // clause: fixed fragments (values in params); DESC / ASC chosen by a boolean
  'src/routes/timeline.js': [
    'clause',
    'desc ? \'DESC\' : \'ASC\'',
    'dir',
    'placeholders(partnerIds)',
  ],
  // NOW_SQL is a constant
  'src/routes/users.js': [
    'NOW_SQL',
  ],
};

// ---- 4. The tests ----

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'data' ? [] : sourceFiles(p);
    return /\.(?:js|mjs)$/.test(e.name) ? [p] : [];
  });
}
const FILES = [...sourceFiles(path.join(SERVER, 'src')), ...sourceFiles(path.join(SERVER, 'scripts'))];
const rel = (file) => path.relative(SERVER, file).replaceAll('\\', '/');

test('the scanner understands every source file (so a file it misreads cannot hide SQL)', () => {
  const lost = FILES.filter((f) => !scan(fs.readFileSync(f, 'utf8')).clean).map(rel);
  assert.deepEqual(lost, [], 'the scanner lost its place in these files; teach it the construct, do not skip the file');
});

test('every ${} inside SQL text is on the reviewed list', () => {
  const found = [];
  for (const file of FILES) {
    for (const t of scan(fs.readFileSync(file, 'utf8')).templates) {
      if (t.exprs.length && looksLikeSql(t.text)) for (const expr of t.exprs) found.push({ file: rel(file), line: t.line, expr });
    }
  }
  if (process.env.SQL_INVENTORY) console.log(found.map((f) => `${f.file}:${f.line}  \${${f.expr}}`).join('\n'));
  const unreviewed = found.filter((f) => !(REVIEWED[f.file] ?? []).includes(f.expr));
  assert.deepEqual(
    unreviewed.map((f) => `${f.file}:${f.line}  \${${f.expr}}`),
    [],
    'SQL text with a ${} nobody has reviewed. Pass the value as a "?" parameter; if it really is a fixed piece of SQL (a column list, ASC / DESC, a whitelisted name), add it to REVIEWED in test/sql-text.test.js',
  );
});

test('the reviewed list has no entry the code no longer has', () => {
  const live = new Set();
  for (const file of FILES) {
    for (const t of scan(fs.readFileSync(file, 'utf8')).templates) if (t.exprs.length && looksLikeSql(t.text)) t.exprs.forEach((e) => live.add(`${rel(file)}|${e}`));
  }
  const stale = Object.entries(REVIEWED).flatMap(([file, list]) => list.filter((e) => !live.has(`${file}|${e}`)).map((e) => `${file}  \${${e}}`));
  assert.deepEqual(stale, [], 'remove these from REVIEWED');
});

test('SQL is never joined from strings with "+"', () => {
  const joined = [];
  for (const file of FILES) {
    for (const s of scan(fs.readFileSync(file, 'utf8')).strings) {
      if (looksLikeSql(s.text) && s.text.length > 12 && (s.after.startsWith('+') || s.before.endsWith('+'))) joined.push(`${rel(file)}:${s.line}  '${s.text.slice(0, 50)}'`);
    }
  }
  assert.deepEqual(joined, [], 'build SQL from one template with "?" parameters, not by adding strings');
});

test('SQL is never joined with .concat() or [ ... ].join() either', () => {
  const STATEMENT = '(?:select|with|insert|update|delete|replace)\\b[^\'"\\n]{8,}';
  const concat = new RegExp(`(['"])${STATEMENT}\\1\\s*\\.concat\\(`, 'gi');
  const list = new RegExp(`\\[\\s*(['"])${STATEMENT}\\1\\s*,`, 'gi');
  const found = [];
  for (const file of FILES) {
    const text = fs.readFileSync(file, 'utf8');
    for (const re of [concat, list]) for (const m of text.matchAll(re)) found.push(`${rel(file)}:${text.slice(0, m.index).split('\n').length}  ${m[0].slice(0, 50)}`);
  }
  assert.deepEqual(found, [], 'build SQL from one template with "?" parameters, not with .concat() or an array join');
});

test('the scanner itself: finds a spliced value, ignores a regex with a backtick, reads nested templates', () => {
  const t = scan('db.prepare(`SELECT * FROM t WHERE a = ${req.query.x} AND b ${y ? `AND c = ${z}` : \'\'}`); const r = /[`"]/g;').templates;
  assert.deepEqual(t.map((x) => x.exprs), [['z'], ['req.query.x', "y ? `AND c = ${z}` : ''"]]);
  assert.equal(scan('const a = /[`]/; const b = 1 / 2; const c = `x`;').clean, true);
  assert.equal(looksLikeSql(t[1].text), true);
  assert.equal(looksLikeSql('Delete \u0000 photos now'), false);
  // the shapes a planted spliced fragment takes
  assert.equal(looksLikeSql(' AND owner_id = \u0000'), true);
  assert.equal(looksLikeSql('updated_at = \u0000'), true);
  assert.equal(looksLikeSql('Too many \u0000. Try again in \u0000.'), false);
});
