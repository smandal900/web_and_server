// Assets: single asset info, URLs for pictures, timeline buckets, bulk actions, trash, stacks, downloads.
import { buildUrl, call } from './client';
import { E } from './endpoints';
import type { Asset, TimelineAsset, TimelineBucket, TimelineQuery, Visibility } from './types';

export type ImageSize = 'thumbnail' | 'preview' | 'fullsize';

// --- URLs (used directly in <img>/<video>) -------------------------------
// `key` is a shared-link key: public pages send it so no login is needed.
// `version` is anything that changes when the picture does (the thumbhash, the update time): the server lets a browser keep a
// thumbnail for a day, so without it an edited picture would keep showing its old look.
export const thumbnailUrl = (id: string, size: ImageSize = 'thumbnail', key?: string, version?: string | null) =>
  buildUrl('/assets/{id}/thumbnail', { id }, { size, key, v: version });
export const originalUrl = (id: string, key?: string) => buildUrl('/assets/{id}/original', { id }, { key });
export const videoUrl = (id: string, key?: string) => buildUrl('/assets/{id}/video/playback', { id }, { key });
/** The HLS playlist of a video converted while it plays (real-time transcoding). The server answers 404 when the video is played as it is. */
export const streamUrl = (id: string, key?: string) => buildUrl('/assets/{id}/video/stream/index.m3u8', { id }, { key });
export const personThumbnailUrl = (id: string) => buildUrl('/people/{id}/thumbnail', { id });
export const avatarUrl = (userId: string) => buildUrl('/users/{id}/profile-image', { id: userId });

// --- single asset ---------------------------------------------------------
export const getAsset = (id: string, key?: string) => call<Asset>(E.assets.get, { params: { id }, query: { key } });
export const getOcr = (id: string) =>
  call<Array<{ text: string; x1: number; y1: number; x2: number; y2: number; x3: number; y3: number; x4: number; y4: number }>>(
    E.assets.ocr,
    { params: { id } },
  );
export const getAssetStatistics = (query: Record<string, unknown> = {}) =>
  call<{ images: number; videos: number; total: number }>(E.assets.statistics, { query });

export interface AssetPatch {
  isFavorite?: boolean;
  visibility?: Visibility;
  description?: string;
  rating?: number;
  dateTimeOriginal?: string;
  latitude?: number;
  longitude?: number;
  livePhotoVideoId?: string | null;
}
export const updateAsset = (id: string, body: AssetPatch) => call<Asset>(E.assets.update, { params: { id }, body });
/** Change many assets at once (favorite, archive, date, location, ...). */
export const updateAssets = (ids: string[], patch: AssetPatch) =>
  call(E.assets.bulkUpdate, { body: { ids, ...patch } });
export const deleteAssets = (ids: string[], force = false) => call(E.assets.delete, { body: { ids, force } });

// --- edits (crop / rotate / mirror / enhance / shadow) ---------------------------
export type EditAction =
  | { action: 'crop'; parameters: { x: number; y: number; width: number; height: number } }
  | { action: 'rotate'; parameters: { angle: 90 | 180 | 270 } }
  | { action: 'mirror'; parameters: { axis: 'horizontal' | 'vertical' } }
  /** Automatic correction of exposure, contrast and colour by the server. `strength` is 0 to 1, 1 being the full correction. */
  | { action: 'enhance'; parameters: { strength: number } }
  /**
   * Lifts a shadow the user painted over: round stamps of `radius` (a fraction of the long side of the picture) at `points`
   * ([x, y], 0 to 1000 across and down the whole, uncropped picture). `strength` is 0 to 1, 1 being the full correction.
   */
  | { action: 'shadow'; parameters: { strength: number; radius: number; points: Array<[number, number]> } };
export const getEdits = (id: string) => call<{ assetId: string; edits: EditAction[] }>(E.assets.edits, { params: { id } });
/** The photo as the edits would make it, rendered by the server from the original (nothing is saved): a JPEG of at most `size` pixels on its longest side. */
export const editPreviewUrl = (id: string, edits: EditAction[], size = 1600) =>
  buildUrl('/assets/{id}/edits/preview', { id }, { edits: JSON.stringify(edits), size });
export const saveEdits = (id: string, edits: EditAction[]) => call(E.assets.saveEdits, { params: { id }, body: { edits } });
export const removeEdits = (id: string) => call(E.assets.removeEdits, { params: { id } });

// --- timeline -----------------------------------------------------------
export const getTimelineBuckets = (query: TimelineQuery, signal?: AbortSignal) =>
  call<TimelineBucket[]>(E.timeline.months, { query: { ...query }, signal });
export const getTimelineBucket = (timeBucket: string, query: TimelineQuery, signal?: AbortSignal) =>
  call<Array<Partial<TimelineAsset>>>(E.timeline.bucket, { query: { ...query, timeBucket }, signal });

/** One photo of the current view as "select all" needs it: its id and a few flags (see flagsOf). */
export type SelectionRow = [id: string, flags: number];
/** Every photo matching the filters, not only the months that are loaded: [id, flags] per photo. */
export const getTimelineSelection = (query: TimelineQuery, signal?: AbortSignal) =>
  call<SelectionRow[]>(E.timeline.selection, { query: { ...query }, signal });

/** The server sends one object per photo; fill in whatever it left out so the grid always gets a complete asset. */
export function withDefaults(data: Array<Partial<TimelineAsset>>): TimelineAsset[] {
  return data.map((a) => ({
    id: a.id as string,
    ownerId: a.ownerId as string,
    fileCreatedAt: a.fileCreatedAt as string,
    localOffsetHours: a.localOffsetHours ?? 0,
    ratio: a.ratio || 1,
    thumbhash: a.thumbhash ?? null,
    similarId: a.similarId ?? null,
    isImage: a.isImage !== false,
    isFavorite: !!a.isFavorite,
    isTrashed: !!a.isTrashed,
    duration: a.duration ?? null,
    livePhotoVideoId: a.livePhotoVideoId ?? null,
    projectionType: a.projectionType ?? null,
    visibility: a.visibility ?? 'timeline',
    stack: a.stack ?? null,
  }));
}

// --- trash --------------------------------------------------------------
export const emptyTrash = () => call(E.trash.empty);
export const restoreAllTrash = () => call(E.trash.restoreAll);
export const restoreAssets = (ids: string[]) => call(E.trash.restore, { body: { ids } });

// --- stacks -------------------------------------------------------------
export const createStack = (assetIds: string[]) => call(E.stacks.create, { body: { assetIds } });
export const deleteStacks = (ids: string[]) => call(E.stacks.deleteMany, { body: { ids } });

// --- download -----------------------------------------------------------
/** How the photos split into zips: one zip cannot pass 4 GiB, so a big selection is several archives. */
export interface DownloadInfo {
  archives: Array<{ assetIds: string[]; size: number }>;
  totalSize: number;
}
export const getDownloadInfo = (assetIds: string[]) => call<DownloadInfo>(E.download.info, { body: { assetIds } });

export const downloadArchive = (assetIds: string[]) =>
  call<Blob>(E.download.archive, { body: { assetIds }, as: 'blob' });

/** Save a blob or URL through a temporary link. */
export function saveFile(href: string, fileName: string) {
  const a = document.createElement('a');
  a.href = href;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
}
