package app.immich.mobile.cast

import app.immich.mobile.data.AppLog
import app.immich.mobile.data.ImmichApi
import java.io.BufferedInputStream
import java.io.IOException
import java.io.OutputStream
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request

/**
 * A small web server on the phone that the TV loads the slideshow from. The TV cannot log in to the server and may not be able to reach
 * it at all (the server can be on another network, or behind a VPN that only the phone is on), but the phone is on the same Wi-Fi network
 * as the TV and can reach the server. So the TV asks the phone for a picture or video and the phone fetches it, with its own login, and
 * passes it on.
 *
 * It answers only for the pictures and videos of the slideshow, only for reading, and only under a random word that is part of every
 * address (see [base]): somebody else on the Wi-Fi network cannot guess it. It runs only while a TV is connected.
 */
class CastRelay(private val api: ImmichApi) {
    private val word = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
    private val pool = Executors.newCachedThreadPool { Thread(it, "cast-relay").apply { isDaemon = true } }
    private val calls = ConcurrentHashMap.newKeySet<Call>()
    private var server: ServerSocket? = null

    /** The address the TV loads from, without a trailing slash, or null when nothing runs. */
    @Volatile
    var base: String? = null
        private set

    /** Starts the server (if it is not running) for the TV at [tv], and returns false when the phone has no address on the TV's network. */
    @Synchronized
    fun start(tv: InetAddress?): Boolean {
        val host = lanAddress(tv) ?: return false
        val socket = server ?: ServerSocket(0, 32).also { server = it; pool.execute { accept(it) } }
        base = "http://$host:${socket.localPort}/$word"
        AppLog.i("Cast", "Serving the TV from $host:${socket.localPort}")
        return true
    }

    @Synchronized
    fun stop() {
        base = null
        runCatching { server?.close() }
        server = null
        calls.forEach { it.cancel() }
        calls.clear()
    }

    private fun accept(socket: ServerSocket) {
        while (!socket.isClosed) {
            val client = try {
                socket.accept()
            } catch (_: IOException) {
                break
            }
            pool.execute { client.use { serve(it) } }
        }
    }

    private fun serve(client: Socket) {
        try {
            client.soTimeout = HEAD_TIMEOUT_MS
            val head = readHead(BufferedInputStream(client.getInputStream())) ?: return
            val out = client.getOutputStream()
            val lines = head.split("\r\n")
            val first = lines[0].split(' ')
            if (first.size < 3) return reply(out, 400, "Bad Request")
            val method = first[0]
            val headers = lines.drop(1).mapNotNull { line ->
                line.indexOf(':').takeIf { it > 0 }?.let { line.substring(0, it).trim().lowercase() to line.substring(it + 1).trim() }
            }.toMap()
            if (method == "OPTIONS") return reply(out, 204, "No Content")
            if (method != "GET" && method != "HEAD") return reply(out, 405, "Method Not Allowed")

            val target = first[1]
            val prefix = "/$word"
            if (!target.startsWith("$prefix/")) return reply(out, 404, "Not Found")
            val rest = target.substring(prefix.length)
            val path = rest.substringBefore('?')
            val query = rest.substringAfter('?', "")
            if (!ALLOWED.matches(path) || path.contains("..")) return reply(out, 404, "Not Found")

            val url = runCatching { (api.baseUrl + path + if (query.isEmpty()) "" else "?$query").toHttpUrl() }.getOrNull()
                ?: return reply(out, 400, "Bad Request")
            val request = Request.Builder().url(url).method(method, null)
                // the body is passed on as it is: no compression to undo, so the length and the ranges stay the server's
                .header("Accept-Encoding", "identity")
                .apply { headers["range"]?.let { header("Range", it) } }
                .build()
            val call = api.client.newCall(request)
            calls.add(call)
            try {
                call.execute().use { response ->
                    if (!response.isSuccessful) {
                        AppLog.w("Cast", "The server answered ${response.code} for $path")
                    } else if (!path.contains("/video/stream/") || path.endsWith(".m3u8")) {
                        // a converted video is many small segments: only the picture, the video and the playlist are worth a line
                        AppLog.i("Cast", "The TV asked for $path ($method ${response.code}${headers["range"]?.let { ", $it" } ?: ""})")
                    }
                    client.soTimeout = 0
                    val head = StringBuilder("HTTP/1.1 ${response.code} ${response.message.ifBlank { "OK" }}\r\n")
                    for (name in PASSED) response.header(name)?.let { head.append("$name: $it\r\n") }
                    head.append(CORS).append("Connection: close\r\n\r\n")
                    out.write(head.toString().toByteArray(Charsets.ISO_8859_1))
                    val source = if (method == "GET") response.body?.source() else null
                    if (source != null) {
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val n = source.read(buffer)
                            if (n < 0) break
                            out.write(buffer, 0, n)
                        }
                    }
                    out.flush()
                }
            } finally {
                calls.remove(call)
            }
        } catch (e: IOException) {
            // the TV closes a connection when it has what it wanted (or seeks elsewhere in the video): nothing to report
        } catch (e: Exception) {
            AppLog.w("Cast", "The phone could not pass a request on to the TV", e)
        }
    }

    private fun reply(out: OutputStream, code: Int, text: String) {
        out.write("HTTP/1.1 $code $text\r\n${CORS}Content-Length: 0\r\nConnection: close\r\n\r\n".toByteArray(Charsets.ISO_8859_1))
        out.flush()
    }

    /** The request line and the headers, up to the empty line, or null when they are too long or never end. */
    private fun readHead(input: BufferedInputStream): String? {
        val bytes = StringBuilder()
        while (bytes.length < MAX_HEAD) {
            val b = input.read()
            if (b < 0) return null
            bytes.append(b.toChar())
            if (bytes.endsWith("\r\n\r\n")) return bytes.substring(0, bytes.length - 4)
        }
        return null
    }

    private companion object {
        const val HEAD_TIMEOUT_MS = 15_000
        const val MAX_HEAD = 16 * 1024

        /** What the TV may ask for: the picture of an asset, a video as it is, and the converted playlist with its segments. */
        val ALLOWED = Regex("^/assets/[\\w-]+/(?:thumbnail|video/playback|video/stream/[\\w.-]+)$")

        /** The answer headers of the server that the TV needs to play from the middle of a video. */
        val PASSED = listOf("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag")

        // the receiver on the TV is a web page: it may read the answers of another address only when this says so
        const val CORS = "Access-Control-Allow-Origin: *\r\n" +
            "Access-Control-Allow-Headers: Range, Content-Type\r\n" +
            "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n" +
            "Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges\r\n"

        /**
         * This phone's address on the network that the TV is on, or (when the TV's address is not known) its first address on a local
         * network. A VPN (Tailscale) is skipped: the TV is not on it.
         */
        fun lanAddress(tv: InetAddress?): String? {
            val own = NetworkInterface.getNetworkInterfaces().toList()
                .filter { it.isUp && !it.isLoopback && !it.isPointToPoint }
                .flatMap { it.interfaceAddresses }
                .filter { it.address is Inet4Address && it.address.isSiteLocalAddress }
            if (tv is Inet4Address) {
                own.firstOrNull { sameNetwork(it.address.address, tv.address, it.networkPrefixLength.toInt()) }
                    ?.let { return it.address.hostAddress }
            }
            return own.firstOrNull()?.address?.hostAddress
        }

        private fun sameNetwork(a: ByteArray, b: ByteArray, prefix: Int): Boolean {
            if (a.size != b.size) return false
            var bits = prefix
            for (i in a.indices) {
                if (bits <= 0) break
                val mask = if (bits >= 8) 0xFF else (0xFF shl (8 - bits)) and 0xFF
                if ((a[i].toInt() and mask) != (b[i].toInt() and mask)) return false
                bits -= 8
            }
            return true
        }
    }
}
