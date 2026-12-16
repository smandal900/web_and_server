package app.immich.mobile.ui.components

import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.graphics.Path
import kotlinx.coroutines.delay
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import app.immich.mobile.app
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import app.immich.mobile.data.DayCount
import app.immich.mobile.data.AssetItem
import app.immich.mobile.data.AssetSource
import app.immich.mobile.data.PagedSource
import app.immich.mobile.data.TimelineSource
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

/** The state of a multi-select, shared by the grid and the screen's top bar. */
class Selection {
    val items = mutableMapOf<String, AssetItem>()
    var version by mutableStateOf(0)
        private set

    val active get() = version >= 0 && items.isNotEmpty()
    val count get() = version.let { items.size }

    fun contains(id: String): Boolean {
        version // observe
        return id in items
    }

    fun toggle(item: AssetItem) {
        if (items.remove(item.id) == null) items[item.id] = item
        version++
    }

    fun add(item: AssetItem) {
        items[item.id] = item
        version++
    }

    fun clear() {
        items.clear()
        version++
    }
}

/** The width, in dp, of the phone the "assets per row" setting is counted on. */
private const val REFERENCE_WIDTH_DP = 432f

/** The gap between two thumbnails, in dp. */
private const val TILE_GAP_DP = 2f

/**
 * The columns of a thumbnail grid. A thumbnail has the same size on every screen: "assets per row" says how many fit
 * on a phone of [REFERENCE_WIDTH_DP], which fixes the size in dp, and a wider screen (or a tablet) gets more columns
 * instead of bigger thumbnails.
 */
@Composable
fun rememberTileCells(): GridCells {
    val perRow = LocalContext.current.app.prefs.tilesPerRow.coerceIn(2, 6)
    val usable = REFERENCE_WIDTH_DP - 2 * GRID_SIDE_PADDING_DP
    // a little less than exact, so that rounding never takes the last column away on the reference width
    val size = (usable - TILE_GAP_DP * (perRow - 1)) / perRow - 0.5f
    return GridCells.Adaptive(size.dp)
}

/** The free space left and right of the thumbnails, in dp. */
private const val GRID_SIDE_PADDING_DP = 12f

/** The padding of a thumbnail grid: what the caller asks for, plus the free space at both sides. */
@Composable
private fun gridPadding(contentPadding: PaddingValues): PaddingValues {
    val direction = LocalLayoutDirection.current
    val side = GRID_SIDE_PADDING_DP.dp
    return PaddingValues.Absolute(
        left = contentPadding.calculateLeftPadding(direction) + side,
        top = contentPadding.calculateTopPadding(),
        right = contentPadding.calculateRightPadding(direction) + side,
        bottom = contentPadding.calculateBottomPadding(),
    )
}

/**
 * Lets a row that spans the grid (the headings, the header) use the full width of the screen again, including the free
 * space the grid keeps at its sides, so only the thumbnails are inset.
 */
private fun Modifier.bleed(): Modifier = layout { measurable, constraints ->
    val side = GRID_SIDE_PADDING_DP.dp.roundToPx()
    val placeable = measurable.measure(
        constraints.copy(minWidth = constraints.minWidth + 2 * side, maxWidth = constraints.maxWidth + 2 * side),
    )
    layout(constraints.maxWidth, placeable.height) { placeable.place(-side, 0) }
}

/** One row of the timeline: a heading, or a thumbnail of the [index]th asset of a bucket. */
private sealed interface TimelineEntry {
    /** The month the entry belongs to, for the scrubber label. */
    val month: String

    /** A month heading, or a day heading when [isMonth] is false: [from] until [to] are the day's assets in [bucket]. */
    data class Heading(
        val key: String,
        val label: String,
        override val month: String,
        val isMonth: Boolean = true,
        val bucket: Int = -1,
        val from: Int = 0,
        val to: Int = 0,
    ) : TimelineEntry

    /** [index] is the asset shown. For similar photos sharing the tile, [first] and [count] say which ones they are. */
    data class Cell(val bucket: Int, val index: Int, override val month: String, val first: Int = index, val count: Int = 1) : TimelineEntry
}

// like the official app: a day is "Mon, Nov 2, 2026"
private val dayFormat = DateTimeFormatter.ofPattern("EEE, MMM d, yyyy", Locale.getDefault())

private val longMonthFormat = DateTimeFormatter.ofPattern("MMMM yyyy", Locale.getDefault())
private val shortMonthFormat = DateTimeFormatter.ofPattern("MMM yyyy", Locale.getDefault())

/** "Mar 2025" for the label of the scroll handle (like Google Photos), made from "March 2025". */
private fun shortMonth(label: String): String =
    runCatching { java.time.YearMonth.parse(label, longMonthFormat).format(shortMonthFormat) }.getOrDefault(label)

// a grey tile for a photo of the server seen while offline has no date: it is filed under its month
internal fun dayOf(item: AssetItem): LocalDate? = if (item.offlineOnly && item.createdAt == null) null else try {
    val created = item.createdAt
    if ((item.isLocal && !item.serverDay) || created == null) {
        Instant.ofEpochMilli(item.takenMillis).atZone(ZoneId.systemDefault()).toLocalDate()
    } else {
        try {
            // the photographer's day, as in the web app (lib/dates.ts dayKey): the moment shifted by the offset the server stored,
            // read as UTC. Not the phone's time zone: the server files its months by that same clock, so the days match them.
            OffsetDateTime.parse(created).toInstant().plusSeconds((item.offsetHours * 3600).toLong()).atZone(ZoneOffset.UTC).toLocalDate()
        } catch (_: Exception) {
            // some timestamps come without an offset, they already are the local time of the photo
            LocalDate.parse(created.take(10))
        }
    }
} catch (e: Exception) {
    null
}

/**
 * The rows of the grid. Grouped by month there is one heading per month. Grouped by day, every month whose assets are
 * loaded is split in one heading per day, and there is no big heading for the month itself: the days say it (the
 * scrubber still names the month).
 */
private fun timelineEntries(source: TimelineSource, byDay: Boolean, similar: Boolean): List<TimelineEntry> {
    val entries = ArrayList<TimelineEntry>(source.size + source.buckets.size)
    source.buckets.forEachIndexed { b, bucket ->
        val month = bucketLabel(bucket.timeBucket)
        val assets = bucket.assets
        if (assets == null || (!byDay && !similar)) {
            if (!byDay) entries += TimelineEntry.Heading("month-${bucket.timeBucket}", month, month)
            val outline = bucket.days
            // not loaded yet: with similar photos in one tile a day has fewer tiles than photos, as the server's outline says
            fun shown(d: DayCount) = if (similar && d.tiles >= 0) d.tiles else d.count
            if (assets == null && outline.isNotEmpty() && outline.sumOf { it.count } == bucket.size) {
                var at = 0
                for (d in outline) {
                    val n = shown(d)
                    // the day headings of the outline, so loading the month does not move what is below it
                    if (byDay) {
                        val label = runCatching { LocalDate.parse(d.day).format(dayFormat) }.getOrDefault(month)
                        entries += TimelineEntry.Heading("day-${bucket.timeBucket}-${d.day}-outline", label, month, isMonth = false, bucket = b, from = at, to = at + n)
                    }
                    for (i in at until at + n) entries += TimelineEntry.Cell(b, i, month)
                    at += n
                }
            } else {
                for (i in 0 until bucket.size) entries += TimelineEntry.Cell(b, i, month)
            }
        } else {
            if (!byDay) entries += TimelineEntry.Heading("month-${bucket.timeBucket}", month, month)
            var start = 0
            while (start < assets.size) {
                val day = dayOf(assets[start])
                var end = start + 1
                while (end < assets.size && dayOf(assets[end]) == day) end++
                // similar photos (the server's groups) never cross a day, so every group lies inside one day
                val groups = if (similar) Similar.group(assets, start, end).associateBy { it.first } else emptyMap()
                if (byDay) entries += TimelineEntry.Heading(
                    "day-${bucket.timeBucket}-$day-$start", day?.format(dayFormat) ?: month, month,
                    isMonth = false, bucket = b, from = start, to = end,
                )
                var i = start
                while (i < end) {
                    val group = groups[i] ?: i..i
                    entries += TimelineEntry.Cell(b, Similar.cover(assets, group), month, group.first, group.last - group.first + 1)
                    i = group.last + 1
                }
                start = end
            }
        }
    }
    return entries
}

/**
 * The grid of the whole library: a heading per month or per day (Settings > Photo Grid) followed by the thumbnails.
 */
@Composable
fun TimelineGrid(
    source: TimelineSource,
    selection: Selection,
    onOpen: (position: Int) -> Unit,
    modifier: Modifier = Modifier,
    contentPadding: PaddingValues = PaddingValues(),
    header: (@Composable () -> Unit)? = null,
    /** Show similar photos as one tile with their number. */
    similar: Boolean = false,
) {
    val prefs = LocalContext.current.app.prefs
    val state = rememberLazyGridState()
    val cells = rememberTileCells()
    val headerCount = if (header != null) 1 else 0
    val byDay = prefs.groupByDay
    val entries = remember(source.buckets, byDay, similar) { timelineEntries(source, byDay, similar) }

    // where the first row of every month is, so the scrubber can snap to months
    val monthStart = remember(entries) {
        val starts = IntArray(entries.size)
        var start = 0
        entries.forEachIndexed { i, entry ->
            if (i == 0 || entry.month != entries[i - 1].month) start = i
            starts[i] = start
        }
        starts
    }

    Box(modifier) {
        LazyVerticalGrid(
            state = state,
            columns = cells,
            contentPadding = gridPadding(contentPadding),
            horizontalArrangement = Arrangement.spacedBy(2.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
            modifier = Modifier.fillMaxSize(),
        ) {
            if (header != null) {
                item(key = "header", span = { GridItemSpan(maxLineSpan) }, contentType = "extra") {
                    Box(Modifier.bleed()) { header() }
                }
            }
            items(
                count = entries.size,
                key = { i ->
                    when (val entry = entries[i]) {
                        is TimelineEntry.Heading -> entry.key
                        is TimelineEntry.Cell -> {
                            val bucket = source.buckets.getOrNull(entry.bucket)
                            bucket?.assets?.getOrNull(entry.index)?.id ?: "${bucket?.timeBucket}#${entry.index}"
                        }
                    }
                },
                span = { i -> if (entries[i] is TimelineEntry.Heading) GridItemSpan(maxLineSpan) else GridItemSpan(1) },
                contentType = { i -> if (entries[i] is TimelineEntry.Heading) "heading" else "asset" },
            ) { i ->
                when (val entry = entries[i]) {
                    is TimelineEntry.Heading -> Box(Modifier.bleed()) {
                        if (entry.isMonth) {
                            Text(
                                entry.label,
                                style = MaterialTheme.typography.headlineMedium,
                                modifier = Modifier.padding(start = 12.dp, top = 24.dp, bottom = 4.dp, end = 12.dp),
                            )
                        } else {
                            DayHeading(entry, source, selection)
                        }
                    }

                    is TimelineEntry.Cell -> {
                        val bucket = source.buckets.getOrNull(entry.bucket)
                        val item = bucket?.assets?.getOrNull(entry.index)
                        if (item == null) LaunchedEffect(bucket?.timeBucket, source.reachedRound) { source.loadBucket(entry.bucket) }
                        val assets = bucket?.assets
                        val group = if (entry.count > 1 && assets != null && entry.first + entry.count <= assets.size) {
                            assets.subList(entry.first, entry.first + entry.count)
                        } else {
                            null
                        }
                        ThumbCell(item, selection, group = group, onOpen = { onOpen(source.offsetOf(entry.bucket) + entry.index) })
                    }
                }
            }
        }

        Scrubber(
            state = state,
            totalItems = entries.size + headerCount,
            labelFor = { gridItem -> entries.getOrNull(gridItem - headerCount)?.month?.let(::shortMonth) },
            // without smooth scrubbing the handle jumps from month to month
            snapTo = if (prefs.smoothScrubbing) null else { gridItem ->
                val index = (gridItem - headerCount).coerceIn(0, (entries.size - 1).coerceAtLeast(0))
                if (entries.isEmpty()) gridItem else monthStart[index] + headerCount
            },
            modifier = Modifier
                .align(Alignment.CenterEnd)
                .padding(contentPadding),
        )
    }
}

/** A plain grid for search results and other lists without time buckets. */
@Composable
fun FlatGrid(
    source: AssetSource,
    selection: Selection,
    onOpen: (position: Int) -> Unit,
    modifier: Modifier = Modifier,
    contentPadding: PaddingValues = PaddingValues(),
    header: (@Composable () -> Unit)? = null,
) {
    LazyVerticalGrid(
        columns = rememberTileCells(),
        contentPadding = gridPadding(contentPadding),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
        modifier = modifier.fillMaxSize(),
    ) {
        if (header != null) {
            item(key = "header", span = { GridItemSpan(maxLineSpan) }, contentType = "extra") {
                Box(Modifier.bleed()) { header() }
            }
        }
        items(
            count = source.size,
            key = { i -> source.itemAt(i)?.id ?: "#$i" },
        ) { i ->
            if (source is PagedSource) LaunchedEffect(i, source.size) { source.loadMoreNear(i) }
            ThumbCell(source.itemAt(i), selection, onOpen = { onOpen(i) })
        }
    }
}

/** A day label with a check-circle at the right that selects (or clears) every asset of the day. */
@Composable
private fun DayHeading(entry: TimelineEntry.Heading, source: TimelineSource, selection: Selection) {
    val items = source.buckets.getOrNull(entry.bucket)?.assets?.let { it.subList(entry.from.coerceAtMost(it.size), entry.to.coerceAtMost(it.size)) }.orEmpty().filterNot { it.offlineOnly }
    val allSelected = items.isNotEmpty() && items.all { selection.contains(it.id) }
    Row(
        Modifier.fillMaxWidth().padding(start = 12.dp, top = 12.dp, bottom = 2.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(entry.label, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
        IconButton({
            if (allSelected) items.forEach { selection.toggle(it) } else items.filter { !selection.contains(it.id) }.forEach { selection.add(it) }
        }) {
            Icon(
                if (allSelected) Icons.Filled.CheckCircle else Icons.Outlined.CheckCircle,
                if (allSelected) "Deselect day" else "Select day",
                tint = if (allSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun ThumbCell(item: AssetItem?, selection: Selection, onOpen: () -> Unit, group: List<AssetItem>? = null) {
    // a tile that stands for several similar photos is selected when all of them are, and selects all of them
    val members = group ?: listOfNotNull(item)
    val context = LocalContext.current
    val offline = context.app.connection.offline
    val selected = members.isNotEmpty() && members.all { selection.contains(it.id) }
    AssetThumb(
        // their number is shown where a stack shows its count
        item = if (group != null) item?.copy(stackCount = group.size) else item,
        modifier = Modifier.fillMaxWidth().aspectRatio(1f),
        selecting = selection.active,
        selected = selected,
        onClick = {
            if (item == null) return@AssetThumb
            // a photo the server cannot supply right now still opens when the phone has its file in a backup album (the viewer
            // shows that copy)
            if (item.unreachable(offline) && context.app.backup.findLocalCopy(item) == null) {
                android.widget.Toast.makeText(context, "You're offline", android.widget.Toast.LENGTH_SHORT).show()
                return@AssetThumb
            }
            when {
                !selection.active -> onOpen()
                selected -> members.forEach { selection.toggle(it) }
                else -> members.forEach { selection.add(it) }
            }
        },
        onLongClick = { members.filterNot { it.unreachable(offline) }.forEach { selection.add(it) } },
    )
}



/**
 * Like Google Photos: a round handle with an up and a down arrow, half hidden at the right edge. It shows while the
 * grid scrolls and fades out a moment after it stopped; nothing is on screen the rest of the time. Dragging the handle
 * jumps through the grid, and a label beside it names the month it points at.
 */
@Composable
private fun Scrubber(
    state: LazyGridState,
    totalItems: Int,
    labelFor: (Int) -> String?,
    snapTo: ((Int) -> Int)? = null,
    modifier: Modifier = Modifier,
) {
    if (totalItems < 60) return
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    var trackHeight by remember { mutableFloatStateOf(0f) }
    var dragging by remember { mutableStateOf(false) }
    var dragFraction by remember { mutableFloatStateOf(0f) }
    val handleSize = 48.dp
    val handleHeight = with(density) { handleSize.toPx() }

    // the gesture below lives as long as the handle does, so it reads these through state
    val currentTotal by rememberUpdatedState(totalItems)
    val currentSnap by rememberUpdatedState(snapTo)

    val scrolledFraction by remember {
        derivedStateOf { (state.firstVisibleItemIndex.toFloat() / currentTotal.coerceAtLeast(1)).coerceIn(0f, 1f) }
    }
    val fraction = if (dragging) dragFraction else scrolledFraction
    val travel = (trackHeight - handleHeight).coerceAtLeast(0f)
    val currentTravel by rememberUpdatedState(travel)

    // visible while the grid moves or the handle is held, gone 1.5 seconds after both stopped
    var shown by remember { mutableStateOf(false) }
    val moving = state.isScrollInProgress
    LaunchedEffect(moving, dragging) {
        if (moving || dragging) {
            shown = true
        } else {
            delay(1500)
            shown = false
        }
    }

    // wide enough for the label next to the handle; it takes no touches, only the handle does
    Box(
        modifier
            .fillMaxHeight()
            .width(240.dp)
            .onSizeChanged { trackHeight = it.height.toFloat() },
    ) {
        AnimatedVisibility(
            visible = shown,
            enter = fadeIn() + slideInHorizontally { it / 3 },
            exit = fadeOut() + slideOutHorizontally { it / 3 },
            modifier = Modifier
                .align(Alignment.TopEnd)
                .offset { IntOffset(0, (fraction * travel).roundToInt()) },
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                val label = if (dragging) labelFor((dragFraction * (currentTotal - 1)).roundToInt()) else null
                if (label != null) {
                    Surface(
                        shape = RoundedCornerShape(50),
                        color = MaterialTheme.colorScheme.surfaceContainerHighest,
                        shadowElevation = 6.dp,
                    ) {
                        Text(label, Modifier.padding(horizontal = 18.dp, vertical = 8.dp), style = MaterialTheme.typography.titleSmall)
                    }
                    Spacer(Modifier.width(10.dp))
                }
                val arrow = MaterialTheme.colorScheme.onSurfaceVariant
                Box(
                    Modifier
                        // a quarter of the circle hangs over the edge of the screen
                        .offset(x = 13.dp)
                        .size(handleSize)
                        .background(MaterialTheme.colorScheme.surfaceContainerHighest, CircleShape)
                        .pointerInput(Unit) {
                            detectVerticalDragGestures(
                                onDragStart = {
                                    dragging = true
                                    dragFraction = scrolledFraction
                                },
                                onDragEnd = { dragging = false },
                                onDragCancel = { dragging = false },
                            ) { change, delta ->
                                change.consume()
                                dragFraction = (dragFraction + delta / currentTravel.coerceAtLeast(1f)).coerceIn(0f, 1f)
                                val raw = (dragFraction * (currentTotal - 1)).roundToInt()
                                val target = currentSnap?.invoke(raw) ?: raw
                                scope.launch { state.scrollToItem(target) }
                            }
                        },
                ) {
                    // two small triangles, one pointing up over one pointing down
                    Canvas(Modifier.fillMaxSize()) {
                        val cx = 18.dp.toPx()
                        val cy = size.height / 2
                        val half = 5.dp.toPx()
                        val rise = 5.dp.toPx()
                        val gap = 2.5f.dp.toPx()
                        drawPath(
                            Path().apply {
                                moveTo(cx - half, cy - gap)
                                lineTo(cx + half, cy - gap)
                                lineTo(cx, cy - gap - rise)
                                close()
                            },
                            arrow,
                        )
                        drawPath(
                            Path().apply {
                                moveTo(cx - half, cy + gap)
                                lineTo(cx + half, cy + gap)
                                lineTo(cx, cy + gap + rise)
                                close()
                            },
                            arrow,
                        )
                    }
                }
            }
        }
    }
}
