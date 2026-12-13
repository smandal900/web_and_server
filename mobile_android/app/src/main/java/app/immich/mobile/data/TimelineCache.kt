package app.immich.mobile.data

import android.content.Context
import java.io.File
import java.security.MessageDigest

/**
 * The last answer of the server to `GET /timeline/months` and `GET /timeline/bucket`, one file per answer, kept in the app's private
 * folder per signed in user. It has three uses:
 *  - a month that was seen before shows at once while the server is asked again;
 *  - the server's ETag is sent back with the question, so an unchanged month comes back as an empty 304 and costs almost nothing;
 *  - while the phone is offline the grid is made from these answers: the months and how many photos each had, and the days of every
 *    month that was loaded, so the photos only the server has show as grey tiles on the days they were taken.
 *
 * The answers are kept whole, so the ids of the photos are on the phone (never the photos themselves, those are in the image cache).
 * The Bin and the locked folder are never kept, see [ImmichApi]. The least recently used answers are deleted when the folder grows past
 * [MAX_BYTES]; a month that was deleted shows offline as grey tiles without days, from the month list. Removed when signing out.
 */
class TimelineCache(context: Context, private val session: SessionStore) {
    /** An answer, the ETag the server gave it (empty when it gave none) and, for a month, how many photos it lists (-1: not a month). */
    class Entry(val etag: String, val count: Int, val body: String)

    private val dir = File(context.filesDir, "timeline_cache")

    private fun file(path: String, query: Map<String, String>): File {
        val text = session.userId + "|" + path + "?" + query.toSortedMap().entries.joinToString("&") { "${it.key}=${it.value}" }
        val name = MessageDigest.getInstance("SHA-1").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }
        return File(dir, "$name.json")
    }

    /** The kept answer, or null. Reading it counts as a use: it is the last one to be deleted. */
    fun peek(path: String, query: Map<String, String>): Entry? {
        if (session.userId.isEmpty()) return null
        return try {
            val target = file(path, query)
            if (!target.isFile) return null
            val text = target.readText()
            val end = text.indexOf('\n')
            val header = parseHeader(if (end < 0) return null else text.substring(0, end)) ?: return null
            target.setLastModified(System.currentTimeMillis())
            Entry(header.first, header.second, text.substring(end + 1))
        } catch (_: Exception) {
            null
        }
    }

    /** How many photos the kept answer for a month lists, -1 when none is kept. Reads only the first line, so it is cheap. */
    fun count(path: String, query: Map<String, String>): Int {
        if (session.userId.isEmpty()) return -1
        return try {
            val target = file(path, query)
            if (!target.isFile) return -1
            val header = target.bufferedReader().use { it.readLine() }
            val count = parseHeader(header ?: return -1)?.second ?: return -1
            target.setLastModified(System.currentTimeMillis())
            count
        } catch (_: Exception) {
            -1
        }
    }

    /** The first line is "<etag>\t<count>". A file without it is damaged: it counts as not kept. */
    private fun parseHeader(line: String): Pair<String, Int>? {
        val tab = line.lastIndexOf('\t')
        if (tab < 0) return null
        val count = line.substring(tab + 1).toIntOrNull() ?: return null
        return line.substring(0, tab) to count
    }

    fun save(path: String, query: Map<String, String>, etag: String, count: Int, body: String) {
        if (session.userId.isEmpty()) return
        runCatching {
            dir.mkdirs()
            val target = file(path, query)
            val temp = File(dir, target.name + ".tmp")
            // the first line is the ETag and the count (neither holds a line break or a tab), the rest is the answer
            temp.writeText(etag.replace('\n', ' ').replace('\t', ' ') + "\t" + count + "\n" + body)
            temp.renameTo(target)
            trim()
        }
    }

    /** Deletes the answers that were used least recently until the folder is down to [KEEP_BYTES]. */
    private fun trim() {
        val files = dir.listFiles { f -> f.name.endsWith(".json") } ?: return
        var total = files.sumOf { it.length() }
        if (total <= MAX_BYTES) return
        for (old in files.sortedBy { it.lastModified() }) {
            if (total <= KEEP_BYTES) break
            total -= old.length()
            old.delete()
        }
    }

    fun clear() {
        runCatching { dir.deleteRecursively() }
    }

    private companion object {
        const val MAX_BYTES = 50L * 1024 * 1024
        const val KEEP_BYTES = 40L * 1024 * 1024
    }
}
