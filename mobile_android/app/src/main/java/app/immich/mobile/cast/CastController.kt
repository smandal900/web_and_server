package app.immich.mobile.cast

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.mediarouter.media.MediaRouteSelector
import androidx.mediarouter.media.MediaRouter
import app.immich.mobile.data.AppLog
import app.immich.mobile.data.AssetItem
import app.immich.mobile.data.ImmichApi
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaStatus
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.cast.framework.media.RemoteMediaClient
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import java.net.InetAddress
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** A TV (or other Cast device) that was found on the network. */
class Tv(val id: String, val name: String)

/** How a video that was sent to the TV went. */
enum class CastPlay {
    /** It played to its end. */
    Finished,

    /** The TV never started it: it cannot play this address (for example a video that has to be converted first). */
    NotStarted,

    /** It started and then stopped for another reason: the TV lost the connection, or could not go on. */
    Stopped,
}

/**
 * Plays the slideshow on a TV with Chromecast. The TV runs Google's default media receiver, which shows a picture or plays a video
 * from an address, so the phone sends it one after the other and waits for each video to end. The TV loads them from the phone
 * ([CastRelay]), which fetches them from the server; only pictures and videos that the server has can be sent.
 *
 * Everything here runs on the main thread, as the Cast framework wants. What the screens show ([tvs], [connectedTo], [connecting])
 * is observable.
 */
class CastController(private val app: Application) {
    /** Whether this phone can cast at all: it needs Google Play services. */
    val available: Boolean = runCatching {
        GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(app) == ConnectionResult.SUCCESS
    }.getOrDefault(false)

    /** The devices found while [startDiscovery] is on. */
    var tvs by mutableStateOf<List<Tv>>(emptyList())
        private set

    /** The name of the TV that is connected, or null. */
    var connectedTo by mutableStateOf<String?>(null)
        private set

    /** The id of the TV that is being connected, or null. */
    var connecting by mutableStateOf<String?>(null)
        private set

    private var castContext: CastContext? = null
    private var starting = false
    private val router: MediaRouter by lazy { MediaRouter.getInstance(app) }
    private val selector: MediaRouteSelector = MediaRouteSelector.Builder()
        .addControlCategory(CastMediaControlIntent.categoryForCast(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID))
        .build()

    // ---- Finding and connecting to a TV -------------------------------------------------------------------------

    private val routerCallback = object : MediaRouter.Callback() {
        override fun onRouteAdded(router: MediaRouter, route: MediaRouter.RouteInfo) = refresh()
        override fun onRouteRemoved(router: MediaRouter, route: MediaRouter.RouteInfo) = refresh()
        override fun onRouteChanged(router: MediaRouter, route: MediaRouter.RouteInfo) = refresh()
    }

    private fun refresh() {
        tvs = router.routes
            .filter { it.isEnabled && !it.isDefault && it.matchesSelector(selector) }
            .map { Tv(it.id, it.name) }
    }

    /** Starts the Cast framework, which listens for the TV being chosen. Safe to call again. */
    fun start() {
        if (!available || castContext != null || starting) return
        starting = true
        runCatching {
            CastContext.getSharedInstance(app, ContextCompat.getMainExecutor(app))
                .addOnSuccessListener { context ->
                    castContext = context
                    context.sessionManager.addSessionManagerListener(sessionListener, CastSession::class.java)
                    context.sessionManager.currentCastSession?.let { attach(it) }
                }
                .addOnFailureListener {
                    starting = false
                    AppLog.w("Cast", "The Cast framework could not start", it)
                }
        }.onFailure {
            starting = false
            AppLog.w("Cast", "The Cast framework could not start", it)
        }
    }

    /** Looks for TVs on the network, until [stopDiscovery]. */
    fun startDiscovery() {
        if (!available) return
        start()
        router.addCallback(selector, routerCallback, MediaRouter.CALLBACK_FLAG_REQUEST_DISCOVERY)
        refresh()
    }

    fun stopDiscovery() {
        if (available) router.removeCallback(routerCallback)
    }

    /** Connects to [tv]. [connectedTo] shows the name when it worked. */
    fun connect(tv: Tv) {
        val route = router.routes.firstOrNull { it.id == tv.id } ?: return
        start()
        connecting = tv.id
        router.selectRoute(route)
    }

    /** Ends the connection: the TV goes back to what it showed before. */
    fun disconnect() {
        pending?.done?.complete(CastPlay.Stopped)
        relay?.stop()
        if (castContext?.sessionManager?.currentCastSession != null) castContext?.sessionManager?.endCurrentSession(true)
        if (available && connectedTo != null) router.unselect(MediaRouter.UNSELECT_REASON_STOPPED)
        connectedTo = null
        connecting = null
    }

    private val sessionListener = object : SessionManagerListener<CastSession> {
        override fun onSessionStarting(session: CastSession) {}
        override fun onSessionStarted(session: CastSession, sessionId: String) = attach(session)
        override fun onSessionStartFailed(session: CastSession, error: Int) {
            AppLog.w("Cast", "Connecting to the TV failed ($error)")
            detach()
        }
        override fun onSessionEnding(session: CastSession) {}
        override fun onSessionEnded(session: CastSession, error: Int) = detach()
        override fun onSessionResuming(session: CastSession, sessionId: String) {}
        override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) = attach(session)
        override fun onSessionResumeFailed(session: CastSession, error: Int) = detach()
        override fun onSessionSuspended(session: CastSession, reason: Int) {}
    }

    private fun attach(session: CastSession) {
        connectedTo = session.castDevice?.friendlyName ?: "TV"
        tvAddress = session.castDevice?.inetAddress
        connecting = null
        session.remoteMediaClient?.registerCallback(mediaCallback)
    }

    private fun detach() {
        connectedTo = null
        connecting = null
        relay?.stop()
        // a video that was being waited for will not end now
        pending?.done?.complete(CastPlay.Stopped)
    }

    // ---- Sending pictures and videos ----------------------------------------------------------------------------

    private var relay: CastRelay? = null
    private var tvAddress: InetAddress? = null

    /**
     * Gets the phone ready to serve the TV: false when it has no address on the TV's network, and nothing can be sent then. Safe to
     * call again; it is quick when the relay already runs.
     */
    suspend fun prepare(api: ImmichApi): Boolean {
        val relay = relay ?: CastRelay(api).also { relay = it }
        if (relay.base != null) return true
        val started = withContext(Dispatchers.IO) { relay.start(tvAddress) }
        if (!started) AppLog.w("Cast", "This phone has no address on the network of the TV")
        return started
    }

    /** The address on the phone from which the TV loads [path]. */
    private fun address(path: String): String? = relay?.base?.let { it + path }

    /** The id the server knows [item] by, or null for a file that only exists on this phone: the TV cannot get that. */
    private fun serverId(item: AssetItem): String? = if (item.localUri == null) item.id else item.remoteId

    /** Whether [item] can be shown on the TV. */
    fun canShow(item: AssetItem) = serverId(item) != null

    private fun client(): RemoteMediaClient? = castContext?.sessionManager?.currentCastSession?.takeIf { it.isConnected }?.remoteMediaClient

    /** Puts a picture on the TV. It stays there until something else is sent. */
    suspend fun showPicture(api: ImmichApi, item: AssetItem) {
        val id = serverId(item) ?: return
        if (!prepare(api)) return
        val info = MediaInfo.Builder(address("/assets/$id/thumbnail?size=preview") ?: return)
            .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
            .setContentType("image/jpeg")
            .build()
        client()?.load(MediaLoadRequestData.Builder().setMediaInfo(info).setAutoplay(true).build())
    }

    private class Waiting {
        /** Completed when the TV reports that the video is playing (or loading or paused: it took it). */
        val started = CompletableDeferred<Unit>()
        val done = CompletableDeferred<CastPlay>()
    }

    private var pending: Waiting? = null

    private val mediaCallback = object : RemoteMediaClient.Callback() {
        override fun onStatusUpdated() {
            val status = client()?.mediaStatus
            AppLog.i("Cast", "The TV is in state ${status?.playerState}, idle reason ${status?.idleReason}")
            val waiting = pending ?: return
            status ?: return
            when (status.playerState) {
                MediaStatus.PLAYER_STATE_PLAYING, MediaStatus.PLAYER_STATE_BUFFERING, MediaStatus.PLAYER_STATE_LOADING,
                MediaStatus.PLAYER_STATE_PAUSED,
                -> waiting.started.complete(Unit)
                MediaStatus.PLAYER_STATE_IDLE -> when (status.idleReason) {
                    // the TV also says "finished" about the video that was there before, so only believe it once this one has begun
                    MediaStatus.IDLE_REASON_FINISHED -> if (waiting.started.isCompleted) waiting.done.complete(CastPlay.Finished)
                    MediaStatus.IDLE_REASON_ERROR ->
                        waiting.done.complete(if (waiting.started.isCompleted) CastPlay.Stopped else CastPlay.NotStarted)
                }
            }
        }
    }

    /** Plays [item] on the TV and returns when it has ended. See [CastPlay]. */
    suspend fun playVideo(api: ImmichApi, item: AssetItem): CastPlay {
        val id = serverId(item) ?: return CastPlay.NotStarted
        if (!prepare(api)) return CastPlay.NotStarted
        // The server converts big videos to something smaller while they play (when the admin turned that on): the TV can play that
        // whatever the original is. It answers 404 for a video that is played as it is, which the TV reports as an error.
        if (api.realtimeTranscoding()) {
            val played = play(address("/assets/$id/video/stream/index.m3u8"), "application/x-mpegURL", item.durationMs)
            if (played != CastPlay.NotStarted) return played
        }
        return play(address("/assets/$id/video/playback"), "video/mp4", item.durationMs)
    }

    private suspend fun play(url: String?, contentType: String, durationMs: Int?): CastPlay {
        if (url == null) return CastPlay.NotStarted
        val client = client() ?: return CastPlay.Stopped
        val waiting = Waiting()
        pending = waiting
        try {
            val info = MediaInfo.Builder(url)
                .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
                .setContentType(contentType)
                .build()
            client.load(MediaLoadRequestData.Builder().setMediaInfo(info).setAutoplay(true).build())
            // a TV that does not answer at all must not hold the slideshow for ever
            val started = withTimeoutOrNull(START_TIMEOUT_MS) {
                // an error before the start ends the wait too
                kotlinx.coroutines.selects.select<Boolean> {
                    waiting.started.onAwait { true }
                    waiting.done.onAwait { false }
                }
            }
            if (started == null) return CastPlay.NotStarted
            if (started == false) return waiting.done.await()
            val length = (durationMs ?: UNKNOWN_LENGTH_MS) + END_SLACK_MS
            return withTimeoutOrNull(length.toLong()) { waiting.done.await() } ?: CastPlay.Stopped
        } finally {
            if (pending === waiting) pending = null
        }
    }

    private companion object {
        const val START_TIMEOUT_MS = 45_000L
        const val UNKNOWN_LENGTH_MS = 10 * 60_000
        const val END_SLACK_MS = 60_000
    }
}
