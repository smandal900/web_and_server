import { describe, expect, it } from 'vitest';
import type { TimelineAsset } from '../api/types';
import { coverOf, groupSimilar, similarTo } from './similar';

// the server decides which photos are similar (server/test/similar.test.js); the page only shows the groups it sends
const photo = (id: string, similarId: string | null, over: Partial<TimelineAsset> = {}): TimelineAsset => ({
  id,
  ownerId: 'u',
  fileCreatedAt: '2024-01-01T12:00:00.000Z',
  localOffsetHours: 0,
  ratio: 1.5,
  thumbhash: null,
  similarId,
  isImage: true,
  isFavorite: false,
  isTrashed: false,
  duration: null,
  livePhotoVideoId: null,
  projectionType: null,
  visibility: 'timeline',
  stack: null,
  ...over,
});
const ids = (list: TimelineAsset[]) => groupSimilar(list).map((g) => g.map((a) => a.id).join('+'));

describe('similar photos', () => {
  it('puts neighbours with the same similar id in one tile', () => {
    expect(ids([photo('a', 'a'), photo('b', 'a'), photo('c', 'a')])).toEqual(['a+b+c']);
  });
  it('keeps photos without an id, or with another id, apart', () => {
    expect(ids([photo('a', null), photo('b', null)])).toEqual(['a', 'b']);
    expect(ids([photo('a', 'a'), photo('b', 'a'), photo('c', 'c'), photo('d', 'c')])).toEqual(['a+b', 'c+d']);
  });
  it('shows a group only where its photos are neighbours', () => {
    // a hidden or stacked photo in between splits the run: each piece is its own tile
    expect(ids([photo('a', 'a'), photo('x', null), photo('b', 'a')])).toEqual(['a', 'x', 'b']);
  });
  it('shows a favorite as the cover', () => {
    expect(coverOf([photo('a', 'a'), photo('b', 'a', { isFavorite: true })]).id).toBe('b');
    expect(coverOf([photo('a', 'a'), photo('b', 'a')]).id).toBe('a');
  });
  it('finds the group of the photo open in the viewer', () => {
    const list = [photo('a', 'a'), photo('b', 'a'), photo('c', null)];
    expect(similarTo(list, 'b')).toEqual(['a', 'b']);
    expect(similarTo(list, 'c')).toBeUndefined();
  });
  it('does not join a group across two days', () => {
    const next = { fileCreatedAt: '2024-01-02T00:00:01.000Z' };
    expect(similarTo([photo('a', 'a'), photo('b', 'a', next)], 'a')).toBeUndefined();
  });
});
