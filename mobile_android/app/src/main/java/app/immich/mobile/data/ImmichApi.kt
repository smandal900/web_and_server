package app.immich.mobile.data

import android.os.Build
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import app.immich.mobile.backup.MAX_PARALLEL_UPLOADS
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class ApiException(val code: Int, message: String) : IOException(message)

/** The filters that decide which assets a timeline shows. */
data class TimelineQuery(
    val albumId: String? = null,
    val personId: String? = null,
    val isFavorite: Boolean? = null,
    val isTrashed: Boolean? = null,
    val visibility: String? = null,
    val withStacked: Boolean = false,
    val withPartners: Boolean = false,
    val order: String? = null,
    val orderBy: String? = null,
    val userId: String? = null,
    /** "IMAGE" or "VIDEO": the server lists only that kind of asset (months and their contents). Null: both. */
    val type: String? = null,
) {
    fun toParams(): Map<String, String> = buildMap {
        albumId?.let { put("albumId", it) }
        personId?.let { put("personId", it) }
        isFavorite?.let { put("isFavorite", it.toString()) }
        isTrashed?.let { put("isTrashed", it.toString()) }
        visibility?.let { put("visibility", it) }
        order?.let { put("order", it) }
        orderBy?.let { put("orderBy", it) }
        userId?.let { put("userId", it) }
        type?.let { put("type", it) }
        if (withStacked) put("withStacked", "true")
        if (withPartners) put("withPartners", "true")
    }
}

/** A small hand written client for the parts of the Immich REST API the app uses. */
class ImmichApi(private val session: SessionStore, internal val saved: ApiCache, private val onUnauthorized: () -> Unit) {
    /** Set by the connection monitor after two failed looks in a row: saved answers are used at once, without waiting for a timeout. */
    @Volatile
    var assumeOffline: Boolean = false

    /** Asked before every request: false when Android has no network at all, so the request fails at once instead of timing out. */
    @Volatile
    var hasNetwork: () -> Boolean = { true }

    val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
        coerceInputValues = true
    }

    /** Rebuilt by [reloadClientCertificate] when the SSL client certificate changes. */
    @Volatile
    var client: OkHttpClient = buildClient()
        private set

    fun reloadClientCertificate() {
        client = buildClient()
    }

    private fun buildClient(): OkHttpClient = OkHttpClient.Builder()
        .apply { ClientCert.sslConfig()?.let { (factory, trust) -> sslSocketFactory(factory, trust) } }
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .addInterceptor { chain ->
            val request = chain.request().newBuilder().apply {
                if (session.token.isNotEmpty() && chain.request().header(TOKEN_HEADER) == null) {
                    header(TOKEN_HEADER, session.token)
                }
                header("deviceModel", Build.MODEL)
                header("deviceType", "Android")
                session.customHeaders.forEach { (name, value) ->
                    // a header the user typed wrongly must not break every request
                    runCatching { header(name, value) }
                }
            }.build()
            chain.proceed(request)
        }
        .build()

    /** The address chosen from the list in Settings > Networking, or null to use the one the user signed in with. */
    @Volatile
    var endpointOverride: String? = null

    val baseUrl: String get() = endpointOverride ?: session.serverUrl

    // ---- URLs of images and videos, loaded through the authenticated client -------------------------------------

    fun thumbnailUrl(id: String, version: String? = null) = assetUrl(id, "thumbnail", "size=thumbnail", version)

    fun previewUrl(id: String, version: String? = null) = assetUrl(id, "thumbnail", "size=preview", version)

    fun originalUrl(id: String) = "$baseUrl/assets/$id/original"

    fun videoUrl(id: String) = "$baseUrl/assets/$id/video/playback"

    /**
     * The HLS playlist of a video the server converts while it plays (real-time transcoding). The server answers 404 for
     * a video that is already small enough: the player then falls back on [videoUrl].
     */
    fun streamUrl(id: String) = "$baseUrl/assets/$id/video/stream/index.m3u8"

    /** The last answer about real-time transcoding, with the server it came from and when. See [realtimeTranscoding]. */
    private class TranscodingAnswer(val server: String, val on: Boolean, val bufferSeconds: Int, val at: Long)

    private var transcoding: TranscodingAnswer? = null

    private fun recentTranscoding(): TranscodingAnswer? =
        transcoding?.takeIf { it.server == baseUrl && System.currentTimeMillis() - it.at < TRANSCODING_CACHE_MS }

    /** The answer for the current server when it is known and recent, else null. Cheap: nothing is fetched. */
    fun cachedRealtimeTranscoding(): Boolean? = recentTranscoding()?.on

    /**
     * How many seconds of a converted video the player has ready before it starts, and again after a stall: the admin's choice
     * (System settings > FFmpeg > Buffer before playing), from the same answer as [realtimeTranscoding]; 20 until it is known.
     */
    fun streamBufferMs(): Int = (recentTranscoding()?.bufferSeconds ?: DEFAULT_STREAM_BUFFER_SECONDS) * 1000

    /**
     * Whether the server converts videos while they play. Remembered for a few minutes, so opening a video does not wait for
     * the server each time; an admin who turns it on or off is noticed after that. Offline counts as "no" and is not remembered.
     */
    suspend fun realtimeTranscoding(): Boolean {
        cachedRealtimeTranscoding()?.let { return it }
        val features = runCatching { features() }.getOrNull() ?: return false
        transcoding = TranscodingAnswer(baseUrl, features.realtimeTranscoding, features.realtimeBufferSeconds.coerceIn(5, 30), System.currentTimeMillis())
        return features.realtimeTranscoding
    }

    fun personThumbnailUrl(id: String, updatedAt: String? = null) =
        "$baseUrl/people/$id/thumbnail" + (updatedAt?.let { "?c=$it" } ?: "")

    fun userAvatarUrl(id: String) = "$baseUrl/users/$id/profile-image"

    private fun assetUrl(id: String, endpoint: String, size: String, version: String?): String =
        "$baseUrl/assets/$id/$endpoint?$size" + (version?.let { "&c=${java.net.URLEncoder.encode(it, "UTF-8")}" } ?: "")

    // ---- Connecting ------------------------------------------------------------------------------------------------

    /**
     * Finds the API root for what the user typed. A missing scheme is tried as https first and then as http.
     * Returns null when no server answers the ping.
     */
    suspend fun resolveServer(input: String, timeoutMs: Long = 0): String? {
        val trimmed = input.trim().trimEnd('/')
        if (trimmed.isEmpty()) return null
        val candidates = if (trimmed.contains("://")) listOf(trimmed) else listOf("https://$trimmed", "http://$trimmed")
        for (candidate in candidates) {
            val root = candidate.removeSuffix("/api").trimEnd('/') + "/api"
            if (ping(root, timeoutMs)) return root
        }
        return null
    }

    private suspend fun ping(root: String, timeoutMs: Long = 0): Boolean = try {
        val request = Request.Builder().url("$root/server/ping").build()
        val body = execute(request, notifyUnauthorized = false, timeoutMs = timeoutMs)
        json.decodeFromString<PingResponse>(body).res == "pong"
    } catch (_: Exception) {
        false
    }

    /** Whether the server answers right now, a cheap request used to notice that the connection was lost or came back. */
    suspend fun isReachable(): Boolean = ping(baseUrl, 5_000)

    suspend fun login(root: String, email: String, password: String): LoginResponse {
        val body = json.encodeToString(LoginRequest(email, password))
        val request = Request.Builder().url("$root/auth/login").post(body.jsonBody()).build()
        return json.decodeFromString(execute(request, notifyUnauthorized = false))
    }

    suspend fun logout() {
        runCatching { post("/auth/logout", null) }
    }

    suspend fun validateToken(): Boolean = try {
        post("/auth/validateToken", null)
        true
    } catch (e: ApiException) {
        e.code != 401
    } catch (_: IOException) {
        true // offline, keep the session
    }

    // ---- Server and user ----------------------------------------------------------------------------------------

    suspend fun me(): UserDto = get("/users/me")

    suspend fun features(): ServerFeatures = get("/server/features")

    suspend fun about(): ServerAbout = get("/server/about")

    suspend fun storage(): ServerStorage = get("/server/storage")

    suspend fun config(): ServerConfig = get("/server/config")

    suspend fun assetStats(): AssetStats = get("/assets/statistics")

    // ---- Timeline -----------------------------------------------------------------------------------------------

    suspend fun timelineBuckets(query: TimelineQuery): List<TimeBucketDto> =
        json.decodeFromString(fetchTimeline("/timeline/months", query, query.toParams()))

    suspend fun timelineBucket(query: TimelineQuery, bucket: String): List<AssetItem> {
        val assets: List<TimeBucketAsset> = json.decodeFromString(fetchTimeline("/timeline/bucket", query, bucketParams(query, bucket)))
        return assets.toItems()
    }

    private fun bucketParams(query: TimelineQuery, bucket: String) = query.toParams() + ("timeBucket" to bucket)

    /**
     * The month as the server last answered, read from the phone without asking the server: it shows the month at once while the
     * server is asked again (it may be out of date by then). Null when the month was never loaded, or its query is private.
     */
    suspend fun keptTimelineBucket(query: TimelineQuery, bucket: String): List<AssetItem>? {
        if (!query.keepable()) return null
        return withContext(Dispatchers.IO) {
            val kept = saved.timeline.peek("/timeline/bucket", bucketParams(query, bucket)) ?: return@withContext null
            runCatching { json.decodeFromString<List<TimeBucketAsset>>(kept.body).toItems() }.getOrNull()
        }
    }

    /**
     * The months of the last answer, read from the phone without asking the server: the grid shows them at once, and offline it is
     * made from them. Null when none are kept, or the query is private. Reads a small file: call it off the main thread when it can wait.
     */
    fun keptTimelineBuckets(query: TimelineQuery): List<TimeBucketDto>? {
        if (!query.keepable()) return null
        val kept = saved.timeline.peek("/timeline/months", query.toParams()) ?: return null
        return runCatching { json.decodeFromString<List<TimeBucketDto>>(kept.body) }.getOrNull()
    }

    /** How many photos the kept answer for a month lists, -1 when none is kept (or the query is private). Cheap: reads one line. */
    suspend fun keptTimelineCount(query: TimelineQuery, bucket: String): Int {
        if (!query.keepable()) return -1
        return withContext(Dispatchers.IO) { saved.timeline.count("/timeline/bucket", bucketParams(query, bucket)) }
    }

    /** The Bin and the locked folder are private: nothing of them is kept on the phone. */
    private fun TimelineQuery.keepable() = isTrashed != true && visibility != "locked"

    /**
     * A GET of the timeline. The ETag of the answer kept last time goes with the question: when nothing changed the server answers
     * with an empty 304 and the kept answer is used, so an unchanged month costs a few hundred bytes. A new answer is kept for
     * the next time. Errors are those of [execute]; nothing is read from the kept answers when the server cannot be reached.
     */
    private suspend fun fetchTimeline(path: String, query: TimelineQuery, params: Map<String, String>): String {
        if (!query.keepable()) return execute(Request.Builder().url(url(path, params)).build())
        val kept = withContext(Dispatchers.IO) { saved.timeline.peek(path, params) }
        val request = Request.Builder().url(url(path, params)).apply {
            if (kept != null && kept.etag.isNotEmpty()) header("If-None-Match", kept.etag)
        }.build()
        return execute(
            request,
            notModified = kept?.body,
            keep = { etag, body ->
                // a month also keeps how many photos it lists, so the background fetch can tell which months it has without reading them
                val count = if (path == "/timeline/bucket") runCatching { json.decodeFromString<List<TimeBucketAsset>>(body).size }.getOrDefault(-1) else -1
                saved.timeline.save(path, params, etag, count, body)
            },
        )
    }

    // ---- Assets -----------------------------------------------------------------------------------------------

    suspend fun asset(id: String): AssetDto = get("/assets/$id")

    suspend fun setFavorite(ids: Collection<String>, favorite: Boolean) {
        put("/assets", json.encodeToString(BulkUpdate(ids.toList(), isFavorite = favorite)))
    }

    suspend fun setVisibility(ids: Collection<String>, visibility: String) {
        put("/assets", json.encodeToString(BulkUpdate(ids.toList(), visibility = visibility)))
    }

    /** [deleteFromDevice]: the copy on this phone goes with the server's, also once that is deleted for good. */
    suspend fun trash(ids: Collection<String>, force: Boolean = false, deleteFromDevice: Boolean? = null) {
        delete("/assets", json.encodeToString(BulkDelete(ids.toList(), force, deleteFromDevice)))
    }

    suspend fun restore(ids: Collection<String>) {
        post("/trash/restore/assets", json.encodeToString(BulkIds(ids.toList())))
    }

    suspend fun restoreAllTrash() {
        post("/trash/restore", null)
    }

    suspend fun emptyTrash() {
        post("/trash/empty", null)
    }

    /** Downloads the original file of an asset to [target]. */
    suspend fun downloadOriginal(id: String, target: File, onProgress: (Long, Long) -> Unit = { _, _ -> }, url: String = originalUrl(id)) {
        val request = Request.Builder().url(url).build()
        client.newCall(request).await().use { response ->
            if (!response.isSuccessful) throw ApiException(response.code, "Download failed (${response.code})")
            val body = response.body ?: throw IOException("Empty response")
            val total = body.contentLength()
            withContext(Dispatchers.IO) {
                body.byteStream().use { input ->
                    target.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        var copied = 0L
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            output.write(buffer, 0, read)
                            copied += read
                            onProgress(copied, total)
                        }
                    }
                }
            }
        }
    }

    // ---- Albums -------------------------------------------------------------------------------------------------

    suspend fun albums(): List<AlbumDto> = get("/albums")

    suspend fun sharedAlbums(): List<AlbumDto> = get("/albums", mapOf("shared" to "true"))

    suspend fun album(id: String): AlbumDto = get("/albums/$id")

    suspend fun createAlbum(name: String, assetIds: List<String> = emptyList()): AlbumDto =
        json.decodeFromString(post("/albums", json.encodeToString(CreateAlbumRequest(name, assetIds))))

    suspend fun renameAlbum(id: String, name: String) {
        patch("/albums/$id", json.encodeToString(UpdateAlbumRequest(albumName = name)))
    }

    suspend fun deleteAlbum(id: String) {
        delete("/albums/$id", null)
    }

    suspend fun addToAlbums(albumIds: List<String>, assetIds: List<String>) {
        put("/albums/assets", json.encodeToString(AddToAlbumsRequest(albumIds, assetIds)))
    }

    suspend fun removeFromAlbum(albumId: String, assetIds: List<String>) {
        delete("/albums/$albumId/assets", json.encodeToString(BulkIds(assetIds)))
    }

    // ---- People, memories, search -------------------------------------------------------------------------------

    suspend fun people(page: Int = 1, size: Int = 500): PeopleResponse =
        get("/people", mapOf("page" to page.toString(), "size" to size.toString()))

    suspend fun person(id: String): PersonDto = get("/people/$id")

    suspend fun renamePerson(id: String, name: String) {
        put("/people/$id", """{"name":${json.encodeToString(name)}}""")
    }

    suspend fun memories(): List<MemoryDto> = get("/memories")

    suspend fun searchMetadata(request: MetadataSearchRequest): SearchAssets =
        json.decodeFromString<SearchResponse>(post("/search/metadata", json.encodeToString(request))).assets

    suspend fun searchSmart(request: SmartSearchRequest): SearchAssets =
        json.decodeFromString<SearchResponse>(post("/search/smart", json.encodeToString(request))).assets

    suspend fun suggestions(type: String): List<String> =
        get("/search/suggestions", mapOf("type" to type))

    // ---- Uploads ------------------------------------------------------------------------------------------------

    /** The chunk size of the server in bytes, learned from the answer of [bulkUploadCheck]. 0 until then. */
    @Volatile
    var uploadChunkSize: Long = 0
        private set

    /** How many files to send at once (System settings > Uploads), learned from the same answer. 1 until then. */
    @Volatile
    var parallelUploads: Int = 1
        private set

    /** File contents have a queue of their own: OkHttp sends only 5 requests to a server at once, and thumbnails must not wait behind uploads. */
    private val uploadDispatcher = Dispatcher().apply { maxRequestsPerHost = MAX_PARALLEL_UPLOADS }

    /** [execute] for a request that carries file contents. */
    suspend fun executeUpload(request: Request): String = execute(request, via = client.newBuilder().dispatcher(uploadDispatcher).build())

    suspend fun bulkUploadCheck(items: List<BulkCheckItem>): List<BulkCheckResult> {
        val response = json.decodeFromString<BulkCheckResponse>(
            post("/assets/bulk-upload-check", json.encodeToString(BulkCheckRequest(items))),
        )
        if (response.chunkSize > 0) uploadChunkSize = response.chunkSize
        if (response.parallelUploads > 0) parallelUploads = response.parallelUploads
        return response.results
    }

    /** The files that were deleted for good on the server (not uploaded again unless asked for) and those in its trash. */
    suspend fun deletedFiles(): DeletedFiles = get("/assets/deleted")

    /** What "also delete from my phone" on the web asks this phone to remove. */
    suspend fun deviceDeletes(): DeviceDeleteList = get<DeviceDeleteList>("/assets/device-deletes")

    /** Takes files off the list of deleted ones, so they can be uploaded again. */
    suspend fun forgetDeleted(checksums: List<String>) {
        post("/assets/deleted/forget", json.encodeToString(mapOf("checksums" to checksums)))
    }

    // ---- HTTP plumbing -----------------------------------------------------------------------------------------

    internal fun String.jsonBody(): RequestBody = toRequestBody(JSON_TYPE)

    internal fun url(path: String, query: Map<String, String> = emptyMap()) =
        "$baseUrl$path".toHttpUrl().newBuilder().apply { query.forEach { (k, v) -> addQueryParameter(k, v) } }.build()

    internal suspend inline fun <reified T> get(path: String, query: Map<String, String> = emptyMap()): T =
        json.decodeFromString(fetch(path, query))

    /**
     * The body of a GET. For the screens that must work offline (see [ApiCache]) every good answer is kept, and when the server
     * cannot be reached the last kept answer is returned instead of an error; there is none for a screen never opened before.
     */
    internal suspend fun fetch(path: String, query: Map<String, String>): String {
        val request = Request.Builder().url(url(path, query)).build()
        if (!saved.covers(path)) return execute(request)
        if (assumeOffline) saved.load(path, query)?.let { return it }
        return try {
            execute(request).also { saved.save(path, query, it) }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: IOException) {
            // the network is gone, or the server (or the proxy in front of it) is down: not a refusal such as 401 or 404
            val unreachable = e !is ApiException || e.code in 502..504
            if (unreachable) saved.load(path, query)?.let { return it }
            throw e
        }
    }

    internal suspend fun post(path: String, body: String?): String =
        execute(Request.Builder().url(url(path)).post((body ?: "{}").jsonBody()).build())

    internal suspend fun put(path: String, body: String): String =
        execute(Request.Builder().url(url(path)).put(body.jsonBody()).build())

    internal suspend fun patch(path: String, body: String): String =
        execute(Request.Builder().url(url(path)).patch(body.jsonBody()).build())

    internal suspend fun delete(path: String, body: String?): String =
        execute(Request.Builder().url(url(path)).delete(body?.jsonBody()).build())

    /**
     * Sends [request] and returns the body, or throws an [ApiException] for a failed status.
     * [notModified]: what to return when the server answers 304 to a question that carried the ETag of it (see [fetchTimeline]).
     * [keep]: called with the ETag (empty when none) and the body of every good answer, off the main thread.
     */
    suspend fun execute(
        request: Request,
        notifyUnauthorized: Boolean = true,
        timeoutMs: Long = 0,
        notModified: String? = null,
        keep: ((etag: String, body: String) -> Unit)? = null,
        via: OkHttpClient = client,
    ): String {
        if (!hasNetwork()) throw IOException("No network connection")
        // a look at whether the server answers must not wait for the long timeouts of a download
        val caller = if (timeoutMs > 0) via.newBuilder().callTimeout(timeoutMs, TimeUnit.MILLISECONDS).build() else via
        return caller.newCall(request).await().use { response ->
            if (response.code == 304 && notModified != null) return@use notModified
            val body = withContext(Dispatchers.IO) { response.body?.string().orEmpty() }
            if (!response.isSuccessful) {
                AppLog.w("Api", "${request.method} ${request.url.encodedPath} failed with ${response.code}")
                if (response.code == 401 && notifyUnauthorized && session.isLoggedIn) onUnauthorized()
                throw ApiException(response.code, errorMessage(body, response.code))
            }
            if (keep != null) withContext(Dispatchers.IO) { keep(response.header("ETag").orEmpty(), body) }
            body
        }
    }

    private fun errorMessage(body: String, code: Int): String = try {
        val message = json.parseToJsonElement(body).jsonObject["message"]
        // validation errors are a list of messages
        (message?.jsonPrimitive?.content ?: "Request failed ($code)")
    } catch (_: Exception) {
        if (body.isNotBlank() && body.length < 200) body else "Request failed ($code)"
    }

    private companion object {
        const val TOKEN_HEADER = "x-immich-user-token"
        const val TRANSCODING_CACHE_MS = 5 * 60_000L
        const val DEFAULT_STREAM_BUFFER_SECONDS = 20
        val JSON_TYPE = "application/json; charset=utf-8".toMediaType()
    }
}

suspend fun Call.await(): Response = suspendCancellableCoroutine { continuation ->
    continuation.invokeOnCancellation { cancel() }
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) {
            if (continuation.isActive) continuation.resumeWithException(e)
        }

        override fun onResponse(call: Call, response: Response) {
            continuation.resume(response)
        }
    })
}
