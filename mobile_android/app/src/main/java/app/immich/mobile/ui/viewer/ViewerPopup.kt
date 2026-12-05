package app.immich.mobile.ui.viewer

import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutLinearInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import kotlinx.coroutines.launch

/** How long the viewer takes to come up and to go away again: short, it is a popup over the grid and not a change of page. */
private const val OPEN_MS = 260
private const val CLOSE_MS = 190

/** The size the popup starts from (and shrinks back to), as a share of the screen. */
private const val START_SCALE = 0.92f

/** Material's "emphasized decelerate": fast at the start, so the popup is there at once, then it settles. */
private val OpenEasing = CubicBezierEasing(0.05f, 0.7f, 0.1f, 1f)

/**
 * The window of the viewer popup: edge to edge like the rest of the app, without the width limit of a platform dialog.
 * Back and a touch outside do not close it by themselves, [ViewerPopup] does, so it can play its closing animation first.
 */
val ViewerPopupProperties = DialogProperties(
    dismissOnBackPress = false,
    dismissOnClickOutside = false,
    usePlatformDefaultWidth = false,
    decorFitsSystemWindows = false,
)

/**
 * Shows the viewer as a modal popup over the screen it was opened from. That screen stays where it is, composed and with its
 * scroll position, so nothing is thrown away when the viewer opens and nothing has to be built again when it closes. The popup
 * itself fades in from the dark and grows a little to its full size, and does the same backwards when it is closed.
 *
 * Meant as the content of a navigation `dialog` destination using [ViewerPopupProperties]. [content] gets the function that
 * closes the popup, to use wherever it used to go back; [onClosed] is called once the closing animation is over, and is the
 * place to pop the destination.
 */
@Composable
fun ViewerPopup(onClosed: () -> Unit, content: @Composable (close: () -> Unit) -> Unit) {
    val shown = remember { Animatable(0f) }
    var closing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val whenClosed by rememberUpdatedState(onClosed)

    // The window draws no dimming of its own (the black of the viewer fades in instead), and its bars have light icons on that black.
    val view = LocalView.current
    SideEffect {
        val window = (view.parent as? DialogWindowProvider)?.window ?: return@SideEffect
        window.setDimAmount(0f)
        val bars = WindowCompat.getInsetsController(window, view)
        bars.isAppearanceLightStatusBars = false
        bars.isAppearanceLightNavigationBars = false
        if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
    }

    // starts once the first frame is composed, so the work of building the viewer is not part of the animation
    LaunchedEffect(Unit) { shown.animateTo(1f, tween(OPEN_MS, easing = OpenEasing)) }

    val close: () -> Unit = {
        if (!closing) {
            closing = true
            scope.launch {
                shown.animateTo(0f, tween(CLOSE_MS, easing = FastOutLinearInEasing))
                whenClosed()
            }
        }
    }
    // the viewer handles Back itself while a slideshow runs; this one catches it when it does not
    BackHandler(onBack = close)

    Box(
        Modifier
            .fillMaxSize()
            // read in the draw phase: the animation moves the popup without recomposing the viewer
            .graphicsLayer {
                val progress = shown.value
                val size = START_SCALE + (1f - START_SCALE) * progress
                alpha = progress
                scaleX = size
                scaleY = size
            },
    ) {
        content(close)
    }
}
