// Small helpers for the side-by-side compare of duplicate photos (components/viewer/CompareView.tsx).
import type { Asset } from '../api/types';

const pixels = (a: Asset) => (a.width ?? 0) * (a.height ?? 0);
const bytes = (a: Asset) => a.exifInfo?.fileSizeInByte ?? 0;

/** What `a` has more of than `other`: more pixels (a higher resolution) and a larger file. Equal is not an advantage. */
export const advantages = (a: Asset, other: Asset) => ({ resolution: pixels(a) > pixels(other), size: bytes(a) > bytes(other) });

/**
 * The id that comes `direction` steps from `current` in `ids`, wrapping around, and never the one the other side already shows.
 * With a group of three photos this lets each side walk through the two it is not showing.
 */
export function stepPhoto(ids: string[], current: string, other: string, direction: 1 | -1): string {
  const pool = ids.filter((id) => id !== other);
  const at = pool.indexOf(current);
  if (at < 0) return current;
  return pool[(at + direction + pool.length) % pool.length];
}
