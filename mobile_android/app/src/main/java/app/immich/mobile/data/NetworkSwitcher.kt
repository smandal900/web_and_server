package app.immich.mobile.data

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import app.immich.mobile.ImmichApp
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The server addresses of Settings > Networking: the list is tried from the first address to the last, the first one
 * that answers is used, and when none answers the address the user signed in with is kept.
 */
object NetworkSwitcher {
    /** A dead address must not hold up the next one for the 20 seconds a normal request waits to connect. */
    private const val TRY_TIMEOUT_MS = 5_000L

    private val lock = Mutex()

    /** Chooses the address to use right now and tells the API client about it. */
    suspend fun refresh(app: ImmichApp) {
        if (!app.session.isLoggedIn) {
            app.api.endpointOverride = null
            return
        }
        // one choice at a time: a network change and the connection monitor can ask together
        lock.withLock {
            for (candidate in app.prefs.externalEndpoints) {
                val root = app.api.resolveServer(candidate, TRY_TIMEOUT_MS)
                if (root != null) {
                    val chosen = root.takeUnless { it == app.session.serverUrl }
                    if (chosen != app.api.endpointOverride) AppLog.i("Network", "Using the server at $root")
                    app.api.endpointOverride = chosen
                    return
                }
            }
            app.api.endpointOverride = null
        }
    }

    /** Chooses again whenever the phone connects to another network. */
    fun watch(app: ImmichApp) {
        val manager = app.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        runCatching {
            manager.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    app.appScope.launch { refresh(app) }
                }
            })
        }
    }
}
