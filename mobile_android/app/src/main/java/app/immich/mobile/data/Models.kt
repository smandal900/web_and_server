package app.immich.mobile.data

import androidx.compose.runtime.Immutable
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

@Serializable
data class LoginRequest(val email: String, val password: String)

@Serializable
data class LoginResponse(
    val accessToken: String,
    val userId: String,
    val userEmail: String = "",
    val name: String = "",
    @Serializable(with = FlagOrBool::class) val isAdmin: Boolean = false,
    val profileImagePath: String = "",
    @Serializable(with = FlagOrBool::class) val shouldChangePassword: Boolean = false,
)

@Serializable
data class PingResponse(val res: String = "")

@Serializable
data class ServerFeatures(
    @Serializable(with = FlagOrBool::class) val smartSearch: Boolean = false,
    @Serializable(with = FlagOrBool::class) val trash: Boolean = true,
    @Serializable(with = FlagOrBool::class) val map: Boolean = false,
    @Serializable(with = FlagOrBool::class) val facialRecognition: Boolean = false,
    /** The admin turned on real-time transcoding: big videos can be played smaller, converted while they play. */
    @Serializable(with = FlagOrBool::class) val realtimeTranscoding: Boolean = false,
    /** Seconds of a converted video to have ready before it starts and after a stall: the admin's choice, 5 to 30. */
    val realtimeBufferSeconds: Int = 20,
)

@Serializable
data class ServerAbout(val version: String = "")

@Serializable
data class ServerStorage(
    val diskUse: String = "",
    val diskSize: String = "",
    val diskUsagePercentage: Double = 0.0,
)

@Serializable
data class ServerConfig(
    val trashDays: Int = 30,
    /** Bytes per chunk of a chunked upload; 0 when the server does not say. A file this small is not chunked. */
    val chunkSize: Long = 0,
    val loginPageMessage: String = "",
    val mapLightStyleUrl: String = "",
    val mapDarkStyleUrl: String = "",
    val externalDomain: String = "",
)

@Serializable
data class UserDto(
    val id: String,
    val name: String = "",
    val email: String = "",
    val profileImagePath: String = "",
    val quotaSizeInBytes: Long? = null,
    val quotaUsageInBytes: Long? = null,
)

@Serializable
data class AssetStats(val images: Int = 0, val videos: Int = 0, val total: Int = 0)

@Serializable
data class TimeBucketDto(val timeBucket: String, val count: Int, val days: List<DayCount> = emptyList())

/** One day of a month in the outline: "2026-12-10" and how many photos the server has on it. */
@Serializable
data class DayCount(val day: String, val count: Int, val ratio: Double = 1.0, val tiles: Int = -1)

/** One photo of the list that `GET /timeline/bucket` returns for a month. */
@Serializable
data class TimeBucketAsset(
    val id: String,
    @Serializable(with = FlagOrBool::class) val isFavorite: Boolean = false,
    @Serializable(with = FlagOrBool::class) val isImage: Boolean = true,
    @Serializable(with = FlagOrBool::class) val isTrashed: Boolean = false,
    val duration: Int? = null,
    @Serializable(with = EpochOrIsoText::class) val fileCreatedAt: String? = null,
    /** Hours between UTC and the clock of the place where the photo was taken: with fileCreatedAt it gives the photographer's day. */
    val localOffsetHours: Double = 0.0,
    /** The server's decision on similar photos: the photos of one group share this id, null when alone. */
    val similarId: String? = null,
    val ratio: Double = 1.0,
    @Serializable(with = EpochOrIsoText::class) val updatedAt: String? = null,
    val livePhotoVideoId: String? = null,
    val ownerId: String? = null,
    val visibility: String? = null,
    /** For the cover of a stack: the stack's id (text) and how many photos it holds (a number). */
    val stack: List<JsonPrimitive>? = null,
)

/** The id of a stand-in tile for a server photo whose picture address is not known (a month never loaded, shown offline): plain grey. */
const val OFFLINE_ID_PREFIX = "offline:"

/** What the grids and the viewer need to know about an asset. */
@Immutable
data class AssetItem(
    val id: String,
    val isImage: Boolean,
    val isFavorite: Boolean = false,
    val isTrashed: Boolean = false,
    val ratio: Double = 1.0,
    val durationMs: Int? = null,
    val version: String? = null,
    val livePhotoVideoId: String? = null,
    val ownerId: String? = null,
    val createdAt: String? = null,
    val visibility: String? = null,
    val stackCount: Int = 0,
    val stackId: String? = null,
    /** Set for photos and videos that are on this device: where to read them from. */
    val localUri: String? = null,
    /** For device photos: whether the server has them, null when that is not known yet. */
    val backedUp: Boolean? = null,
    val takenMillis: Long = 0,
    /** For device photos the server has: the id of the same photo on the server. */
    val remoteId: String? = null,
    /** Server photos: the hours between UTC and the clock where it was taken (see [TimeBucketAsset.localOffsetHours]). */
    val offsetHours: Double = 0.0,
    /** Server photos: the photos of one group of similar ones share this id (decided by the server), null when alone. */
    val similarId: String? = null,
    /** A photo of the server that cannot be shown while the phone is offline: a grey tile that says so when it is tapped. */
    val offlineOnly: Boolean = false,
    /** A device photo the server also has, shown offline: [createdAt] and [offsetHours] are the server's, so it sits on the same day as online. */
    val serverDay: Boolean = false,
) {
    val isVideo get() = !isImage
    val isLocal get() = localUri != null

    /** Whether the server cannot supply it now: a grey tile, or a photo of the server while [offline]. */
    fun unreachable(offline: Boolean) = offlineOnly || (offline && !isLocal)
}

fun List<TimeBucketAsset>.toItems(): List<AssetItem> = map { a ->
    AssetItem(
        id = a.id,
        isImage = a.isImage,
        isFavorite = a.isFavorite,
        isTrashed = a.isTrashed,
        ratio = a.ratio.takeIf { it > 0 } ?: 1.0,
        durationMs = a.duration,
        version = a.updatedAt,
        livePhotoVideoId = a.livePhotoVideoId,
        ownerId = a.ownerId,
        createdAt = a.fileCreatedAt,
        visibility = a.visibility,
        stackCount = a.stack?.getOrNull(1)?.intOrNull ?: 0,
        stackId = a.stack?.getOrNull(0)?.contentOrNull,
        offsetHours = a.localOffsetHours,
        similarId = a.similarId,
    )
}

@Serializable
data class ExifDto(
    val city: String? = null,
    val country: String? = null,
    val state: String? = null,
    val dateTimeOriginal: String? = null,
    val description: String? = null,
    val exifImageHeight: Int? = null,
    val exifImageWidth: Int? = null,
    val exposureTime: String? = null,
    val fNumber: Double? = null,
    val fileSizeInByte: Long? = null,
    val focalLength: Double? = null,
    val iso: Int? = null,
    val latitude: Double? = null,
    val longitude: Double? = null,
    val lensModel: String? = null,
    val make: String? = null,
    val model: String? = null,
    val timeZone: String? = null,
)

@Serializable
data class PersonDto(
    val id: String,
    val name: String = "",
    @Serializable(with = FlagOrBool::class) val isHidden: Boolean = false,
    @Serializable(with = FlagOrBool::class) val isFavorite: Boolean = false,
    @Serializable(with = EpochOrIsoText::class) val updatedAt: String? = null,
    val birthDate: String? = null,
)

@Serializable
data class AssetDto(
    val id: String,
    val type: String = "IMAGE",
    val originalFileName: String = "",
    val originalMimeType: String? = null,
    @Serializable(with = EpochOrIsoText::class) val fileCreatedAt: String? = null,
    @Serializable(with = EpochOrIsoText::class) val localDateTime: String? = null,
    @Serializable(with = FlagOrBool::class) val isFavorite: Boolean = false,
    @Serializable(with = FlagOrBool::class) val isArchived: Boolean = false,
    @Serializable(with = FlagOrBool::class) val isTrashed: Boolean = false,
    val duration: JsonElement? = null,
    val width: Int? = null,
    val height: Int? = null,
    @Serializable(with = EpochOrIsoText::class) val updatedAt: String? = null,
    val livePhotoVideoId: String? = null,
    val ownerId: String? = null,
    val visibility: String? = null,
    val exifInfo: ExifDto? = null,
    val people: List<PersonDto> = emptyList(),
    val stack: StackDto? = null,
)

@Serializable
data class StackDto(val id: String = "", val assetCount: Int = 0, val primaryAssetId: String = "")

fun AssetDto.toItem(): AssetItem {
    val w = width ?: exifInfo?.exifImageWidth
    val h = height ?: exifInfo?.exifImageHeight
    return AssetItem(
        id = id,
        isImage = type == "IMAGE",
        isFavorite = isFavorite,
        isTrashed = isTrashed,
        ratio = if (w != null && h != null && w > 0 && h > 0) w.toDouble() / h else 1.0,
        durationMs = durationToMillis(duration),
        version = updatedAt,
        livePhotoVideoId = livePhotoVideoId,
        ownerId = ownerId,
        createdAt = fileCreatedAt,
        visibility = visibility,
        stackCount = stack?.assetCount ?: 0,
        stackId = stack?.id?.ifBlank { null },
    )
}

/** The duration is a number of milliseconds on current servers and an `h:mm:ss.SSS` string on older ones. */
fun durationToMillis(element: JsonElement?): Int? {
    if (element == null || element is JsonNull) return null
    val primitive = element as? JsonPrimitive ?: return null
    primitive.doubleOrNull?.let { return it.toInt() }
    val text = primitive.contentOrNull ?: return null
    val parts = text.split(":")
    if (parts.size != 3) return null
    val seconds = parts[2].toDoubleOrNull() ?: return null
    val total = (parts[0].toDoubleOrNull() ?: 0.0) * 3600 + (parts[1].toDoubleOrNull() ?: 0.0) * 60 + seconds
    return (total * 1000).toInt()
}

@Serializable
data class AlbumDto(
    val id: String,
    val albumName: String = "",
    val description: String = "",
    val albumThumbnailAssetId: String? = null,
    val assetCount: Int = 0,
    @Serializable(with = FlagOrBool::class) val shared: Boolean = false,
    val startDate: String? = null,
    val endDate: String? = null,
    @Serializable(with = EpochOrIsoText::class) val updatedAt: String? = null,
    val ownerId: String? = null,
    val order: String? = null,
    @Serializable(with = FlagOrBool::class) val isActivityEnabled: Boolean = true,
    val owner: UserDto? = null,
    val albumUsers: List<AlbumUserDto> = emptyList(),
)

@Serializable
data class PeopleResponse(val people: List<PersonDto> = emptyList(), @Serializable(with = FlagOrBool::class) val hasNextPage: Boolean? = null, val total: Int = 0)

@Serializable
data class SearchResponse(val assets: SearchAssets = SearchAssets())

@Serializable
data class SearchAssets(
    val items: List<AssetDto> = emptyList(),
    val nextPage: String? = null,
    val total: Int = 0,
)

@Serializable
data class CreateAlbumRequest(val albumName: String, val assetIds: List<String> = emptyList())

@Serializable
data class UpdateAlbumRequest(val albumName: String? = null, val description: String? = null)

@Serializable
data class AddToAlbumsRequest(val albumIds: List<String>, val assetIds: List<String>)

@Serializable
data class BulkIds(val ids: List<String>)

@Serializable
data class BulkUpdate(val ids: List<String>, val isFavorite: Boolean? = null, val visibility: String? = null)

@Serializable
data class BulkDelete(val ids: List<String>, val force: Boolean = false, val deleteFromDevice: Boolean? = null)

@Serializable
data class MetadataSearchRequest(
    val originalFileName: String? = null,
    val type: String? = null,
    val isFavorite: Boolean? = null,
    val city: String? = null,
    val country: String? = null,
    val personIds: List<String>? = null,
    val takenAfter: String? = null,
    val takenBefore: String? = null,
    val createdAfter: String? = null,
    val make: String? = null,
    val model: String? = null,
    val order: String? = null,
    val withExif: Boolean = false,
    val page: Int = 1,
    val size: Int = 100,
)

@Serializable
data class SmartSearchRequest(
    val query: String,
    val type: String? = null,
    val isFavorite: Boolean? = null,
    val personIds: List<String>? = null,
    val city: String? = null,
    val country: String? = null,
    val takenAfter: String? = null,
    val takenBefore: String? = null,
    val createdAfter: String? = null,
    val make: String? = null,
    val model: String? = null,
    val page: Int = 1,
    val size: Int = 100,
)

@Serializable
data class MemoryDto(
    val id: String,
    val type: String = "",
    @Serializable(with = EpochOrIsoText::class) val memoryAt: String? = null,
    val data: MemoryData? = null,
    val assets: List<AssetDto> = emptyList(),
)

@Serializable
data class MemoryData(val year: Int? = null)

@Serializable
data class BulkCheckItem(val id: String, val checksum: String)

@Serializable
data class BulkCheckRequest(val assets: List<BulkCheckItem>)

@Serializable
data class BulkCheckResult(val id: String, val action: String, val reason: String? = null, val assetId: String? = null)

/** `chunkSize` and `parallelUploads`: the server tells them here, so a backup needs no request to /server/config (another server process) before it uploads. */
@Serializable
data class BulkCheckResponse(val results: List<BulkCheckResult> = emptyList(), val chunkSize: Long = 0, val parallelUploads: Int = 0)

@Serializable
data class ChunkedUploadRequest(
    val filename: String,
    val size: Long,
    val fileCreatedAt: String,
    val fileModifiedAt: String,
    val duration: Int? = null,
    val isFavorite: Boolean? = null,
    /** The server puts the photo in the album with this name (Settings > Backup > Sync albums) when the upload is complete. */
    val albumName: String? = null,
)

@Serializable
data class ChunkedUploadSession(
    val uploadId: String,
    val chunkSize: Long,
    val totalChunks: Int,
    val receivedChunks: List<Int> = emptyList(),
)

@Serializable
data class UploadResponse(val id: String? = null, @SerialName("status") val status: String = "created") // no id when status is "deleted"

/**
 * `GET /assets/deleted`, lowercase hex SHA-1: the files deleted for good on the server, and those in its trash that this
 * phone keeps ("also delete from my phone" not ticked).
 */
@Serializable
data class DeletedFiles(val checksums: List<String> = emptyList(), val trashed: List<String> = emptyList())

/** `GET /assets/device-deletes`: checksums of photos in the trash of the server and of those deleted for good there. */
@Serializable
data class DeviceDeleteList(val trashed: List<String> = emptyList(), val deleted: List<String> = emptyList())

@Serializable
data class AlbumUserDto(val user: UserDto, val role: String = "editor")
