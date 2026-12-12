import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { mdiCheckCircle, mdiCircleOutline } from '@mdi/js';
import type { TimelineAsset, TimelineBucket, TimelineDay } from '../../api/types';
import { justifiedLayout, rowsHeight } from '../../lib/justifiedLayout';
import { formatDayHeading, formatMonth, groupByDay, monthId } from '../../lib/dates';
import { cx } from '../../lib/cx';
import { coverOf, groupSimilar } from '../../lib/similar';
import { Icon } from '../ui/Icon';
import { GAP, AssetGrid, rowHeightFor } from './AssetGrid';
import { fromTimeline } from './gridAsset';
import { useSelectionContext } from './selection';

const DAY_HEADER = 44;
/** A month counts as "near" within this distance of the screen. Smaller = less memory, larger = fewer blank flashes. */
const NEAR_MARGIN = '120% 0px 120% 0px';
/** Fast scrolling or dragging the scrubber passes many months; only ones that stay near this long are loaded. */
const SETTLE_MS = 150;

/**
 * Guess a month's pixel height before its pictures are loaded, so the scrollbar is right from the start. With the days the
 * server reported, every day is laid out like the real grid does it: one heading and rows of its tiles, all with the day's
 * average shape (on a real library this is within a few percent). Without the days (an older server) the heading count and
 * the shape are guessed.
 */
export function estimateMonthHeight(count: number, width: number, days?: TimelineDay[], similar = false) {
  const rowHeight = rowHeightFor(width);
  if (days && days.length > 0) {
    return days.reduce((sum, d) => {
      const tiles = similar && d.tiles !== undefined ? d.tiles : d.count;
      return sum + DAY_HEADER + rowsHeight(justifiedLayout(new Array(Math.max(0, tiles)).fill(d.ratio || 1), width, rowHeight, GAP), GAP);
    }, 0);
  }
  const perRow = Math.max(1, Math.floor(width / (rowHeight * 1.3)));
  return Math.ceil(count / perRow) * (rowHeight + GAP) + Math.min(count, 8) * DAY_HEADER;
}

/**
 * A month that is not loaded yet: every day with its heading and a grey block for each tile, laid out exactly like the real
 * grid (the same rows the height estimate counts), so nothing moves when the pictures arrive.
 */
function MonthSkeleton({ days, width, similar }: { days: TimelineDay[]; width: number; similar?: boolean }) {
  const rowHeight = rowHeightFor(width);
  const layouts = useMemo(
    () =>
      days.map((d) => {
        const tiles = similar && d.tiles !== undefined ? d.tiles : d.count;
        return justifiedLayout(new Array(Math.max(0, tiles)).fill(d.ratio || 1), width, rowHeight, GAP);
      }),
    [days, width, rowHeight, similar],
  );
  return (
    <>
      {days.map((d, i) => (
        <div key={d.day}>
          <div className="flex h-11 items-center text-sm font-medium">{formatDayHeading(d.day)}</div>
          <div className="w-full" style={{ display: 'flex', flexDirection: 'column', gap: GAP }}>
            {layouts[i].map((row) => (
              <div key={row.items[0].index} className="flex" style={{ gap: GAP, height: row.height }}>
                {row.items.map((item) => (
                  <div key={item.index} className="shrink-0 bg-panel" style={{ width: item.width, height: item.height }} />
                ))}
              </div>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

function DaySection({ day, assets, width, shareKey, onOpen, selectable, similar }: { day: string; assets: TimelineAsset[]; width: number; shareKey?: string; onOpen: (id: string) => void; selectable: boolean; similar?: boolean }) {
  const selection = useSelectionContext();
  const grid = useMemo(() => {
    if (!similar) return assets.map(fromTimeline);
    // similar photos share one tile, with their number where a stack shows its count
    return groupSimilar(assets).map((group) =>
      group.length > 1 ? { ...fromTimeline(coverOf(group)), stackCount: group.length, similarIds: group.map((a) => a.id) } : fromTimeline(group[0]),
    );
  }, [assets, similar]);
  const ids = useMemo(() => assets.map((a) => a.id), [assets]);
  const allSelected = !!selection && ids.every((id) => selection.has(id));

  return (
    <section>
      <h3 className="group sticky top-0 z-10 flex h-11 items-center gap-2 bg-bg/95 pr-2 text-sm font-medium backdrop-blur-sm">
        {selectable && selection && (
          <button
            aria-label={allSelected ? 'Unselect day' : 'Select day'}
            onClick={() => selection.setMany(ids, !allSelected)}
            className={cx('text-muted transition hover:text-primary', allSelected ? 'text-primary opacity-100' : 'opacity-0 group-hover:opacity-100', selection.active && 'opacity-100')}
          >
            <Icon path={allSelected ? mdiCheckCircle : mdiCircleOutline} size={20} />
          </button>
        )}
        {formatDayHeading(day)}
      </h3>
      <AssetGrid assets={grid} width={width} shareKey={shareKey} onOpen={onOpen} selectable={selectable} />
    </section>
  );
}

interface MonthSectionProps {
  bucket: TimelineBucket;
  width: number;
  assets?: TimelineAsset[];
  failed?: boolean;
  scrollRoot: HTMLElement | null;
  /** The month has been near the screen for a moment: the parent loads it. */
  onNear: (timeBucket: string) => void;
  /** The month left the neighbourhood of the screen: the parent may drop its data to save memory. */
  onFar: (timeBucket: string) => void;
  onOpen: (id: string) => void;
  shareKey?: string;
  selectable?: boolean;
  /** Show similar photos as one tile. */
  similar?: boolean;
}

/**
 * One month. Only months near the screen hold pictures (data, DOM and <img> elements); every other month is an
 * empty box of the right height. Scrolling away from a month frees it; scrolling back reloads it.
 */
export const MonthSection = memo(function MonthSection({ bucket, width, assets, failed, scrollRoot, onNear, onFar, onOpen, shareKey, selectable = true, similar }: MonthSectionProps) {
  const box = useRef<HTMLElement>(null);
  const loaded = !!assets;
  // only months near the screen draw their skeleton: the rest stay empty boxes, so a big library does not hold thousands of blocks
  const [near, setNear] = useState(false);
  const measured = useRef<number | undefined>(undefined); // real height while loaded, reused as the placeholder height after unloading

  useEffect(() => {
    if (!scrollRoot || !box.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const isNear = entries[entries.length - 1].isIntersecting;
        setNear(isNear);
        clearTimeout(timer);
        if (isNear) timer = setTimeout(() => onNear(bucket.timeBucket), SETTLE_MS);
        else {
          if (box.current && box.current.dataset.loaded === 'true') measured.current = box.current.offsetHeight;
          onFar(bucket.timeBucket);
        }
      },
      { root: scrollRoot, rootMargin: NEAR_MARGIN },
    );
    observer.observe(box.current);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [scrollRoot, bucket.timeBucket, onNear, onFar]);

  const groups = useMemo(() => (assets ? groupByDay(assets) : []), [assets]);

  return (
    <section
      ref={box}
      id={monthId(bucket.timeBucket)}
      data-month={bucket.timeBucket}
      data-loaded={loaded}
      style={loaded ? undefined : { height: measured.current ?? estimateMonthHeight(bucket.count, width, bucket.days, similar), overflow: 'hidden' }}
    >
      {loaded ? (
        groups.map((g) => <DaySection key={g.day} day={g.day} assets={g.assets} width={width} shareKey={shareKey} onOpen={onOpen} selectable={selectable} similar={similar} />)
      ) : !failed && near && bucket.days && bucket.days.length > 0 ? (
        <MonthSkeleton days={bucket.days} width={width} similar={similar} />
      ) : (
        <div className="pt-3">
          <p className="text-sm font-medium text-muted">{failed ? 'Could not load this month' : formatMonth(bucket.timeBucket)}</p>
        </div>
      )}
    </section>
  );
});
