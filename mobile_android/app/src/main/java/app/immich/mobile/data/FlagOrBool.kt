package app.immich.mobile.data

import kotlinx.serialization.KSerializer
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull

/**
 * A yes/no value the server sends as 1 or 0 (server/src/core/flags.js lists the fields) is read as a Boolean again as soon as it is
 * decoded, so nothing else changes. `true` and `false` are accepted too, so an answer from an older server, or one saved earlier by the
 * offline mode, still reads. Put it on the Boolean fields of the answers the server sends:
 * `@Serializable(with = FlagOrBool::class) val isFavorite: Boolean = false`. It is written back as true/false (what the server expects).
 */
object FlagOrBool : KSerializer<Boolean> {
    override val descriptor = PrimitiveSerialDescriptor("FlagOrBool", PrimitiveKind.BOOLEAN)

    override fun deserialize(decoder: Decoder): Boolean {
        val primitive = (decoder as? JsonDecoder)?.decodeJsonElement() as? JsonPrimitive ?: return decoder.decodeBoolean()
        primitive.booleanOrNull?.let { return it }
        return (primitive.longOrNull ?: 0L) != 0L
    }

    override fun serialize(encoder: Encoder, value: Boolean) = encoder.encodeBoolean(value)
}
