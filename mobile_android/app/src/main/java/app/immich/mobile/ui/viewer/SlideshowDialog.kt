package app.immich.mobile.ui.viewer

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Cast
import androidx.compose.material.icons.filled.CastConnected
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import app.immich.mobile.app
import app.immich.mobile.ui.settings.RadioTile
import app.immich.mobile.ui.settings.SettingTile
import app.immich.mobile.ui.settings.SliderTile
import app.immich.mobile.ui.settings.SubTitle
import app.immich.mobile.ui.settings.SwitchTile

/**
 * The slideshow's settings, asked for when the slideshow button is pressed: OK saves them and starts the show, Cancel
 * changes nothing. They live in the app preferences, so the next slideshow starts from the last choice.
 */
@Composable
internal fun SlideshowDialog(onStart: () -> Unit, onDismiss: () -> Unit) {
    val app = LocalContext.current.app
    val prefs = app.prefs
    val cast = app.cast
    var repeat by remember { mutableStateOf(prefs.slideshowRepeat) }
    var seconds by remember { mutableIntStateOf(prefs.slideshowSeconds) }
    var direction by remember { mutableStateOf(prefs.slideshowDirection) }
    var choosingTv by remember { mutableStateOf(false) }
    // a TV that was connected here but whose slideshow was not started must not stay connected
    val dismiss = {
        cast.disconnect()
        onDismiss()
    }

    if (choosingTv) CastPickerDialog { choosingTv = false }

    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text("Slideshow") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (cast.available) {
                    SettingTile(
                        title = "Play on TV",
                        subtitle = cast.connectedTo?.let { "Chromecast: $it" } ?: "Chromecast. Not connected: plays on this phone",
                        leading = { Icon(if (cast.connectedTo != null) Icons.Filled.CastConnected else Icons.Filled.Cast, null) },
                        onClick = { choosingTv = true },
                    )
                }
                SwitchTile("Repeat slideshow", "Loop back to beginning when slideshow ends", repeat) { repeat = it }
                SliderTile("Duration", seconds, 5..30, label = "$seconds s") { seconds = it }
                Column(Modifier.padding(top = 16.dp)) {
                    SubTitle("Direction")
                    RadioTile("Forward", direction == "forward") { direction = "forward" }
                    RadioTile("Backward", direction == "backward") { direction = "backward" }
                    RadioTile("Shuffle", direction == "shuffle") { direction = "shuffle" }
                }
            }
        },
        confirmButton = {
            TextButton({
                prefs.slideshowRepeat = repeat
                prefs.slideshowSeconds = seconds
                prefs.slideshowDirection = direction
                onStart()
            }) { Text("OK") }
        },
        dismissButton = { TextButton(dismiss) { Text("Cancel") } },
    )
}
