import { lazy, useEffect, useMemo, useState } from 'react';
import { mdiFileDocumentOutline, mdiMagnifyPlusOutline, mdiViewGridOutline, mdiViewListOutline } from '@mdi/js';
import { useQuery } from '@tanstack/react-query';
import { deleteAssets, thumbnailUrl } from '../../api/assets';
import { dismissDocuments, getDocuments } from '../../api/library';
import { Boundary } from '../../components/ui/Boundary';
import { Button, IconButton } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Checkbox, Select } from '../../components/ui/Fields';
import { EmptyState } from '../../components/ui/Misc';
import { PageBody, PageHeader } from '../../components/ui/PageHeader';
import { Pagination, pageCount } from '../../components/ui/Pagination';
import { PageSpinner } from '../../components/ui/Spinner';
import { Row, Table } from '../../components/ui/Table';
import type { Asset } from '../../api/types';
import { useAssetRoute } from '../../hooks/useAssetRoute';
import { useRun } from '../../hooks/useRun';
import { t } from '../../i18n';
import { formatBytes, formatDate } from '../../lib/format';

const AssetViewer = lazy(() => import('../../components/viewer/AssetViewer'));

const LEVELS = [50, 70, 85, 95];
const PAGE_SIZES = [12, 24, 48, 96];
const DEFAULT_PAGE_SIZE = 24;

type View = 'list' | 'thumbnails';
const VIEW_KEY = 'documents-view';
const SIZE_KEY = 'documents-page-size';
const readView = (): View => {
  try {
    return localStorage.getItem(VIEW_KEY) === 'thumbnails' ? 'thumbnails' : 'list';
  } catch {
    return 'list';
  }
};
const readPageSize = () => {
  try {
    const n = Number(localStorage.getItem(SIZE_KEY));
    return PAGE_SIZES.includes(n) ? n : DEFAULT_PAGE_SIZE;
  } catch {
    return DEFAULT_PAGE_SIZE;
  }
};
/** The date is the main sort, the score only orders documents with the same date. Both are remembered on this device. */
type DateOrder = 'newest' | 'oldest';
type ScoreOrder = 'high' | 'low';
const DATE_KEY = 'documents-date-order';
const SCORE_KEY = 'documents-score-order';
const readDateOrder = (): DateOrder => {
  try {
    return localStorage.getItem(DATE_KEY) === 'oldest' ? 'oldest' : 'newest';
  } catch {
    return 'newest';
  }
};
const readScoreOrder = (): ScoreOrder => {
  try {
    return localStorage.getItem(SCORE_KEY) === 'low' ? 'low' : 'high';
  } catch {
    return 'high';
  }
};
/** When the picture was taken, as the server orders by it (local time); a missing or unreadable date counts as the oldest. */
const takenAt = (a: Asset) => Date.parse(a.localDateTime) || Date.parse(a.fileCreatedAt) || 0;
/** A copy of `assets` in the chosen order: date first, then score, then id so the order never jumps between renders. */
const sortDocuments = (assets: Asset[], scores: Record<string, number>, date: DateOrder, score: ScoreOrder) => {
  const dir = (up: boolean) => (up ? 1 : -1);
  return [...assets].sort(
    (a, b) =>
      dir(date === 'oldest') * (takenAt(a) - takenAt(b)) ||
      dir(score === 'low') * ((scores[a.id] ?? -1) - (scores[b.id] ?? -1)) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
};
const remember = (key: string, value: string | number) => {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* private mode: the choice just is not kept */
  }
};

/** Pictures that look like a document (scan, receipt, ID card...). Pick some and move them to the trash, take them out of the list as "not a document", or open them to check. */
export default function Documents() {
  const run = useRun();
  const route = useAssetRoute('/utilities/documents');
  const [minScore, setMinScore] = useState(70);
  const [chosen, setChosen] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [view, setViewState] = useState<View>(readView);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSizeState] = useState(readPageSize);
  const [dateOrder, setDateOrderState] = useState<DateOrder>(readDateOrder);
  const [scoreOrder, setScoreOrderState] = useState<ScoreOrder>(readScoreOrder);
  const list = useQuery({ queryKey: ['documents', minScore], queryFn: () => getDocuments(minScore), retry: false });
  const assets = useMemo(
    () => sortDocuments(list.data?.assets ?? [], list.data?.scores ?? {}, dateOrder, scoreOrder),
    [list.data, dateOrder, scoreOrder],
  );
  const waiting = list.data?.waiting ?? 0;
  const flip = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  const pages = pageCount(assets.length, pageSize);
  const shown = assets.slice((page - 1) * pageSize, page * pageSize);

  const pickedOnPage = shown.filter((a) => chosen.includes(a.id)).length;
  const allOnPage = shown.length > 0 && pickedOnPage === shown.length;
  // ticks (or clears) only the items of the page shown; what was chosen on other pages stays as it is
  const selectPage = (on: boolean) =>
    setChosen((c) => {
      const ids = new Set(shown.map((a) => a.id));
      return on ? [...c, ...shown.map((a) => a.id).filter((id) => !c.includes(id))] : c.filter((id) => !ids.has(id));
    });

  // a picture that was taken for a document by mistake: it leaves this list for good, and nothing is deleted
  const notDocuments = async () => {
    const r = await run(() => dismissDocuments(chosen), { success: t('Removed from documents'), invalidate: [['documents']] });
    if (r.ok) setChosen([]);
  };

  const setView = (v: View) => (setViewState(v), remember(VIEW_KEY, v));
  const setPageSize = (n: number) => (setPageSizeState(n), setPage(1), remember(SIZE_KEY, n));
  const setLevel = (n: number) => (setMinScore(n), setPage(1));
  const setDateOrder = (v: DateOrder) => (setDateOrderState(v), setPage(1), remember(DATE_KEY, v));
  const setScoreOrder = (v: ScoreOrder) => (setScoreOrderState(v), setPage(1), remember(SCORE_KEY, v));
  // the list got shorter (some were deleted): this page may no longer exist, so show the last one
  useEffect(() => {
    if (page > pages) setPage(pages);
  }, [page, pages]);

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={t('Documents')}>
        <IconButton
          path={view === 'list' ? mdiViewGridOutline : mdiViewListOutline}
          label={view === 'list' ? t('Thumbnail view') : t('List view')}
          onClick={() => setView(view === 'list' ? 'thumbnails' : 'list')}
        />
        <Button variant="outline" disabled={chosen.length === 0} onClick={notDocuments}>
          {t('Not a document ({count})', { count: chosen.length })}
        </Button>
        <Button variant="danger-outline" disabled={chosen.length === 0} onClick={() => setConfirm(true)}>
          {t('Delete {count}', { count: chosen.length })}
        </Button>
      </PageHeader>
      <PageBody>
        <div className="mb-4 flex flex-wrap gap-4">
          <div className="w-full max-w-xs">
            <Select label={t('Looks like a document at least')} value={minScore} onChange={(v) => setLevel(Number(v))} options={LEVELS.map((s) => ({ value: s, label: `${s} %` }))} />
          </div>
          <div className="w-full max-w-xs">
            <Select
              label={t('Date')}
              value={dateOrder}
              onChange={(v) => setDateOrder(v === 'oldest' ? 'oldest' : 'newest')}
              options={[
                { value: 'newest', label: t('Newest first') },
                { value: 'oldest', label: t('Oldest first') },
              ]}
            />
          </div>
          <div className="w-full max-w-xs">
            <Select
              label={t('Score')}
              value={scoreOrder}
              onChange={(v) => setScoreOrder(v === 'low' ? 'low' : 'high')}
              options={[
                { value: 'high', label: t('High-scoring first') },
                { value: 'low', label: t('Low-score first') },
              ]}
            />
          </div>
        </div>
        {waiting > 0 && (
          <p className="mb-4 text-sm text-warning">
            {t('{count} photos have not been checked yet. Run "Find documents" in Administration > Jobs to include them.', { count: waiting })}
          </p>
        )}
        {list.isLoading && <PageSpinner />}
        {list.isError && <EmptyState icon={mdiFileDocumentOutline} title={t('Not available')} text={(list.error as Error).message} />}
        {!list.isLoading && !list.isError && assets.length === 0 && <EmptyState icon={mdiFileDocumentOutline} title={t('No documents found')} />}
        {assets.length > 0 && (
          <div className="mb-3">
            <Checkbox label={t('Select all on this page')} checked={allOnPage} indeterminate={pickedOnPage > 0} onChange={selectPage} />
          </div>
        )}
        {assets.length > 0 && view === 'list' && (
          <Table head={['', '', t('Name'), t('Size'), t('Date'), '']}>
            {shown.map((a) => (
              <Row
                key={a.id}
                cells={[
                  <Checkbox key="c" label="" checked={chosen.includes(a.id)} onChange={() => flip(a.id)} />,
                  <img key="i" src={thumbnailUrl(a.id)} alt="" className="size-12 rounded-lg object-cover" />,
                  a.originalFileName,
                  formatBytes(a.exifInfo?.fileSizeInByte),
                  formatDate(a.fileCreatedAt),
                  <IconButton key="v" path={mdiMagnifyPlusOutline} label={t('View')} onClick={() => route.open(a.id)} />,
                ]}
              />
            ))}
          </Table>
        )}
        {assets.length > 0 && view === 'thumbnails' && (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3">
            {shown.map((a) => (
              <li key={a.id} className="overflow-hidden rounded-2xl border border-line bg-panel-2">
                <div className="relative aspect-square bg-panel">
                  <button type="button" aria-label={`${t('View')} ${a.originalFileName}`} onClick={() => route.open(a.id)} className="size-full">
                    <img src={thumbnailUrl(a.id)} alt="" loading="lazy" className="size-full object-cover" />
                  </button>
                  <div className="absolute left-2 top-2 rounded-md bg-bg/80 p-1">
                    <Checkbox label="" checked={chosen.includes(a.id)} onChange={() => flip(a.id)} />
                  </div>
                </div>
                <div className="px-3 py-2 text-xs">
                  <div className="truncate font-medium" title={a.originalFileName}>
                    {a.originalFileName}
                  </div>
                  <div className="text-muted">
                    {formatDate(a.fileCreatedAt)} · {formatBytes(a.exifInfo?.fileSizeInByte)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {assets.length > 0 && <Pagination page={Math.min(page, pages)} total={assets.length} size={pageSize} sizes={PAGE_SIZES} onPage={setPage} onSize={setPageSize} />}
      </PageBody>
      {route.assetId && (
        <Boundary>
          <AssetViewer assetId={route.assetId} assetIds={assets.map((a) => a.id)} onShow={route.show} onClose={route.close} actions={['download']} readOnly />
        </Boundary>
      )}
      {confirm && (
        <ConfirmDialog
          title={t('Delete {count} files?', { count: chosen.length })}
          message={t('They are moved to the trash.')}
          confirmText="Delete"
          danger
          onClose={() => setConfirm(false)}
          onConfirm={async () => {
            const r = await run(() => deleteAssets(chosen, false), { success: t('Moved to trash'), invalidate: [['documents'], ['timeline']] });
            if (r.ok) setChosen([]);
          }}
        />
      )}
    </div>
  );
}
