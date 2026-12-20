package app.immich.mobile.ui.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.DragHandle
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.Http
import androidx.compose.material.icons.outlined.Https
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.immich.mobile.app
import app.immich.mobile.data.NetworkSwitcher
import app.immich.mobile.ui.theme.GoogleSansCode
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

private enum class Reach { Unknown, Checking, Valid, Error }

private class Endpoint(val id: Int, url: String, status: Reach) {
    var url by mutableStateOf(url)
    var status by mutableStateOf(status)

    /** The address the status belongs to. */
    var checkedUrl: String? = null
}

@Composable
private fun ReachIcon(status: Reach) {
    when (status) {
        Reach.Checking -> CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
        Reach.Valid -> Icon(Icons.Filled.CheckCircle, null, tint = Color(0xFF4CAF50))
        Reach.Error -> Icon(Icons.Filled.Error, null, tint = Color(0xFFF44336))
        Reach.Unknown -> Box(Modifier.size(18.dp))
    }
}

/** The card the local and external network settings sit in: a border, a faint icon in the corner and an explanation. */
@Composable
private fun NetworkCard(watermark: androidx.compose.ui.graphics.vector.ImageVector, info: String, content: @Composable () -> Unit) {
    Box(
        Modifier
            .padding(horizontal = 16.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(MaterialTheme.colorScheme.surfaceContainerLow)
            .border(BorderStroke(1.dp, MaterialTheme.colorScheme.surfaceContainerHighest), RoundedCornerShape(16.dp)),
    ) {
        Icon(
            watermark,
            null,
            Modifier.align(Alignment.BottomEnd).offset(36.dp, 36.dp).size(120.dp),
            tint = MaterialTheme.colorScheme.primary.copy(alpha = 0.05f),
        )
        Column(Modifier.padding(vertical = 16.dp)) {
            Text(info, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = 24.dp, vertical = 4.dp))
            Spacer(Modifier.height(4.dp))
            HorizontalDivider(color = MaterialTheme.colorScheme.surfaceContainerHighest)
            content()
        }
    }
}


@Composable
internal fun NetworkingPage(snackbar: SnackbarHostState) {
    val context = LocalContext.current
    val app = context.app
    val prefs = app.prefs
    val scope = rememberCoroutineScope()
    var current by remember { mutableStateOf(app.api.baseUrl) }

    fun reselect() {
        scope.launch {
            NetworkSwitcher.refresh(app)
            current = app.api.baseUrl
        }
    }

    // every address is checked when the page opens: a saved one that does not answer right now is kept, with a red mark
    val entries = remember {
        mutableStateListOf<Endpoint>().apply {
            var next = 0
            prefs.externalEndpoints.forEach { add(Endpoint(next++, it, Reach.Unknown)) }
            if (isEmpty()) add(Endpoint(next++, "", Reach.Unknown))
        }
    }
    var nextId by remember { mutableIntStateOf(entries.size + 1000) }

    // an address that does not answer yet is kept too (a home address checked while away, say): the list is tried in order
    fun saveEndpoints() {
        prefs.externalEndpoints = entries.filter { it.url.isNotBlank() }.map { it.url.trim() }
        reselect()
    }

    val shown = current.removeSuffix("/api")
    Column(Modifier.padding(top = 8.dp, bottom = 96.dp)) {
        GroupTitle("Current server address", if (shown.startsWith("https")) Icons.Outlined.Https else Icons.Outlined.Http)
        Box(
            Modifier
                .padding(horizontal = 8.dp)
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .border(BorderStroke(1.dp, MaterialTheme.colorScheme.surfaceContainerHighest), RoundedCornerShape(16.dp)),
        ) {
            ListItem(
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                leadingContent = { Icon(Icons.Filled.CheckCircle, null, tint = Color(0xFF4CAF50)) },
                headlineContent = { Text(shown, fontSize = 14.sp, fontFamily = GoogleSansCode, color = MaterialTheme.colorScheme.primary) },
            )
        }
        Spacer(Modifier.height(16.dp))
        GroupTitle("Server addresses", Icons.Outlined.Dns)
        NetworkCard(
            Icons.Outlined.Dns,
            "The app connects to the server through the first of the below URLs that answers, trying number 1 first, then 2, then 3 and so on. Drag a row to change the order. If none answers, the address you signed in with is used",
        ) {
            entries.forEachIndexed { index, entry ->
                EndpointRow(
                    entry = entry,
                    index = index,
                    count = entries.size,
                    onValidate = { url ->
                        entry.status = Reach.Checking
                        val ok = app.api.resolveServer(url) != null
                        entry.status = if (ok) Reach.Valid else Reach.Error
                        entry.checkedUrl = url
                        saveEndpoints()
                    },
                    onRemove = {
                        entries.remove(entry)
                        saveEndpoints()
                    },
                    onMove = { from, to ->
                        entries.add(to, entries.removeAt(from))
                        saveEndpoints()
                    },
                )
            }
            Spacer(Modifier.height(24.dp))
            OutlinedButton(
                onClick = { entries.add(Endpoint(nextId++, "", Reach.Unknown)) },
                modifier = Modifier.padding(horizontal = 24.dp).fillMaxWidth().height(48.dp),
            ) {
                Icon(Icons.Filled.Add, null)
                Text("Add endpoint", Modifier.padding(start = 8.dp))
            }
        }
    }
}

/** One address of the list: a handle to reorder, the address (numbered in the order it is tried), its status and a button to remove it. */
@Composable
private fun EndpointRow(
    entry: Endpoint,
    index: Int,
    count: Int,
    onValidate: suspend (String) -> Unit,
    onRemove: () -> Unit,
    onMove: (from: Int, to: Int) -> Unit,
) {
    var height by remember { mutableIntStateOf(0) }
    var drag by remember { mutableStateOf(0f) }
    val currentIndex by rememberUpdatedState(index)
    val currentCount by rememberUpdatedState(count)

    // checks the address half a second after the last key press, like the official input
    LaunchedEffect(entry.url) {
        if (entry.url.isBlank()) {
            entry.status = Reach.Unknown
            return@LaunchedEffect
        }
        // a row that moved to another place keeps its answer: only an address not checked yet is checked
        if (entry.checkedUrl == entry.url.trim()) return@LaunchedEffect
        delay(500)
        onValidate(entry.url.trim())
    }

    Row(
        Modifier
            .fillMaxWidth()
            .onSizeChanged { height = it.height }
            .offset { IntOffset(0, drag.roundToInt()) }
            .padding(start = 8.dp, end = 8.dp, top = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            Icons.Filled.DragHandle,
            "Reorder",
            Modifier
                .padding(horizontal = 8.dp)
                .pointerInput(entry.id) {
                    detectDragGestures(
                        onDragEnd = { drag = 0f },
                        onDragCancel = { drag = 0f },
                    ) { change, amount ->
                        change.consume()
                        drag += amount.y
                        // moving over half of the neighbour swaps the two
                        if (drag > height / 2f && currentIndex < currentCount - 1) {
                            onMove(currentIndex, currentIndex + 1)
                            drag -= height
                        } else if (drag < -height / 2f && currentIndex > 0) {
                            onMove(currentIndex, currentIndex - 1)
                            drag += height
                        }
                    }
                },
        )
        OutlinedTextField(
            value = entry.url,
            onValueChange = { entry.url = it },
            singleLine = true,
            label = { Text("${index + 1}. Server Endpoint") },
            placeholder = { Text("http://example.com:2283") },
            trailingIcon = { ReachIcon(entry.status) },
            modifier = Modifier.weight(1f),
        )
        IconButton(onRemove) { Icon(Icons.Filled.Delete, "Remove") }
    }
}
