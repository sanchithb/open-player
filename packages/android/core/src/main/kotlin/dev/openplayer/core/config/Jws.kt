package dev.openplayer.core.config

import dev.openplayer.core.platform.CryptoService
import dev.openplayer.core.platform.PublicJwk
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.JsonUtil
import dev.openplayer.core.util.asArray
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * Detached JWS verification for remote configuration (§S4.3; port of packages/js/core/src/config/jws.ts): compact
 * serialisation with a detached, unencoded payload (RFC 7515 Appendix F, RFC 7797 `"b64": false, "crit": ["b64"]`)
 * over the exact response bytes; `alg` EdDSA (Ed25519) or ES256; `kid` in security.trustedKeys and not in
 * security.revokedKids. The signature check itself is [CryptoService.verify].
 *
 * Rules made exact (as in the TS module): a header with b64 true (or absent) signs BASE64URL(payload) as RFC 7515
 * does; a header with b64 false must list "b64" in crit (RFC 7797 §6), otherwise the JWS is rejected. Keys are
 * matched by `kid` (the member `kid`, else `id`, of a trusted key).
 */
public object Jws {
    public class Parsed(public val header: JsonObject, public val protectedB64: String, public val signature: ByteArray)

    /** missing, malformed, alg, crit, unknown-kid, revoked-kid, bad-signature, unsupported. */
    public data class Verification(val ok: Boolean, val kid: String? = null, val reason: String? = null)

    /** Parses `<protected>..<signature>` (detached); null when malformed. */
    public fun parseDetached(compact: String): Parsed? {
        val parts = compact.trim().split(".")
        if (parts.size != 3 || parts[1] != "" || parts[0].isEmpty() || parts[2].isEmpty()) return null
        return try {
            val header = JsonUtil.parse(Encoding.base64Decode(parts[0]).toString(Charsets.UTF_8)) as? JsonObject ?: return null
            Parsed(header, parts[0], Encoding.base64Decode(parts[2]))
        } catch (_: Exception) {
            null
        }
    }

    /** JWS signing input for a detached payload. */
    public fun signingInput(protectedB64: String, payload: ByteArray, b64: Boolean): ByteArray {
        val prefix = Encoding.utf8("$protectedB64.")
        val body = if (b64) Encoding.utf8(Encoding.base64url(payload)) else payload
        return prefix + body
    }

    public suspend fun verifyDetached(
        compact: String?,
        payload: ByteArray,
        trustedKeys: List<JsonElement>,
        revokedKids: List<JsonElement>,
        crypto: CryptoService,
    ): Verification {
        if (compact.isNullOrEmpty()) return Verification(false, reason = "missing")
        val jws = parseDetached(compact) ?: return Verification(false, reason = "malformed")
        val header = jws.header
        val alg = header["alg"].asString()
        if (alg != "EdDSA" && alg != "ES256") return Verification(false, reason = "alg")
        val b64 = header["b64"].asBoolean() != false
        if (!b64 && (header["crit"] as? JsonArray)?.any { it.asString() == "b64" } != true) return Verification(false, reason = "crit")
        val kid = header["kid"].asString()
        if (kid.isNullOrEmpty()) return Verification(false, reason = "unknown-kid")
        if (revokedKids.any { it.asString() == kid }) return Verification(false, kid, "revoked-kid")
        val key = trustedKeys.firstOrNull {
            it is JsonObject && (it["kid"].asString() == kid || (it["kid"] == null && it["id"].asString() == kid))
        } as JsonObject? ?: return Verification(false, kid, "unknown-kid")
        val crv = key["crv"].asString() ?: ""
        val jwk = PublicJwk(
            kty = key["kty"].asString() ?: (if (crv == "P-256") "EC" else "OKP"),
            crv = crv,
            x = key["x"].asString() ?: "",
            y = key["y"].asString(),
        )
        return try {
            val ok = crypto.verify(alg, jwk, signingInput(jws.protectedB64, payload, b64), jws.signature)
            if (ok) Verification(true, kid) else Verification(false, kid, "bad-signature")
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            Verification(false, kid, "unsupported")
        }
    }

    /** `security.trustedKeys` / `security.revokedKids` of a configuration document. */
    public fun elements(doc: JsonObject, key: String): List<JsonElement> = doc[key].asArray() ?: emptyList()
}
