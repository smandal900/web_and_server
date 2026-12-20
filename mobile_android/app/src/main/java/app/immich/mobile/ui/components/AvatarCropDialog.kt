package app.immich.mobile.ui.components

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.ImageDecoder
import android.graphics.Paint
import android.graphics.RectF
import android.net.Uri
import android.os.Build
import androidx.compose.foundation.Canvas as ComposeCanvas
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

private const val OUTPUT_PIXELS = 512
private const val LOAD_PIXELS = 2048
private const val MAX_ZOOM = 5f

/**
 * Choose which part of [uri] becomes the profile picture: the picture is moved and zoomed under a round window (drag, pinch or the
 * slider), like the web page does. [onSave] gets what is inside the window as a 512 px square JPEG (the server only takes JPEG, PNG,
 * WebP or GIF up to 10 MB, and a photo of the phone is often HEIC/AVIF or larger); the dialog shows "Saving" until it returns.
 * [onUnreadable] is called when the image cannot be opened.
 */
@Composable
fun AvatarCropDialog(
    uri: Uri,
    onCancel: () -> Unit,
    onChooseAnother: () -> Unit,
    onUnreadable: () -> Unit,
    onSave: suspend (ByteArray) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var bitmap by remember(uri) { mutableStateOf<Bitmap?>(null) }
    var zoom by remember(uri) { mutableFloatStateOf(1f) }
    var offset by remember(uri) { mutableStateOf(Offset.Zero) } // where the middle of the picture is, from the middle of the window
    var saving by remember { mutableStateOf(false) }

    LaunchedEffect(uri) {
        val loaded = withContext(Dispatchers.IO) { decodeForCrop(context, uri) }
        if (loaded == null) onUnreadable() else bitmap = loaded
    }

    val density = LocalDensity.current
    val window = min(LocalConfiguration.current.screenWidthDp - 48, 360).dp
    val windowPx = with(density) { window.toPx() }

    // the picture's size on screen: the shorter side fills the window at zoom 1
    fun drawn(bmp: Bitmap): Size {
        val scale = windowPx / min(bmp.width, bmp.height) * zoom
        return Size(bmp.width * scale, bmp.height * scale)
    }

    // the picture always covers the whole window
    fun clamp(bmp: Bitmap, o: Offset): Offset {
        val size = drawn(bmp)
        val mx = max(0f, (size.width - windowPx) / 2)
        val my = max(0f, (size.height - windowPx) / 2)
        return Offset(o.x.coerceIn(-mx, mx), o.y.coerceIn(-my, my))
    }

    // zoom around [around] (from the middle of the window), keeping the point under it where it is
    fun zoomTo(bmp: Bitmap, target: Float, around: Offset, pan: Offset) {
        val next = target.coerceIn(1f, MAX_ZOOM)
        val ratio = next / zoom
        zoom = next
        offset = clamp(bmp, around - (around - offset) * ratio + pan)
    }

    Dialog(onDismissRequest = { if (!saving) onCancel() }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
            Column(
                Modifier.fillMaxSize().padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Text("Move and zoom", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface)
                Box(Modifier.padding(top = 24.dp, bottom = 8.dp).size(window), contentAlignment = Alignment.Center) {
                    val bmp = bitmap
                    if (bmp == null) {
                        CircularProgressIndicator()
                    } else {
                        val image = remember(bmp) { bmp.asImageBitmap() }
                        ComposeCanvas(
                            Modifier.size(window).clipToBounds().pointerInput(bmp) {
                                detectTransformGestures { centroid, pan, gestureZoom, _ ->
                                    zoomTo(bmp, zoom * gestureZoom, centroid - Offset(windowPx / 2, windowPx / 2), pan)
                                }
                            },
                        ) {
                            val size = drawn(bmp)
                            drawImage(
                                image,
                                dstOffset = IntOffset(
                                    (windowPx / 2 + offset.x - size.width / 2).roundToInt(),
                                    (windowPx / 2 + offset.y - size.height / 2).roundToInt(),
                                ),
                                dstSize = IntSize(size.width.roundToInt(), size.height.roundToInt()),
                                filterQuality = FilterQuality.High,
                            )
                            // what is outside the circle is dimmed: it is not part of the picture
                            val outside = Path().apply {
                                fillType = PathFillType.EvenOdd
                                addRect(androidx.compose.ui.geometry.Rect(0f, 0f, windowPx, windowPx))
                                addOval(androidx.compose.ui.geometry.Rect(0f, 0f, windowPx, windowPx))
                            }
                            drawPath(outside, Color.Black.copy(alpha = 0.6f))
                            drawCircle(Color.White, radius = windowPx / 2 - 1.dp.toPx(), style = Stroke(2.dp.toPx()))
                        }
                    }
                }
                Slider(
                    value = zoom,
                    onValueChange = { v -> bitmap?.let { zoomTo(it, v, Offset.Zero, Offset.Zero) } },
                    valueRange = 1f..MAX_ZOOM,
                    enabled = bitmap != null && !saving,
                    modifier = Modifier.width(window),
                )
                Row(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onCancel, enabled = !saving) { Text("Cancel") }
                    TextButton(onChooseAnother, enabled = !saving) { Text("Choose another") }
                    TextButton(
                        onClick = {
                            val bmp = bitmap ?: return@TextButton
                            saving = true
                            scope.launch {
                                val size = drawn(bmp)
                                val bytes = withContext(Dispatchers.IO) {
                                    renderCrop(bmp, windowPx, offset, size)
                                }
                                onSave(bytes)
                                saving = false
                            }
                        },
                        enabled = bitmap != null && !saving,
                    ) { Text(if (saving) "Saving…" else "Save") }
                }
            }
        }
    }
}

/** The part of [bmp] inside the window (side [windowPx], the picture [size] big and [offset] from the middle) as a square JPEG. */
private fun renderCrop(bmp: Bitmap, windowPx: Float, offset: Offset, size: Size): ByteArray {
    val k = OUTPUT_PIXELS / windowPx
    val out = Bitmap.createBitmap(OUTPUT_PIXELS, OUTPUT_PIXELS, Bitmap.Config.ARGB_8888)
    val left = (windowPx / 2 + offset.x - size.width / 2) * k
    val top = (windowPx / 2 + offset.y - size.height / 2) * k
    Canvas(out).apply {
        // JPEG has no transparency: a transparent PNG would turn black
        drawColor(android.graphics.Color.WHITE)
        drawBitmap(bmp, null, RectF(left, top, left + size.width * k, top + size.height * k), Paint(Paint.FILTER_BITMAP_FLAG))
    }
    return ByteArrayOutputStream().also { out.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
}

/** The picture of [uri] with its longer side at most [LOAD_PIXELS], turned the right way up. Null when it cannot be read. */
private fun decodeForCrop(context: Context, uri: Uri): Bitmap? = try {
    if (Build.VERSION.SDK_INT >= 28) {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val longSide = max(info.size.width, info.size.height)
            if (longSide > LOAD_PIXELS) {
                val scale = LOAD_PIXELS.toFloat() / longSide
                decoder.setTargetSize((info.size.width * scale).roundToInt().coerceAtLeast(1), (info.size.height * scale).roundToInt().coerceAtLeast(1))
            }
        }
    } else {
        // no HEIC and no rotation before Android 9
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        var sample = 1
        while (max(bounds.outWidth, bounds.outHeight) / sample > LOAD_PIXELS) sample *= 2
        context.contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
        }
    }
} catch (_: Exception) {
    null
}
