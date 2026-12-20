import { cx } from '../../lib/cx';
import { t } from '../../i18n';

/** Which kind of picture the Photos page shows. */
export type MediaFilter = 'all' | 'photos' | 'videos' | 'documents';

/** What each choice asks the server for ("type" of the timeline query); everything has no filter. */
export const MEDIA_TYPE = { all: undefined, photos: 'IMAGE', videos: 'VIDEO', documents: 'DOCUMENT' } as const;

const CHOICES: Array<{ id: MediaFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'photos', label: 'Photos' },
  { id: 'videos', label: 'Videos' },
  { id: 'documents', label: 'Documents' },
];

/** The chips under the page title: show everything, only photos, only videos or only the pictures that look like documents. */
export function MediaFilterChips({ value, onChange }: { value: MediaFilter; onChange: (filter: MediaFilter) => void }) {
  return (
    <div role="group" aria-label={t('Show')} className="flex shrink-0 gap-2 px-4 py-2">
      {CHOICES.map((choice) => (
        <button
          key={choice.id}
          type="button"
          aria-pressed={choice.id === value}
          onClick={() => onChange(choice.id)}
          className={cx(
            'rounded-full border px-3.5 py-1 text-sm font-medium transition-colors',
            choice.id === value ? 'border-primary/40 bg-primary/15 text-primary' : 'border-line text-muted hover:bg-panel hover:text-fg',
          )}
        >
          {t(choice.label)}
        </button>
      ))}
    </div>
  );
}
