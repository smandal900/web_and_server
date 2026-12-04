// "Similar photos" on the Photos page: shots taken close together that also look alike share one tile.
// The server decides (server/src/assets/similar.js) and sends the same `similarId` for every photo of a group, so the web app,
// the phone app and the PWA show the same groups and nothing is decoded or compared here: a group is a run of neighbours with
// one id. Display only, nothing is changed on the server. (Stacks are the saved, hand-made version of this.)
import type { TimelineAsset } from '../api/types';
import { groupByDay } from './dates';

/** Split a list (in timeline order) into runs of similar photos. Most runs hold one picture. */
export function groupSimilar(assets: TimelineAsset[]): TimelineAsset[][] {
  const groups: TimelineAsset[][] = [];
  for (const asset of assets) {
    const group = groups[groups.length - 1];
    if (group && asset.similarId && group[0].similarId === asset.similarId) group.push(asset);
    else groups.push([asset]);
  }
  return groups;
}

/** The picture shown for a group: a favorite if it has one, otherwise the first. */
export const coverOf = (group: TimelineAsset[]) => group.find((a) => a.isFavorite) ?? group[0];

/** The ids of the group (two or more) holding this picture, grouped the same way the grid does it (day by day). */
export function similarTo(assets: TimelineAsset[], id: string): string[] | undefined {
  const day = groupByDay(assets).find((d) => d.assets.some((a) => a.id === id));
  const group = day && groupSimilar(day.assets).find((g) => g.some((a) => a.id === id));
  return group && group.length > 1 ? group.map((a) => a.id) : undefined;
}
