package app.immich.mobile

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Process
import java.io.File

/**
 * Restarts the app. It lives in its own process (see the manifest): the main process is ended from here and the launcher
 * screen is started again afterwards, so the new start cannot be taken over by the old process, which is still alive when the
 * request is made. Nothing is shown; the screen is transparent and closes at once.
 */
class RestartActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val target = if (Build.VERSION.SDK_INT >= 33) {
            intent.getParcelableExtra(EXTRA_TARGET, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(EXTRA_TARGET)
        }
        val pid = intent.getIntExtra(EXTRA_PID, -1)
        if (pid > 0) Process.killProcess(pid)
        if (target != null) startActivity(target)
        finish()
        // this process is of no further use
        Runtime.getRuntime().exit(0)
    }

    companion object {
        private const val EXTRA_TARGET = "target"
        private const val EXTRA_PID = "pid"

        /** Ends this app and starts it again on its main screen. */
        fun restart(context: Context) {
            val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            context.startActivity(
                Intent(context, RestartActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .putExtra(EXTRA_TARGET, launch)
                    .putExtra(EXTRA_PID, Process.myPid()),
            )
        }

        /** True in the process of this class, false in the one of the app. */
        fun isRestartProcess(): Boolean =
            runCatching { File("/proc/self/cmdline").readText().trimEnd('\u0000').endsWith(":restart") }.getOrDefault(false)
    }
}
