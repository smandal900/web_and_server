package app.immich.mobile.backup

import android.content.Context
import android.net.Uri
import android.os.Build
import androidx.core.content.edit
import app.immich.mobile.ImmichApp
import app.immich.mobile.data.AppLog
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** Something to do with files of this phone. [files] maps each one to its checksum. Android needs a screen to run it. */
data class DeviceStep(val kind: Kind, val files: Map<Uri, String>) {
    enum class Kind { BIN, RESTORE, DELETE }
}

/**
 * "Also delete from my phone", ticked in a delete popup of the web app. While such a photo waits in the trash of the server
 * the copy on this phone goes to the bin of the phone, once it is deleted for good there the copy is deleted for good too,
 * and restoring it on the web takes it out of the bin again. Files are matched by checksum, so only files the app has read.
 *
 * [check] works out the next [step]; DeviceDeletesEffect asks Android to carry it out and reports back with [finished].
 * Needs the bin of Android 11.
 */
class DeviceDeletes(private val app: ImmichApp) {
    private val prefs = app.getSharedPreferences("device_deletes", Context.MODE_PRIVATE)
    private val lock = Mutex()

    private val _step = MutableStateFlow<DeviceStep?>(null)
    val step: StateFlow<DeviceStep?> = _step

    /** Set once Android was asked about the current step, so it is not asked twice. */
    var launched = false

    /** What the user said no to; not asked about again until the app is started anew. */
    private val declined = mutableSetOf<Pair<DeviceStep.Kind, Uri>>()

    // the files this moved to the bin: kept so that one the user takes back out by hand is not moved there again
    private val binnedKey get() = "binned:${app.session.userId}"

    private fun binned(): MutableMap<Uri, String> = prefs.getStringSet(binnedKey, emptySet()).orEmpty()
        .associateTo(mutableMapOf()) { Uri.parse(it.substringBefore('\t')) to it.substringAfter('\t') }

    private fun saveBinned(files: Map<Uri, String>) =
        prefs.edit { putStringSet(binnedKey, files.map { (uri, checksum) -> "$uri\t$checksum" }.toSet()) }

    /**
     * Files the user deleted in the app with "Delete from server also" ticked, each with its cache key: they are in the bin
     * already. Kept like the ones [check] moved there, so restoring the photo brings the file back and deleting it for good
     * removes it.
     */
    suspend fun remember(files: Map<Uri, String>) = lock.withLock {
        if (Build.VERSION.SDK_INT < 30 || files.isEmpty()) return@withLock
        val checksums = app.backup.checksums()
        val binned = binned()
        files.forEach { (uri, key) -> checksums[key]?.let { binned[uri] = it } }
        saveBinned(binned)
    }

    suspend fun check() = lock.withLock {
        if (Build.VERSION.SDK_INT < 30 || _step.value != null) return@withLock
        if (!app.session.isLoggedIn || !LocalMedia.hasPermission(app)) return@withLock
        // read before the server is asked: a delete made offline that it has not heard of yet must not look like a restore
        val unsent = app.pending.hasDeviceTrash
        val server = try {
            app.api.deviceDeletes()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return@withLock // offline: the next time
        }
        val trashed = server.trashed.toHashSet()
        val deleted = server.deleted.toHashSet()
        val binned = binned()
        if (trashed.isEmpty() && deleted.isEmpty() && binned.isEmpty()) return@withLock

        val checksums = app.backup.checksums()
        val (gallery, bin) = withContext(Dispatchers.IO) { LocalMedia.query(app, null) to LocalMedia.queryTrashed(app) }
        val inGallery = gallery.mapTo(HashSet()) { it.uri }
        val inBin = bin.mapTo(HashSet()) { it.uri }
        // forget files that are gone, and those back in the gallery that the server no longer asks about
        val kept = binned.filter { (uri, checksum) -> uri in inBin || (uri in inGallery && (checksum in trashed || checksum in deleted)) }
        if (kept.size != binned.size) saveBinned(kept)

        fun next(kind: DeviceStep.Kind, files: List<Pair<Uri, String>>): DeviceStep? =
            files.filter { (uri, _) -> (kind to uri) !in declined }.take(BATCH)
                .takeIf { it.isNotEmpty() }?.let { DeviceStep(kind, it.toMap()) }

        val restore = if (unsent) emptyList() else bin.mapNotNull { file ->
            kept[file.uri]?.takeIf { it !in trashed && it !in deleted }?.let { file.uri to it }
        }
        val delete = bin.mapNotNull { file ->
            (kept[file.uri] ?: checksums[file.cacheKey])?.takeIf { it in deleted }?.let { file.uri to it }
        } + gallery.mapNotNull { file ->
            checksums[file.cacheKey]?.takeIf { it in deleted && file.uri !in kept }?.let { file.uri to it }
        }
        val move = gallery.mapNotNull { file ->
            checksums[file.cacheKey]?.takeIf { it in trashed && file.uri !in kept }?.let { file.uri to it }
        }
        launched = false
        _step.value = next(DeviceStep.Kind.RESTORE, restore) ?: next(DeviceStep.Kind.DELETE, delete) ?: next(DeviceStep.Kind.BIN, move)
    }

    /** Android ran the current step ([done]) or the user refused it. Goes on with what is left. */
    suspend fun finished(done: Boolean) {
        lock.withLock {
            val current = _step.value ?: return
            if (done) {
                val binned = binned()
                if (current.kind == DeviceStep.Kind.BIN) binned.putAll(current.files) else current.files.keys.forEach { binned.remove(it) }
                saveBinned(binned)
                AppLog.i("DeviceDeletes", "${current.kind} done for ${current.files.size} files")
            } else {
                current.files.keys.forEach { declined += current.kind to it }
            }
            _step.value = null
        }
        if (done) app.backup.scanDevice()
        check()
    }

    private companion object {
        const val BATCH = 500
    }
}
