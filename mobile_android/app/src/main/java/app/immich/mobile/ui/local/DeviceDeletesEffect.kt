package app.immich.mobile.ui.local

import android.app.Activity
import android.os.Build
import android.provider.MediaStore
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LifecycleResumeEffect
import app.immich.mobile.app
import app.immich.mobile.backup.DeviceStep
import kotlinx.coroutines.launch

/**
 * Carries out what [app.immich.mobile.backup.DeviceDeletes] worked out, while the app is on screen. With the
 * "Media management" permission Android does it without asking, otherwise it asks the user each time.
 */
@Composable
fun DeviceDeletesEffect() {
    val context = LocalContext.current
    val app = context.app
    val step by app.deviceDeletes.step.collectAsState()
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        app.appScope.launch { runCatching { app.deviceDeletes.finished(result.resultCode == Activity.RESULT_OK) } }
    }
    LifecycleResumeEffect(step) {
        val current = step
        if (current != null && !app.deviceDeletes.launched && Build.VERSION.SDK_INT >= 30) {
            app.deviceDeletes.launched = true
            try {
                val resolver = context.contentResolver
                val uris = current.files.keys.toList()
                val request = when (current.kind) {
                    DeviceStep.Kind.BIN -> MediaStore.createTrashRequest(resolver, uris, true)
                    DeviceStep.Kind.RESTORE -> MediaStore.createTrashRequest(resolver, uris, false)
                    DeviceStep.Kind.DELETE -> MediaStore.createDeleteRequest(resolver, uris)
                }
                launcher.launch(IntentSenderRequest.Builder(request.intentSender).build())
            } catch (_: Exception) {
                app.appScope.launch { runCatching { app.deviceDeletes.finished(false) } }
            }
        }
        onPauseOrDispose {}
    }
}
