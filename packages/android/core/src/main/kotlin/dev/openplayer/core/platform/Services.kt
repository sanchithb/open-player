package dev.openplayer.core.platform

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.clock.PlayerLoop
import dev.openplayer.core.overlay.Size
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.jsonNum
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap

/**
 * PlatformServices (§7 module 3, V.0 P1 task 2; Kotlin port of packages/js/core/src/platform/services.ts): the only
 * way the core reaches the platform outside the engine and the UI. Each platform package builds one instance per
 * player: an Android package from OkHttp, SharedPreferences/Keystore, the Android clock and Build facts; the JVM
 * conformance agent from a mocked network and a virtual clock.
 *
 * Rules:
 *  - Interval measurement uses `clock.now()` (monotonic, §S1); wall-clock values come from `clock.wallNow()`.
 *  - `crypto.randomBytes` is the platform CSPRNG; the seeded reference generator never replaces it (§S1, §S4.5).
 *  - `http.fetch` never throws for HTTP error statuses: it returns the status; it throws [HttpException] for
 *    network failures, timeouts and aborts.
 *  - `device.info()` feeds the §S1 key chain (deviceClass, platform, family, formFactor).
 *  - Every member is called on the player's thread ([loop]).
 */
public class PlatformServices(
    public val http: HttpService,
    public val storage: StorageService,
    public val crypto: CryptoService,
    public val clock: Clock,
    public val device: DeviceService,
    public val capabilities: CapabilityProbe,
    public val log: LogSink,
    public val loop: PlayerLoop,
    public val display: DisplayService? = null,
)

// ---------------------------------------------------------------- logging (§S11)

/** Log levels (§S11), lowest first. */
public object LogLevels {
    public const val TRACE: String = "trace"
    public const val DEBUG: String = "debug"
    public const val INFO: String = "info"
    public const val WARN: String = "warn"
    public const val ERROR: String = "error"
    public const val FATAL: String = "fatal"
    public val ALL: List<String> = listOf(TRACE, DEBUG, INFO, WARN, ERROR, FATAL)

    public fun isLevel(v: String?): Boolean = v != null && v in ALL

    /** Index of a level; unknown levels count as warn. */
    public fun index(level: String): Int = ALL.indexOf(level).let { if (it < 0) ALL.indexOf(WARN) else it }
}

/** Log categories (§S11). */
public val LOG_CATEGORIES: List<String> = listOf(
    "config", "net", "manifest", "abr", "buffer", "engine", "drm", "overlay", "command", "ads", "analytics", "ui", "a11y", "policy",
    "livetv", "offline", "platform", "plugin",
)

/** One log record (schemas/diagnostics/log-record.schema.json). */
public data class LogRecord(
    val ts: String,
    val monoMs: Double,
    val level: String,
    val cat: String,
    val msg: String,
    val data: JsonObject,
    val sessionId: String?,
    val seq: Int,
    val playerId: String? = null,
) {
    public fun toJson(): JsonObject {
        val m = LinkedHashMap<String, JsonElement>()
        m["ts"] = JsonPrimitive(ts)
        m["mono_ms"] = jsonNum(monoMs)
        m["level"] = JsonPrimitive(level)
        m["cat"] = JsonPrimitive(cat)
        m["msg"] = JsonPrimitive(msg)
        m["data"] = data
        m["session_id"] = sessionId?.let { JsonPrimitive(it) } ?: JsonNull
        m["seq"] = JsonPrimitive(seq)
        if (playerId != null) m["player_id"] = JsonPrimitive(playerId)
        return JsonObject(m)
    }
}

/** Platform console (Logcat, stderr …); receives records only when logging.console is true. */
public fun interface LogSink {
    public fun write(record: LogRecord)

    public companion object {
        public val NONE: LogSink = LogSink { }
    }
}

// ---------------------------------------------------------------- HTTP

/** One HTTP request (§S16: every request of the core goes through the platform network service). */
public class HttpRequest(
    public val url: String,
    public val method: String = "GET",
    public val headers: Map<String, String> = emptyMap(),
    /** Body bytes; null: no body. */
    public val body: ByteArray? = null,
    /** Fails with [HttpException] kind timeout after this many ms (on the player clock); null: no limit. */
    public val timeoutMs: Double? = null,
    /** What the request is for (manifest, segment, license, config, logs …): logged and captured by the harness. */
    public val purpose: String = "other",
    public val withCredentials: Boolean = false,
)

public class HttpResponse(
    public val status: Int,
    /** Final URL after redirects. */
    public val url: String,
    /** Header names in lower case. */
    public val headers: Map<String, String>,
    public val body: ByteArray,
) {
    public fun text(): String = body.toString(Charsets.UTF_8)

    public fun header(name: String): String? = headers[name.lowercase()]
}

/** network | timeout | aborted. */
public class HttpException(public val kind: String, message: String) : Exception(message)

public interface HttpService {
    /** Sends a request; throws [HttpException] when no response arrives. */
    public suspend fun fetch(req: HttpRequest): HttpResponse
}

// ---------------------------------------------------------------- storage

/** Key-value storage of strings (JSON documents); persistent where the platform allows. */
public interface StorageService {
    /** False when the platform storage is unavailable and an in-memory fallback is used. */
    public val persistent: Boolean
    public suspend fun get(key: String): String?
    public suspend fun set(key: String, value: String)
    public suspend fun remove(key: String)
    public suspend fun keys(prefix: String = ""): List<String>
}

/** An in-memory [StorageService] (fallback when the platform storage is unavailable; tests and agents). */
public class MemoryStorage : StorageService {
    private val map = ConcurrentHashMap<String, String>()
    override val persistent: Boolean = false
    override suspend fun get(key: String): String? = map[key]
    override suspend fun set(key: String, value: String) {
        map[key] = value
    }
    override suspend fun remove(key: String) {
        map.remove(key)
    }
    override suspend fun keys(prefix: String): List<String> = map.keys.filter { it.startsWith(prefix) }.sorted()
}

// ---------------------------------------------------------------- crypto

/** Public key in JWK form (RFC 7517): OKP/Ed25519 or EC/P-256. */
public data class PublicJwk(val kty: String, val crv: String, val x: String, val y: String? = null, val kid: String? = null, val alg: String? = null)

public interface CryptoService {
    public suspend fun sha256(data: ByteArray): ByteArray

    /** Platform CSPRNG. */
    public fun randomBytes(n: Int): ByteArray

    /**
     * Verifies a JWS signature (RFC 7515/7518/8037): `EdDSA` over Ed25519, or `ES256` with the raw 64-byte R‖S form.
     * Returns false for a wrong signature; throws only when the algorithm is unsupported on the platform.
     */
    public suspend fun verify(alg: String, key: PublicJwk, data: ByteArray, signature: ByteArray): Boolean
}

/**
 * [CryptoService] on java.security: SHA-256, SecureRandom, Ed25519 (JDK 15+; Android 13+ through Conscrypt where
 * available) and ES256 (SHA256withECDSA over P-256, the R‖S signature converted to DER).
 */
public class JdkCrypto(private val random: SecureRandom = SecureRandom()) : CryptoService {
    override suspend fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

    override fun randomBytes(n: Int): ByteArray = ByteArray(n).also { random.nextBytes(it) }

    override suspend fun verify(alg: String, key: PublicJwk, data: ByteArray, signature: ByteArray): Boolean = when (alg) {
        "EdDSA" -> verifyEd25519(key, data, signature)
        "ES256" -> verifyEs256(key, data, signature)
        else -> throw UnsupportedOperationException("unsupported JWS algorithm $alg")
    }

    private fun verifyEd25519(key: PublicJwk, data: ByteArray, signature: ByteArray): Boolean {
        if (key.kty != "OKP" || key.crv != "Ed25519") return false
        val raw = Encoding.base64Decode(key.x)
        if (raw.size != 32) return false
        // X.509 SubjectPublicKeyInfo of an Ed25519 key: fixed 12-byte prefix + the 32-byte key (RFC 8410).
        val prefix = byteArrayOf(0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00)
        val pub = try {
            java.security.KeyFactory.getInstance("Ed25519").generatePublic(java.security.spec.X509EncodedKeySpec(prefix + raw))
        } catch (e: java.security.GeneralSecurityException) {
            throw UnsupportedOperationException("Ed25519 is not available on this platform: ${e.message}")
        }
        val s = java.security.Signature.getInstance("Ed25519")
        s.initVerify(pub)
        s.update(data)
        return try {
            s.verify(signature)
        } catch (_: java.security.SignatureException) {
            false
        }
    }

    private fun verifyEs256(key: PublicJwk, data: ByteArray, signature: ByteArray): Boolean {
        if (key.kty != "EC" || key.crv != "P-256" || key.y == null || signature.size != 64) return false
        val x = Encoding.base64Decode(key.x)
        val y = Encoding.base64Decode(key.y)
        if (x.size != 32 || y.size != 32) return false
        // X.509 SubjectPublicKeyInfo of an uncompressed P-256 point (RFC 5480): fixed 27-byte prefix + 04‖X‖Y.
        val prefix = Encoding.fromHex("3059301306072a8648ce3d020106082a8648ce3d030107034200")
        val pub = java.security.KeyFactory.getInstance("EC").generatePublic(java.security.spec.X509EncodedKeySpec(prefix + byteArrayOf(4) + x + y))
        val s = java.security.Signature.getInstance("SHA256withECDSA")
        s.initVerify(pub)
        s.update(data)
        return try {
            s.verify(derSignature(signature))
        } catch (_: java.security.SignatureException) {
            false
        }
    }

    /** R‖S (IEEE P1363) → ASN.1 DER SEQUENCE { INTEGER r, INTEGER s }. */
    private fun derSignature(rs: ByteArray): ByteArray {
        fun int(b: ByteArray): ByteArray {
            var i = 0
            while (i < b.size - 1 && b[i] == 0.toByte()) i++
            var v = b.copyOfRange(i, b.size)
            if (v[0].toInt() and 0x80 != 0) v = byteArrayOf(0) + v
            return byteArrayOf(0x02, v.size.toByte()) + v
        }
        val body = int(rs.copyOfRange(0, 32)) + int(rs.copyOfRange(32, 64))
        return byteArrayOf(0x30, body.size.toByte()) + body
    }
}

// ---------------------------------------------------------------- device

/** Device facts (§S1, §S4.5 device.*); probed once when the services are built. */
public data class DeviceInfo(
    val platform: String,
    val family: String,
    val formFactor: String,
    /** low | mid | high, when known. */
    val deviceClass: String?,
    val os: String,
    val osVersion: String? = null,
    val model: String? = null,
    val manufacturer: String? = null,
    /** BCP-47 UI locale. */
    val locale: String = "en-US",
    /** IANA time zone. */
    val timezone: String = "UTC",
    val screenWidth: Double = 0.0,
    val screenHeight: Double = 0.0,
    val devicePixelRatio: Double = 1.0,
    /** Set only in the six browsers of §S1. */
    val browser: String? = null,
    val browserVersion: String? = null,
    /** Package runtime (e.g. "android-35", "jvm-17"). */
    val runtime: String? = null,
)

/** Current network type, when the platform reports it. */
public data class Connection(val type: String? = null, val effectiveType: String? = null, val saveData: Boolean? = null)

public interface DeviceService {
    public fun info(): DeviceInfo

    /** Stable device ID (§S16.4): read from storage, or generated and stored on first use. */
    public suspend fun deviceId(): String

    /** Current network type, when the platform reports it. */
    public fun connection(): Connection? = null

    /** Online state, when known. */
    public fun online(): Boolean? = null
}

/** The §S1 key chain of a device. */
public fun deviceKeyChain(d: DeviceInfo): List<String> =
    KeyChain.of(KeyChainDevice(deviceClass = d.deviceClass, browser = d.browser, platform = d.platform, family = d.family, formFactor = d.formFactor))

// ---------------------------------------------------------------- capabilities

/** Result of the capability probe (§8 F1 step 2). */
public data class CapabilityReport(
    val mse: Boolean = false,
    val managedMediaSource: Boolean = false,
    val eme: Boolean = false,
    val nativeHls: Boolean = false,
    /** MIME type with codecs → supported. */
    val codecs: Map<String, Boolean> = emptyMap(),
    /** Key system → supported robustness levels. */
    val keySystems: Map<String, List<String>> = emptyMap(),
    val hdrPq: Boolean = false,
    val hdrHlg: Boolean = false,
    val dolbyVision: Boolean = false,
    val maxVideoHeight: Int? = null,
    val pictureInPicture: Boolean = false,
    val fullscreen: Boolean = false,
) {
    public companion object {
        /** Nothing supported (platforms without media, the scripted engine). */
        public val EMPTY: CapabilityReport = CapabilityReport()
    }
}

public interface CapabilityProbe {
    public suspend fun probe(): CapabilityReport

    /** Synchronous check of one MIME type (with codecs). */
    public fun supportsType(mimeType: String): Boolean

    public companion object {
        public val NONE: CapabilityProbe = object : CapabilityProbe {
            override suspend fun probe(): CapabilityReport = CapabilityReport.EMPTY
            override fun supportsType(mimeType: String): Boolean = false
        }
    }
}

// ---------------------------------------------------------------- display

/** player | app | system (§S7.6). */
public object OverlayScopes {
    public val ORDER: List<String> = listOf("player", "app", "system")
}

/** The player's view (§S2.1 container) as the platform package attached it. */
public interface DisplayService {
    /** The view engines attach to (a SurfaceView on Android); null under the scripted engine. */
    public fun mediaView(): Any?

    /** Size of the player view in logical pixels. */
    public fun viewSize(): Size

    /** Calls [cb] on the player's thread when the view size changes; returns the unsubscribe function. */
    public fun onViewResize(cb: (Size) -> Unit): () -> Unit

    /** Overlay host scopes the platform can draw in (§S7.6), widest last. */
    public val overlayScopes: List<String>

    /** Releases the view (removes what the package added). */
    public fun release() {}
}

/** Displays that can enter fullscreen. */
public interface FullscreenDisplay {
    public suspend fun setFullscreen(on: Boolean)
    public fun isFullscreen(): Boolean
}

/** Displays with picture-in-picture. */
public interface PictureInPictureDisplay {
    public suspend fun setPictureInPicture(on: Boolean)
    public fun isPictureInPicture(): Boolean
}

/** Hardware-plane displays (§S2.1 setVideoRect). */
public interface VideoRectDisplay {
    public fun setVideoRect(x: Double, y: Double, w: Double, h: Double)
}
