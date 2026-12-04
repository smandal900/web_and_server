package app.immich.mobile.ui.viewer

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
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
import app.immich.mobile.ui.settings.SliderTile
import app.immich.mobile.ui.settings.SubTitle
import app.immich.mobile.ui.settings.SwitchTile

/**
 * The slideshow's settings, asked for when the slideshow button is pressed: OK saves them and starts the show, Cancel
 * changes nothing. They live in the app preferences, so the next slideshow starts from the last choice.
 */
@Composable
internal fun SlideshowDialog(onStart: () -> Unit, onDismiss: () -> Unit) {
    val prefs = LocalContext.current.app.prefs
    var repeat by remember { mutableStateOf(prefs.slideshowRepeat) }
    var seconds by remember { mutableIntStateOf(prefs.slideshowSeconds) }
    var look by remember { mutableStateOf(prefs.slideshowLook) }
    var direction by remember { mutableStateOf(prefs.slideshowDirection) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Slideshow") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                SwitchTile("Repeat slideshow", "Loop back to beginning when slideshow ends", repeat) { repeat = it }
                SliderTile("Duration", seconds, 5..30, label = "$seconds s") { seconds = it }
                Column(Modifier.padding(top = 16.dp)) {
                    SubTitle("Look")
                    RadioTile("Contain", look == "contain") { look = "contain" }
                    RadioTile("Cover", look == "cover") { look = "cover" }
                    RadioTile("Blurred background", look == "blurred") { look = "blurred" }
                }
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
                prefs.slideshowLook = look
                prefs.slideshowDirection = direction
                onStart()
            }) { Text("OK") }
        },
        dismissButton = { TextButton(onDismiss) { Text("Cancel") } },
    )
}
