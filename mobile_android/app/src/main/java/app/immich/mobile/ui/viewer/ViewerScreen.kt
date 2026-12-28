package app.immich.mobile.ui.viewer

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutLinearInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateSetOf
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import android.view.TextureView
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Archive
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.DeleteForever
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.outlined.CloudUpload
import android.net.Uri
import app.immich.mobile.ui.planDelete
import app.immich.mobile.ui.DeleteDialog
import app.immich.mobile.ui.rememberDeleteFlow
import app.immich.mobile.ui.local.shareUris
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.LockOpen
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.LayersClear
import androidx.compose.material.icons.filled.Slideshow
import androidx.compose.material.icons.filled.MotionPhotosOn
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.PhotoAlbum
import androidx.compose.material.icons.filled.CastConnected
import androidx.compose.material.icons.filled.PlayCircle
import androidx.compose.material.icons.filled.RestoreFromTrash
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Unarchive
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.isSpecified
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalWindowInfo
import kotlin.random.Random
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import app.immich.mobile.app
import app.immich.mobile.data.AssetDto
import app.immich.mobile.data.AssetItem
import app.immich.mobile.data.TimelineSource
import app.immich.mobile.ui.components.Similar
import app.immich.mobile.data.PagedSource
import app.immich.mobile.data.deleteStack
import app.immich.mobile.data.setStackPrimary
import app.immich.mobile.data.stack
import app.immich.mobile.data.toItem
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import app.immich.mobile.ui.AssetActions
import app.immich.mobile.ui.SourceKind
import app.immich.mobile.ui.albums.ActivitySheet
import app.immich.mobile.ui.albums.AlbumPickerDialog
import app.immich.mobile.ui.locked.rememberMoveToLocked
import app.immich.mobile.ui.components.collectPart
import app.immich.mobile.ui.components.remoteImageId
import app.immich.mobile.ui.components.CenterLoading
import coil3.SingletonImageLoader
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.toBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import android.content.Context
import android.widget.Toast
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.animation.animateColorAsState
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlin.math.absoluteValue

/**
 * How long the next background of a slideshow takes to fade in over the old one (which stays at full strength until the new one is
 * fully there, so the screen never goes dark in between).
 */
private const val SLIDESHOW_FADE_MS = 1000

/** How long a background waits for its picture to load before it fades in anyway. */
private const val BACKDROP_LOAD_TIMEOUT_MS = 2000L

/** How long the background of the first photo fades in from black when a slideshow starts, before the photo comes. */
private const val SLIDESHOW_START_FADE_MS = 700

/** How long a slideshow photo takes to glide in over the background, and to be flicked away again. */
private const val PHOTO_IN_MS = 900
private const val PHOTO_OUT_MS = 650

/** A carrom disc slides in fast and loses speed: steep at first, then it settles with a very small overshoot. */
private val CARROM_GLIDE = CubicBezierEasing(0.15f, 1.1f, 0.3f, 1f)

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun ViewerScreen(
    sourceKey: String,
    startIndex: Int,
    kind: SourceKind,
    albumId: String?,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val app = context.app
    val source = remember(sourceKey) { app.source(sourceKey) }
    if (source == null) {
        LaunchedEffect(Unit) { onBack() }
        return
    }

    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val actions = remember(source) { AssetActions(app, source, scope, snackbar) }
    val moveToLocked = rememberMoveToLocked(actions, snackbar, scope)
    val deleteEverywhere = rememberDeleteFlow(actions)
    val pager = rememberPagerState(initialPage = startIndex.coerceIn(0, (source.size - 1).coerceAtLeast(0))) { source.size }
    var chrome by remember { mutableStateOf(true) }
    var info by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var pickAlbum by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    var working by remember { mutableStateOf(false) }
    var slideshow by remember { mutableStateOf(false) }
    var slideshowDialog by remember { mutableStateOf(false) }
    // set by a video page when it has played through during the slideshow, so the slideshow can move on
    var endedVideoId by remember { mutableStateOf<String?>(null) }
    // true while the photo of the page on screen is in the middle of the slideshow: it glides in when this turns on, and is flicked
    // away when it turns off. The background is not part of it: that is the backdrop below.
    var slideshowPhotoOn by remember { mutableStateOf(false) }
    // true from the moment the video of the page on screen has glided in until it has played through
    var slideshowVideoPlaying by remember { mutableStateOf(false) }
    // The blurred background of the slideshow lives outside the pager, so the next one can fade in over the old one. It holds the one
    // that is shown, and for the length of a fade the next one on top of it (fading in by [backdropFade]); the old one goes only when
    // the new one is fully visible. [backdropReady] has the ids whose picture has loaded, so a fade never starts on an empty picture.
    val backdrops = remember { mutableStateListOf<AssetItem>() }
    val backdropReady = remember { mutableStateSetOf<String>() }
    val backdropFade = remember { Animatable(1f) }
    var chooseShareQuality by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf(false) }
    // the photo on the server that is being edited: the photo itself, or for one only on the phone, the copy sent for the edit
    var editId by remember { mutableStateOf<String?>(null) }
    var preparingEdit by remember { mutableStateOf(false) }
    var activity by remember { mutableStateOf(false) }
    // the stack member that is shown instead of the stack's cover, keyed by the cover's id
    val stackChoice = remember { mutableStateMapOf<String, AssetItem>() }
    val stackMembers = remember { mutableStateMapOf<String, List<AssetItem>>() }

    if (source.size == 0) {
        LaunchedEffect(Unit) { onBack() }
        return
    }

    // The files of the phone change while the viewer is open (the scan may end after it opened, albums may be picked): the look for the
    // phone's copy of a photo is made again when the number of files or the picked albums change. Only these two numbers are watched,
    // so the progress of a scan does not redraw the viewer.
    val deviceKey by app.backup.local.collectPart(Unit) { it.assets.size * 31 + it.remoteIds.size }
    val pickedAlbums = app.backup.settings.buckets

    val currentBase: AssetItem? = source.itemAt(pager.currentPage)
    val current: AssetItem? = currentBase?.let { stackChoice[it.id] ?: it }
    // the phone's copy of the photo on screen, asked only when the server cannot supply it (offline, or a grey tile): the page shows it,
    // and the toolbar offers to share it
    val currentOnPhone: AssetItem? = remember(current?.id, deviceKey, pickedAlbums, app.connection.offline) {
        current?.takeIf { it.unreachable(app.connection.offline) }?.let { app.backup.findLocalCopy(it) }
    }
    LaunchedEffect(pager.currentPage, source.size) { (source as? PagedSource)?.loadMoreNear(pager.currentPage) }

    LaunchedEffect(currentBase?.id) {
        val base = currentBase ?: return@LaunchedEffect
        val stackId = base.stackId
        if (base.stackCount > 1 && stackId != null && base.id !in stackMembers) {
            runCatching { app.api.stack(stackId) }.onSuccess { stack ->
                stackMembers[base.id] = stack.assets.map { it.toItem() }
            }
        }
    }

    // Puts [item] behind the photos and videos: on top of the background that is shown now, fading in by [ms] once its picture has
    // loaded. Only when it is fully there is the old one removed.
    suspend fun showBackdrop(item: AssetItem, ms: Int) {
        if (backdrops.lastOrNull()?.id == item.id) return
        backdropReady.remove(item.id)
        backdropFade.snapTo(0f)
        backdrops.add(item)
        withTimeoutOrNull(BACKDROP_LOAD_TIMEOUT_MS) { snapshotFlow { item.id in backdropReady }.first { it } }
        if (ms > 0) backdropFade.animateTo(1f, tween(ms, easing = LinearEasing)) else backdropFade.snapTo(1f)
        while (backdrops.size > 1) backdrops.removeAt(0)
    }

    suspend fun slideTo(target: Int) {
        // The photo or video is gone already and the next one waits off the screen, so the page can change at once, however far it is;
        // what is seen is the next background fading in over the old one.
        pager.scrollToPage(target)
        source.itemAt(target)?.let { showBackdrop(stackChoice[it.id] ?: it, SLIDESHOW_FADE_MS) }
    }

    // the screen stays on while the slideshow runs (it is the one thing on it), and the TV is served by the phone while it does
    val view = androidx.compose.ui.platform.LocalView.current
    DisposableEffect(slideshow) {
        view.keepScreenOn = slideshow
        onDispose { view.keepScreenOn = false }
    }

    LaunchedEffect(slideshow) {
        slideshowPhotoOn = false
        slideshowVideoPlaying = false
        backdrops.clear()
        if (!slideshow) return@LaunchedEffect
        val tv = app.cast
        if (tv.connectedTo != null && !tv.prepare(app.api)) {
            // the TV loads from the phone: that needs an address of the phone on the network of the TV
            Toast.makeText(context, "The TV cannot reach this phone on the Wi-Fi network. Playing on the phone.", Toast.LENGTH_LONG).show()
            tv.disconnect()
        }
        // offline with no copy on the phone there is no video to play, the page only says so
        fun cannotPlay(video: AssetItem) = video.unreachable(app.connection.offline) && app.backup.findLocalCopy(video) == null
        try {
            var shuffleNext = -1
            while (slideshow) {
                if (app.prefs.slideshowDirection == "shuffle" && source.size > 1) {
                    // A shuffled jump lands far away, where the pager has preloaded nothing: pick it now and load its picture while this one is shown.
                    shuffleNext = (0 until source.size).filter { it != pager.currentPage }.random()
                    source.itemAt(shuffleNext)?.takeIf { !it.isVideo }?.let { next ->
                        val remote = app.remoteImageId(next)
                        val url = remote?.let { app.api.previewUrl(it) } ?: if (next.localUri == null) app.api.previewUrl(next.id, next.version) else null
                        if (url != null) SingletonImageLoader.get(context).enqueue(ImageRequest.Builder(context).data(url).build())
                    }
                }
                val base = source.itemAt(pager.currentPage)
                val shown = base?.let { stackChoice[it.id] ?: it }
                // the background is there before the photo or video: just started, it fades in from black on its own first
                if (shown != null) showBackdrop(shown, SLIDESHOW_START_FADE_MS)
                // it glides in, stays, and is flicked away; only after that does the next background fade in over this one (slideTo below)
                slideshowPhotoOn = true
                // On a TV (Chromecast) it is shown there too, as it arrives. A file that only exists on this phone cannot be: the TV keeps what it had.
                val onTv = shown != null && tv.connectedTo != null && tv.canShow(shown)
                if (onTv && shown?.isVideo == false) tv.showPicture(app.api, shown)
                if (shown?.isVideo == true && onTv) {
                    // the video plays on the TV, and goes on to the next when it has ended there
                    delay(PHOTO_IN_MS.toLong())
                    tv.playVideo(app.api, shown)
                } else if (shown?.isVideo == true && !cannotPlay(shown)) {
                    // a video starts when it has arrived, and plays through to its end instead of being cut off after the photo duration
                    val page = pager.currentPage
                    delay(PHOTO_IN_MS.toLong())
                    slideshowVideoPlaying = true
                    snapshotFlow { endedVideoId == shown.id || pager.currentPage != page || cannotPlay(shown) }.first { it }
                    slideshowVideoPlaying = false
                    if (pager.currentPage != page) {
                        // the page changed on its own: start over with the one that is shown now
                        slideshowPhotoOn = false
                        continue
                    }
                    endedVideoId = null
                } else {
                    // a photo stays for the duration, counted from its arrival
                    delay(PHOTO_IN_MS + app.prefs.slideshowSeconds * 1000L)
                }
                slideshowPhotoOn = false
                delay(PHOTO_OUT_MS.toLong())
                if (!slideshow) break
                val last = source.size - 1
                val target = when (app.prefs.slideshowDirection) {
                    "backward" -> pager.currentPage - 1
                    "shuffle" -> shuffleNext.takeIf { it in 0..last && it != pager.currentPage }
                        ?: if (last > 0) (0..last).filter { it != pager.currentPage }.random() else 0
                    else -> pager.currentPage + 1
                }
                when {
                    target in 0..last -> slideTo(target)
                    app.prefs.slideshowRepeat -> slideTo(if (target < 0) last else 0)
                    else -> {
                        slideshow = false
                        chrome = true
                    }
                }
            }
        } finally {
            // never carry an end signal over into the next slideshow
            endedVideoId = null
            slideshowPhotoOn = false
            slideshowVideoPlaying = false
            backdrops.clear()
            // the TV shows the slideshow for as long as it runs
            tv.disconnect()
        }
    }

    BackHandler {
        if (slideshow) {
            slideshow = false
            chrome = true
        } else {
            onBack()
        }
    }

    val toggleChrome = {
        if (slideshow) {
            slideshow = false
            chrome = true
        } else {
            chrome = !chrome
        }
    }

    Box(
        Modifier
            .fillMaxSize()
            .background(Color.Black),
    ) {
        // behind the pages, which draw nothing of their own for a photo in a slideshow
        if (slideshow) SlideshowBackdrop(backdrops, fade = { backdropFade.value }, onReady = { backdropReady.add(it) })
        HorizontalPager(
            state = pager,
            // a hand swipe would page without the background following; a tap stops the slideshow, as before
            userScrollEnabled = !slideshow,
            beyondViewportPageCount = 1,
            key = { page -> source.itemAt(page)?.id ?: "page-$page" },
            modifier = Modifier.fillMaxSize(),
        ) { page ->
            val base = source.itemAt(page)
            val item = base?.let { stackChoice[it.id] ?: it }
            // Slideshow only: how visible this page is while the pager moves. The page being left sits at offset 0..1
            // and the page arriving at -1..0, so one curve fades the first out during the first half of the move (1 down
            // to 0) and the second in during the second half (0 up to 1).
            fun visibility(): Float = (1f - 2f * ((pager.currentPage - page) + pager.currentPageOffsetFraction).absoluteValue).coerceAtLeast(0f)
            Box(
                Modifier
                    .fillMaxSize()
                    .then(
                        if (!slideshow) {
                            // paging by hand: the page that slides out shrinks and fades a little, the next one grows in
                            Modifier.graphicsLayer {
                                val away = ((pager.currentPage - page) + pager.currentPageOffsetFraction).absoluteValue.coerceAtMost(1f)
                                val shrink = 1f - 0.12f * away
                                scaleX = shrink
                                scaleY = shrink
                                alpha = 1f - 0.5f * away
                            }
                        } else {
                            // The pager lays the pages out side by side. In a slideshow they are pulled back onto each other
                            // instead of sliding, and only the page that is visible at all is drawn. The fading itself is a
                            // black layer over the page (below), not the page's own alpha: a video is drawn on a surface
                            // outside Compose, which ignores the page's alpha but is dimmed by something drawn over it.
                            Modifier.graphicsLayer {
                                translationX = size.width * ((pager.currentPage - page) + pager.currentPageOffsetFraction)
                                alpha = if (visibility() > 0f) 1f else 0f
                            }
                        },
                    ),
            ) {
                // The phone is asked first, online or not: a photo of the server whose file is in one of the backup albums opens from the
                // phone. Otherwise, while offline (or for a grey tile), nothing is asked from the server and the app says it is offline;
                // online it loads from the server and a load error is shown in the page. The grid itself is left as it is.
                val blocked = item != null && item.unreachable(app.connection.offline)
                // The phone's file is found by the photo's file name, which the server is asked for once (see learnServerName). A photo
                // the phone cannot place yet waits for the answer, so it is not loaded from the server when the phone has it. [blocked] is a
                // key too: a page opened offline waits the same way once the server is back.
                var asking by remember(item?.id, blocked) { mutableStateOf(item != null && !item.isLocal && !blocked && app.backup.needsServerName(item.id)) }
                LaunchedEffect(item?.id, blocked) {
                    if (item != null && !item.isLocal && !blocked) {
                        app.backup.learnServerName(item.id, keep = kind != SourceKind.Locked && kind != SourceKind.Trash)
                    }
                    asking = false
                }
                val phoneCopy = remember(item?.id, deviceKey, pickedAlbums, asking) { if (item != null && !item.isLocal) app.backup.findLocalCopy(item) else null }
                val unavailable = blocked && phoneCopy == null
                // paged to a photo that cannot be shown offline: the same message the grid gives for a tap on it
                if (unavailable && !slideshow && pager.settledPage == page) {
                    LaunchedEffect(item?.id) { Toast.makeText(context, "You're offline", Toast.LENGTH_SHORT).show() }
                }
                when {
                    item == null || (asking && !blocked && phoneCopy == null) -> CenterLoading()
                    unavailable -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Text("You're offline", color = Color.White, textAlign = TextAlign.Center)
                    }
                    else -> {
                        val shown = phoneCopy ?: item
                        if (shown.isVideo) {
                            VideoPage(
                                shown,
                                active = pager.settledPage == page,
                                slideshow = slideshow,
                                photoOn = slideshowPhotoOn && pager.currentPage == page,
                                playing = slideshowVideoPlaying && pager.currentPage == page,
                                // the TV loads from the server, so the server's photo decides, also when this page shows the phone's copy
                                onTv = app.cast.connectedTo != null && app.cast.canShow(item),
                                onTap = toggleChrome,
                                onEnded = { endedVideoId = item.id },
                                hasPrevious = page > 0,
                                hasNext = page < source.size - 1,
                                onSkip = { step -> scope.launch { pager.animateScrollToPage((pager.currentPage + step).coerceIn(0, source.size - 1)) } },
                            )
                        } else {
                            ImagePage(
                                shown,
                                onTap = toggleChrome,
                                slideshow = slideshow,
                                photoOn = slideshowPhotoOn && pager.currentPage == page,
                                onNavigate = { step -> scope.launch { pager.animateScrollToPage((pager.currentPage + step).coerceIn(0, source.size - 1)) } },
                            )
                        }
                    }
                }
                if (slideshow) Box(Modifier.fillMaxSize().drawBehind { drawRect(Color.Black, alpha = 1f - visibility()) })
            }
        }
        // similar photos that share a tile in the Photos timeline: the strip jumps between them
        val timeline = (source as? TimelineSource)?.takeIf { sourceKey == "timeline" && app.prefs.groupSimilar }
        val similar = remember(timeline, timeline?.buckets, pager.currentPage) {
            timeline?.takeIf { pager.currentPage < it.size }?.let { all ->
                val bucket = all.bucketIndexOf(pager.currentPage)
                val assets = all.buckets.getOrNull(bucket)?.assets ?: return@let null
                val index = pager.currentPage - all.offsetOf(bucket)
                val group = Similar.group(assets).firstOrNull { index in it && it.first != it.last } ?: return@let null
                (all.offsetOf(bucket) + group.first) to assets.slice(group)
            }
        }
        AnimatedVisibility(
            visible = chrome && similar != null,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier.align(Alignment.BottomCenter),
        ) {
            if (similar != null) {
                val (start, photos) = similar
                StackStrip(
                    members = photos,
                    selectedId = currentBase?.id,
                    onSelect = { chosen -> scope.launch { pager.scrollToPage(start + photos.indexOfFirst { it.id == chosen.id }) } },
                )
            }
        }

        val members = currentBase?.let { stackMembers[it.id] }
        AnimatedVisibility(
            visible = chrome && members != null && members.size > 1,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier.align(Alignment.BottomCenter),
        ) {
            if (members != null && currentBase != null) {
                StackStrip(
                    members = members,
                    selectedId = current?.id,
                    onSelect = { stackChoice[currentBase.id] = it },
                )
            }
        }

        AnimatedVisibility(
            visible = chrome,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier.align(Alignment.TopCenter),
        ) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .background(Color(0x66000000))
                    .statusBarsPadding()
                    .padding(horizontal = 4.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val tint = IconButtonDefaults.iconButtonColors(contentColor = Color.White)
                IconButton(onBack, colors = tint) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") }
                Box(Modifier.weight(1f))
                if (current != null && current.unreachable(app.connection.offline)) {
                    // a grey tile of a photo only the server has, seen while offline: there is nothing to act on, but the phone's copy
                    // of it, when it has one, can be shared
                    currentOnPhone?.let { copy ->
                        IconButton({
                            shareUris(context, listOf(Uri.parse(copy.localUri)), listOf(if (copy.isVideo) "video/*" else "image/*"))
                        }, colors = tint) { Icon(Icons.Filled.Share, "Share") }
                    }
                } else if (current != null && app.prefs.readOnlyMode) {
                    // read-only mode: the photo can be looked at and its details read, nothing else
                    if (!current.isLocal) IconButton({ info = true }, colors = tint) { Icon(Icons.Filled.Info, "Info") }
                } else if (current != null) {
                    if (current.isLocal) {
                        val localUri = Uri.parse(current.localUri)
                        IconButton({
                            shareUris(context, listOf(localUri), listOf(if (current.isVideo) "video/*" else "image/*"))
                        }, colors = tint) { Icon(Icons.Filled.Share, "Share") }
                        IconButton({ confirmDelete = true }, colors = tint) { Icon(Icons.Filled.Delete, "Delete") }
                    } else if (kind == SourceKind.Trash) {
                        IconButton({ actions.restore(listOf(current.id)) }, colors = tint) {
                            Icon(Icons.Filled.RestoreFromTrash, "Restore")
                        }
                        IconButton({ confirmDelete = true }, colors = tint) { Icon(Icons.Filled.DeleteForever, "Delete forever") }
                    } else {
                        IconButton({ slideshowDialog = true }, colors = tint) { Icon(Icons.Filled.Slideshow, "Slideshow") }
                        if (kind != SourceKind.Partner) IconButton({ actions.setFavorite(listOf(current.id), !current.isFavorite) }, colors = tint) {
                            Icon(
                                if (current.isFavorite) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder,
                                if (current.isFavorite) "Remove from favorites" else "Favorite",
                            )
                        }
                        // a tap shares with the default quality of Settings > Preferences, a long press asks
                        Box(
                            Modifier
                                .size(48.dp)
                                .clip(androidx.compose.foundation.shape.CircleShape)
                                .combinedClickable(
                                    onClick = {
                                        scope.launch {
                                            working = true
                                            try {
                                                AssetFiles.share(context, listOf(current.id))
                                            } catch (e: Exception) {
                                                snackbar.showSnackbar(e.message ?: "Unable to share")
                                            } finally {
                                                working = false
                                            }
                                        }
                                    },
                                    onLongClick = { chooseShareQuality = true },
                                ),
                            contentAlignment = Alignment.Center,
                        ) { Icon(Icons.Filled.Share, "Share", tint = Color.White) }
                        IconButton({ info = true }, colors = tint) { Icon(Icons.Filled.Info, "Info") }
                        if (kind != SourceKind.Partner) {
                            IconButton({ confirmDelete = true }, colors = tint) { Icon(Icons.Filled.Delete, "Delete") }
                        }
                        if (albumId != null) {
                            IconButton({ activity = true }, colors = tint) { Icon(Icons.Filled.ChatBubbleOutline, "Comments") }
                        }
                        Box {
                            IconButton({ menu = true }, colors = tint) { Icon(Icons.Filled.MoreVert, "More") }
                            DropdownMenu(menu, { menu = false }) {
                                DropdownMenuItem(
                                    text = { Text("Add to album") },
                                    leadingIcon = { Icon(Icons.Filled.PhotoAlbum, null) },
                                    onClick = {
                                        menu = false
                                        pickAlbum = true
                                    },
                                )
                                DropdownMenuItem(
                                    text = { Text("Save to device") },
                                    leadingIcon = { Icon(Icons.Filled.Download, null) },
                                    onClick = {
                                        menu = false
                                        scope.launch {
                                            working = true
                                            try {
                                                AssetFiles.saveToDevice(context, current.id)
                                                snackbar.showSnackbar("Saved to the gallery")
                                            } catch (e: Exception) {
                                                snackbar.showSnackbar(e.message ?: "Unable to save")
                                            } finally {
                                                working = false
                                            }
                                        }
                                    },
                                )
                                val archived = kind == SourceKind.Archive
                                DropdownMenuItem(
                                    text = { Text(if (archived) "Unarchive" else "Archive") },
                                    leadingIcon = {
                                        Icon(if (archived) Icons.Filled.Unarchive else Icons.Filled.Archive, null)
                                    },
                                    onClick = {
                                        menu = false
                                        actions.setArchived(listOf(current.id), !archived)
                                    },
                                )
                                if (kind == SourceKind.Locked) {
                                    DropdownMenuItem(
                                        text = { Text("Remove from locked folder") },
                                        leadingIcon = { Icon(Icons.Filled.LockOpen, null) },
                                        onClick = {
                                            menu = false
                                            actions.setLocked(listOf(current.id), false)
                                        },
                                    )
                                } else if (kind != SourceKind.Partner) {
                                    DropdownMenuItem(
                                        text = { Text("Move to locked folder") },
                                        leadingIcon = { Icon(Icons.Filled.Lock, null) },
                                        onClick = {
                                            menu = false
                                            moveToLocked(listOf(current.id)) {}
                                        },
                                    )
                                }
                                val stackId = currentBase?.stackId
                                if (currentBase != null && stackId != null && currentBase.stackCount > 1) {
                                    DropdownMenuItem(
                                        text = { Text("Unstack") },
                                        leadingIcon = { Icon(Icons.Filled.LayersClear, null) },
                                        onClick = {
                                            menu = false
                                            scope.launch {
                                                runCatching { app.api.deleteStack(stackId) }
                                                    .onSuccess {
                                                        stackMembers.remove(currentBase.id)
                                                        stackChoice.remove(currentBase.id)
                                                        source.refresh()
                                                        snackbar.showSnackbar("Stack removed")
                                                    }
                                                    .onFailure { snackbar.showSnackbar(it.message ?: "Unable to unstack") }
                                            }
                                        },
                                    )
                                    if (current.id != currentBase.id) {
                                        DropdownMenuItem(
                                            text = { Text("Make stack cover") },
                                            leadingIcon = { Icon(Icons.Filled.Layers, null) },
                                            onClick = {
                                                menu = false
                                                scope.launch {
                                                    runCatching { app.api.setStackPrimary(stackId, current.id) }
                                                        .onSuccess {
                                                            stackMembers.remove(currentBase.id)
                                                            stackChoice.remove(currentBase.id)
                                                            source.refresh()
                                                        }
                                                        .onFailure { snackbar.showSnackbar(it.message ?: "Unable to change the cover") }
                                                }
                                            },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // A photo of the user's own on the server can be edited (rotate, crop, auto enhance): the button is in the corner, like the one of
        // Google Photos, and moves up out of the way of the strip of similar photos.
        // A photo that is only on the phone can be edited too: it is sent to the server first, which makes the edited picture.
        // (not while offline: an edit needs the server, so it is off instead of failing after the work)
        val canEdit = current != null && !app.connection.offline && !app.prefs.readOnlyMode && (!current.isLocal || app.session.isLoggedIn) && current.isImage &&
            !current.isTrashed && kind != SourceKind.Trash && kind != SourceKind.Partner &&
            (current.isLocal || current.ownerId == null || current.ownerId == app.session.userId)
        val stripShown = similar != null || (members?.size ?: 0) > 1
        AnimatedVisibility(
            visible = chrome && canEdit && !slideshow && !preparingEdit,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier.align(Alignment.BottomEnd),
        ) {
            androidx.compose.material3.ExtendedFloatingActionButton(
                onClick = {
                    val photo = current ?: return@ExtendedFloatingActionButton
                    if (!photo.isLocal) {
                        editId = photo.id
                        editing = true
                    } else if (photo.remoteId != null) {
                        editId = photo.remoteId
                        editing = true
                    } else {
                        val local = app.backup.localAsset(photo)
                        if (local != null) {
                            preparingEdit = true
                            scope.launch {
                                snackbar.showSnackbar("Uploading the photo to the server to edit it")
                            }
                            scope.launch {
                                try {
                                    editId = app.backup.uploadForEdit(local)
                                    editing = true
                                } catch (e: kotlinx.coroutines.CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    snackbar.currentSnackbarData?.dismiss()
                                    snackbar.showSnackbar(e.message ?: "Unable to upload the photo")
                                } finally {
                                    preparingEdit = false
                                }
                            }
                        }
                    }
                },
                icon = { Icon(Icons.Filled.Edit, null) },
                text = { Text("Edit") },
                containerColor = Color(0xCC202124),
                contentColor = Color.White,
                modifier = Modifier.navigationBarsPadding().padding(end = 16.dp, bottom = if (stripShown) 96.dp else 16.dp),
            )
        }

        // A photo on the phone that the server does not have gets a backup button under the top bar, placed and drawn like the one
        // of Google Photos. One deleted for good on the server may still say it is backed up, so the list of deleted ones is asked too.
        val deletedOnServer = if (current?.isLocal == true) {
            val deleted by app.backup.local.collectPart(current.id) { current.id.removePrefix("local:") in it.deletedKeys }
            deleted
        } else {
            false
        }
        val canBackUp = current != null && current.isLocal && app.session.isLoggedIn && !app.connection.offline && !app.prefs.readOnlyMode &&
            (deletedOnServer || current.backedUp != true)
        AnimatedVisibility(
            visible = chrome && canBackUp && !slideshow,
            enter = fadeIn(),
            exit = fadeOut(),
            // the top bar is 56 dp high below the status bar
            modifier = Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(top = 72.dp),
        ) {
            androidx.compose.material3.Surface(
                onClick = {
                    val photo = current ?: return@Surface
                    if (deletedOnServer) actions.backUpAgain(photo) else actions.uploadLocal(listOf(photo))
                },
                shape = androidx.compose.foundation.shape.CircleShape,
                color = Color(0xFF1F2024),
                contentColor = Color(0xFFA8C7FA),
            ) {
                Row(Modifier.height(32.dp).padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.CloudUpload, null, Modifier.size(18.dp))
                    Text(
                        if (deletedOnServer) "Back up again" else "Back up now",
                        Modifier.padding(start = 8.dp),
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            }
        }

        if (working || preparingEdit) {
            CenterLoading(Modifier.align(Alignment.Center))
        }

        SnackbarHost(
            snackbar,
            Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding(),
        )
    }

    if (slideshowDialog) {
        SlideshowDialog(
            onStart = {
                slideshowDialog = false
                chrome = false
                slideshow = true
            },
            onDismiss = { slideshowDialog = false },
        )
    }

    if (activity && current != null && albumId != null) {
        ActivitySheet(albumId, current.id, onDismiss = { activity = false })
    }

    if (info && current != null) {
        InfoSheet(current.id, onDismiss = { info = false })
    }

    val editingId = editId
    if (editing && current != null && editingId != null) {
        val edited = current
        PhotoEditor(
            editingId,
            onDismiss = { editing = false },
            onApplied = {
                editing = false
                scope.launch {
                    if (edited.isLocal) {
                        // the grid shows the server's copy of a photo that was sent: it comes with the edit
                        runCatching { source.refresh() }
                        return@launch
                    }
                    // The server makes new thumbnails and bumps the photo's update time: that time is part of the address of the pictures, so with it
                    // updated here (and any copy of the old ones forgotten) the viewer and the grid load the edited look.
                    runCatching { app.api.asset(edited.id) }.onSuccess { dto ->
                        val loader = SingletonImageLoader.get(context)
                        listOf(app.api.thumbnailUrl(edited.id, edited.version), app.api.previewUrl(edited.id, edited.version)).forEach { loader.diskCache?.remove(it) }
                        loader.memoryCache?.clear()
                        source.update(edited.id) { it.copy(version = dto.updatedAt ?: it.version) }
                    }
                    runCatching { source.refresh() } // the shape of the photo may have changed (crop, rotation)
                }
            },
        )
    }

    if (pickAlbum && current != null) {
        AlbumPickerDialog(
            onDismiss = { pickAlbum = false },
            onPick = {
                pickAlbum = false
                actions.addToAlbum(it, listOf(current.id))
            },
            onCreate = {
                pickAlbum = false
                actions.addToNewAlbum(it, listOf(current.id))
            },
        )
    }

    if (chooseShareQuality && current != null) {
        // long press on Share: pick the quality for this share only
        AlertDialog(
            onDismissRequest = { chooseShareQuality = false },
            title = { Text("Default share quality") },
            text = { Text("Quality used when tapping share. Long press the share button to choose each time.") },
            confirmButton = {
                TextButton({
                    chooseShareQuality = false
                    scope.launch {
                        working = true
                        try {
                            AssetFiles.share(context, listOf(current.id), original = true)
                        } catch (e: Exception) {
                            snackbar.showSnackbar(e.message ?: "Unable to share")
                        } finally {
                            working = false
                        }
                    }
                }) { Text("Use original (large)") }
            },
            dismissButton = {
                TextButton({
                    chooseShareQuality = false
                    scope.launch {
                        working = true
                        try {
                            AssetFiles.share(context, listOf(current.id), original = false)
                        } catch (e: Exception) {
                            snackbar.showSnackbar(e.message ?: "Unable to share")
                        } finally {
                            working = false
                        }
                    }
                }) { Text("Use thumbnail (small)") }
            },
        )
    }

    if (confirmDelete && current != null) {
        val permanent = kind == SourceKind.Trash
        // the file of this phone goes to its bin, the copy on the server to the trash of the server
        val plan = remember(current.id) { planDelete(app, listOf(current)) }
        if (permanent) {
            AlertDialog(
                onDismissRequest = { confirmDelete = false },
                title = { Text("Delete forever?") },
                confirmButton = {
                    TextButton({
                        confirmDelete = false
                        actions.deletePermanently(listOf(current.id))
                    }) { Text("Delete") }
                },
                dismissButton = { TextButton({ confirmDelete = false }) { Text("Cancel") } },
            )
        } else {
            DeleteDialog(plan, onDismiss = { confirmDelete = false }) { chosen ->
                deleteEverywhere(chosen, { confirmDelete = false }) { }
            }
        }
    }
}

/**
 * How opaque the border of a slideshow photo is (1 = solid, 0 = invisible). Partly see-through on purpose: the border is a soft edge
 * that blends with the photo under it and must not stand out more than the photo does.
 */
private const val BORDER_OPACITY = 0.5f

/**
 * The average colour of a picture, at [BORDER_OPACITY], or null when it cannot be read. Only a tiny copy of the picture (16 px) is
 * asked for, so the work is a small decode and the sum of a few hundred pixels, off the main thread. Software bitmap: a hardware
 * one cannot be read.
 */
private suspend fun averageColor(context: Context, model: String): Color? {
    val request = ImageRequest.Builder(context).data(model).size(16, 16).allowHardware(false).build()
    val image = (SingletonImageLoader.get(context).execute(request) as? SuccessResult)?.image ?: return null
    return withContext(Dispatchers.Default) {
        val bitmap = image.toBitmap()
        val count = bitmap.width * bitmap.height
        if (count == 0) return@withContext null
        val pixels = IntArray(count)
        bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
        var red = 0L
        var green = 0L
        var blue = 0L
        for (pixel in pixels) {
            red += (pixel shr 16) and 0xff
            green += (pixel shr 8) and 0xff
            blue += pixel and 0xff
        }
        Color((red / count).toInt(), (green / count).toInt(), (blue / count).toInt()).copy(alpha = BORDER_OPACITY)
    }
}

/**
 * Where a slideshow photo comes from and where it is flicked to, like a carrom disc shot across the board: a spot beyond the left or
 * the right edge of the screen, chosen at random (as a fraction of the screen's width and height, counted from the middle), and a spin
 * in degrees, once for the way in and once for the way out.
 */
private class CarromPath(val fromX: Float, val fromY: Float, val fromTurn: Float, val toX: Float, val toY: Float, val toTurn: Float) {
    companion object {
        fun random(): CarromPath {
            val from = edge()
            val to = edge()
            return CarromPath(from.first, from.second, turn(), to.first, to.second, turn())
        }

        // beyond the left or the right edge (chosen at random), so the photo (and its shadow and tilt) is off the screen, and a little
        // higher or lower than the middle
        private fun edge(): Pair<Float, Float> {
            val along = Random.nextFloat() * 0.5f - 0.25f
            return (if (Random.nextBoolean()) -1.25f else 1.25f) to along
        }

        // 10 to 20 degrees, to the left or to the right
        private fun turn() = (if (Random.nextBoolean()) 1f else -1f) * (10f + Random.nextFloat() * 10f)
    }
}

/** The picture that the slideshow shows behind a photo: the thumbnail of the photo, or the file on this phone. */
@Composable
private fun slideshowThumbnail(item: AssetItem): String {
    val app = LocalContext.current.app
    val remote = app.remoteImageId(item)
    return remote?.let { app.api.thumbnailUrl(it) } ?: item.localUri ?: app.api.thumbnailUrl(item.id, item.version)
}

/**
 * The background of the slideshow: the thumbnails of [items], blurred, filling the screen. Later ones are drawn over earlier ones, and
 * the last one is only [fade] (0 to 1) visible, so the next background fades in over the old one, which stays at full strength
 * underneath: the screen never goes dark between two photos. [onReady] is told when a picture has loaded.
 */
@Composable
private fun SlideshowBackdrop(items: List<AssetItem>, fade: () -> Float, onReady: (String) -> Unit) {
    Box(Modifier.fillMaxSize()) {
        for (item in items) {
            // keyed, so the layer that was fading in stays as it is when the one under it is removed
            key(item.id) {
                val top = item === items.last()
                AsyncImage(
                    model = slideshowThumbnail(item),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier
                        .fillMaxSize()
                        .graphicsLayer { alpha = if (top) fade() else 1f }
                        .blur(40.dp),
                    onSuccess = { onReady(item.id) },
                    // a picture that cannot be loaded must not hold the fade back
                    onError = { onReady(item.id) },
                )
            }
        }
    }
}

/**
 * The frame a slideshow photo or video sits in, with [id] as its identity and the shape [ratio] (width / height): 12 dp rounded
 * corners, a 2 dp border in the average colour of the picture [borderModel], partly see-through, and a shadow, with 20 dp of room to
 * the left and right. The blurred background behind it is not part of it, see [SlideshowBackdrop].
 *
 * The frame is off the screen until [arrived] turns on. Then it is flicked in from the left or the right, at random, like a carrom
 * disc: fast at first, gliding to a stop in the middle with a little spin and a small settle. When [arrived] turns off again it is
 * flicked away to the left or the right, at random, speeding up as it goes.
 */
@Composable
private fun CarromFrame(id: String, ratio: Float, borderModel: String, arrived: Boolean, content: @Composable BoxScope.() -> Unit) {
    val screen = LocalWindowInfo.current.containerSize
    val enter = remember(id) { Animatable(0f) }
    val exit = remember(id) { Animatable(0f) }
    var path by remember(id) { mutableStateOf(CarromPath.random()) }
    LaunchedEffect(arrived) {
        if (arrived) {
            path = CarromPath.random()
            exit.snapTo(0f)
            enter.snapTo(0f)
            enter.animateTo(1f, tween(PHOTO_IN_MS, easing = CARROM_GLIDE))
        } else if (enter.value > 0f && exit.value == 0f) {
            exit.animateTo(1f, tween(PHOTO_OUT_MS, easing = FastOutLinearInEasing))
        }
    }
    // The border takes the average colour of the picture. It is worked out while the page waits off screen (the pager composes the next
    // one early), and fades in once it is known.
    val context = LocalContext.current
    var average by remember(id) { mutableStateOf<Color?>(null) }
    LaunchedEffect(id, borderModel) { average = averageColor(context, borderModel) }
    val borderColor by animateColorAsState(average ?: Color.Transparent, tween(400), label = "slideshow border")
    Box(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().padding(horizontal = 20.dp), contentAlignment = Alignment.Center) {
            val corners = RoundedCornerShape(12.dp)
            Box(
                Modifier
                    .aspectRatio(ratio)
                    // the glide: read while drawing, so a moving photo does not recompose anything. The shadow below is drawn inside
                    // this layer, so it travels with the photo
                    .graphicsLayer {
                        val coming = 1f - enter.value
                        val going = exit.value
                        translationX = (coming * path.fromX + going * path.toX) * screen.width
                        translationY = (coming * path.fromY + going * path.toY) * screen.height
                        rotationZ = coming * path.fromTurn + going * path.toTurn
                    }
                    // the platform's own elevation shadow is too faint on a bright background, so this one is drawn by hand
                    .dropShadow(corners, Shadow(radius = 24.dp, spread = 2.dp, color = Color.Black, alpha = 0.55f, offset = DpOffset(0.dp, 8.dp)))
                    .clip(corners)
                    .border(2.dp, borderColor, corners),
                content = content,
            )
        }
    }
}

/** A photo in the slideshow, in its [CarromFrame]. */
@Composable
private fun SlideshowPhoto(item: AssetItem, thumbnail: String, preview: String, arrived: Boolean) {
    // The rounded corners and the shadow have to follow the photo, so the frame takes its shape: what the server reported until the thumbnail is
    // loaded, then the size of the loaded picture (device photos and some assets have no usable size before that).
    var ratio by remember(item.id) { mutableStateOf(item.ratio.toFloat().coerceIn(0.2f, 5f)) }
    var loaded by remember(item.id) { mutableStateOf(false) }
    val onLoaded = { state: coil3.compose.AsyncImagePainter.State.Success ->
        loaded = true
        val size = state.painter.intrinsicSize
        if (size.width > 0f && size.height > 0f) {
            val shape = (size.width / size.height).coerceIn(0.2f, 5f)
            if (kotlin.math.abs(shape - ratio) > 0.01f) ratio = shape
        }
    }
    CarromFrame(item.id, ratio, thumbnail, arrived) {
        // the thumbnail is in the cache already, so something shows while the larger preview loads
        AsyncImage(
            model = thumbnail,
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
            onSuccess = onLoaded,
        )
        AsyncImage(
            model = preview,
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
            onSuccess = onLoaded,
        )
    }
}

@Composable
private fun ImagePage(item: AssetItem, onTap: () -> Unit, slideshow: Boolean = false, photoOn: Boolean = true, onNavigate: (Int) -> Unit = {}) {
    val api = LocalContext.current.app.api
    val prefs = LocalContext.current.app.prefs
    // the picture did not load (the server answered with an error, or could not be reached): a message says so in the popup
    var failed by remember(item.id) { mutableStateOf(false) }
    // the full file loaded on top of the preview: the photo is there, whatever became of the preview
    var originalShown by remember(item.id) { mutableStateOf(false) }
    val remote = LocalContext.current.app.remoteImageId(item)
    val liveId = item.livePhotoVideoId
    var playingLive by remember(item.id) { mutableStateOf(false) }

    val thumbnail = remote?.let { api.thumbnailUrl(it) } ?: item.localUri ?: api.thumbnailUrl(item.id, item.version)
    val preview = remote?.let { api.previewUrl(it) } ?: item.localUri ?: api.previewUrl(item.id, item.version)

    Box(Modifier.fillMaxSize()) {
        ZoomableBox(onTap = onTap, onLongPress = { if (liveId != null) playingLive = true }, onNavigate = onNavigate) {
            if (slideshow) {
                SlideshowPhoto(item, thumbnail, preview, arrived = photoOn)
            } else {
                Box(Modifier.fillMaxSize()) {
                    // the thumbnail is in the cache already, so something shows while the larger preview loads
                    AsyncImage(
                        model = thumbnail,
                        contentDescription = null,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.fillMaxSize(),
                    )
                    AsyncImage(
                        model = preview,
                        contentDescription = null,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.fillMaxSize(),
                        onSuccess = { failed = false },
                        onError = { failed = true },
                    )
                    // the full file on top, when the user asked for it (the preview stays visible if it cannot be decoded)
                    if (prefs.loadOriginalImage && item.localUri == null) {
                        AsyncImage(
                            model = api.originalUrl(item.id),
                            contentDescription = null,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.fillMaxSize(),
                            onSuccess = { originalShown = true },
                        )
                    }
                }
            }
        }
        if (failed && !originalShown && !slideshow) LoadError("This photo could not be loaded.")
        if (liveId != null) {
            if (playingLive) LivePhotoPlayer(api.videoUrl(liveId), onEnded = { playingLive = false })
            Row(
                Modifier
                    .align(Alignment.TopStart)
                    .statusBarsPadding()
                    .padding(start = 12.dp, top = 60.dp)
                    .clip(RoundedCornerShape(50))
                    .background(Color(0x66000000))
                    .clickable { playingLive = !playingLive }
                    .padding(horizontal = 10.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Filled.MotionPhotosOn, null, tint = Color.White, modifier = Modifier.size(16.dp))
                Text(" LIVE", color = Color.White, style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}

/** Plays the short clip of a live photo over its still image, once. */
@androidx.annotation.OptIn(UnstableApi::class)
@Composable
internal fun LivePhotoPlayer(url: String, onEnded: () -> Unit) {
    val context = LocalContext.current
    val api = context.app.api
    val player = remember(url) {
        ExoPlayer.Builder(context)
            .setMediaSourceFactory(DefaultMediaSourceFactory(OkHttpDataSource.Factory(api.client)))
            .build()
            .apply {
                setMediaItem(MediaItem.fromUri(url))
                playWhenReady = true
                prepare()
            }
    }
    DisposableEffect(player) {
        val listener = object : androidx.media3.common.Player.Listener {
            override fun onPlaybackStateChanged(state: Int) {
                if (state == androidx.media3.common.Player.STATE_ENDED) onEnded()
            }

            override fun onPlayerError(error: androidx.media3.common.PlaybackException) = onEnded()
        }
        player.addListener(listener)
        onDispose {
            player.removeListener(listener)
            player.release()
        }
    }
    AndroidView(
        factory = {
            PlayerView(it).apply {
                this.player = player
                useController = false
                setBackgroundColor(android.graphics.Color.BLACK)
            }
        },
        modifier = Modifier.fillMaxSize(),
    )
}

@Composable
private fun StackStrip(members: List<AssetItem>, selectedId: String?, onSelect: (AssetItem) -> Unit) {
    val api = LocalContext.current.app.api
    LazyRow(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color(0x66000000))
            .navigationBarsPadding()
            .padding(vertical = 8.dp),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 12.dp),
        horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(6.dp),
    ) {
        items(members, key = { it.id }) { member ->
            val selected = member.id == selectedId
            Box(
                Modifier
                    .size(56.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .then(if (selected) Modifier.border(2.dp, Color.White, RoundedCornerShape(8.dp)) else Modifier)
                    .clickable { onSelect(member) },
            ) {
                AsyncImage(
                    model = api.thumbnailUrl(member.id, member.version),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }
    }
}

@Composable
private fun ZoomableBox(
    onTap: () -> Unit,
    onLongPress: () -> Unit = {},
    onNavigate: (Int) -> Unit = {},
    content: @Composable () -> Unit,
) {
    val tapToNavigate = LocalContext.current.app.prefs.tapToNavigate
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    var size by remember { mutableStateOf(IntSize.Zero) }

    fun clamp(value: Offset, forScale: Float): Offset {
        val maxX = size.width * (forScale - 1) / 2f
        val maxY = size.height * (forScale - 1) / 2f
        return Offset(value.x.coerceIn(-maxX, maxX), value.y.coerceIn(-maxY, maxY))
    }

    Box(
        Modifier
            .fillMaxSize()
            .onSizeChanged { size = it }
            .pointerInput(Unit) {
                detectTapGestures(
                    onTap = { tap ->
                        // with tap to navigate the left and right quarters turn the page, the middle toggles the controls
                        when {
                            !tapToNavigate || scale > 1.02f || size.width == 0 -> onTap()
                            tap.x < size.width / 4f -> onNavigate(-1)
                            tap.x > size.width * 3f / 4f -> onNavigate(1)
                            else -> onTap()
                        }
                    },
                    onLongPress = { onLongPress() },
                    onDoubleTap = { tap ->
                        if (scale > 1f) {
                            scale = 1f
                            offset = Offset.Zero
                        } else {
                            val center = Offset(size.width / 2f, size.height / 2f)
                            scale = 2.5f
                            offset = clamp((tap - center) * (1 - scale), scale)
                        }
                    },
                )
            }
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    do {
                        val event = awaitPointerEvent()
                        val pressed = event.changes.count { it.pressed }
                        if (pressed > 1 || scale > 1f) {
                            val zoom = event.calculateZoom()
                            val pan = event.calculatePan()
                            val centroid = event.calculateCentroid(useCurrent = false)
                            val newScale = (scale * zoom).coerceIn(1f, 6f)
                            val factor = newScale / scale
                            val center = Offset(size.width / 2f, size.height / 2f)
                            val around = if (centroid.isSpecified) centroid - center else Offset.Zero
                            offset = clamp(around * (1 - factor) + offset * factor + pan, newScale)
                            scale = newScale
                            event.changes.forEach { if (it.positionChanged()) it.consume() }
                        }
                    } while (event.changes.any { it.pressed })
                    if (scale < 1.02f) {
                        scale = 1f
                        offset = Offset.Zero
                    }
                }
            },
    ) {
        Box(
            Modifier
                .fillMaxSize()
                .graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                    translationX = offset.x
                    translationY = offset.y
                },
        ) { content() }
    }
}


/**
 * What the player's controls talk to. Every page has a player of its own with one video in it, so the previous / next buttons
 * of the controls had nothing to skip to and did nothing. Here they move the pager to the picture or video next to this one,
 * and are greyed out at the ends of the list ([hasPrevious] / [hasNext]).
 */
@androidx.annotation.OptIn(UnstableApi::class)
private class PagerSkipPlayer(
    player: Player,
    private val hasPrevious: Boolean,
    private val hasNext: Boolean,
    private val onSkip: (step: Int) -> Unit,
) : ForwardingPlayer(player) {
    override fun getAvailableCommands(): Player.Commands = super.getAvailableCommands().buildUpon()
        .addIf(Player.COMMAND_SEEK_TO_PREVIOUS, hasPrevious)
        .addIf(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM, hasPrevious)
        .addIf(Player.COMMAND_SEEK_TO_NEXT, hasNext)
        .addIf(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, hasNext)
        .build()

    override fun isCommandAvailable(command: Int): Boolean = availableCommands.contains(command)

    override fun seekToPrevious() = if (hasPrevious) onSkip(-1) else super.seekToPrevious()

    override fun seekToPreviousMediaItem() = seekToPrevious()

    override fun seekToNext() {
        if (hasNext) onSkip(1)
    }

    override fun seekToNextMediaItem() = seekToNext()
}

@androidx.annotation.OptIn(UnstableApi::class)
@Composable
private fun VideoPage(
    item: AssetItem,
    active: Boolean,
    slideshow: Boolean,
    onTap: () -> Unit,
    onEnded: () -> Unit,
    hasPrevious: Boolean,
    hasNext: Boolean,
    onSkip: (step: Int) -> Unit,
    /** Slideshow only: whether the video is in the middle of the screen (it glides in when this turns on and is flicked away when it turns off). */
    photoOn: Boolean = true,
    /** Slideshow only: the video waits, paused at its start, until this turns on. */
    playing: Boolean = true,
    /** Slideshow only: the video plays on a TV, not here. */
    onTv: Boolean = false,
) {
    val prefs = LocalContext.current.app.prefs
    val context = LocalContext.current
    val api = context.app.api
    // the picture shown until the video plays: a file on this phone supplies its own, the server is not asked for it
    val poster = item.localUri ?: api.previewUrl(item.id, item.version)

    if (!active && slideshow) {
        // a neighbour of the page on screen, hidden: the player starts when the page is settled on
        Box(Modifier.fillMaxSize())
        return
    }
    if (slideshow && onTv) {
        // The video plays on the TV. Here the frame only shows what is on it, and no player is made: nothing is loaded for nothing.
        val thumbnail = slideshowThumbnail(item)
        Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures(onTap = { onTap() }) }) {
            CarromFrame(item.id, item.ratio.toFloat().coerceIn(0.2f, 5f), thumbnail, photoOn) {
                AsyncImage(
                    model = thumbnail,
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
                Icon(
                    Icons.Filled.CastConnected,
                    null,
                    tint = Color.White,
                    modifier = Modifier.align(Alignment.TopEnd).padding(10.dp).size(24.dp),
                )
            }
        }
        return
    }
    if (!active) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            AsyncImage(
                model = poster,
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize(),
            )
            // no play button in a slideshow: the video starts by itself once it has faded in
            if (!slideshow) Icon(Icons.Filled.PlayCircle, null, tint = Color.White, modifier = Modifier.size(64.dp))
        }
        return
    }

    // A video of the server plays through its real-time transcoding when the admin turned that on: smaller, and converted while
    // it plays. The answer is remembered by the api, so it is known at once after the first video. A video on this phone, and
    // "load original video" in the settings, skip it.
    val fromServer = item.localUri == null && !prefs.loadOriginalVideo
    var transcoding by remember(fromServer) { mutableStateOf(if (fromServer) api.cachedRealtimeTranscoding() else false) }
    LaunchedEffect(fromServer) { if (fromServer && transcoding == null) transcoding = api.realtimeTranscoding() }
    if (transcoding == null) {
        // asking the server whether it offers a smaller video: a moment, and the video must not start as the big original first
        if (slideshow) {
            CenterLoading()
            return
        }
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            AsyncImage(
                model = poster,
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize(),
            )
            CircularProgressIndicator(color = Color.White)
        }
        return
    }
    val streaming = transcoding == true

    val player = remember(item.id, streaming) {
        ExoPlayer.Builder(context)
            .setMediaSourceFactory(
                if (item.isLocal) DefaultMediaSourceFactory(context) else DefaultMediaSourceFactory(OkHttpDataSource.Factory(api.client)),
            )
            .apply {
                if (streaming) {
                    // A video the server converts while it plays (real-time transcoding) waits for the admin's choice of seconds (System
                    // settings > FFmpeg > Buffer before playing, 5 to 30, 20 unless changed) before it starts and again after it ran dry.
                    // The server (a Raspberry Pi) converts only a little faster than the video plays, so one wait up front replaces a
                    // stop at the end of every 6 s segment. The web app waits for the same. ExoPlayer's 50 s of look-ahead stays.
                    val startMs = api.streamBufferMs()
                    setLoadControl(
                        DefaultLoadControl.Builder()
                            .setBufferDurationsMs(
                                DefaultLoadControl.DEFAULT_MIN_BUFFER_MS,
                                DefaultLoadControl.DEFAULT_MAX_BUFFER_MS,
                                startMs,
                                startMs,
                            )
                            .build(),
                    )
                }
            }
            .build()
            .apply {
                setMediaItem(
                    MediaItem.fromUri(
                        item.localUri ?: when {
                            prefs.loadOriginalVideo -> api.originalUrl(item.id)
                            streaming -> api.streamUrl(item.id)
                            else -> api.videoUrl(item.id)
                        },
                    ),
                )
                repeatMode = if (prefs.loopVideo) androidx.media3.common.Player.REPEAT_MODE_ONE else androidx.media3.common.Player.REPEAT_MODE_OFF
                // in a slideshow it waits for the frame to arrive
                playWhenReady = prefs.autoPlayVideo && !slideshow
                prepare()
            }
    }
    // true from prepare() until the first frame is ready, and again whenever playback stalls to refill the buffer
    var buffering by remember(player) { mutableStateOf(player.playbackState == androidx.media3.common.Player.STATE_BUFFERING) }
    // until then the preview stays on top of the player, so the page does not go black between the preview and the first frame
    var firstFrame by remember(player) { mutableStateOf(false) }
    // the video could not be played (after the fall back to the original, for a video of the server): a message says so in the popup
    var playFailed by remember(player) { mutableStateOf(false) }
    // the shape of the frame in a slideshow: what the server reported until the player knows the size of the video
    var videoRatio by remember(item.id) { mutableStateOf(item.ratio.toFloat().coerceIn(0.2f, 5f)) }
    val slideshowNow by rememberUpdatedState(slideshow)
    val onEndedNow by rememberUpdatedState(onEnded)
    DisposableEffect(player) {
        var fellBack = false
        val listener = object : androidx.media3.common.Player.Listener {
            override fun onPlaybackStateChanged(state: Int) {
                buffering = state == androidx.media3.common.Player.STATE_BUFFERING
                if (state == androidx.media3.common.Player.STATE_ENDED && slideshowNow) onEndedNow()
            }

            override fun onRenderedFirstFrame() {
                firstFrame = true
            }

            override fun onVideoSizeChanged(videoSize: androidx.media3.common.VideoSize) {
                if (videoSize.width > 0 && videoSize.height > 0) {
                    videoRatio = (videoSize.width * videoSize.pixelWidthHeightRatio / videoSize.height).coerceIn(0.2f, 5f)
                }
            }

            override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                // The stream failed: the server plays this video as it is (it answers 404 for a video that is small enough) or
                // could not convert it. Play the original instead, from where the stream was.
                if (streaming && !fellBack) {
                    fellBack = true
                    player.setMediaItem(MediaItem.fromUri(api.videoUrl(item.id)), player.currentPosition)
                    player.prepare()
                    return
                }
                buffering = false
                playFailed = true
                // a video that cannot play must not stall the slideshow
                if (slideshowNow) onEndedNow()
            }
        }
        player.addListener(listener)
        onDispose {
            player.removeListener(listener)
            player.release()
        }
    }
    LaunchedEffect(player, slideshow) {
        if (slideshow) {
            // the slideshow plays a video once, from its start, whatever the loop and autoplay settings say; it waits for the frame to arrive
            player.repeatMode = androidx.media3.common.Player.REPEAT_MODE_OFF
            player.playWhenReady = false
            player.seekTo(0)
        } else {
            player.repeatMode = if (prefs.loopVideo) androidx.media3.common.Player.REPEAT_MODE_ONE else androidx.media3.common.Player.REPEAT_MODE_OFF
        }
    }
    LaunchedEffect(player, slideshow, playing) {
        if (slideshow && playing) {
            // and it moves on when it ends
            player.playWhenReady = true
            if (player.playbackState == androidx.media3.common.Player.STATE_ENDED) onEndedNow()
        }
    }

    val onSkipNow by rememberUpdatedState(onSkip)
    val controlsPlayer = remember(player, hasPrevious, hasNext) { PagerSkipPlayer(player, hasPrevious, hasNext) { onSkipNow(it) } }

    if (slideshow) {
        // In the same frame as a photo, and flicked in and out the same way. The video is drawn on a texture, not on the usual surface:
        // a surface is a separate layer on the screen that cannot be tilted, faded or given rounded corners with the rest of the frame.
        val thumbnail = slideshowThumbnail(item)
        Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures(onTap = { onTap() }) }) {
            CarromFrame(item.id, videoRatio, thumbnail, photoOn) {
                AndroidView(
                    factory = { TextureView(it) },
                    update = { view -> player.setVideoTextureView(view) },
                    modifier = Modifier.fillMaxSize(),
                )
                // until the first frame, the thumbnail covers the empty texture
                if (!firstFrame) {
                    AsyncImage(
                        model = thumbnail,
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
                if (buffering && playing) CenterLoading()
            }
        }
        return
    }

    Box(Modifier.fillMaxSize()) {
        AndroidView(
            factory = { PlayerView(it).apply { this.player = controlsPlayer; setBackgroundColor(android.graphics.Color.BLACK) } },
            // the player's own controls (they pop up when a video ends) would show through the fade to the next page
            update = {
                it.player = controlsPlayer
                it.useController = !slideshow
            },
            modifier = Modifier.fillMaxSize(),
        )
        if (!firstFrame) {
            AsyncImage(
                model = poster,
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize(),
            )
        }
        if (buffering) CenterLoading()
        if (playFailed) LoadError("This video could not be played.")
    }
}

/** A short message in the middle of the popup, on a dark pill so it reads over a picture: the photo or video could not be loaded. */
@Composable
private fun LoadError(text: String) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Text(
            text,
            color = Color.White,
            textAlign = TextAlign.Center,
            modifier = Modifier
                .background(Color(0xAA000000), RoundedCornerShape(12.dp))
                .padding(horizontal = 20.dp, vertical = 12.dp),
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun InfoSheet(id: String, onDismiss: () -> Unit, onEdited: () -> Unit = {}) {
    val app = LocalContext.current.app
    val api = app.api
    var asset by remember(id) { mutableStateOf<AssetDto?>(null) }
    var error by remember(id) { mutableStateOf<String?>(null) }
    var reload by remember { mutableStateOf(0) }
    var editDetails by remember { mutableStateOf(false) }
    LaunchedEffect(id, reload) {
        try {
            asset = api.asset(id)
        } catch (e: Exception) {
            error = e.message ?: "Unable to load the details"
        }
    }

    asset?.let { dto ->
        if (editDetails) {
            EditDetailsDialog(dto, onDismiss = { editDetails = false }, onSaved = { editDetails = false; reload++; onEdited() })
        }
    }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp)
                .padding(bottom = 32.dp),
        ) {
            val dto = asset
            when {
                dto != null -> {
                    Text(dto.originalFileName, style = MaterialTheme.typography.titleMedium)
                    val exif = dto.exifInfo
                    InfoRow("Taken", formatDate(exif?.dateTimeOriginal ?: dto.fileCreatedAt))
                    InfoRow(
                        "Size",
                        listOfNotNull(
                            exif?.fileSizeInByte?.let(::formatBytes),
                            (dto.width ?: exif?.exifImageWidth)?.let { w -> (dto.height ?: exif?.exifImageHeight)?.let { "$w × $it" } },
                        ).joinToString(" · ").ifBlank { null },
                    )
                    InfoRow("Camera", listOfNotNull(exif?.make, exif?.model).joinToString(" ").ifBlank { null })
                    InfoRow("Lens", exif?.lensModel)
                    InfoRow(
                        "Exposure",
                        listOfNotNull(
                            exif?.fNumber?.let { "ƒ/$it" },
                            exif?.exposureTime?.let { "$it s" },
                            exif?.focalLength?.let { "$it mm" },
                            exif?.iso?.takeIf { it > 0 }?.let { "ISO $it" },
                        ).joinToString("  ").ifBlank { null },
                    )
                    InfoRow("Place", listOfNotNull(exif?.city, exif?.state, exif?.country).joinToString(", ").ifBlank { null })
                    InfoRow("People", dto.people.mapNotNull { it.name.ifBlank { null } }.joinToString(", ").ifBlank { null })
                    InfoRow("Description", exif?.description?.ifBlank { null })
                    if (app.prefs.troubleshooting) {
                        // Settings > Advanced > Troubleshooting
                        InfoRow("Asset ID", dto.id)
                        InfoRow("Type", dto.type)
                        InfoRow("Mime type", dto.originalMimeType)
                        InfoRow("Owner ID", dto.ownerId)
                    }
                    if (dto.ownerId == null || dto.ownerId == app.session.userId) {
                        Row(Modifier.padding(top = 8.dp)) {
                            TextButton({ editDetails = true }) { Text("Edit details") }
                        }
                    }
                }

                error != null -> Text(error!!, color = MaterialTheme.colorScheme.error)
                else -> CenterLoading(Modifier.size(64.dp))
            }
        }
    }
}

@Composable
private fun InfoRow(label: String, value: String?) {
    if (value.isNullOrBlank()) return
    Column(Modifier.padding(top = 12.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.bodyLarge)
    }
}

private fun formatDate(value: String?): String? = value?.let {
    runCatching {
        OffsetDateTime.parse(it).atZoneSameInstant(java.time.ZoneId.systemDefault())
            .format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withLocale(Locale.getDefault()))
    }.getOrDefault(it)
}

private fun formatBytes(bytes: Long): String {
    if (bytes < 1024) return "$bytes B"
    val units = listOf("KB", "MB", "GB", "TB")
    var value = bytes.toDouble()
    var unit = -1
    while (value >= 1024 && unit < units.lastIndex) {
        value /= 1024
        unit++
    }
    return "%.1f %s".format(value, units[unit])
}
