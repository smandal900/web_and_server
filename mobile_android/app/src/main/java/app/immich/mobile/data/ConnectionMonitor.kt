package app.immich.mobile.data

import android.app.Activity
import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Bundle
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.immich.mobile.ImmichApp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Keeps track of whether the server can be reached. It belongs to the app, not to a screen, so it keeps going while
 * another tab or screen is open and while the app is minimized (for as long as Android keeps the process running). It
 * looks every few seconds, right away when Android says the network changed, and when the app comes to the front.
 */
class ConnectionMonitor(private val app: ImmichApp) {
    /** True while the last look found the server unreachable. Read from composition, so the screen follows it. */
    var serverUnreachable by mutableStateOf(false)
        private set

    /**
     * True after two looks in a row found the server unreachable (one lost request is not enough), false as soon as it answers.
     * Grids draw the photos of the server as grey tiles while it is set, and the saved answers are used without waiting.
     */
    var offline by mutableStateOf(false)
        private set

    private var failedLooks = 0

    private val lock = Mutex()

    /** When the list of addresses was last gone through. */
    private var lastChoice = 0L

    fun start() {
        app.appScope.launch {
            while (true) {
                check()
                delay(INTERVAL_MS)
            }
        }
        val manager = app.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        runCatching {
            manager?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = checkNow()

                override fun onLost(network: Network) = checkNow()
            })
        }
        app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityResumed(activity: Activity) = checkNow()
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
            override fun onActivityStarted(activity: Activity) = Unit
            override fun onActivityPaused(activity: Activity) = Unit
            override fun onActivityStopped(activity: Activity) = Unit
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
            override fun onActivityDestroyed(activity: Activity) = Unit
        })
    }

    /** Looks now, without waiting for the next round. */
    fun checkNow() {
        app.appScope.launch { check() }
    }

    private suspend fun check() {
        if (!app.session.isLoggedIn) {
            serverUnreachable = false
            offline = false
            failedLooks = 0
            app.api.assumeOffline = false
            return
        }
        // one look at a time: a network change can arrive while a look is already running
        lock.withLock {
            var reachable = app.api.isReachable()
            // the addresses of Settings > Networking: when the one in use stops answering the next one in the list is
            // tried, and now and then the list is gone through again from the top, so a better address that came back is used
            if (app.prefs.externalEndpoints.isNotEmpty()) {
                val now = SystemClock.elapsedRealtime()
                if (now - lastChoice >= (if (reachable) RECHOOSE_MS else RETRY_MS)) {
                    NetworkSwitcher.refresh(app)
                    lastChoice = SystemClock.elapsedRealtime()
                    if (!reachable) reachable = app.api.isReachable()
                }
            }
            val wasDown = serverUnreachable
            serverUnreachable = !reachable
            if (reachable) failedLooks = 0 else failedLooks++
            offline = failedLooks >= 2
            app.api.assumeOffline = offline
            (app.source("timeline") as? TimelineSource)?.connectionChecked(reachable)
            if (reachable) app.sourcesReconnected(afterOutage = wasDown)
        }
    }

    private companion object {
        const val INTERVAL_MS = 4_000L

        /** How long to wait before going through the list again while the server answers. */
        const val RECHOOSE_MS = 30_000L

        /** How long to wait before going through the list again while the server does not answer. */
        const val RETRY_MS = 10_000L
    }
}
