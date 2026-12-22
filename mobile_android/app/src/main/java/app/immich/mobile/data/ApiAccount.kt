package app.immich.mobile.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

@Serializable
data class AuthStatus(
    @Serializable(with = FlagOrBool::class) val pinCode: Boolean = false,
    @Serializable(with = FlagOrBool::class) val password: Boolean = true,
    @Serializable(with = FlagOrBool::class) val isElevated: Boolean = false,
)

suspend fun ImmichApi.authStatus(): AuthStatus = get("/auth/status")

suspend fun ImmichApi.setupPin(pin: String) {
    post("/auth/pin-code", """{"pinCode":"$pin"}""")
}

suspend fun ImmichApi.changePin(pin: String, newPin: String) {
    put("/auth/pin-code", """{"pinCode":"$pin","newPinCode":"$newPin"}""")
}

suspend fun ImmichApi.unlockSession(pin: String) {
    post("/auth/session/unlock", """{"pinCode":"$pin"}""")
}

suspend fun ImmichApi.lockSession() {
    post("/auth/session/lock", null)
}

suspend fun ImmichApi.changePassword(current: String, new: String) {
    val body = JsonObject(mapOf("password" to JsonPrimitive(current), "newPassword" to JsonPrimitive(new)))
    post("/auth/change-password", body.toString())
}
