package app.immich.mobile.ui.viewer

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoFixHigh
import androidx.compose.material.icons.filled.Brush
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.StarBorder
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.immich.mobile.app
import app.immich.mobile.data.AssetDto
import app.immich.mobile.data.EditAction
import app.immich.mobile.data.applyEdits
import app.immich.mobile.data.assetEdits
import app.immich.mobile.data.editPreviewUrl
import app.immich.mobile.data.removeEdits
import app.immich.mobile.data.tagAssets
import app.immich.mobile.data.untagAssets
import app.immich.mobile.data.updateAsset
import coil3.SingletonImageLoader
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.floatOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Description, date, place and rating of an asset. Only what was changed is sent to the server. */
@Composable
fun EditDetailsDialog(asset: AssetDto, onDismiss: () -> Unit, onSaved: () -> Unit) {
    val api = LocalContext.current.app.api
    val scope = rememberCoroutineScope()
    val exif = asset.exifInfo
    val original = remember(asset.id) {
        (exif?.dateTimeOriginal ?: asset.fileCreatedAt)?.let { runCatching { OffsetDateTime.parse(it) }.getOrNull() }
            ?: OffsetDateTime.now()
    }
    var description by remember { mutableStateOf(exif?.description.orEmpty()) }
    var date by remember { mutableStateOf(original.toLocalDate().toString()) }
    var time by remember { mutableStateOf(original.toLocalTime().withNano(0).toString().take(5)) }
    var latitude by remember { mutableStateOf(exif?.latitude?.toString().orEmpty()) }
    var longitude by remember { mutableStateOf(exif?.longitude?.toString().orEmpty()) }
    var rating by remember { mutableIntStateOf(exif?.rating ?: 0) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text("Edit details") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(description, { description = it }, label = { Text("Description") }, modifier = Modifier.fillMaxWidth())
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(date, { date = it.trim() }, label = { Text("Date (YYYY-MM-DD)") }, singleLine = true, modifier = Modifier.weight(1.4f))
                    OutlinedTextField(time, { time = it.trim() }, label = { Text("Time") }, singleLine = true, modifier = Modifier.weight(1f))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(latitude, { latitude = it.trim() }, label = { Text("Latitude") }, singleLine = true, modifier = Modifier.weight(1f))
                    OutlinedTextField(longitude, { longitude = it.trim() }, label = { Text("Longitude") }, singleLine = true, modifier = Modifier.weight(1f))
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Rating", Modifier.padding(end = 8.dp))
                    (1..5).forEach { star ->
                        IconButton({ rating = if (rating == star) 0 else star }) {
                            Icon(if (star <= rating) Icons.Filled.Star else Icons.Filled.StarBorder, "$star stars")
                        }
                    }
                }
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = {
            TextButton(
                enabled = !busy,
                onClick = {
                    val parsedDate = runCatching { LocalDate.parse(date) }.getOrNull()
                    val parsedTime = runCatching { LocalTime.parse(time) }.getOrNull()
                    if (parsedDate == null || parsedTime == null) {
                        error = "Enter the date as 2024-03-15 and the time as 14:30"
                        return@TextButton
                    }
                    val lat = latitude.toDoubleOrNull()
                    val lon = longitude.toDoubleOrNull()
                    if ((latitude.isNotEmpty() || longitude.isNotEmpty()) &&
                        (lat == null || lon == null || lat !in -90.0..90.0 || lon !in -180.0..180.0)
                    ) {
                        error = "Latitude and longitude must be numbers, for example 48.8584 and 2.2945"
                        return@TextButton
                    }
                    val moment = OffsetDateTime.of(LocalDateTime.of(parsedDate, parsedTime), original.offset)
                    val dateChanged = moment != original.withNano(0)
                    val placeChanged = lat != null && lon != null && (lat != exif?.latitude || lon != exif?.longitude)
                    busy = true
                    scope.launch {
                        try {
                            api.updateAsset(
                                asset.id,
                                description = description.takeIf { it != exif?.description.orEmpty() },
                                dateTimeOriginal = if (dateChanged) moment.format(DateTimeFormatter.ISO_OFFSET_DATE_TIME) else null,
                                latitude = if (placeChanged) lat else null,
                                longitude = if (placeChanged) lon else null,
                                rating = rating.takeIf { it != (exif?.rating ?: 0) },
                            )
                            onSaved()
                        } catch (e: Exception) {
                            error = e.message ?: "Unable to save"
                            busy = false
                        }
                    }
                },
            ) { Text(if (busy) "Saving…" else "Save") }
        },
        dismissButton = { TextButton(onDismiss, enabled = !busy) { Text("Cancel") } },
    )
}

/** Tag chips of an asset with a button to add one and a cross to remove one. */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun TagsEditor(asset: AssetDto, onChanged: () -> Unit) {
    val api = LocalContext.current.app.api
    val scope = rememberCoroutineScope()
    var adding by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }

    Column(Modifier.padding(top = 12.dp)) {
        Text("Tags", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            asset.tags.forEach { tag ->
                AssistChip(
                    onClick = {},
                    label = { Text(tag.name.ifBlank { tag.value }) },
                    trailingIcon = {
                        IconButton({
                            scope.launch {
                                runCatching { api.untagAssets(tag.id, listOf(asset.id)) }
                                onChanged()
                            }
                        }, Modifier.padding(0.dp)) { Icon(Icons.Filled.Close, "Remove tag") }
                    },
                )
            }
            AssistChip(onClick = { adding = true }, label = { Text("Add tag") })
        }
    }

    if (adding) {
        AlertDialog(
            onDismissRequest = { adding = false },
            title = { Text("Add a tag") },
            text = {
                Column {
                    OutlinedTextField(name, { name = it }, label = { Text("Tag") }, singleLine = true)
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                }
            },
            confirmButton = {
                TextButton(enabled = name.isNotBlank() && '/' !in name, onClick = {
                    scope.launch {
                        try {
                            api.tagAssets(listOf(name.trim()), listOf(asset.id))
                            name = ""
                            adding = false
                            onChanged()
                        } catch (e: Exception) {
                            error = e.message ?: "Unable to add the tag"
                        }
                    }
                }) { Text("Add") }
            },
            dismissButton = { TextButton({ adding = false }) { Text("Cancel") } },
        )
    }
}

private const val PREVIEW_ERROR = "Unable to show the preview. If it keeps failing, the server may need an update (Auto enhance is new)."

private class CropPreset(val label: String, val ratio: Double?)

private val cropPresets = listOf(
    CropPreset("Original", null),
    CropPreset("1:1", 1.0),
    CropPreset("4:3", 4.0 / 3),
    CropPreset("3:4", 3.0 / 4),
    CropPreset("16:9", 16.0 / 9),
    CropPreset("9:16", 9.0 / 16),
)

private fun EditAction.param(name: String) = parameters[name]?.jsonPrimitive

/**
 * The edits the choices of the editor stand for, in the order the server applies them: the shadow that was painted over (on the
 * whole picture, before anything is cut), crop, rotate, mirror, and last the enhancement. [preset] is an index of [cropPresets] (crops are centered, with the chosen shape), 0 for no crop, or -1 for
 * [keepCrop], the crop the photo has already.
 */
internal fun buildEdits(
    width: Int?,
    height: Int?,
    preset: Int,
    keepCrop: EditAction?,
    angle: Int,
    mirror: String?,
    enhance: Boolean,
    strength: Float,
    shadowPoints: List<Pair<Int, Int>> = emptyList(),
    shadowRadius: Float = DEFAULT_SHADOW_RADIUS,
    shadowStrength: Float = 1f,
): List<EditAction> = buildList {
    if (shadowPoints.isNotEmpty()) {
        add(
            EditAction(
                "shadow",
                JsonObject(
                    mapOf(
                        "strength" to JsonPrimitive((shadowStrength * 100).roundToInt() / 100.0),
                        "radius" to JsonPrimitive((shadowRadius * 1000).roundToInt() / 1000.0),
                        "points" to JsonArray(shadowPoints.map { (x, y) -> JsonArray(listOf(JsonPrimitive(x), JsonPrimitive(y))) }),
                    ),
                ),
            ),
        )
    }
    if (preset == -1 && keepCrop != null) {
        add(keepCrop)
    } else if (preset > 0 && width != null && height != null) {
        val target = cropPresets[preset].ratio!!
        val current = width.toDouble() / height
        val w = if (current > target) (height * target).toInt() else width
        val h = if (current > target) height else (width / target).toInt()
        add(
            EditAction(
                "crop",
                JsonObject(
                    mapOf(
                        "x" to JsonPrimitive((width - w) / 2),
                        "y" to JsonPrimitive((height - h) / 2),
                        "width" to JsonPrimitive(w),
                        "height" to JsonPrimitive(h),
                    ),
                ),
            ),
        )
    }
    if (angle != 0) add(EditAction("rotate", JsonObject(mapOf("angle" to JsonPrimitive(angle)))))
    mirror?.let { add(EditAction("mirror", JsonObject(mapOf("axis" to JsonPrimitive(it))))) }
    if (enhance) add(EditAction("enhance", JsonObject(mapOf("strength" to JsonPrimitive((strength * 100).roundToInt() / 100.0)))))
}

private const val DEFAULT_SHADOW_RADIUS = 0.03f
private const val MAX_SHADOW_POINTS = 400 // what the server accepts

/** Where a picture of [imageWidth] x [imageHeight] is drawn when it is fitted inside [boxWidth] x [boxHeight]: left, top, width, height. */
internal fun fittedRect(boxWidth: Float, boxHeight: Float, imageWidth: Int, imageHeight: Int): FloatArray {
    val scale = min(boxWidth / imageWidth, boxHeight / imageHeight)
    val w = imageWidth * scale
    val h = imageHeight * scale
    return floatArrayOf((boxWidth - w) / 2, (boxHeight - h) / 2, w, h)
}

/**
 * The surface the shadow is painted on, over the whole picture: a finger (or a stylus) leaves round stamps of [radius] (a fraction
 * of the long side of the picture), drawn in red; [onPaint] is told where, as 0 to 1000 across and down the picture.
 */
@Composable
private fun ShadowBrush(
    imageWidth: Int,
    imageHeight: Int,
    points: List<Pair<Int, Int>>,
    radius: Float,
    onPaint: (Int, Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val paint by rememberUpdatedState(onPaint)
    Canvas(
        modifier.pointerInput(imageWidth, imageHeight) {
            awaitEachGesture {
                val fit = fittedRect(size.width.toFloat(), size.height.toFloat(), imageWidth, imageHeight)
                fun at(p: Offset) = paint(
                    (((p.x - fit[0]) / fit[2]) * 1000).roundToInt().coerceIn(0, 1000),
                    (((p.y - fit[1]) / fit[3]) * 1000).roundToInt().coerceIn(0, 1000),
                )
                val down = awaitFirstDown()
                down.consume()
                at(down.position)
                do {
                    val change = awaitPointerEvent().changes.firstOrNull() ?: break
                    if (change.pressed) {
                        change.consume()
                        at(change.position)
                    }
                } while (change.pressed)
            }
        },
    ) {
        val fit = fittedRect(size.width, size.height, imageWidth, imageHeight)
        val r = radius * max(fit[2], fit[3])
        points.forEach { (x, y) -> drawCircle(Color(0x4DFF4040), r, Offset(fit[0] + x / 1000f * fit[2], fit[1] + y / 1000f * fit[3])) }
    }
}

/**
 * Full-screen editor of a photo, laid out like the one of Google Photos: the photo on top (hold it to see the original), and
 * under it the tools in two tabs: "Auto" has Remove shadow (paint over a shadow and the server lifts it) and Auto enhance, an
 * automatic correction of exposure, contrast and colour done by the server, each with an intensity slider; "Rotate & crop" has the rotate, flip and crop shapes.
 * The picture shown is made by the server from the original with the chosen edits (nothing is saved until Save). The server
 * keeps the original file and applies the edits to the copies it shows.
 */
@OptIn(ExperimentalMaterial3Api::class, androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun PhotoEditor(assetId: String, onDismiss: () -> Unit, onApplied: () -> Unit) {
    val context = LocalContext.current
    val app = context.app
    val api = app.api
    val scope = rememberCoroutineScope()
    var asset by remember(assetId) { mutableStateOf<AssetDto?>(null) }
    var angle by remember { mutableIntStateOf(0) }
    var mirror by remember { mutableStateOf<String?>(null) }
    var preset by remember { mutableIntStateOf(0) }
    var keepCrop by remember { mutableStateOf<EditAction?>(null) }
    var enhance by remember { mutableStateOf(false) }
    var strength by remember { mutableFloatStateOf(1f) }
    var shadowPoints by remember { mutableStateOf<List<Pair<Int, Int>>>(emptyList()) }
    var shadowRadius by remember { mutableFloatStateOf(DEFAULT_SHADOW_RADIUS) }
    var shadowStrength by remember { mutableFloatStateOf(1f) }
    var painting by remember { mutableStateOf(false) } // the shadow brush is on: the whole picture is shown, to paint on
    var hadEdits by remember { mutableStateOf(false) }
    // the edits the photo had when the editor opened; null until they are known (nothing can be chosen before)
    var initial by remember { mutableStateOf<List<EditAction>?>(null) }
    var tab by remember { mutableIntStateOf(0) }
    var comparing by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var confirmDiscard by remember { mutableStateOf(false) }

    LaunchedEffect(assetId) {
        try {
            val dto = api.asset(assetId)
            val existing = runCatching { api.assetEdits(assetId) }.getOrDefault(emptyList())
            var loadedAngle = 0
            var loadedMirror: String? = null
            var loadedCrop: EditAction? = null
            var loadedEnhance = false
            var loadedStrength = 1f
            var loadedShadow: List<Pair<Int, Int>> = emptyList()
            var loadedShadowRadius = DEFAULT_SHADOW_RADIUS
            var loadedShadowStrength = 1f
            existing.forEach { edit ->
                when (edit.action) {
                    "rotate" -> loadedAngle = edit.param("angle")?.intOrNull ?: 0
                    "mirror" -> loadedMirror = edit.param("axis")?.contentOrNull
                    "crop" -> loadedCrop = edit
                    "enhance" -> {
                        loadedEnhance = true
                        loadedStrength = edit.param("strength")?.floatOrNull ?: 1f
                    }
                    "shadow" -> {
                        loadedShadowRadius = edit.param("radius")?.floatOrNull ?: DEFAULT_SHADOW_RADIUS
                        loadedShadowStrength = edit.param("strength")?.floatOrNull ?: 1f
                        loadedShadow = edit.parameters["points"]?.jsonArray?.mapNotNull {
                            val p = it.jsonArray
                            val x = p.getOrNull(0)?.jsonPrimitive?.intOrNull
                            val y = p.getOrNull(1)?.jsonPrimitive?.intOrNull
                            if (x != null && y != null) x to y else null
                        } ?: emptyList()
                    }
                }
            }
            val w = dto.width ?: dto.exifInfo?.exifImageWidth
            val h = dto.height ?: dto.exifInfo?.exifImageHeight
            hadEdits = existing.isNotEmpty()
            angle = loadedAngle
            mirror = loadedMirror
            keepCrop = loadedCrop
            preset = if (loadedCrop != null) -1 else 0 // what the photo has stays, unless the user chooses otherwise
            enhance = loadedEnhance
            strength = loadedStrength
            shadowPoints = loadedShadow
            shadowRadius = loadedShadowRadius
            shadowStrength = loadedShadowStrength
            // compared through the same builder, so a value written differently by another app does not look like a change
            initial = buildEdits(w, h, preset, loadedCrop, loadedAngle, loadedMirror, loadedEnhance, loadedStrength, loadedShadow, loadedShadowRadius, loadedShadowStrength)
            asset = dto
        } catch (e: Exception) {
            error = e.message ?: "Unable to load the photo"
        }
    }

    val width = asset?.let { it.width ?: it.exifInfo?.exifImageWidth }
    val height = asset?.let { it.height ?: it.exifInfo?.exifImageHeight }
    val edits = buildEdits(width, height, preset, keepCrop, angle, mirror, enhance, strength, shadowPoints, shadowRadius, shadowStrength)
    val hasShadow = shadowPoints.isNotEmpty()
    // painting is on the Auto tab, and needs the size of the picture to know where the finger is on it
    LaunchedEffect(tab, width, height) { if (tab != 0 || width == null || height == null) painting = false }

    fun addShadowPoint(x: Int, y: Int) {
        val last = shadowPoints.lastOrNull()
        // a stamp every third of a brush width keeps the stroke solid with few points
        val moved = if (last == null || width == null || height == null) Float.MAX_VALUE else {
            hypot((x - last.first) / 1000f * width, (y - last.second) / 1000f * height) / max(width, height)
        }
        if (shadowPoints.size < MAX_SHADOW_POINTS && moved >= shadowRadius / 3) shadowPoints = shadowPoints + (x to y)
    }
    val dirty = initial != null && edits != initial

    // the slider is dragged continuously: the server is asked for a new picture only after a short pause
    var applied by remember { mutableStateOf<List<EditAction>?>(null) }
    LaunchedEffect(edits, initial) {
        if (initial == null) return@LaunchedEffect
        if (applied != null) delay(250)
        applied = edits
    }
    val shownEdits = applied ?: edits
    val withoutEnhance = shownEdits.filter { it.action != "enhance" && it.action != "shadow" }
    // while the picture is held the original look is shown (with the same crop and rotation); while painting, the whole picture
    // (nothing cut or turned) with the shadow and enhancement as they are, so the finger is on the picture the server measures
    val wantedUrl = api.editPreviewUrl(
        assetId,
        when {
            comparing -> withoutEnhance
            painting -> shownEdits.filter { it.action == "enhance" || it.action == "shadow" }
            else -> shownEdits
        },
    )
    var shownUrl by remember { mutableStateOf<String?>(null) }
    // so that holding the picture shows the original at once, it is fetched as soon as the enhancement is on
    val compareUrl = api.editPreviewUrl(assetId, withoutEnhance)
    LaunchedEffect(compareUrl, enhance, hasShadow, initial) {
        if ((enhance || hasShadow) && initial != null) SingletonImageLoader.get(context).enqueue(ImageRequest.Builder(context).data(compareUrl).build())
    }

    fun close() {
        if (dirty) confirmDiscard = true else onDismiss()
    }

    fun finish(block: suspend () -> Unit) {
        busy = true
        error = null
        scope.launch {
            try {
                block()
                onApplied()
            } catch (e: Exception) {
                error = e.message ?: "Unable to edit the photo"
                busy = false
            }
        }
    }

    Dialog(
        onDismissRequest = { if (!busy) close() },
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false, dismissOnClickOutside = false),
    ) {
        Surface(Modifier.fillMaxSize(), color = Color.Black, contentColor = Color.White) {
            Column(Modifier.fillMaxSize().systemBarsPadding()) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton({ close() }, enabled = !busy, colors = IconButtonDefaults.iconButtonColors(contentColor = Color.White)) {
                        Icon(Icons.Filled.Close, "Close the editor")
                    }
                    Text("Edit photo", Modifier.weight(1f).padding(start = 8.dp), style = MaterialTheme.typography.titleMedium)
                    if (hadEdits) {
                        TextButton(enabled = !busy, onClick = { finish { api.removeEdits(assetId) } }) { Text("Revert") }
                    }
                    Button(
                        enabled = dirty && !busy,
                        onClick = { finish { if (edits.isEmpty()) api.removeEdits(assetId) else api.applyEdits(assetId, edits) } },
                        modifier = Modifier.padding(horizontal = 8.dp),
                    ) { Text(if (busy) "Saving…" else "Save") }
                }

                val ownPhoto = asset?.let { (it.ownerId == null || it.ownerId == app.session.userId) && it.type == "IMAGE" }
                Box(
                    Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .pointerInput(enhance, hasShadow, painting) {
                            // hold to compare with the original (not while painting: the finger is the brush then)
                            detectTapGestures(onPress = {
                                if ((enhance || hasShadow) && !painting) {
                                    comparing = true
                                    tryAwaitRelease()
                                    comparing = false
                                }
                            })
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    when {
                        asset != null && ownPhoto == true -> {
                            shownUrl?.let {
                                AsyncImage(model = it, contentDescription = null, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
                            }
                            AsyncImage(
                                model = wantedUrl,
                                contentDescription = "Photo being edited",
                                contentScale = ContentScale.Fit,
                                modifier = Modifier.fillMaxSize(),
                                onSuccess = {
                                    shownUrl = wantedUrl
                                    if (error == PREVIEW_ERROR) error = null
                                },
                                onError = { error = PREVIEW_ERROR },
                            )
                            if (shownUrl != wantedUrl) {
                                CircularProgressIndicator(Modifier.align(Alignment.TopStart).padding(12.dp).size(22.dp), strokeWidth = 2.dp, color = Color.White)
                            }
                            if (painting && width != null && height != null) {
                                ShadowBrush(width, height, shadowPoints, shadowRadius, ::addShadowPoint, Modifier.fillMaxSize())
                            }
                            if (comparing) {
                                Text(
                                    "Original",
                                    Modifier.align(Alignment.TopCenter).padding(top = 12.dp).clip(RoundedCornerShape(50)).background(Color(0x99000000)).padding(horizontal = 12.dp, vertical = 4.dp),
                                    style = MaterialTheme.typography.labelLarge,
                                )
                            }
                        }
                        asset != null -> Text("You can only edit your own photos", Modifier.padding(24.dp))
                        error != null -> {}
                        else -> CircularProgressIndicator(color = Color.White)
                    }
                }

                error?.let { Text(it, Modifier.padding(horizontal = 16.dp, vertical = 4.dp), color = MaterialTheme.colorScheme.error) }

                if (asset != null && ownPhoto == true) {
                    PrimaryTabRow(selectedTabIndex = tab, containerColor = Color.Black, contentColor = Color.White) {
                        Tab(selected = tab == 0, onClick = { tab = 0 }, text = { Text("Auto") })
                        Tab(selected = tab == 1, onClick = { tab = 1 }, text = { Text("Rotate & crop") })
                    }
                    Column(Modifier.fillMaxWidth().heightIn(min = 120.dp).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (tab == 0) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                FilterChip(
                                    selected = painting || hasShadow,
                                    onClick = { painting = !painting },
                                    enabled = width != null && height != null,
                                    label = { Text("Remove shadow") },
                                    leadingIcon = { Icon(Icons.Filled.Brush, null, Modifier.size(18.dp)) },
                                )
                                if (painting && hasShadow) TextButton({ shadowPoints = emptyList() }) { Text("Clear") }
                                if (hasShadow && !painting && !enhance) Text("Hold the photo to compare", style = MaterialTheme.typography.bodySmall, color = Color(0xB3FFFFFF))
                            }
                            if (painting) {
                                Text("Paint over the shadow with your finger.", style = MaterialTheme.typography.bodySmall, color = Color(0xB3FFFFFF))
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text("Brush size", style = MaterialTheme.typography.bodyMedium)
                                    Slider(value = shadowRadius, onValueChange = { shadowRadius = it }, valueRange = 0.005f..0.1f, modifier = Modifier.weight(1f).padding(horizontal = 12.dp))
                                }
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text("Intensity", style = MaterialTheme.typography.bodyMedium)
                                    Slider(value = shadowStrength, onValueChange = { shadowStrength = it }, valueRange = 0f..1f, modifier = Modifier.weight(1f).padding(horizontal = 12.dp))
                                    Text("${(shadowStrength * 100).roundToInt()}%", Modifier.size(width = 44.dp, height = 20.dp), style = MaterialTheme.typography.bodyMedium)
                                }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                FilterChip(
                                    selected = enhance,
                                    onClick = { enhance = !enhance },
                                    label = { Text("Auto enhance") },
                                    leadingIcon = { Icon(Icons.Filled.AutoFixHigh, null, Modifier.size(18.dp)) },
                                )
                                if (enhance) Text("Hold the photo to compare", style = MaterialTheme.typography.bodySmall, color = Color(0xB3FFFFFF))
                            }
                            if (enhance) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text("Intensity", style = MaterialTheme.typography.bodyMedium)
                                    Slider(value = strength, onValueChange = { strength = it }, valueRange = 0f..1f, modifier = Modifier.weight(1f).padding(horizontal = 12.dp))
                                    Text("${(strength * 100).roundToInt()}%", Modifier.size(width = 44.dp, height = 20.dp), style = MaterialTheme.typography.bodyMedium)
                                }
                            }
                        } else {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                FilterChip(false, { angle = (angle + 270) % 360 }, label = { Text("Rotate left") })
                                FilterChip(false, { angle = (angle + 90) % 360 }, label = { Text("Rotate right") })
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                FilterChip(mirror == "horizontal", { mirror = if (mirror == "horizontal") null else "horizontal" }, label = { Text("Flip horizontally") })
                                FilterChip(mirror == "vertical", { mirror = if (mirror == "vertical") null else "vertical" }, label = { Text("Flip vertically") })
                            }
                            if (width != null && height != null) {
                                androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if (keepCrop != null) FilterChip(preset == -1, { preset = -1 }, label = { Text("Current crop") })
                                    cropPresets.forEachIndexed { index, item ->
                                        FilterChip(preset == index, { preset = index }, label = { Text(item.label) })
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (confirmDiscard) {
        AlertDialog(
            onDismissRequest = { confirmDiscard = false },
            title = { Text("Discard changes?") },
            text = { Text("Your changes are not saved") },
            confirmButton = { TextButton({ confirmDiscard = false; onDismiss() }) { Text("Discard") } },
            dismissButton = { TextButton({ confirmDiscard = false }) { Text("Keep editing") } },
        )
    }
}
