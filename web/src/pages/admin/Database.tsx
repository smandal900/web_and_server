import { useEffect, useState } from 'react';
import { mdiKeyOutline, mdiRefresh } from '@mdi/js';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { getDbTable, getDbTables } from '../../api/admin';
import { errorMessage } from '../../api/client';
import type { DbCell, DbTablePage } from '../../api/types';
import { Button } from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Accordion, AccordionGroup } from '../../components/ui/Misc';
import { PageBody, PageHeader } from '../../components/ui/PageHeader';
import { Pagination, pageCount } from '../../components/ui/Pagination';
import { PageSpinner, Spinner } from '../../components/ui/Spinner';
import { Table } from '../../components/ui/Table';
import { t } from '../../i18n';
import { cx } from '../../lib/cx';
import { formatBytes, formatNumber } from '../../lib/format';

/** The choices for "Entries per page". The server answers at most 200 rows (MAX_PAGE_ROWS in core/db-browser.js). */
const PAGE_SIZES = [25, 50, 100, 200];
const DEFAULT_PAGE_ROWS = 100;
const SIZE_KEY = 'database-page-size';
/** How long after the last key the search is sent. */
const SEARCH_DELAY_MS = 300;

const readPageSize = () => {
  try {
    const n = Number(localStorage.getItem(SIZE_KEY));
    return PAGE_SIZES.includes(n) ? n : DEFAULT_PAGE_ROWS;
  } catch {
    return DEFAULT_PAGE_ROWS;
  }
};

const count = (n: number, one: string, many: string) => `${formatNumber(n)} ${t(n === 1 ? one : many)}`;

/** One value of a row. Text is cut short (the whole of it is the tooltip, or the whole row is opened by a click). */
function Value({ cell, open }: { cell: DbCell; open: boolean }) {
  if (cell === null) return <span className="italic text-muted">NULL</span>;
  if (typeof cell === 'object') {
    return 'hidden' in cell ? (
      <span className="rounded bg-panel px-1.5 py-0.5 text-muted" title={t('Passwords, PINs, session tokens and share-link keys are never shown.')}>
        {t('hidden')}
      </span>
    ) : (
      <span className="text-muted">{t('BLOB, {size}', { size: formatBytes(cell.blob) })}</span>
    );
  }
  if (typeof cell === 'number') return <span className="tabular-nums">{cell}</span>;
  if (cell === '') return <span className="italic text-muted">{t('(empty text)')}</span>;
  return (
    <div className={open ? 'max-w-2xl whitespace-pre-wrap break-all' : 'max-w-xs truncate'} title={open ? undefined : cell}>
      {cell}
    </div>
  );
}

/**
 * The rows of one table, a page at a time. It is the content of the table's accordion section, so it exists (and asks the server)
 * only while the section is open; closing and opening it again starts at page 1 with no row open.
 */
function TableView({ name, searchable }: { name: string; searchable: boolean }) {
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<number | null>(null);
  const [size, setSizeState] = useState(readPageSize);
  const [text, setText] = useState(''); // what is in the search box
  const [search, setSearch] = useState(''); // what the server is asked for: `text`, once the typing has stopped
  const query = useQuery({ queryKey: ['db', 'table', name, page, size, search], queryFn: () => getDbTable(name, page, size, search), placeholderData: keepPreviousData });
  const data = query.data;
  const pages = data ? pageCount(data.total, size) : 1;
  const go = (to: number) => (setPage(to), setOpen(null));
  const setSize = (n: number) => {
    setSizeState(n);
    go(1);
    try {
      localStorage.setItem(SIZE_KEY, String(n));
    } catch {
      /* private mode: the choice just is not kept */
    }
  };

  // rows were deleted since the page was opened and this page no longer exists: go to the last one
  useEffect(() => {
    if (data && !query.isPlaceholderData && page > pages) go(pages);
  }, [data, query.isPlaceholderData, page, pages]);

  useEffect(() => {
    const wanted = text.trim();
    if (wanted === search) return;
    const timer = setTimeout(() => {
      setSearch(wanted);
      go(1);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, search]);

  // no search box over a table found to be empty (its rows were deleted after the list of tables was loaded)
  const emptied = data?.total === 0 && !search && !text && !query.isPlaceholderData;
  const showSearch = searchable && !emptied;
  const paged = !query.error && !!data && data.total > size;

  // the search box stays above whatever this is, so that it keeps the focus while the answer changes under it
  const body = () => {
    if (query.error) return <p role="alert" className="text-danger">{errorMessage(query.error)}</p>;
    // the second test: the search was just cleared and the answer on screen is still the empty one of that search
    if (!data || (data.total === 0 && !search && query.isPlaceholderData)) return <div className="flex justify-center py-6"><Spinner /></div>;
    if (data.total === 0) return <p className="text-sm text-muted">{search ? t('No matching rows') : t('This table is empty')}</p>;
    return rowsView(data);
  };

  // above the rows: the search box and, on the same line, the page buttons when there is more than one page. Below: the buttons again,
  // with "Entries per page" next to them, which is there for any table longer than the smallest choice (a table of 60 rows can still be
  // shown 25 at a time).
  const rowsView = (data: DbTablePage) => (
    <>
      {/* while the next page is on its way the rows of the one before stay, dimmed, so the page does not jump */}
      <div aria-busy={query.isPlaceholderData} className={cx('transition-opacity', query.isPlaceholderData && 'opacity-50')}>
        <Table
          head={data.columns.map((c) => (
            <span key={c.name} className="normal-case">
              <span className="inline-flex items-center gap-1 font-mono">
                {c.name}
                {c.primaryKey && (
                  <span title={t('Primary key')} aria-label={t('Primary key')}>
                    <Icon path={mdiKeyOutline} size={12} />
                  </span>
                )}
              </span>
              <span className="block text-[10px] font-normal text-muted">{c.type || '-'}</span>
            </span>
          ))}
        >
          {data.rows.map((row, i) => (
            <tr
              key={i}
              tabIndex={0}
              aria-expanded={open === i}
              onClick={() => setOpen(open === i ? null : i)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpen(open === i ? null : i))}
              // Tints of the primary colour, not `panel-2`: the open accordion body is itself a light primary tint, and in dark mode
              // `panel-2` is darker than that, so a hovered or expanded row looked like a black hole instead of a highlight.
              className={cx('cursor-pointer align-top hover:bg-primary/10', open === i && 'bg-primary/15')}
            >
              {row.map((cell, j) => (
                <td key={j} className="px-3 py-1.5 font-mono text-xs">
                  <Value cell={cell} open={open === i} />
                </td>
              ))}
            </tr>
          ))}
        </Table>
        <p className="mt-2 text-xs text-muted">{t('Click a row to read its long texts in full.')}</p>
      </div>
      {data.total > PAGE_SIZES[0] && <Pagination page={page} total={data.total} size={size} sizes={PAGE_SIZES} onPage={go} onSize={setSize} />}
    </>
  );

  return (
    <section aria-label={name}>
      {(showSearch || paged) && (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          {showSearch && (
            <input
              type="search"
              value={text}
              maxLength={200}
              onChange={(e) => setText(e.target.value)}
              aria-label={t('Search in {table}', { table: name })}
              placeholder={t('Search in {table}', { table: name })}
              className="w-full max-w-sm rounded-xl border border-transparent bg-panel px-3 py-1.5 text-sm text-fg outline-none ring-1 ring-line focus:ring-2 focus:ring-primary sm:w-72"
            />
          )}
          {paged && <Pagination className="ml-auto" page={page} total={data.total} size={size} onPage={go} />}
        </div>
      )}
      {body()}
    </section>
  );
}

/** Administration -> Database: every table of the server's database as a section that opens to show all of its rows, read-only. */
export default function Database() {
  const { table } = useParams(); // /admin/database/users: that table starts open
  const qc = useQueryClient();
  const tables = useQuery({ queryKey: ['db', 'tables'], queryFn: getDbTables });
  const list = tables.data?.tables;

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={t('Database')}>
        <Button variant="outline" icon={mdiRefresh} loading={qc.isFetching({ queryKey: ['db'] }) > 0} onClick={() => qc.invalidateQueries({ queryKey: ['db'] })}>
          <span className="max-md:hidden">{t('Refresh')}</span>
        </Button>
      </PageHeader>
      <PageBody>
        <p className="mb-4 text-sm text-muted">{t('A read-only view of every table in the server database. Passwords, PINs, session tokens and share-link keys are never shown.')}</p>
        {tables.isLoading && <PageSpinner />}
        {tables.error && <p role="alert" className="text-danger">{errorMessage(tables.error)}</p>}
        {list && (
          // One table open at a time: opening another closes the one that was open (and so it starts at its first page again).
          <AccordionGroup defaultOpenId={table ?? null}>
            <div className="space-y-3">
              {list.map((item) => (
                <Accordion
                  key={item.name}
                  id={item.name}
                  title={<span className="font-mono">{item.name}</span>}
                  subtitle={`${count(item.rows, 'row', 'rows')} · ${count(item.columns, 'column', 'columns')}`}
                >
                  <TableView name={item.name} searchable={item.rows > 0} />
                </Accordion>
              ))}
            </div>
          </AccordionGroup>
        )}
      </PageBody>
    </div>
  );
}
