import { lazy, useState } from 'react';
import { mdiCompare, mdiContentDuplicate, mdiMagnifyPlusOutline } from '@mdi/js';
import { useQuery } from '@tanstack/react-query';
import { thumbnailUrl } from '../../api/assets';
import { dismissDuplicate, getDuplicates, resolveDuplicates, type DuplicateGroup } from '../../api/library';
import { Boundary } from '../../components/ui/Boundary';
import { Button } from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { EmptyState } from '../../components/ui/Misc';
import { PageBody, PageHeader } from '../../components/ui/PageHeader';
import { PageSpinner } from '../../components/ui/Spinner';
import { useAssetRoute } from '../../hooks/useAssetRoute';
import { useRun } from '../../hooks/useRun';
import { t } from '../../i18n';
import { cx } from '../../lib/cx';
import { formatBytes, formatDate } from '../../lib/format';

const AssetViewer = lazy(() => import('../../components/viewer/AssetViewer'));
const CompareView = lazy(() => import('../../components/viewer/CompareView'));

/** The asset to keep by default: the biggest file, i.e. the best quality. */
const best = (g: DuplicateGroup) => [...g.assets].sort((a, b) => (b.exifInfo?.fileSizeInByte ?? 0) - (a.exifInfo?.fileSizeInByte ?? 0))[0].id;

interface GroupProps {
  group: DuplicateGroup;
  /** The ids that stay; the page keeps this so the side-by-side compare can change it too. */
  keep: string[];
  onFlip: (id: string) => void;
  onDone: () => void;
  onView: (id: string) => void;
  onCompare: () => void;
}

function Group({ group, keep, onFlip, onDone, onView, onCompare }: GroupProps) {
  const run = useRun();

  const resolve = async () => {
    const trashAssetIds = group.assets.map((a) => a.id).filter((id) => !keep.includes(id));
    const r = await run(() => resolveDuplicates([{ duplicateId: group.duplicateId, keepAssetIds: keep, trashAssetIds }]), { success: t('Duplicates resolved'), invalidate: [['timeline']] });
    if (r.ok) onDone();
  };
  const dismiss = async () => {
    const r = await run(() => dismissDuplicate(group.duplicateId), { success: t('Marked as not duplicates') });
    if (r.ok) onDone();
  };

  return (
    <section className="rounded-2xl border border-line bg-panel-2 p-4">
      <div className="flex gap-3 overflow-x-auto pb-3">
        {group.assets.map((a) => {
          const on = keep.includes(a.id);
          return (
            <div key={a.id} className="relative w-48 shrink-0">
              <button onClick={() => onFlip(a.id)} className={cx('w-full overflow-hidden rounded-xl border-2 text-left', on ? 'border-primary' : 'border-transparent opacity-60')} aria-pressed={on}>
                <img src={thumbnailUrl(a.id, 'preview')} alt="" className="aspect-square w-full object-cover" />
                <div className="p-2 text-xs">
                  <p className="truncate font-medium">{a.originalFileName}</p>
                  <p className="text-muted">
                    {a.width} × {a.height} · {formatBytes(a.exifInfo?.fileSizeInByte)}
                  </p>
                  <p className="text-muted">{formatDate(a.fileCreatedAt)}</p>
                  <p className={on ? 'font-medium text-primary' : 'text-danger'}>{on ? t('Keep') : t('Move to trash')}</p>
                </div>
              </button>
              {/* a sibling of the card, not inside it: a button cannot hold a button, and "view" must not change what is kept */}
              <button type="button" title={t('View')} aria-label={t('View')} onClick={() => onView(a.id)} className="absolute top-2 right-2 inline-flex rounded-full bg-black/55 p-1.5 text-white transition hover:bg-black/75">
                <Icon path={mdiMagnifyPlusOutline} size={20} />
              </button>
            </div>
          );
        })}
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" icon={mdiCompare} onClick={onCompare}>
          {t('Compare side by side')}
        </Button>
        <Button variant="outline" size="sm" onClick={dismiss}>
          {t('Not duplicates')}
        </Button>
        <Button size="sm" disabled={keep.length === 0} onClick={resolve}>
          {t('Keep selected, trash the rest')}
        </Button>
      </div>
    </section>
  );
}

export default function Duplicates() {
  const run = useRun();
  const route = useAssetRoute('/utilities/duplicates');
  const list = useQuery({ queryKey: ['duplicates'], queryFn: getDuplicates, retry: false });
  const groups = list.data ?? [];
  // the viewer steps through the copies of the group that was opened, so they can be compared one after another
  const viewing = route.assetId ? groups.find((g) => g.assets.some((a) => a.id === route.assetId)) : undefined;

  // what stays in each group (by default the biggest file); changed on the cards and in the side-by-side compare
  const [kept, setKept] = useState<Record<string, string[]>>({});
  const keepOf = (g: DuplicateGroup) => kept[g.duplicateId] ?? [best(g)];
  const flip = (g: DuplicateGroup, id: string) => {
    const now = keepOf(g);
    setKept({ ...kept, [g.duplicateId]: now.includes(id) ? now.filter((x) => x !== id) : [...now, id] });
  };

  // two photos of one group shown next to each other; it covers the viewer, which comes back when it is closed
  const [compare, setCompare] = useState<{ duplicateId: string; leftId: string; rightId: string } | null>(null);
  const openCompare = (g: DuplicateGroup, leftId = best(g)) => {
    const at = g.assets.findIndex((a) => a.id === leftId);
    setCompare({ duplicateId: g.duplicateId, leftId, rightId: g.assets[(at + 1) % g.assets.length].id });
  };
  const comparing = compare ? groups.find((g) => g.duplicateId === compare.duplicateId) : undefined;

  const resolveAll = () =>
    run(() => resolveDuplicates(groups.map((g) => ({ duplicateId: g.duplicateId, keepAssetIds: [best(g)], trashAssetIds: g.assets.map((a) => a.id).filter((id) => id !== best(g)) }))), {
      success: t('All duplicates resolved'),
      invalidate: [['duplicates'], ['timeline']],
    });

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={t('Review duplicates')}>
        {groups.length > 0 && (
          <Button variant="outline" onClick={resolveAll}>
            {t('Keep the largest of each')}
          </Button>
        )}
      </PageHeader>
      <PageBody>
        {list.isLoading && <PageSpinner />}
        {list.isError && <EmptyState icon={mdiContentDuplicate} title={t('Duplicates are not available')} text={(list.error as Error).message} />}
        {!list.isLoading && !list.isError && groups.length === 0 && <EmptyState icon={mdiContentDuplicate} title={t('No duplicates found')} />}
        <div className="grid gap-4">
          {groups.map((g) => (
            <Group key={g.duplicateId} group={g} keep={keepOf(g)} onFlip={(id) => flip(g, id)} onDone={() => list.refetch()} onView={route.open} onCompare={() => openCompare(g)} />
          ))}
        </div>
      </PageBody>
      {route.assetId && !comparing && (
        <Boundary>
          <AssetViewer
            assetId={route.assetId}
            assetIds={viewing ? viewing.assets.map((a) => a.id) : [route.assetId]}
            onShow={route.show}
            onClose={route.close}
            onCompare={viewing && viewing.assets.length > 1 ? () => openCompare(viewing, route.assetId) : undefined}
            actions={['download']}
            readOnly
          />
        </Boundary>
      )}
      {compare && comparing && (
        <Boundary>
          <CompareView
            assets={comparing.assets}
            leftId={compare.leftId}
            rightId={compare.rightId}
            onChange={(leftId, rightId) => setCompare({ ...compare, leftId, rightId })}
            keep={keepOf(comparing)}
            onToggleKeep={(id) => flip(comparing, id)}
            onClose={() => setCompare(null)}
          />
        </Boundary>
      )}
    </div>
  );
}
