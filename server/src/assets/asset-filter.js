// Builds the WHERE clause for "which assets": shared by the timeline and by search, so the same rules
// (trash, favorites, visibility, people, tags, albums, stacks) are written once.
import { requireElevated } from '../auth/auth.js';
import { DOCUMENT_MIN_SCORE, VISIBILITIES, placeholders, toEpoch } from '../core/util.js';

// The columns that are written into SQL text (a column name cannot be a parameter): nothing outside these lists is ever accepted.
const DATE_COLUMNS = new Set(['file_created_at', 'created_at']);
const LINKS = { person_assets: 'person_id', tag_assets: 'tag_id', album_assets: 'album_id' };

export class AssetFilter {
  where = [];
  params = [];

  add(sql, ...params) {
    this.where.push(sql);
    this.params.push(...params);
    return this;
  }

  get clause() {
    return this.where.join(' AND ');
  }

  trashed(on) {
    return this.add(on ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL');
  }

  /** @param value true / false / 'true' / 'false'; anything else leaves the filter alone */
  favorite(value) {
    if (value === true || value === 'true') this.add('is_favorite = 1');
    if (value === false || value === 'false') this.add('is_favorite = 0');
    return this;
  }

  /** Only photos ('IMAGE'), only videos ('VIDEO') or only pictures that look like a document ('DOCUMENT'); anything else leaves the filter alone. */
  type(value) {
    if (value === 'IMAGE' || value === 'VIDEO') this.add('type = ?', value);
    if (value === 'DOCUMENT') this.add("type = 'IMAGE' AND document_score >= ?", DOCUMENT_MIN_SCORE);
    return this;
  }

  /** column >= from and column <= to; a bound that is missing or not a date is ignored. */
  between(column, from, to) {
    if (!DATE_COLUMNS.has(column)) throw new Error(`Not a date column of the filter: ${column}`);
    const low = typeof from === 'number' ? null : toEpoch(from); // what a client sends is ISO text; a bare number is not a date here
    const high = typeof to === 'number' ? null : toEpoch(to);
    if (low !== null) this.add(`${column} >= ?`, low);
    if (high !== null) this.add(`${column} <= ?`, high);
    return this;
  }

  /** An asked-for visibility (the locked folder needs an unlocked session), or `fallbackSql` when none was asked for. */
  visibility(req, value, fallbackSql) {
    if (VISIBILITIES.has(value)) {
      if (value === 'locked') requireElevated(req);
      return this.add('visibility = ?', value);
    }
    return fallbackSql ? this.add(fallbackSql) : this;
  }

  /** Assets that have at least one of the given rows in a link table (person_assets / tag_assets / album_assets). */
  linked(table, column, ids) {
    if (LINKS[table] !== column || !Object.hasOwn(LINKS, table)) throw new Error(`Not a link table of the filter: ${table}.${column}`);
    if (ids.length) this.add(`EXISTS (SELECT 1 FROM ${table} l WHERE l.asset_id = assets.id AND l.${column} IN (${placeholders(ids)}))`, ...ids);
    return this;
  }

  people(ids) {
    return this.linked('person_assets', 'person_id', ids);
  }

  tags(ids) {
    return this.linked('tag_assets', 'tag_id', ids);
  }

  albums(ids) {
    return this.linked('album_assets', 'album_id', ids);
  }

  /** Show only the cover of every stack. */
  collapseStacks() {
    return this.add('(stack_id IS NULL OR id = (SELECT primary_asset_id FROM stacks WHERE id = assets.stack_id))');
  }
}
