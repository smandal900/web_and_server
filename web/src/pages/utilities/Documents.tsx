import { lazy, useState } from 'react';
import { mdiFileDocumentOutline, mdiMagnifyPlusOutline } from '@mdi/js';
import { useQuery } from '@tanstack/react-query';
import { deleteAssets, thumbnailUrl } from '../../api/assets';
import { getDocuments } from '../../api/library';
import { Boundary } from '../../components/ui/Boundary';
import { Button, IconButton } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Checkbox, Select } from '../../components/ui/Fields';
import { EmptyState } from '../../components/ui/Misc';
import { PageBody, PageHeader } from '../../components/ui/PageHeader';
import { PageSpinner } from '../../components/ui/Spinner';
import { Row, Table } from '../../components/ui/Table';
import { useAssetRoute } from '../../hooks/useAssetRoute';
import { useRun } from '../../hooks/useRun';
import { t } from '../../i18n';
import { formatBytes, formatDate } from '../../lib/format';

const AssetViewer = lazy(() => import('../../components/viewer/AssetViewer'));

const LEVELS = [50, 70, 85, 95];

/** Pictures that look like a document (scan, receipt, ID card...). Pick some and move them to the trash, or open them to check. */
export default function Documents() {
  const run = useRun();
  const route = useAssetRoute('/utilities/documents');
  const [minScore, setMinScore] = useState(70);
  const [chosen, setChosen] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const list = useQuery({ queryKey: ['documents', minScore], queryFn: () => getDocuments(minScore), retry: false });
  const assets = list.data?.assets ?? [];
  const waiting = list.data?.waiting ?? 0;
  const flip = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={t('Documents')}>
        <Button variant="danger-outline" disabled={chosen.length === 0} onClick={() => setConfirm(true)}>
          {t('Delete {count}', { count: chosen.length })}
        </Button>
      </PageHeader>
      <PageBody>
        <div className="mb-4 max-w-xs">
          <Select label={t('Looks like a document at least')} value={minScore} onChange={(v) => setMinScore(Number(v))} options={LEVELS.map((s) => ({ value: s, label: `${s} %` }))} />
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
          <Table head={['', '', t('Name'), t('Size'), t('Date'), '']}>
            {assets.map((a) => (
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
