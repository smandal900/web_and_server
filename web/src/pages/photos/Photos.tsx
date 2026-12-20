import { lazy, useMemo, useState } from 'react';
import { mdiFileDocumentOutline, mdiImageMultipleOutline, mdiVideoOutline } from '@mdi/js';
import { TimelinePage } from '../../components/timeline/TimelinePage';
import { Boundary } from '../../components/ui/Boundary';
import { IconButton } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/Misc';
import { UploadButton } from '../../components/upload/UploadButton';
import { usePreferences } from '../../hooks/usePreferences';
import { t } from '../../i18n';
import { MEDIA_TYPE, MediaFilterChips, type MediaFilter } from './MediaFilterChips';

const MemoryLane = lazy(() => import('./MemoryLane'));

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
      title={t('Photos')}
      headerActions={<IconButton path={mdiImageMultipleOutline} label={t('Group similar photos')} active={similar} aria-pressed={similar} onClick={toggleSimilar} />}
      similar={similar}
      base="/photos"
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
        ) : filter === 'documents' ? (
          <EmptyState icon={mdiFileDocumentOutline} title={t('No documents')} text={t('Pictures that look like a document appear here once the "Find documents" job has looked at them.')} />
        ) : (
          <EmptyState icon={filter === 'videos' ? mdiVideoOutline : mdiImageMultipleOutline} title={filter === 'videos' ? t('No videos') : t('No photos')} />
        )
      }
    />
  );
}
