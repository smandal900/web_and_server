package app.immich.mobile.data

import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import kotlinx.serialization.KSerializer
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull

/**
 * A date the server sends as whole seconds since 1970 (server/src/core/dates.js lists the fields) is turned back into the ISO text the
 * rest of the app has always read ("2026-12-12T17:15:42.000Z") as soon as it is decoded, so nothing else changes. Text is kept as it
 * is, so an answer from an older server, or one saved earlier by the offline mode, still reads. Put it on the date fields of the
 * answers the server sends: `@Serializable(with = EpochOrIsoText::class) val createdAt: String? = null`.
 */
object EpochOrIsoText : KSerializer<String> {
    override val descriptor = PrimitiveSerialDescriptor("EpochOrIsoText", PrimitiveKind.STRING)

    private val isoWithMillis: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

    override fun deserialize(decoder: Decoder): String {
        val primitive = (decoder as? JsonDecoder)?.decodeJsonElement() as? JsonPrimitive ?: return decoder.decodeString()
        if (primitive.isString) return primitive.content
        val seconds = primitive.longOrNull ?: primitive.doubleOrNull?.toLong() ?: return primitive.content
        return isoWithMillis.format(Instant.ofEpochSecond(seconds))
    }

    override fun serialize(encoder: Encoder, value: String) = encoder.encodeString(value)
}
