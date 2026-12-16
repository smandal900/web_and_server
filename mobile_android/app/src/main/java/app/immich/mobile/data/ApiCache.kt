package app.immich.mobile.data

import android.content.Context
import java.io.File
import java.security.MessageDigest

/**
 * The server's answers to the screens that have to work while the phone is offline (albums, people, memories and the server's
 * settings), kept in the app's private folder per signed in user. An answer is written after every successful load and is read
 * only when the server cannot be reached. Of a photo opened from the grid its file name is kept too, so the
 * phone's copy of it can be found offline. Photos and videos are never kept here, and nothing of the timeline, the trash, the locked
 * folder or a search: [covers] is a list of what may be kept, anything else is not. (The answers of the timeline are kept apart, in
 * [timeline], and only for showing a month before the server has answered.) Removed when signing out.
 */
class ApiCache(context: Context, private val session: SessionStore) {
    private val dir = File(context.filesDir, "api_cache")

    /** The answers of `/timeline/months` and `/timeline/bucket`, see [TimelineCache]. */
    val timeline = TimelineCache(context, session)

    /** Whether the answer for [path] may be kept. */
    fun covers(path: String): Boolean = ALLOWED.any { it.matches(path) }

    private fun file(path: String, query: Map<String, String>): File {
        val text = session.userId + "|" + path + "?" + query.toSortedMap().entries.joinToString("&") { "${it.key}=${it.value}" }
        val name = MessageDigest.getInstance("SHA-1").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }
        return File(dir, "$name.json")
    }

    fun save(path: String, query: Map<String, String>, body: String) {
        if (session.userId.isEmpty()) return
        runCatching {
            dir.mkdirs()
            val target = file(path, query)
            val temp = File(dir, target.name + ".tmp")
            temp.writeText(body)
            temp.renameTo(target)
        }
    }

    fun load(path: String, query: Map<String, String>): String? {
        if (session.userId.isEmpty()) return null
        return runCatching { file(path, query).takeIf { it.isFile }?.readText() }.getOrNull()
    }

    /**
     * The file name the server holds for a photo that was opened: offline it still says which file of the phone is that photo. Only
     * the name, never the photo; the caller leaves out the Bin and the locked folder.
     */
    fun saveFileName(assetId: String, name: String) = save("/file-name/$assetId", emptyMap(), name)

    fun fileName(assetId: String): String? = load("/file-name/$assetId", emptyMap())

    fun clear() {
        runCatching { dir.deleteRecursively() }
        timeline.clear()
    }

    private companion object {
        val ALLOWED = listOf(
            Regex("^/albums(/[0-9a-fA-F-]+)?$"),
            Regex("^/people(/[0-9a-fA-F-]+)?$"),
            Regex("^/memories$"),
            Regex("^/users/me$"),
            Regex("^/server/(features|config|about)$"),
            Regex("^/search/suggestions$"),
        )
    }
}
