package app.immich.mobile

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import app.immich.mobile.backup.BackupManager
import app.immich.mobile.cast.CastController
import app.immich.mobile.data.AppLog
import app.immich.mobile.data.ApiCache
import app.immich.mobile.data.AppPrefs
import app.immich.mobile.data.ClientCert
import app.immich.mobile.data.ConnectionMonitor
import app.immich.mobile.data.AssetSource
import app.immich.mobile.data.ImmichApi
import app.immich.mobile.data.NetworkSwitcher
import app.immich.mobile.data.PendingServerChanges
import app.immich.mobile.data.SessionStore
import app.immich.mobile.data.TimelineQuery
import app.immich.mobile.data.TimelineSource
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.disk.DiskCache
import coil3.intercept.Interceptor
import coil3.memory.MemoryCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.CachePolicy
import coil3.video.VideoFrameDecoder
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import app.immich.mobile.data.finishOAuth
import okio.Path.Companion.toOkioPath

class ImmichApp : Application(), SingletonImageLoader.Factory {
    lateinit var session: SessionStore
        private set
    lateinit var api: ImmichApi
        private set
    lateinit var prefs: AppPrefs
        private set
    lateinit var backup: BackupManager
        private set
    lateinit var pending: PendingServerChanges
        private set
    lateinit var connection: ConnectionMonitor
        private set

    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /** The memories of the photos tab, kept so the memory screen can move on to the next one. */
    var memories: List<app.immich.mobile.data.MemoryDto> = emptyList()

    /**
     * The memories, asked for as soon as the app starts (signed in) so the answer is on its way while the photos tab is still
     * being built, instead of the tab asking for it only once it is on screen. The tab takes it once with [takeEarlyMemories].
     */
    private var earlyMemories: Deferred<List<app.immich.mobile.data.MemoryDto>?>? = null

    /** The answer of the request made at start, or null when there was none (or it failed): the caller then asks itself. */
    suspend fun takeEarlyMemories(): List<app.immich.mobile.data.MemoryDto>? {
        val early = earlyMemories ?: return null
        earlyMemories = null
        return early.await()
    }

    /** The lists behind the open screens, so the viewer can page through the same assets a grid shows. */
    private val sources = HashMap<String, AssetSource>()

    override fun onCreate() {
        super.onCreate()
        // the little process that restarts the app (RestartActivity) needs none of this
        if (RestartActivity.isRestartProcess()) return
        session = SessionStore(this)
        prefs = AppPrefs(this)
        ClientCert.init(this)
        AppLog.init(this, prefs.logLevel)
        AppLog.i("App", "Started version ${BuildConfig.VERSION_NAME} on Android ${android.os.Build.VERSION.SDK_INT}")
        api = ImmichApi(session, ApiCache(this, session)) { signOut() }
        val connectivity = getSystemService(ConnectivityManager::class.java)
        api.hasNetwork = { connectivity?.activeNetwork != null }
        backup = BackupManager(this)
        pending = PendingServerChanges(this)
        NetworkSwitcher.watch(this)
        pending.watch()
        connection = ConnectionMonitor(this).also { it.start() }
        if (session.isLoggedIn) {
            earlyMemories = appScope.async {
                runCatching { api.memories().filter { it.assets.isNotEmpty() } }.getOrNull()
            }
        }
    }

    /** Playing the slideshow on a TV with Chromecast. Nothing starts until a screen asks for it. */
    val cast by lazy { CastController(this) }

    var oauthError by mutableStateOf<String?>(null)
    var oauthBusy by mutableStateOf(false)

    /** Files another app shared with this one, waiting to be uploaded. */
    var pendingShare by mutableStateOf<List<android.net.Uri>>(emptyList())

    /** A photo or video another app asked this one to open. */
    var pendingView by mutableStateOf<android.net.Uri?>(null)

    /** Finishes a login that was started in the browser, called with the address the browser sent the user back to. */
    fun completeOAuth(callbackUrl: String) {
        val pending = session.oauthPending
        if (pending.size < 3) {
            oauthError = "The sign-in was not started in this app"
            return
        }
        val (root, state, verifier) = pending
        val url = callbackUrl.replace("app.immich:/oauth-callback", "app.immich:///oauth-callback")
        appScope.launch {
            oauthBusy = true
            oauthError = null
            try {
                val login = api.finishOAuth(root, url, state, verifier)
                session.oauthPending = emptyList()
                session.setServer(root)
                session.signIn(login)
            } catch (e: Exception) {
                oauthError = e.message ?: "Unable to sign in"
            } finally {
                oauthBusy = false
            }
        }
    }

    fun signOut() {
        sources.clear()
        backup.cancel()
        api.endpointOverride = null
        api.saved.clear() // the kept answers of the timeline too
        session.signOut()
    }

    fun timeline(
        key: String,
        query: TimelineQuery,
        locals: (() -> List<app.immich.mobile.data.AssetItem>)? = null,
        offlineLocals: (() -> List<app.immich.mobile.data.AssetItem>)? = null,
    ): TimelineSource =
        sources.getOrPut(key) { TimelineSource(api, appScope, query, locals, offlineLocals, offlineKept(key), ::onFreeConnection) } as TimelineSource

    private fun onFreeConnection(): Boolean = getSystemService(ConnectivityManager::class.java)?.isActiveNetworkMetered == false

    /** The grids that are made from the kept answers while offline. The Bin and the locked folder are private: nothing of them is ever kept. */
    private fun offlineKept(key: String): Boolean =
        key == "timeline" || key == "favorites" || key == "archive" ||
            key.startsWith("album:") || key.startsWith("person:") || key.startsWith("partner:")

    fun source(key: String): AssetSource? = sources[key]

    /** The server answers again: every grid that is kept asks for what it could not load. The main timeline follows the connection by itself. */
    fun sourcesReconnected(afterOutage: Boolean) {
        sources.toList().forEach { (key, source) ->
            if (key == "timeline") return@forEach
            source.serverReachable()
            if (afterOutage) source.reconnected()
        }
    }

    fun putSource(key: String, source: AssetSource) {
        sources[key] = source
    }

    fun dropSource(key: String) {
        sources.remove(key)
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader = ImageLoader.Builder(context)
        .components {
            add(OkHttpNetworkFetcherFactory(callFactory = { api.client }))
            add(VideoFrameDecoder.Factory())
            // offline, a picture of the server that an earlier visit left in the image cache is shown from there (with the network
            // switched off for it, so it is not asked whether it is still current). Any other is not failed but made to wait, so it
            // loads by itself as soon as the server answers again (a failed picture would stay grey on screen, because nothing asks
            // for it a second time) and its tile stays grey meanwhile. A picture that leaves the screen cancels its wait. The
            // photos of this device are read from the phone and are not affected.
            add(Interceptor { chain ->
                val data = chain.request.data
                if (data is String && data.startsWith(api.baseUrl) && connection.offline) {
                    if (inDiskCache(chain.request.diskCacheKey ?: data)) {
                        val offlineRequest = chain.request.newBuilder().networkCachePolicy(CachePolicy.DISABLED).build()
                        return@Interceptor chain.withRequest(offlineRequest).proceed()
                    }
                    snapshotFlow { connection.offline }.first { !it }
                }
                chain.proceed()
            })
        }
        // the sizes come from Settings > Advanced and are read once, here: a cache that is open cannot be resized, which is why
        // saving them restarts the app
        .memoryCache {
            MemoryCache.Builder().maxSizePercent(context, prefs.memoryCachePercent.coerceIn(5, 50) / 100.0).build()
        }
        .diskCache { imageDiskCache }
        .build()

    // built once and shared: the image loader uses it, and the offline check above asks it what it holds
    private val imageDiskCache: DiskCache by lazy {
        DiskCache.Builder()
            .directory(cacheDir.resolve("image_cache").toOkioPath())
            .maxSizeBytes(prefs.diskCacheMb.coerceIn(128, 4096) * 1024L * 1024)
            .build()
    }

    /** Whether the image cache holds the picture of [key] (its address). Reads the cache's index: not for the main thread. */
    private suspend fun inDiskCache(key: String): Boolean = withContext(Dispatchers.IO) {
        val snapshot = imageDiskCache.openSnapshot(key)
        snapshot?.close()
        snapshot != null
    }
}

val Context.app: ImmichApp get() = applicationContext as ImmichApp
