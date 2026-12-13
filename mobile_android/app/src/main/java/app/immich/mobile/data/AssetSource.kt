package app.immich.mobile.data

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * An ordered list of assets that a grid shows and the viewer pages through. Reading [size] or calling [itemAt] from
 * composition makes the caller recompose when the data changes.
 */
abstract class AssetSource {
    abstract val size: Int

    /** The asset at [position], or null while it is still loading. Asking for it starts the loading. */
    abstract fun itemAt(position: Int): AssetItem?

    abstract fun remove(ids: Set<String>)

    abstract fun update(id: String, transform: (AssetItem) -> AssetItem)

    abstract suspend fun refresh()

    /**
     * The server answers again after it did not. A grid that was opened or scrolled while it was out of reach has months or
     * pages that failed to load: nothing else asks for them again, so each source does it here.
     */
    open fun reconnected() = Unit

    /** Called at every look that finds the server reachable: a request that was on its way during an outage fails only after it, so the outage's end alone is not enough. */
    open fun serverReachable() = Unit

    var isLoading by mutableStateOf(false)
        protected set

    var error by mutableStateOf<String?>(null)
        protected set
}

private const val REFRESH_TIMEOUT_MS = 10_000L

/** The signature of a month built while offline, so that it is never taken for a month built with the server's answer. */
private const val OFFLINE_SIG = Int.MIN_VALUE

/** Which kind of asset a timeline shows. */
enum class MediaFilter(val label: String) {
    All("All"),
    Photos("Photos"),
    Videos("Videos"),
    ;

    fun matches(item: AssetItem): Boolean = when (this) {
        All -> true
        Photos -> item.isImage
        Videos -> item.isVideo
    }
}

class TimelineBucket(
    val timeBucket: String,
    val count: Int,
    val assets: List<AssetItem>? = null,
    /** Identifies the device photos that were merged into this bucket, to notice when they change. */
    val localSig: Int = 0,
    /** The days of a month that is not loaded yet and their photo counts (the server's outline), so its day headings can be drawn. */
    val days: List<DayCount> = emptyList(),
) {
    val size get() = assets?.size ?: count
}

/** Assets grouped in the time buckets of `GET /timeline/months`, each bucket loaded when it first scrolls into view. */
class TimelineSource(
    private val api: ImmichApi,
    private val scope: CoroutineScope,
    private val query: TimelineQuery,
    /** Photos that are only on this device, merged into the months they were taken in. */
    private var locals: (() -> List<AssetItem>)? = null,
    /** The device photos to show instead while the server cannot be reached, including the ones the server has. */
    private var offlineLocals: (() -> List<AssetItem>)? = null,
    /**
     * Whether this grid is made from the kept answers ([TimelineCache]) while the phone is offline, and fetches its months in the
     * background to have them. The main timeline, favourites, the archive, albums, people and partners do; the Bin and the locked
     * folder never do (their answers are not kept at all), nor does anything else.
     */
    private val offlineKept: Boolean = false,
    /** Asked before the months are fetched in the background to keep their days: true on a connection that costs nothing. */
    private val backgroundOk: () -> Boolean = { true },
) : AssetSource() {
    /** The last request to the server failed, so only what is on this device can be shown. */
    var offline by mutableStateOf(false)
        private set

    private fun currentLocals(): List<AssetItem> {
        val whileOffline = offlineLocals
        return if (offline && whileOffline != null) whileOffline() else locals?.invoke().orEmpty()
    }

    /**
     * Changes where the device photos come from. The timeline is created once and kept, so when the phone's photos
     * become readable later (access was just given) or are switched off, the sources have to be replaced here.
     */
    fun useLocals(locals: (() -> List<AssetItem>)?, offlineLocals: (() -> List<AssetItem>)?) {
        val changed = (locals != null) != (this.locals != null)
        this.locals = locals
        this.offlineLocals = offlineLocals
        if (changed) rebuild()
    }

    var buckets by mutableStateOf<List<TimelineBucket>>(emptyList())
        private set

    private var offsets = IntArray(0)
    private val loading = HashSet<String>()

    override var size by mutableStateOf(0)
        private set

    /** The buckets the server reported, kept so the device photos can be merged again without asking the server. */
    private var serverBuckets: List<TimeBucketDto> = emptyList()

    /**
     * Which kind of asset the grid shows. The server's timeline cannot filter by type, so anything but All is applied
     * here: only the assets tell their type, so every month is fetched (newest first) and the months without a match
     * are left out. The months show up one by one while that runs, see [filtering].
     */
    var mediaFilter by mutableStateOf(MediaFilter.All)
        private set

    /** True while the months are being fetched for a filter other than All. */
    var filtering by mutableStateOf(false)
        private set

    /** In a filtered timeline: the matching assets of the server per month, for the months fetched so far. */
    private val filteredServer = HashMap<String, List<AssetItem>>()

    /** Tells a finished fetch from one that was replaced meanwhile. */
    private var filterRun = 0

    fun filterBy(filter: MediaFilter) {
        if (filter == mediaFilter) return
        mediaFilter = filter
        restartFilterLoad(keepGrid = false)
    }

    /**
     * Fetches the months for the filter. A new filter ([keepGrid] false) starts from an empty grid, the months of the
     * old filter do not apply. A refresh ([keepGrid] true) keeps what is shown and swaps each month in place as its new
     * copy arrives, newest first, like the All timeline does: the grid does not empty out and fill up again, and the
     * scroll position stays.
     */
    private fun restartFilterLoad(keepGrid: Boolean) {
        val run = ++filterRun
        if (keepGrid) {
            // months the server does not list any more are gone
            filteredServer.keys.retainAll(serverBuckets.mapTo(HashSet()) { it.timeBucket })
        } else {
            filteredServer.clear()
        }
        loading.clear()
        val filter = mediaFilter
        if (filter == MediaFilter.All) {
            filtering = false
            rebuild()
            return
        }
        // offline there is nothing to fetch: only the device photos are filtered
        val months = if (offline) emptyList() else serverBuckets.map { it.timeBucket }.sortedDescending()
        filtering = months.isNotEmpty()
        rebuild()
        scope.launch {
            try {
                for (month in months) {
                    val assets = api.timelineBucket(query, month)
                    // the filter was changed (or the timeline refreshed) while this month was on its way
                    if (run != filterRun) return@launch
                    val matching = assets.filter(filter::matches)
                    // a month that did not change needs no new grid
                    if (filteredServer[month] != matching) {
                        filteredServer[month] = matching
                        rebuild()
                    }
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                if (run == filterRun) error = e.message ?: "Unable to load the timeline"
            } finally {
                if (run == filterRun) filtering = false
            }
        }
    }

    /** Builds the grid of a filtered timeline from the months fetched so far and the matching device photos. */
    private fun rebuildFiltered() {
        val filter = mediaFilter
        val localByBucket = currentLocals().filter(filter::matches).groupBy { monthKey(it.takenMillis) }
        val keys = (filteredServer.keys + localByBucket.keys).sortedDescending()
        applyBuckets(
            keys.mapNotNull { key ->
                val assets = mergeLocals(filteredServer[key].orEmpty(), localByBucket[key].orEmpty())
                if (assets.isEmpty()) null else TimelineBucket(key, assets.size, assets)
            },
        )
    }

    override fun reconnected() {
        // the grid that follows the connection by itself is the main timeline (see connectionChecked)
        if (!offline && !lost && error == null && buckets.none { it.assets == null }) return
        scope.launch { refresh() }
    }

    override suspend fun refresh() {
        isLoading = true
        try {
            // a server that does not answer in this time counts as lost: the saved months and the device photos show meanwhile
            serverReached(withTimeoutOrNull(REFRESH_TIMEOUT_MS) { api.timelineBuckets(query) } ?: throw java.io.IOException("The server did not answer"))
        } catch (e: Exception) {
            serverLost(e.message)
        } finally {
            isLoading = false
        }
    }

    /**
     * The connection dropped while the grid on screen was already loaded: the grid stays exactly as it is (no rebuild, no error,
     * no scroll jump) and only changes when the server answers again.
     */
    private var lost = false

    private var losing: Job? = null

    /**
     * The photos kept for each month ([TimelineCache]), read once while offline; null: none are kept for that month. Cleared when the
     * server answers again, so the next time offline reads what was kept since.
     */
    private val keptMonths = HashMap<String, List<AssetItem>?>()

    private suspend fun readKeptDays(keys: Collection<String>) {
        for (key in keys) if (!keptMonths.containsKey(key)) keptMonths[key] = if (offlineKept) api.keptTimelineBucket(query, key) else null
    }

    private fun serverLost(message: String?) {
        if (!offline && buckets.any { it.assets != null }) {
            lost = true
            return
        }
        error = message ?: "Unable to load the timeline"
        if (losing?.isActive == true) return
        val round = reachedRound
        losing = scope.launch {
            // without the server the photos of the device can still be shown, all of them: the server's copies are out of reach.
            // The photos only the server has stay in the grid as grey tiles, from the months it listed when it was last reached.
            val months = if (offlineKept) withContext(Dispatchers.IO) { api.keptTimelineBuckets(query) }.orEmpty().filter { it.count > 0 } else emptyList()
            // the server answered again while the months were read: nothing is lost any more
            if (round != reachedRound) return@launch
            if (locals != null || months.isNotEmpty()) {
                offline = true
                serverBuckets = months
                keptMonths.clear()
                loading.clear()
                // a filtered timeline drops the server's months too, only the device photos remain
                filterRun++
                filteredServer.clear()
                filtering = false
                rebuild()
            }
        }
    }

    private var failedChecks = 0

    /**
     * Goes up every time the server answers after it was out of reach. The grid asks for the month of a tile again when it
     * changes: a tile asks once when it appears, so a month whose request failed (or was refused offline) stayed grey.
     * (Declared before [init]: the first request may fail at once and [serverLost] reads it.)
     */
    var reachedRound by mutableStateOf(0)
        private set

    init {
        // the months of the last time are on screen at once (grey tiles), while the server is asked; offline they stay
        if (offlineKept) {
            api.keptTimelineBuckets(query)?.filter { it.count > 0 }?.takeIf { it.isNotEmpty() }?.let {
                serverBuckets = it
                rebuild()
            }
        }
        scope.launch { refresh() }
    }

    /**
     * Told by the connection monitor, every few seconds, whether the server answered. Switches to the device photos
     * after two failed checks in a row (one lost request is not enough), and back to the server's timeline once it
     * answers again.
     */
    suspend fun connectionChecked(reachable: Boolean) {
        if (offline || lost) {
            if (reachable) retryIfOffline()
            return
        }
        if (isLoading) return
        if (reachable) {
            failedChecks = 0
        } else if (++failedChecks >= 2) {
            failedChecks = 0
            serverLost("The server cannot be reached")
        }
    }

    private fun serverReached(reported: List<TimeBucketDto>) {
        serverBuckets = reported.filter { it.count > 0 }
        reachedRound++
        offline = false
        lost = false
        keptMonths.clear()
        loading.clear()
        // a filtered timeline fetches its months again, the server's list may have changed
        if (mediaFilter != MediaFilter.All) restartFilterLoad(keepGrid = true) else rebuild()
        error = null
        prefetchDays()
    }

    private var prefetch: Job? = null

    /**
     * Fetches the months that were never opened, newest first and one at a time (each answer is kept, see [TimelineCache]), so that
     * offline every month looks like it did online and not only the ones that were scrolled through. Only on a free connection, and
     * a month already kept with the right number of photos is skipped, so later runs cost nothing.
     */
    private fun prefetchDays() {
        if (!offlineKept || prefetch?.isActive == true) return
        prefetch = scope.launch {
            for (month in serverBuckets.sortedByDescending { it.timeBucket }) {
                if (offline || !backgroundOk()) return@launch
                if (api.keptTimelineCount(query, month.timeBucket) == month.count) continue
                try {
                    api.timelineBucket(query, month.timeBucket)
                    delay(300)
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (_: Exception) {
                    return@launch
                }
            }
        }
    }

    /**
     * While [offline], asks the server again without any loading indicator, and switches back to the server's timeline
     * as soon as it answers. Does nothing while online.
     */
    suspend fun retryIfOffline() {
        if (!offline && !lost) return
        try {
            serverReached(api.timelineBuckets(query))
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            // still unreachable, the next try follows
        }
    }

    /** Call when the list of device photos changed. */
    fun localsChanged() = rebuild()

    private fun rebuild() {
        if (mediaFilter != MediaFilter.All) {
            rebuildFiltered()
            return
        }
        if (offline) {
            rebuildOffline()
            return
        }
        val localByBucket = currentLocals().groupBy { monthKey(it.takenMillis) }
        val server = serverBuckets.associate { it.timeBucket to it.count }
        val serverDays = serverBuckets.associate { it.timeBucket to it.days }
        val keys = (server.keys + localByBucket.keys).sortedDescending()
        // keep the buckets that did not change, so the grid does not flash while it refreshes
        val previous = buckets.associateBy { it.timeBucket }
        applyBuckets(
            keys.map { key ->
                val localItems = localByBucket[key].orEmpty()
                val sig = localItems.fold(localItems.size) { acc, item -> acc * 31 + item.id.hashCode() }
                val count = (server[key] ?: 0) + localItems.size
                val old = previous[key]
                when {
                    old?.assets != null && old.count == count && old.localSig == sig -> old
                    server[key] == null -> TimelineBucket(key, count, mergeLocals(emptyList(), localItems), sig)
                    else -> TimelineBucket(key, count, null, sig, daysWithLocals(serverDays[key].orEmpty(), localItems))
                }
            },
        )
    }

    /**
     * The days of a month that is not loaded yet: the server's outline plus the device photos merged into the month, each on the
     * day it was taken, so the days add up to the month's count. Empty when the server sent no outline.
     */
    private fun daysWithLocals(server: List<DayCount>, localItems: List<AssetItem>): List<DayCount> {
        if (server.isEmpty() || localItems.isEmpty()) return server
        val byDay = LinkedHashMap<String, DayCount>()
        server.forEach { byDay[it.day] = it }
        for (item in localItems) {
            val day = java.time.Instant.ofEpochMilli(item.takenMillis).atZone(java.time.ZoneId.systemDefault()).toLocalDate().toString()
            val old = byDay[day]
            byDay[day] = if (old == null) DayCount(day, 1, 1.0, 1) else old.copy(count = old.count + 1, tiles = if (old.tiles >= 0) old.tiles + 1 else -1)
        }
        return byDay.values.sortedByDescending { it.day }
    }

    private var offlineBuild: Job? = null

    /**
     * The grid while the server cannot be reached: the device photos as they are, and a tile for each photo only the server has.
     * Those tiles are the photos as the server last listed them ([TimelineCache]: their day, order and picture address), so a photo
     * whose thumbnail is still in the image cache shows it and the others stay grey. The answers are read off the main thread the
     * first time, then the grid is built.
     */
    private fun rebuildOffline() {
        offlineBuild?.cancel()
        offlineBuild = scope.launch {
            readKeptDays(serverBuckets.map { it.timeBucket })
            // the server answered again, or the filter changed, while the days were read
            if (!offline || mediaFilter != MediaFilter.All) return@launch
            val localByBucket = currentLocals().groupBy { monthKey(it.takenMillis) }
            val server = serverBuckets.associate { it.timeBucket to it.count }
            val keys = (server.keys + localByBucket.keys).sortedDescending()
            applyBuckets(keys.mapNotNull { key -> offlineBucket(key, localByBucket[key].orEmpty()) })
        }
    }

    /** One month while the server is out of reach: its device photos and a tile for each photo only the server has. */
    private fun offlineBucket(key: String, localItems: List<AssetItem>): TimelineBucket? {
        val server = serverBuckets.associate { it.timeBucket to it.count }
        // a device photo the server also has is one of the server's count: it shows once, as the device photo
        val onServer = localItems.count { it.backedUp == true }
        val kept = keptMonths[key]?.takeIf { it.size == (server[key] ?: 0) }
        var shown = localItems
        val tiles = if (kept != null) {
            // the photos as they were online: the tiles sit where the photos were, among the device photos
            val left = kept.toMutableList()
            val dated = HashMap<String, AssetItem>()
            for (local in localItems) {
                if (local.backedUp != true || left.isEmpty()) continue
                dated[local.id] = left.removeAt(left.indices.minByOrNull { Math.abs(millisOf(left[it].createdAt) - local.takenMillis) }!!)
            }
            // a device photo the server also has sits on the day the server filed it under, as the server's copy did online
            shown = localItems.map { item ->
                val day = dated[item.id] ?: return@map item
                item.copy(createdAt = day.createdAt, offsetHours = day.offsetHours, serverDay = true)
            }
            left.map { it.copy(offlineOnly = true) }
        } else {
            // a month never loaded: only how many photos it had. With the days of the outline the grey tiles sit on those days
            val outline = serverBuckets.firstOrNull { it.timeBucket == key }?.days.orEmpty()
            if (onServer == 0 && outline.isNotEmpty() && outline.sumOf { it.count } == (server[key] ?: 0)) {
                var n = 0
                outline.flatMap { d -> List(d.count) { AssetItem(id = "$OFFLINE_ID_PREFIX$key#${n++}", isImage = true, createdAt = "${d.day}T00:00:00Z", offlineOnly = true) } }
            } else {
                val missing = ((server[key] ?: 0) - onServer).coerceAtLeast(0)
                List(missing) { AssetItem(id = "$OFFLINE_ID_PREFIX$key#$it", isImage = true, offlineOnly = true) }
            }
        }
        val assets = mergeLocals(tiles, shown)
        return if (assets.isEmpty()) null else TimelineBucket(key, assets.size, assets, OFFLINE_SIG)
    }

    private fun localsOf(bucket: String): List<AssetItem> =
        currentLocals().filter { monthKey(it.takenMillis) == bucket }

    private fun mergeLocals(remote: List<AssetItem>, local: List<AssetItem>): List<AssetItem> {
        if (local.isEmpty()) return remote
        return (remote + local).sortedByDescending { if (it.isLocal) it.takenMillis else millisOf(it.createdAt) }
    }

    private fun millisOf(iso: String?): Long = iso?.let { runCatching { java.time.OffsetDateTime.parse(it).toInstant().toEpochMilli() }.getOrNull() } ?: 0L

    /** `2024-03-01T00:00:00.000Z`, the way the server names the bucket of a month. */
    private fun monthKey(millis: Long): String {
        val date = java.time.Instant.ofEpochMilli(millis).atZone(java.time.ZoneId.systemDefault()).toLocalDate()
        return "%04d-%02d-01T00:00:00.000Z".format(date.year, date.monthValue)
    }

    private fun applyBuckets(list: List<TimelineBucket>) {
        offsets = IntArray(list.size + 1)
        for (i in list.indices) offsets[i + 1] = offsets[i] + list[i].size
        buckets = list
        size = offsets[list.size]
    }

    /** The first position of the bucket at [bucketIndex]. */
    fun offsetOf(bucketIndex: Int): Int = offsets[bucketIndex]

    fun bucketIndexOf(position: Int): Int {
        var low = 0
        var high = buckets.size - 1
        while (low < high) {
            val mid = (low + high + 1) ushr 1
            if (offsets[mid] <= position) low = mid else high = mid - 1
        }
        return low
    }

    /** The bucket a grid item belongs to when every bucket is a header item followed by its assets. */
    fun bucketForGridItem(item: Int): Int {
        var low = 0
        var high = buckets.size - 1
        while (low < high) {
            val mid = (low + high + 1) ushr 1
            if (mid + offsets[mid] <= item) low = mid else high = mid - 1
        }
        return low.coerceAtLeast(0)
    }

    fun loadBucket(index: Int) {
        val bucket = buckets.getOrNull(index) ?: return
        if (bucket.assets != null) return
        if (lost) {
            // the server is out of reach: a month that was not loaded yet shows as grey tiles, like the grid of an app started offline
            val key = bucket.timeBucket
            if (!loading.add(key)) return
            scope.launch {
                try {
                    readKeptDays(listOf(key))
                    if (!lost) return@launch // the server answered again: the month is asked for in the ordinary way
                    val items = (offlineLocals ?: locals)?.invoke().orEmpty().filter { monthKey(it.takenMillis) == key }
                    offlineBucket(key, items)?.let { built ->
                        val current = buckets.indexOfFirst { it.timeBucket == key }
                        if (current >= 0) applyBuckets(buckets.toMutableList().also { it[current] = built })
                    }
                } finally {
                    loading.remove(key)
                }
            }
            return
        }
        if (!loading.add(bucket.timeBucket)) return
        scope.launch {
            var kept: List<AssetItem>? = null
            try {
                val localItems = localsOf(bucket.timeBucket)
                // The month as the server last answered shows at once while the server is asked again. Only when it has as many
                // photos as the server says the month has now: then the grid does not move when the answer replaces it.
                val expected = serverBuckets.firstOrNull { it.timeBucket == bucket.timeBucket }?.count
                if (expected != null) {
                    kept = api.keptTimelineBucket(query, bucket.timeBucket)?.takeIf { it.size == expected }
                    kept?.let { showBucket(bucket.timeBucket, it, localItems) }                }
                val remote = api.timelineBucket(query, bucket.timeBucket)
                if (remote != kept) showBucket(bucket.timeBucket, remote, localItems)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                // a month that is on screen from the kept answer stays as it is (no error over a month that shows)
                if (kept == null) error = e.message
            } finally {
                loading.remove(bucket.timeBucket)
            }
        }
    }

    /** Puts the photos of a month (the server's and the ones only on this device) into the grid. */
    private fun showBucket(key: String, remote: List<AssetItem>, localItems: List<AssetItem>) {
        val assets = mergeLocals(remote, localItems)
        val current = buckets.indexOfFirst { it.timeBucket == key }
        if (current >= 0) {
            val sig = localItems.fold(localItems.size) { acc, item -> acc * 31 + item.id.hashCode() }
            applyBuckets(buckets.toMutableList().also { it[current] = TimelineBucket(key, assets.size, assets, sig) })
        }
    }

    override fun itemAt(position: Int): AssetItem? {
        if (position < 0 || position >= size) return null
        val index = bucketIndexOf(position)
        val bucket = buckets[index]
        val assets = bucket.assets
        if (assets == null) {
            loadBucket(index)
            return null
        }
        return assets.getOrNull(position - offsets[index])
    }

    override fun remove(ids: Set<String>) {
        // a filtered timeline is rebuilt from these, so a removed asset must not come back
        filteredServer.replaceAll { _, list -> list.filterNot { it.id in ids } }
        applyBuckets(
            buckets.mapNotNull { bucket ->
                val assets = bucket.assets ?: return@mapNotNull bucket
                val kept = assets.filterNot { it.id in ids }
                when {
                    kept.size == assets.size -> bucket
                    kept.isEmpty() -> null
                    else -> TimelineBucket(bucket.timeBucket, kept.size, kept, bucket.localSig)
                }
            },
        )
    }

    override fun update(id: String, transform: (AssetItem) -> AssetItem) {
        filteredServer.replaceAll { _, list -> list.map { if (it.id == id) transform(it) else it } }
        applyBuckets(
            buckets.map { bucket ->
                val assets = bucket.assets
                if (assets == null || assets.none { it.id == id }) {
                    bucket
                } else {
                    TimelineBucket(bucket.timeBucket, bucket.count, assets.map { if (it.id == id) transform(it) else it }, bucket.localSig)
                }
            },
        )
    }
}

/** Assets of a paged search, the next page is requested when the end of the list comes into view. */
class PagedSource(
    private val scope: CoroutineScope,
    private val loadPage: suspend (page: Int) -> SearchAssets,
) : AssetSource() {
    private var items by mutableStateOf<List<AssetItem>>(emptyList())
    private var nextPage: Int? = 1
    private var loadingPage = false
    private var failedPage: Int? = null

    override val size: Int get() = items.size

    val hasMore: Boolean get() = nextPage != null

    var total by mutableStateOf(0)
        private set

    init {
        loadMore()
    }

    fun loadMore() {
        val page = nextPage ?: return
        if (loadingPage) return
        loadingPage = true
        isLoading = true
        scope.launch {
            try {
                val result = loadPage(page)
                items = items + result.items.map { it.toItem() }
                total = maxOf(result.total, items.size)
                nextPage = result.nextPage?.toIntOrNull()
                failedPage = null
                error = null
            } catch (e: Exception) {
                error = e.message ?: "Search failed"
                failedPage = page
                nextPage = null
            } finally {
                loadingPage = false
                isLoading = false
            }
        }
    }

    override fun itemAt(position: Int): AssetItem? = items.getOrNull(position)

    /** A page that failed (the connection was lost) is asked for again once the server answers. */
    override fun serverReachable() {
        if (loadingPage) return
        val page = failedPage ?: return
        nextPage = page
        error = null
        loadMore()
    }

    /** Starts the next page when [position] is close to the end of what is loaded. Call it from an effect. */
    fun loadMoreNear(position: Int) {
        if (position >= items.size - PREFETCH) loadMore()
    }

    override fun remove(ids: Set<String>) {
        items = items.filterNot { it.id in ids }
    }

    override fun update(id: String, transform: (AssetItem) -> AssetItem) {
        items = items.map { if (it.id == id) transform(it) else it }
    }

    override suspend fun refresh() {
        items = emptyList()
        nextPage = 1
        loadMore()
    }

    private companion object {
        const val PREFETCH = 30
    }
}

/** A fixed list, used for the assets of a memory. */
class ListSource(initial: List<AssetItem>) : AssetSource() {
    private var items by mutableStateOf(initial)

    override val size: Int get() = items.size

    fun replace(list: List<AssetItem>) {
        items = list
    }

    override fun itemAt(position: Int) = items.getOrNull(position)

    override fun remove(ids: Set<String>) {
        items = items.filterNot { it.id in ids }
    }

    override fun update(id: String, transform: (AssetItem) -> AssetItem) {
        items = items.map { if (it.id == id) transform(it) else it }
    }

    override suspend fun refresh() = Unit
}

/**
 * A list known only by asset ids, such as the photos on a part of the map. The details of an asset (is it a video,
 * its size) are fetched when it is first asked for, until then it shows as an image.
 */
class IdSource(
    private val api: ImmichApi,
    private val scope: CoroutineScope,
    ids: List<String>,
) : AssetSource() {
    private var items by mutableStateOf(ids.map { AssetItem(id = it, isImage = true) })
    private val requested = HashSet<String>()

    override val size: Int get() = items.size

    override fun itemAt(position: Int): AssetItem? {
        val item = items.getOrNull(position) ?: return null
        if (requested.add(item.id)) {
            scope.launch {
                runCatching { api.asset(item.id).toItem() }.onSuccess { full ->
                    items = items.map { if (it.id == full.id) full else it }
                }
            }
        }
        return item
    }

    override fun remove(ids: Set<String>) {
        items = items.filterNot { it.id in ids }
    }

    override fun update(id: String, transform: (AssetItem) -> AssetItem) {
        items = items.map { if (it.id == id) transform(it) else it }
    }

    override suspend fun refresh() = Unit
}
