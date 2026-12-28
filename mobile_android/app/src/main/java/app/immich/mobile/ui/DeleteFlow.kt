package app.immich.mobile.ui

import android.net.Uri
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Smartphone
import androidx.compose.material.icons.outlined.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.immich.mobile.ImmichApp
import app.immich.mobile.data.AssetItem
import app.immich.mobile.ui.local.rememberDeviceDelete

/**
 * What deleting some photos and videos touches, wherever they are deleted from:
 * - the files on this phone move to the bin of the phone ([deviceUris]),
 * - the copies on the server move to the trash of the server ([serverIds]).
 *
 * A photo that was never uploaded only has a file on the phone, so only the bin of the phone is involved and
 * nothing is sent to the server. A photo that only lives on the server only goes to the trash of the server.
 * When a photo is in both places the user chooses whether the server's copy goes too ([choose]).
 */
class DeletePlan(
    val items: List<AssetItem>,
    val deviceUris: List<Uri>,
    val serverIds: List<String>,
    /** The files of this phone whose photo the server has too, each with its cache key. */
    val paired: Map<Uri, String>,
    /** How many of [items] are on the server only. */
    private val serverOnly: Int,
    /** The answer to "Delete from server also"; null when there is nothing to choose. */
    val fromServer: Boolean? = null,
) {
    /** True when a photo is on this phone and on the server: only then is the user asked. */
    val canChoose get() = paired.isNotEmpty()

    /** The plan for the answer [also]. Without it nothing on the server is touched. */
    fun choose(also: Boolean): DeletePlan =
        if (!canChoose) this else DeletePlan(items, deviceUris, if (also) serverIds else emptyList(), paired, serverOnly, also)

    /** The title of the confirmation dialog. It says so when something to delete is not on this phone. */
    fun title(): String = when (serverOnly) {
        0 -> "Delete?"
        items.size -> "Only on server. Delete?"
        1 -> "Delete? 1 is only on server"
        else -> "Delete? $serverOnly are only on server"
    }

    /** How many of [items] were never uploaded. */
    private val phoneOnly get() = items.count { it.isLocal && it.remoteId == null }

    private fun amount(count: Int) = if (count == 1) "1 item" else "$count items"

    /** What happens to the files on this phone, in a few words. */
    fun onPhone(): String {
        val count = items.size - serverOnly
        val hasBin = Build.VERSION.SDK_INT >= 30
        return when {
            count == 0 -> "Not on phone"
            items.size == 1 -> if (hasBin) "Moves to bin" else "Deleted"
            else -> "${amount(count)} ${if (hasBin) "to bin" else "deleted"}"
        }
    }

    /** The same for the copies on the server. */
    fun onServer(): String {
        val count = items.size - phoneOnly
        val kept = fromServer == false
        return when {
            count == 0 -> "Not on server"
            items.size == 1 -> if (kept) "Kept" else "Moves to trash"
            else -> "${amount(count)} ${if (kept) "kept" else "to trash"}"
        }
    }

    /** For items the server has no copy of: nothing else in the dialog may suggest it does. */
    fun warning(): String? = when {
        phoneOnly == 0 -> null
        items.size == 1 -> "It was never uploaded, so the server has no copy of it."
        phoneOnly == 1 -> "1 item was never uploaded, so the server has no copy of it."
        else -> "$phoneOnly items were never uploaded, so the server has no copy of them."
    }

    /** For those of a mixed selection that are only on the server. */
    fun note(): String? {
        if (serverOnly == 0 || serverOnly == items.size) return null
        val they = if (serverOnly == 1) "1 item is" else "$serverOnly items are"
        val will = if (fromServer == false) "not be deleted" else "be moved to the trash there"
        return "$they only on the server and will $will."
    }
}

/** Works out where [items] have to be deleted: on this phone, on the server, or both. */
fun planDelete(app: ImmichApp, items: Collection<AssetItem>): DeletePlan {
    val snapshot = app.backup.local.value
    // the files of this phone the server has, by the id of the photo on the server
    val filesOfServerPhoto = snapshot.assets
        .mapNotNull { file -> snapshot.remoteIds[file.cacheKey]?.let { it to file } }
        .groupBy({ it.first }, { it.second })

    val uris = LinkedHashSet<Uri>()
    val serverIds = LinkedHashSet<String>()
    val paired = LinkedHashMap<Uri, String>()
    var serverOnly = 0
    for (item in items) {
        if (item.isLocal) {
            val uri = Uri.parse(item.localUri)
            uris += uri
            item.remoteId?.let {
                serverIds += it
                paired[uri] = item.id.removePrefix("local:")
            }
        } else {
            serverIds += item.id
            val files = filesOfServerPhoto[item.id].orEmpty()
            if (files.isEmpty()) serverOnly++
            for (file in files) {
                uris += file.uri
                paired[file.uri] = file.cacheKey
            }
        }
    }
    return DeletePlan(items.toList(), uris.toList(), serverIds.toList(), paired, serverOnly)
}

/**
 * "Delete?" with what happens on this phone and on the server and, for photos that are in both places, "Delete from server also".
 * After Delete is tapped the popup stays with a spinner on that button: the caller closes it when the work is over.
 */
@Composable
fun DeleteDialog(plan: DeletePlan, onDismiss: () -> Unit, onConfirm: (DeletePlan) -> Unit) {
    var fromServer by remember { mutableStateOf(false) }
    // what Delete was tapped for: the popup keeps showing it while the photos leave the screen behind it
    var sent by remember { mutableStateOf<DeletePlan?>(null) }
    val deleting = sent != null
    val chosen = sent ?: plan.choose(fromServer)
    val colors = MaterialTheme.colorScheme
    val rounded = RoundedCornerShape(16.dp)
    // wider than a standard dialog, which leaves little room for the two rows
    // a delete cannot be stopped halfway, so back and a tap outside do nothing while it runs
    Dialog(onDismissRequest = { if (sent == null) onDismiss() }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            Modifier.padding(16.dp).widthIn(max = 480.dp).fillMaxWidth(),
            shape = RoundedCornerShape(28.dp),
            color = colors.surfaceContainerHigh,
        ) {
            Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                // everything above the buttons scrolls when the screen is low, so Cancel and Delete stay in view
                Column(
                    Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.Delete, null, Modifier.size(28.dp), tint = colors.error)
                        Spacer(Modifier.width(12.dp))
                        Text(chosen.title(), style = MaterialTheme.typography.headlineSmall)
                    }
                    Column(Modifier.fillMaxWidth().background(colors.surfaceContainerLow, rounded).padding(horizontal = 16.dp)) {
                        PlaceRow(Icons.Outlined.Smartphone, "This phone", chosen.onPhone())
                        HorizontalDivider(color = colors.outlineVariant)
                        PlaceRow(Icons.Outlined.Cloud, "Server", chosen.onServer())
                    }
                    chosen.warning()?.let { DialogNote(Icons.Outlined.Warning, it, colors.errorContainer, colors.onErrorContainer) }
                    chosen.note()?.let { DialogNote(Icons.Outlined.Info, it, colors.secondaryContainer, colors.onSecondaryContainer) }
                    if (chosen.canChoose) {
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clip(rounded)
                                .border(1.dp, if (fromServer) colors.primary else colors.outlineVariant, rounded)
                                .toggleable(fromServer, enabled = !deleting, role = Role.Checkbox) { fromServer = it }
                                .heightIn(min = 56.dp)
                                .padding(horizontal = 16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(fromServer, null, enabled = !deleting)
                            Spacer(Modifier.width(12.dp))
                            Text("Delete from server also", style = MaterialTheme.typography.bodyLarge)
                        }
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Button(
                        {
                            if (sent == null) {
                                sent = chosen
                                onConfirm(chosen)
                            }
                        },
                        Modifier.weight(1f).heightIn(min = 48.dp),
                        enabled = !deleting,
                        // stays red behind the spinner, a greyed button would look as if nothing happens
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.error,
                            contentColor = colors.onError,
                            disabledContainerColor = colors.error,
                            disabledContentColor = colors.onError,
                        ),
                    ) {
                        if (deleting) {
                            CircularProgressIndicator(
                                Modifier.size(22.dp).semantics { contentDescription = "Deleting" },
                                color = colors.onError,
                                strokeWidth = 2.5.dp,
                            )
                        } else {
                            Text("Delete")
                        }
                    }
                    OutlinedButton(onDismiss, Modifier.weight(1f).heightIn(min = 48.dp), enabled = !deleting) { Text("Cancel") }
                }
            }
        }
    }
}

/** One place a photo is kept, and what happens to it there. */
@Composable
private fun PlaceRow(icon: ImageVector, place: String, outcome: String) {
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.width(12.dp))
        Text(place, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(outcome, Modifier.weight(1f).padding(start = 12.dp), style = MaterialTheme.typography.titleSmall, textAlign = TextAlign.End)
    }
}

/** A sentence that must not be missed, on its own coloured ground. */
@Composable
private fun DialogNote(icon: ImageVector, text: String, ground: Color, content: Color) {
    Row(
        Modifier.fillMaxWidth().background(ground, RoundedCornerShape(16.dp)).padding(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, tint = content)
        Spacer(Modifier.width(12.dp))
        Text(text, color = content, style = MaterialTheme.typography.bodyMedium)
    }
}

/**
 * Returns a function that deletes a [DeletePlan]. The files of the phone go first, Android asks the user to confirm
 * that; if they say no nothing is deleted. Then the copies on the server follow. It calls `onEnd` when the work is
 * over, however it ended, and `onDone` when the delete went through.
 */
@Composable
fun rememberDeleteFlow(actions: AssetActions): (DeletePlan, () -> Unit, () -> Unit) -> Unit {
    var pending by remember { mutableStateOf<Triple<DeletePlan, () -> Unit, () -> Unit>?>(null) }
    val deleteOnDevice = rememberDeviceDelete { ok ->
        val request = pending
        pending = null
        if (request != null) {
            val (plan, onEnd, onDone) = request
            if (ok) actions.delete(plan, onEnd, onDone) else onEnd()
        }
    }
    return { plan, onEnd, onDone ->
        if (plan.deviceUris.isEmpty()) {
            actions.delete(plan, onEnd, onDone)
        } else {
            pending = Triple(plan, onEnd, onDone)
            deleteOnDevice(plan.deviceUris)
        }
    }
}
