package app.immich.mobile.data

import android.content.Context
import androidx.core.content.edit
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.time.OffsetDateTime

/** When a photo of the server was taken (seconds since 1970), its clock offset, and the number of its group of similar photos (0: none). */
class SavedDay(val epochSecond: Long, val offsetHours: Double, val group: Int)

/**
 * The months of the photo timeline and how many photos the server had in each, kept on the phone so that while the phone is
 * offline the grid keeps its shape: the photos only the server has show as grey tiles. Only these numbers are kept, never the
 * photos, their names or their ids. Kept per signed in user and removed when signing out.
 */
class SavedMonths(context: Context, private val session: SessionStore, private val name: String = "timeline") {
    private val prefs = context.getSharedPreferences("timeline_months", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }
    private val dayPrefs = context.getSharedPreferences("timeline_days", Context.MODE_PRIVATE)

    private fun dayKey(month: String) = "days:${session.userId}:$name:$month"

    /**
     * When each photo of a month was taken, so that offline the grey tiles sit on the same days and in the same order as the
     * photos did online. Only times and numbers: no ids, names or pictures.
     */
    fun saveDays(month: String, serverAssets: List<AssetItem>) {
        if (session.userId.isEmpty()) return
        val groups = HashMap<String, Int>()
        val parts = ArrayList<String>(serverAssets.size)
        for (asset in serverAssets) {
            if (asset.isLocal) continue
            val time = runCatching { OffsetDateTime.parse(asset.createdAt).toEpochSecond() }.getOrNull() ?: return
            val group = asset.similarId?.let { groups.getOrPut(it) { groups.size + 1 } } ?: 0
            parts += "$time:${asset.offsetHours}:$group"
        }
        dayPrefs.edit { putString(dayKey(month), parts.joinToString(";")) }
    }

    /** The saved days of a month, null when that month was never loaded. */
    fun loadDays(month: String): List<SavedDay>? {
        if (session.userId.isEmpty()) return null
        val text = dayPrefs.getString(dayKey(month), null) ?: return null
        if (text.isEmpty()) return emptyList()
        return try {
            text.split(';').map {
                val p = it.split(':')
                SavedDay(p[0].toLong(), p[1].toDouble(), p[2].toInt())
            }
        } catch (_: Exception) {
            null
        }
    }

    /** How many photos the saved days of a month hold, -1 when none are saved. */
    fun dayCount(month: String): Int {
        if (session.userId.isEmpty()) return -1
        val text = dayPrefs.getString(dayKey(month), null) ?: return -1
        return if (text.isEmpty()) 0 else text.count { it == ';' } + 1
    }

    private fun key() = "months:${session.userId}:$name"

    fun save(months: List<TimeBucketDto>) {
        if (session.userId.isEmpty()) return
        prefs.edit { putString(key(), json.encodeToString(months)) }
    }

    fun load(): List<TimeBucketDto> {
        if (session.userId.isEmpty()) return emptyList()
        return try {
            json.decodeFromString(prefs.getString(key(), null) ?: return emptyList())
        } catch (_: Exception) {
            emptyList()
        }
    }

    /** Forgets the months of every source (the file is shared by all of them). */
    fun clear() {
        prefs.edit { clear() }
        dayPrefs.edit { clear() }
    }
}
