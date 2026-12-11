// Crop, rotate and mirror a picture, and have the server correct its exposure, contrast and colour (auto enhance). The result is
// saved as a list of edits on the server, which keeps the original file untouched. The picture shown is rendered by the server
// from the original, so the crop box always means the same pixels, and it can be compared with the original while enhanced.
import { useEffect, useRef, useState } from 'react';
import { mdiAutoFix, mdiClose, mdiCropFree, mdiFlipHorizontal, mdiFlipVertical, mdiRotateLeft, mdiRotateRight } from '@mdi/js';
import { editPreviewUrl, getEdits, removeEdits, saveEdits, thumbnailUrl, type EditAction } from '../../api/assets';
import type { Asset } from '../../api/types';
import { useElementSize } from '../../hooks/useElementWidth';
import { useRun } from '../../hooks/useRun';
import { t } from '../../i18n';
import { cx } from '../../lib/cx';
import { clamp } from '../../lib/format';
import { Button, IconButton } from '../ui/Button';
import { Spinner } from '../ui/Spinner';

interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
} // fractions of the original picture
const FULL: Crop = { x: 0, y: 0, w: 1, h: 1 };
const ASPECTS: Array<{ label: string; value: number | null | 'original' }> = [
  { label: 'Free', value: null },
  { label: 'Original', value: 'original' },
  { label: '1:1', value: 1 },
  { label: '4:3', value: 4 / 3 },
  { label: '3:2', value: 3 / 2 },
  { label: '16:9', value: 16 / 9 },
];

type Drag = { mode: 'move' | 'nw' | 'ne' | 'sw' | 'se'; startX: number; startY: number; crop: Crop } | null;

interface Choice {
  crop: Crop;
  rotation: number;
  mirrorH: boolean;
  mirrorV: boolean;
  enhance: boolean;
  strength: number; // 0 to 1
}

/** The choices as the list of edits the server keeps. `iw` x `ih` is the size of the original picture. */
function buildEdits(c: Choice, iw: number, ih: number): EditAction[] {
  const edits: EditAction[] = [];
  if (c.crop !== FULL) edits.push({ action: 'crop', parameters: { x: Math.round(c.crop.x * iw), y: Math.round(c.crop.y * ih), width: Math.round(c.crop.w * iw), height: Math.round(c.crop.h * ih) } });
  if (c.rotation) edits.push({ action: 'rotate', parameters: { angle: c.rotation as 90 | 180 | 270 } });
  if (c.mirrorH) edits.push({ action: 'mirror', parameters: { axis: 'horizontal' } });
  if (c.mirrorV) edits.push({ action: 'mirror', parameters: { axis: 'vertical' } });
  if (c.enhance) edits.push({ action: 'enhance', parameters: { strength: Math.round(c.strength * 100) / 100 } });
  return edits;
}

export default function PhotoEditor({ asset, onClose, onSaved }: { asset: Asset; onClose: () => void; onSaved: () => void }) {
  const run = useRun();
  const area = useRef<HTMLDivElement>(null);
  const { width: aw, height: ah } = useElementSize(area);
  const [crop, setCrop] = useState<Crop>(FULL);
  const [cropping, setCropping] = useState(false);
  const [rotation, setRotation] = useState(0); // 0, 90, 180, 270
  const [mirrorH, setMirrorH] = useState(false);
  const [mirrorV, setMirrorV] = useState(false);
  const [aspect, setAspect] = useState<number | null | 'original'>(null);
  const [enhance, setEnhance] = useState(false);
  const [strength, setStrength] = useState(1); // what the slider shows
  const [shownStrength, setShownStrength] = useState(1); // what the picture is rendered with: the slider's value after a pause
  const [comparing, setComparing] = useState(false); // the original is shown while the button is held
  const [loading, setLoading] = useState(false); // the server is rendering a new picture
  const [saving, setSaving] = useState(false);
  const [savedEdits, setSavedEdits] = useState<string | null>(null); // the edits when the editor opened, as JSON; null while they are being fetched
  const drag = useRef<Drag>(null);
  const frame = useRef<HTMLDivElement>(null);

  const iw = asset.width ?? 1;
  const ih = asset.height ?? 1;
  const edits = buildEdits({ crop, rotation, mirrorH, mirrorV, enhance, strength }, iw, ih);
  const dirty = JSON.stringify(edits) !== savedEdits;

  // the edits the picture has already (made here or in the phone app) are the starting point, so saving never drops them
  useEffect(() => {
    let alive = true;
    getEdits(asset.id)
      .then(({ edits: existing }) => {
        if (!alive) return;
        const c: Choice = { crop: FULL, rotation: 0, mirrorH: false, mirrorV: false, enhance: false, strength: 1 };
        for (const e of existing) {
          if (e.action === 'crop') c.crop = { x: e.parameters.x / iw, y: e.parameters.y / ih, w: e.parameters.width / iw, h: e.parameters.height / ih };
          else if (e.action === 'rotate') c.rotation = e.parameters.angle;
          else if (e.action === 'mirror') c[e.parameters.axis === 'horizontal' ? 'mirrorH' : 'mirrorV'] = true;
          else if (e.action === 'enhance') Object.assign(c, { enhance: true, strength: e.parameters.strength });
        }
        setCrop(c.crop);
        setRotation(c.rotation);
        setMirrorH(c.mirrorH);
        setMirrorV(c.mirrorV);
        setEnhance(c.enhance);
        setStrength(c.strength);
        setShownStrength(c.strength);
        setSavedEdits(JSON.stringify(buildEdits(c, iw, ih)));
      })
      .catch(() => alive && setSavedEdits('[]'));
    return () => {
      alive = false;
    };
  }, [asset.id, iw, ih]);

  // dragging the slider does not ask the server for every step: the picture follows after a short pause
  useEffect(() => {
    const timer = setTimeout(() => setShownStrength(strength), 300);
    return () => clearTimeout(timer);
  }, [strength]);

  // The picture comes from the original (an edited photo's stored preview is already cropped): rendered by the server, or the
  // stored preview when the photo has no edits at all.
  const enhanced = enhance && !comparing;
  const picture = enhanced
    ? editPreviewUrl(asset.id, [{ action: 'enhance', parameters: { strength: Math.round(shownStrength * 100) / 100 } }])
    : asset.isEdited
      ? editPreviewUrl(asset.id, [])
      : thumbnailUrl(asset.id, 'preview', undefined, asset.updatedAt ?? asset.thumbhash);
  useEffect(() => setLoading(true), [picture]);

  // --- layout: the area shows either the whole picture (while cropping) or the cropped result ---
  const cw = cropping ? iw : crop.w * iw;
  const ch = cropping ? ih : crop.h * ih;
  const swapped = !cropping && rotation % 180 !== 0;
  const shownW = swapped ? ch : cw;
  const shownH = swapped ? cw : ch;
  const fit = Math.min(aw / shownW, ah / shownH, 1e9) * 0.92 || 0;
  const outerW = shownW * fit;
  const outerH = shownH * fit;

  // --- crop box dragging (only while cropping) ---
  const setAspectTo = (value: number | null | 'original') => {
    setAspect(value);
    const target = value === 'original' ? iw / ih : value;
    if (!target) return;
    // Largest centred box of that aspect inside the current box.
    const boxW = crop.w * iw;
    const boxH = crop.h * ih;
    let w = boxW;
    let h = w / target;
    if (h > boxH) {
      h = boxH;
      w = h * target;
    }
    setCrop({ x: crop.x + (crop.w - w / iw) / 2, y: crop.y + (crop.h - h / ih) / 2, w: w / iw, h: h / ih });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !frame.current) return;
    const rect = frame.current.getBoundingClientRect();
    const dx = (e.clientX - d.startX) / rect.width;
    const dy = (e.clientY - d.startY) / rect.height;
    let { x, y, w, h } = d.crop;
    if (d.mode === 'move') {
      x = clamp(x + dx, 0, 1 - w);
      y = clamp(y + dy, 0, 1 - h);
    } else {
      const left = d.mode.includes('w');
      const top = d.mode.includes('n');
      const nx = left ? clamp(x + dx, 0, x + w - 0.05) : x;
      const ny = top ? clamp(y + dy, 0, y + h - 0.05) : y;
      const nr = left ? x + w : clamp(x + w + dx, x + 0.05, 1);
      const nb = top ? y + h : clamp(y + h + dy, y + 0.05, 1);
      w = nr - nx;
      h = nb - ny;
      const target = aspect === 'original' ? iw / ih : aspect;
      if (target) h = (w * iw) / target / ih; // keep the chosen proportions
      x = nx;
      y = top ? nb - h : ny;
      if (y < 0 || y + h > 1) return;
    }
    setCrop({ x, y, w, h });
  };

  const save = async () => {
    setSaving(true); // the server makes the new thumbnails before it answers: a few seconds on a small computer
    // no edit left means the original again
    const result = await run(() => (edits.length ? saveEdits(asset.id, edits) : removeEdits(asset.id)), { success: t('Edits saved'), invalidate: [['asset'], ['timeline']] });
    setSaving(false);
    if (result.ok) onSaved();
  };

  const handle = (mode: 'nw' | 'ne' | 'sw' | 'se', pos: string) => (
    <span
      key={mode}
      className={cx('absolute size-4 rounded-full border-2 border-white bg-primary', pos)}
      onPointerDown={(e) => {
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { mode, startX: e.clientX, startY: e.clientY, crop };
      }}
    />
  );

  // Nothing to choose from until the edits the photo has are known: they would overwrite a choice made in the meantime.
  if (savedEdits === null) {
    return (
      <div className="absolute inset-0 z-20 flex items-center justify-center bg-black" role="status" aria-label={t('Loading')}>
        <Spinner size={32} className="text-white" />
      </div>
    );
  }

  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-black text-white md:flex-row">
      <div ref={area} className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        {cropping ? (
          <div ref={frame} className="relative touch-none" style={{ width: outerW, height: outerH }} onPointerMove={onPointerMove} onPointerUp={() => (drag.current = null)}>
            <img src={picture} alt="" draggable={false} className="size-full object-fill" onLoad={() => setLoading(false)} onError={() => setLoading(false)} />
            <div className="absolute inset-0 bg-black/50" style={{ clipPath: `polygon(0 0,100% 0,100% 100%,0 100%,0 0,${crop.x * 100}% ${crop.y * 100}%,${crop.x * 100}% ${(crop.y + crop.h) * 100}%,${(crop.x + crop.w) * 100}% ${(crop.y + crop.h) * 100}%,${(crop.x + crop.w) * 100}% ${crop.y * 100}%,${crop.x * 100}% ${crop.y * 100}%)` }} />
            <div
              className="absolute cursor-move border-2 border-white"
              style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = { mode: 'move', startX: e.clientX, startY: e.clientY, crop };
              }}
            >
              {handle('nw', '-top-2 -left-2 cursor-nwse-resize')}
              {handle('ne', '-top-2 -right-2 cursor-nesw-resize')}
              {handle('sw', '-bottom-2 -left-2 cursor-nesw-resize')}
              {handle('se', '-right-2 -bottom-2 cursor-nwse-resize')}
            </div>
          </div>
        ) : (
          // Result preview: an inner box (unrotated shape) is rotated/mirrored inside the outer box (result shape).
          <div style={{ width: outerW, height: outerH }} className="relative flex items-center justify-center">
            <div
              className="relative shrink-0 overflow-hidden"
              style={{
                width: swapped ? outerH : outerW,
                height: swapped ? outerW : outerH,
                transform: `rotate(${rotation}deg) scale(${mirrorH ? -1 : 1}, ${mirrorV ? -1 : 1})`,
              }}
            >
              <img
                src={picture}
                alt=""
                draggable={false}
                onLoad={() => setLoading(false)}
                onError={() => setLoading(false)}
                className="absolute max-w-none"
                style={{ width: `${100 / crop.w}%`, height: `${100 / crop.h}%`, left: `${(-crop.x / crop.w) * 100}%`, top: `${(-crop.y / crop.h) * 100}%` }}
              />
            </div>
          </div>
        )}
        {loading && enhance && (
          <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-2 rounded-full bg-black/60 px-3 py-1 text-xs" role="status">
            <Spinner size={14} className="text-white" />
            {t('Enhancing…')}
          </div>
        )}
      </div>

      <aside className="flex w-full shrink-0 flex-col gap-4 bg-bg p-4 text-fg md:w-72">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">{t('Edit')}</h2>
          <IconButton path={mdiClose} label={t('Close')} onClick={onClose} />
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button size="sm" variant={enhance ? 'primary' : 'outline'} icon={mdiAutoFix} aria-pressed={enhance} className="whitespace-nowrap" onClick={() => setEnhance(!enhance)}>
              {t('Auto enhance')}
            </Button>
            {enhance && (
              <Button
                size="sm"
                variant="ghost"
                className="touch-none whitespace-nowrap select-none"
                onPointerDown={() => setComparing(true)}
                onPointerUp={() => setComparing(false)}
                onPointerLeave={() => setComparing(false)}
                onPointerCancel={() => setComparing(false)}
                onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && setComparing(true)}
                onKeyUp={() => setComparing(false)}
                onBlur={() => setComparing(false)}
              >
                {t('Hold to compare')}
              </Button>
            )}
          </div>
          {enhance && (
            <label className="flex items-center gap-3 text-sm">
              <span className="shrink-0">{t('Intensity')}</span>
              <input type="range" min={0} max={100} step={1} value={Math.round(strength * 100)} onChange={(e) => setStrength(Number(e.target.value) / 100)} className="min-w-0 flex-1" />
              <span className="w-10 shrink-0 text-right tabular-nums">{Math.round(strength * 100)}%</span>
            </label>
          )}
        </div>
        <div className="flex gap-1">
          <IconButton path={mdiRotateLeft} label={t('Rotate left')} onClick={() => setRotation((r) => (r + 270) % 360)} />
          <IconButton path={mdiRotateRight} label={t('Rotate right')} onClick={() => setRotation((r) => (r + 90) % 360)} />
          <IconButton path={mdiFlipHorizontal} label={t('Mirror horizontally')} active={mirrorH} onClick={() => setMirrorH(!mirrorH)} />
          <IconButton path={mdiFlipVertical} label={t('Mirror vertically')} active={mirrorV} onClick={() => setMirrorV(!mirrorV)} />
          <IconButton path={mdiCropFree} label={t('Crop')} active={cropping} onClick={() => setCropping(!cropping)} />
        </div>
        {cropping && (
          <div className="flex flex-wrap gap-2">
            {ASPECTS.map((a) => (
              <button key={a.label} onClick={() => setAspectTo(a.value)} className={cx('rounded-full border border-line px-3 py-1 text-xs', aspect === a.value && 'border-primary bg-primary/15 text-primary')}>
                {t(a.label)}
              </button>
            ))}
            <Button size="sm" variant="ghost" onClick={() => (setCrop(FULL), setAspect(null))}>
              {t('Reset crop')}
            </Button>
          </div>
        )}
        <div className="mt-auto flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button disabled={!dirty} loading={saving} onClick={save}>
            {t('Save')}
          </Button>
        </div>
      </aside>
    </div>
  );
}
