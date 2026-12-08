package app.immich.mobile.ui.viewer

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Cast
import androidx.compose.material.icons.filled.CastConnected
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import app.immich.mobile.app
import app.immich.mobile.ui.settings.SettingTile

/**
 * Lists the TVs with Chromecast that are on the same Wi-Fi network and connects to the one that is tapped; tapped again, it is
 * disconnected. The slideshow that is started afterwards plays on the TV too, and the connection ends with it.
 */
@Composable
internal fun CastPickerDialog(onDismiss: () -> Unit) {
    val cast = LocalContext.current.app.cast
    DisposableEffect(Unit) {
        cast.startDiscovery()
        onDispose { cast.stopDiscovery() }
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Play on TV") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (cast.tvs.isEmpty()) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 8.dp)) {
                        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                        Text("Looking for a TV…", Modifier.padding(start = 16.dp))
                    }
                    Text(
                        "The phone and the TV with Chromecast must be on the same Wi-Fi network.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                for (tv in cast.tvs) {
                    val connected = cast.connectedTo == tv.name
                    SettingTile(
                        title = tv.name,
                        subtitle = when {
                            connected -> "Connected"
                            cast.connecting == tv.id -> "Connecting…"
                            else -> null
                        },
                        leading = { Icon(if (connected) Icons.Filled.CastConnected else Icons.Filled.Cast, null) },
                        onClick = { if (connected) cast.disconnect() else cast.connect(tv) },
                    )
                }
            }
        },
        confirmButton = { TextButton(onDismiss) { Text("Done") } },
    )
}
