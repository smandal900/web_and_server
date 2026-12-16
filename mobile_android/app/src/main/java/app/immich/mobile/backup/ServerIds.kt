package app.immich.mobile.backup

/*
 * The parts of the id bookkeeping between the files of the phone and the photos of the server that need no Android classes, so that
 * they can be tested on their own. BackupManager uses them.
 */

/**
 * The ids on the server of the photos whose file is still on the phone. [remoteIds] (file key to id on the server) also holds the ids of
 * files deleted from the phone since: those do not count.
 */
fun serverIdsOfPresentFiles(presentKeys: Set<String>, remoteIds: Map<String, String>): Set<String> =
    remoteIds.entries.filter { it.key in presentKeys }.mapTo(HashSet()) { it.value }

/**
 * Which remembered ids of backed up files are out of date. [remembered] has the id the backup holds for each file, [answers] what the
 * server says now about the same files: its id, or null when it does not have the file. A file the server does not have, or gave no
 * answer for, is left alone. Returns the new id of every file whose id differs.
 */
fun changedServerIds(remembered: Map<String, String?>, answers: Map<String, String?>): Map<String, String> {
    val changed = HashMap<String, String>()
    for ((key, was) in remembered) {
        val now = answers[key] ?: continue
        if (now != was) changed[key] = now
    }
    return changed
}

/** At most [count] of the [items], spread evenly over the list: all of them when there are no more than [count]. */
fun <T> spreadSample(items: List<T>, count: Int): List<T> {
    if (count <= 0) return emptyList()
    val step = ((items.size + count - 1) / count).coerceAtLeast(1)
    return items.filterIndexed { index, _ -> index % step == 0 }
}
