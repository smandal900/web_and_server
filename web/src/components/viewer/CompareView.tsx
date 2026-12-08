import { useState } from 'react';
import { mdiChevronLeft, mdiChevronRight, mdiClose, mdiFitToScreenOutline } from '@mdi/js';
import type { Asset } from '../../api/types';
import { useShortcut } from '../../hooks/useShortcuts';
import { FIT, type SharedZoom, type ZoomView } from '../../hooks/useZoomPan';
import { t } from '../../i18n';
import { advantages, stepPhoto } from '../../lib/compare';
import { cx } from '../../lib/cx';
import { formatBytes, formatDate } from '../../lib/format';
import { Button, IconButton } from '../ui/Button';
import { PhotoView } from './PhotoView';

export interface CompareViewProps {
  /** Every photo of the group; two of them are shown at a time. */
  assets: Asset[];
  leftId: string;
  rightId: string;
  onChange: (leftId: string, rightId: string) => void;
  /** The ids that stay; the others are moved to the trash. */
  keep: string[];
  onToggleKeep: (id: string) => void;
  onClose: () => void;
}

interface PaneProps {
  asset: Asset;
  other: Asset;
  /** Only set when the group has more than two photos: this side can then show another one. */
  position?: string;
  zoom: SharedZoom;
  kept: boolean;
  onStep: (direction: 1 | -1) => void;
  onToggleKeep: () => void;
}

function Pane({ asset, other, position, zoom, kept, onStep, onToggleKeep }: PaneProps) {
  const better = advantages(asset, other);
  const good = 'font-medium text-green-400';
  return (
    <section className="relative min-h-0 min-w-0 flex-1 bg-black" aria-label={asset.originalFileName}>
      {/* the picture fills the whole side and the text floats over it, so both sides always have exactly the same area to fit
          their picture in (a header that wraps to another line must not shift one picture against the other) */}
      <div className="absolute inset-0">
        <PhotoView key={asset.id} asset={asset} sharedZoom={zoom} />
      </div>
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center gap-1 bg-gradient-to-b from-black/70 to-transparent px-3 pt-2 pb-4">
        {position && <IconButton path={mdiChevronLeft} label={t('Previous photo')} size={20} onClick={() => onStep(-1)} className="pointer-events-auto" />}
        <div className="min-w-0 flex-1 text-sm">
          <p className="truncate font-medium">
            {asset.originalFileName}
            {position && <span className="ml-2 font-normal text-white/60">{position}</span>}
          </p>
          <p className="flex flex-wrap gap-x-3 text-xs text-white/70">
            <span className={cx(better.resolution && good)}>
              {asset.width} × {asset.height}
              {better.resolution && ` · ${t('Higher resolution')}`}
            </span>
            <span className={cx(better.size && good)}>
              {formatBytes(asset.exifInfo?.fileSizeInByte)}
              {better.size && ` · ${t('Larger file')}`}
            </span>
            <span>{formatDate(asset.fileCreatedAt)}</span>
          </p>
        </div>
        {position && <IconButton path={mdiChevronRight} label={t('Next photo')} size={20} onClick={() => onStep(1)} className="pointer-events-auto" />}
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center bg-gradient-to-t from-black/70 to-transparent p-3 pt-6">
        <Button
          className="pointer-events-auto"
          variant={kept ? 'primary' : 'outline'}
          size="sm"
          aria-pressed={kept}
          title={kept ? t('Click to move this photo to the trash instead') : t('Click to keep this photo instead')}
          onClick={onToggleKeep}
        >
          {kept ? t('Keep') : t('Move to trash')}
        </Button>
      </div>
    </section>
  );
}

/**
 * Two photos of a duplicate group next to each other (one above the other on a narrow screen). Zooming or moving one moves
 * the other the same way, so the same spot of both can be looked at up close. Each side has its Keep / Move to trash choice.
 */
export default function CompareView({ assets, leftId, rightId, onChange, keep, onToggleKeep, onClose }: CompareViewProps) {
  const zoom = useState<ZoomView>(FIT);
  useShortcut('Escape', onClose);

  const left = assets.find((a) => a.id === leftId);
  const right = assets.find((a) => a.id === rightId);
  if (!left || !right) return null;

  const ids = assets.map((a) => a.id);
  const many = assets.length > 2;
  const position = (a: Asset) => (many ? t('{n} of {total}', { n: ids.indexOf(a.id) + 1, total: ids.length }) : undefined);
  const step = (side: 'left' | 'right', direction: 1 | -1) =>
    side === 'left' ? onChange(stepPhoto(ids, leftId, rightId, direction), rightId) : onChange(leftId, stepPhoto(ids, rightId, leftId, direction));

  return (
    <div className="fixed inset-0 z-[7500] flex flex-col bg-black text-white" role="dialog" aria-label={t('Compare side by side')}>
      <div className="flex items-center gap-1 px-2 py-2">
        <IconButton path={mdiClose} label={t('Close')} onClick={onClose} />
        <span className="ml-2 font-medium">{t('Compare side by side')}</span>
        <span className="min-w-0 flex-1 truncate pl-3 text-sm text-white/60 max-md:hidden">{t('Scroll, pinch or double-click to zoom both photos together; drag to move them')}</span>
        <span className="flex-1 md:hidden" />
        {zoom[0].scale > 1 && <IconButton path={mdiFitToScreenOutline} label={t('Fit to screen')} onClick={() => zoom[1](FIT)} />}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-px bg-white/15 md:flex-row">
        <Pane asset={left} other={right} position={position(left)} zoom={zoom} kept={keep.includes(left.id)} onStep={(d) => step('left', d)} onToggleKeep={() => onToggleKeep(left.id)} />
        <Pane asset={right} other={left} position={position(right)} zoom={zoom} kept={keep.includes(right.id)} onStep={(d) => step('right', d)} onToggleKeep={() => onToggleKeep(right.id)} />
      </div>
    </div>
  );
}
