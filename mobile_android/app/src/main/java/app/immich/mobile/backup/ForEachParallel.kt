package app.immich.mobile.backup

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The most files that can be sent at once, the upper end of the server's setting. */
const val MAX_PARALLEL_UPLOADS = 6

/**
 * Runs [block] for every item, starting them in order, at most [limit] at a time. [limit] is asked again before every start.
 * The blocks take turns on one thread (only one runs between two suspensions), so they may change shared counters. An
 * exception from one of them stops the others.
 */
suspend fun <T> forEachParallel(items: List<T>, limit: () -> Int, block: suspend (T) -> Unit) =
    withContext(Dispatchers.Default.limitedParallelism(1)) {
        coroutineScope {
            val running = MutableStateFlow(0)
            for (item in items) {
                running.first { it < limit().coerceIn(1, MAX_PARALLEL_UPLOADS) }
                running.update { it + 1 }
                launch {
                    try {
                        block(item)
                    } finally {
                        running.update { it - 1 }
                    }
                }
            }
        }
    }
