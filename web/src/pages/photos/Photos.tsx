import { lazy, useMemo, useState } from 'react';
import { mdiImageMultipleOutline, mdiVideoOutline } from '@mdi/js';
import { TimelinePage } from '../../components/timeline/TimelinePage';
import { Boundary } from '../../components/ui/Boundary';
import { IconButton } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/Misc';
import { UploadButton } from '../../components/upload/UploadButton';
import type { ActionContext } from '../../hooks/useAssetActions';
import { usePreferences } from '../../hooks/usePreferences';
import { useTimelineBuckets } from '../../hooks/useTimeline';
import { t } from '../../i18n';
import { formatNumber } from '../../lib/format';
import { MEDIA_TYPE, MediaFilterChips, type MediaFilter } from './MediaFilterChips';

const MemoryLane = lazy(() => import('./MemoryLane'));

const ALL_IMAGES_CONTEXT: ActionContext = { allImages: true };
const SIMILAR_KEY = 'photos-group-similar';
/** On unless the viewer switched it off on this device. */
const similarPref = () => {
  try {
    return localStorage.getItem(SIMILAR_KEY) !== '0';
  } catch {
    return true;
  }
};

/** The main page: every picture, newest first, with the memory lane on top (under "All"; the chips narrow it to photos or videos). */
export default function Photos() {
  const { preferences } = usePreferences();
  const [similar, setSimilar] = useState(similarPref);
  const [filter, setFilter] = useState<MediaFilter>('all');
  const query = useMemo(() => ({ order: 'desc' as const, visibility: 'timeline' as const, withStacked: true, withPartners: true, type: MEDIA_TYPE[filter] }), [filter]);
  // The same query the Timeline below makes, so react-query shares the one request. The total is the sum of the months.
  const buckets = useTimelineBuckets(query);
  const total = useMemo(() => buckets.data?.reduce((sum, b) => sum + b.count, 0), [buckets.data]);
  const toggleSimilar = () => {
    setSimilar(!similar);
    try {
      localStorage.setItem(SIMILAR_KEY, similar ? '0' : '1');
    } catch {
      /* the choice then lasts until the page is left */
    }
  };
  return (
    <TimelinePage
      title={
        <>
          {t('Photos')}
          {total !== undefined && <span className="ml-2 text-sm font-normal text-muted">{formatNumber(total)}</span>}
        </>
      }
      headerActions={<IconButton path={mdiImageMultipleOutline} label={t('Group similar photos')} active={similar} aria-pressed={similar} onClick={toggleSimilar} />}
      similar={similar}
      base="/photos"
      actionContext={filter === 'videos' ? undefined : ALL_IMAGES_CONTEXT} // "select all" of All / Photos downloads all-images.zip
      toolbar={<MediaFilterChips value={filter} onChange={setFilter} />}
      query={query}
      banner={
        filter === 'all' && preferences.memories.enabled ? (
          <Boundary compact fallback={null}>
            <MemoryLane />
          </Boundary>
        ) : undefined
      }
      empty={
        filter === 'all' ? (
          <EmptyState icon={mdiImageMultipleOutline} title={t('Add your first photos')} text={t('Upload photos and videos, or drop them anywhere on this page.')}>
            <UploadButton />
          </EmptyState>
        ) : (
          <EmptyState icon={filter === 'videos' ? mdiVideoOutline : mdiImageMultipleOutline} title={filter === 'videos' ? t('No videos') : t('No photos')} />
        )
      }
    />
  );
}
