package app.immich.mobile.ui.components

import app.immich.mobile.data.AssetItem

/**
 * "Similar photos" in the timeline: shots taken close together that also look alike share one tile. The server decides
 * (server/src/assets/similar.js) and gives the photos of a group the same [AssetItem.similarId], so this phone, the web app
 * and the PWA show the same groups, and nothing is decoded or compared here (no thumbhashes kept in memory). Display only.
 * A photo that is only on this phone has no id and keeps its own tile.
 */
object Similar {
    /**
     * Splits `from until to` of [assets] (in timeline order) into runs of neighbours that share a similar id.
     * Most runs hold one picture.
     */
    fun group(assets: List<AssetItem>, from: Int = 0, to: Int = assets.size): List<IntRange> {
        val groups = ArrayList<IntRange>()
        var start = from
        for (i in from + 1..to) {
            val id = assets[start].similarId
            if (i < to && id != null && assets[i].similarId == id) continue
            groups += start until i
            start = i
        }
        return groups
    }

    /** The picture shown for a group: a favorite if it has one, otherwise the first. */
    fun cover(assets: List<AssetItem>, group: IntRange): Int = group.firstOrNull { assets[it].isFavorite } ?: group.first
}
