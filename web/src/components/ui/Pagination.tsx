import { mdiPageFirst, mdiPageLast } from '@mdi/js';
import { t } from '../../i18n';
import { Button } from './Button';

/** How many pages `total` entries make at `size` per page. Always at least 1, so an empty list is still "page 1 of 1". */
export const pageCount = (total: number, size: number) => Math.max(1, Math.ceil(total / size));

interface PaginationProps {
  /** The page shown, from 1. */
  page: number;
  /** Entries in all pages together. */
  total: number;
  /** Entries per page. */
  size: number;
  /** The choices offered for "Entries per page". Leave out (with `onSize`) for buttons only. */
  sizes?: number[];
  onPage: (page: number) => void;
  onSize?: (size: number) => void;
  /** Spacing around the bar; the default is a margin above it. */
  className?: string;
}

/** First / previous / next / last buttons, "Page X of Y" and, when `sizes` is given, an "Entries per page" choice. */
export function Pagination({ page, total, size, sizes, onPage, onSize, className = 'mt-4' }: PaginationProps) {
  const pages = pageCount(total, size);
  return (
    <nav aria-label={t('Pages')} className={`flex flex-wrap items-center gap-3 ${sizes && onSize ? 'justify-between' : 'justify-end'} ${className}`}>
      {sizes && onSize && (
        <label className="flex items-center gap-2 text-sm text-muted">
          {t('Entries per page')}
          <select
            value={size}
            onChange={(e) => onSize(Number(e.target.value))}
            className="rounded-xl border border-transparent bg-panel px-3 py-1.5 text-sm text-fg outline-none ring-1 ring-line focus:ring-2 focus:ring-primary"
          >
            {sizes.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" icon={mdiPageFirst} aria-label={t('First page')} disabled={page <= 1} onClick={() => onPage(1)} />
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          {t('Previous')}
        </Button>
        <span className="text-sm text-muted">{t('Page {page} of {pages}', { page, pages })}</span>
        <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          {t('Next')}
        </Button>
        <Button variant="outline" size="sm" icon={mdiPageLast} aria-label={t('Last page')} disabled={page >= pages} onClick={() => onPage(pages)} />
      </div>
    </nav>
  );
}
