package dev.openplayer.core.player

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.clock.ClockTimeoutException
import dev.openplayer.core.clock.raceTimeout
import dev.openplayer.core.config.Jws
import dev.openplayer.core.config.MacroException
import dev.openplayer.core.config.MacroRuntime
import dev.openplayer.core.config.MacroValues
import dev.openplayer.core.config.Macros
import dev.openplayer.core.config.RemoteLayer
import dev.openplayer.core.config.RequestExpandOptions
import dev.openplayer.core.config.RequestTemplate
import dev.openplayer.core.config.TokenProvider
import dev.openplayer.core.errors.ErrorExtras
import dev.openplayer.core.errors.OpenPlayerException
import dev.openplayer.core.platform.CryptoService
import dev.openplayer.core.platform.HttpRequest
import dev.openplayer.core.platform.HttpService
import dev.openplayer.core.platform.StorageService
import dev.openplayer.core.util.Digest
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.JsNumber
import dev.openplayer.core.util.JsonUtil
import dev.openplayer.core.util.asArray
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import dev.openplayer.core.util.section
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Loading of configuration documents (§S4.2 layers 4–6, §S4.3; port of packages/js/core/src/player/config-loader.ts):
 * the main document when CreateOptions.configUrl is set, `extends` documents (https:// through the network service,
 * bundle:// through the package's bundle loader) and the remote configuration with its detached JWS signature, ETag
 * cache and failure policy.
 *
 * Rules (as in the TS module, Appendix C25):
 *  - URLs of these documents are macro templates (§S4.5) expanded with the values known at that point; a macro error
 *    (7004, 7009) means the request is not sent.
 *  - The signature is read from the X-OpenPlayer-Signature header; when it is absent and remote.signature.required
 *    is true, `<url>.jws` is fetched (same expanded URL plus ".jws"). Without `required`, a document without a
 *    signature is applied as an unsigned layer (locks apply to it); a signature that is present but does not verify
 *    always rejects the document (7002).
 *  - The last good document is cached in the storage service under "openplayer.config.remote:" + SHA-256 (hex) of
 *    the URL template, with its ETag and whether it was signed; requests send If-None-Match and a 304 reuses the
 *    cached copy. onFailure cached-then-bundled uses that copy after a failure, bundled ignores it, fail raises a
 *    fatal 7003.
 */
internal class ConfigDocuments(
    private val http: HttpService,
    private val clock: Clock,
    private val crypto: CryptoService,
    private val storage: StorageService,
    private val scope: CoroutineScope,
    /** Macro values for a request made while `config` is the configuration known so far. */
    private val macroValues: (JsonObject) -> MacroValues,
    private val macroRuntime: MacroRuntime,
    private val tokenProviders: Map<String, TokenProvider>,
    /** bundle:// documents of the package; null when absent. */
    private val loadBundle: (suspend (String) -> String?)?,
    private val log: (String, String, Map<String, Any?>?) -> Unit,
) {
    class Fetched(
        val status: Int? = null,
        val text: String? = null,
        val body: ByteArray? = null,
        val headers: Map<String, String>? = null,
        val url: String? = null,
        val error: MacroException? = null,
        val network: String? = null,
    )

    class LoadedDocument(val doc: JsonObject? = null, val code: Int? = null, val message: String)

    class RemoteResult(val layer: RemoteLayer?, val fatal: OpenPlayerException? = null, val fromCache: Boolean = false)

    /** GET of a templated URL with a timeout on the player clock. */
    suspend fun get(urlTemplate: String, config: JsonObject, purpose: String, timeoutMs: Double, headers: Map<String, String> = emptyMap()): Fetched {
        val expanded = try {
            Macros.expandRequest(
                RequestTemplate(urlTemplate, headers),
                RequestExpandOptions(
                    purpose = purpose, values = macroValues(config), tokenProviders = tokenProviders,
                    timeout = { ms, message, block -> raceTimeout(clock, scope, ms, message, block) },
                ),
                macroRuntime,
            )
        } catch (e: MacroException) {
            yield()
            return Fetched(error = e)
        }
        // The reference awaits the expansion: the request goes out after the work queued so far.
        yield()
        return try {
            val resp = raceTimeout(clock, scope, timeoutMs, "${expanded.url}: timeout after ${JsNumber.toString(timeoutMs)} ms") {
                http.fetch(HttpRequest(url = expanded.url, method = "GET", headers = expanded.headers, purpose = purpose))
            }
            Fetched(status = resp.status, text = resp.text(), body = resp.body, headers = resp.headers, url = expanded.url)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: ClockTimeoutException) {
            Fetched(network = e.message, url = expanded.url)
        } catch (e: Exception) {
            Fetched(network = e.message ?: e.toString(), url = expanded.url)
        }
    }

    /** Loads a main or `extends` document: https:// through the network service, bundle:// through the package. */
    suspend fun loadDocument(ref: String, purpose: String, config: JsonObject): LoadedDocument {
        val text: String
        if (ref.startsWith("bundle://")) {
            val path = ref.substring("bundle://".length)
            val t = try {
                loadBundle?.invoke(path)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            text = t ?: return LoadedDocument(code = 7003, message = "bundle document $path not found")
        } else {
            val r = get(ref, config, purpose, 3000.0)
            if (r.error != null) return LoadedDocument(code = r.error.code, message = r.error.message ?: "")
            if (r.network != null) return LoadedDocument(code = 7003, message = r.network)
            if (r.status == null || r.status == 0 || r.status < 200 || r.status > 299) return LoadedDocument(code = 7003, message = "HTTP ${r.status}")
            text = r.text ?: ""
        }
        return try {
            val doc = JsonUtil.parse(text)
            if (doc !is JsonObject) LoadedDocument(code = 7003, message = "not a JSON object") else LoadedDocument(doc = doc, message = "ok")
        } catch (e: Exception) {
            LoadedDocument(code = 7003, message = "invalid JSON: ${e.message}")
        }
    }

    private fun cacheKey(urlTemplate: String): String = "openplayer.config.remote:${Digest.sha256Hex(urlTemplate)}"

    private class Cached(val etag: String?, val doc: JsonObject, val signed: Boolean)

    private suspend fun readCache(key: String): Cached? = try {
        val raw = storage.get(key)
        if (raw.isNullOrEmpty()) null
        else {
            val v = JsonUtil.parse(raw) as? JsonObject
            val doc = v?.get("doc") as? JsonObject
            if (v == null || doc == null) null else Cached(v["etag"].asString(), doc, v["signed"].asBoolean() == true)
        }
    } catch (e: kotlinx.coroutines.CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    private suspend fun writeCache(key: String, etag: String?, doc: JsonObject, signed: Boolean) {
        try {
            val v = JsonObject(
                linkedMapOf(
                    "etag" to (etag?.let { JsonPrimitive(it) } ?: JsonNull), "doc" to doc, "signed" to JsonPrimitive(signed),
                    "storedAt" to jsonNum(clock.wallNow()),
                ),
            )
            storage.set(key, v.toString())
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            log("warn", "remote configuration not cached", mapOf("error" to (e.message ?: e.toString())))
        }
    }

    /** Remote configuration (§S4.3), read from the configuration merged up to layer 5. */
    suspend fun fetchRemote(m5: JsonObject, mk: (Int, ErrorExtras) -> OpenPlayerException, warnings: MutableList<OpenPlayerException>): RemoteResult {
        val remote = m5.section("remote")
        val url = remote["url"].asString()
        if (url.isNullOrEmpty()) return RemoteResult(null)
        val onFailure = remote["onFailure"].asString() ?: "cached-then-bundled"
        val timeoutMs = remote["timeoutMs"].asNumber() ?: 3000.0
        val required = remote.section("signature")["required"].asBoolean() != false
        val security = m5.section("security")
        val key = cacheKey(url)
        val cached = readCache(key)
        fun failed(code: Int, message: String): RemoteResult {
            if (onFailure == "fail") return RemoteResult(null, mk(7003, ErrorExtras(message = "remote configuration unavailable: $message", severity = "fatal")))
            warnings.add(mk(code, ErrorExtras(message = message, severity = if (code == 7004 || code == 7009) "warning" else "recoverable")))
            if (onFailure == "cached-then-bundled" && cached != null) return RemoteResult(RemoteLayer(cached.doc, cached.signed), fromCache = true)
            return RemoteResult(null)
        }
        val r = get(url, m5, "config", timeoutMs, cached?.etag?.let { mapOf("If-None-Match" to it) } ?: emptyMap())
        if (r.error != null) return failed(r.error.code, "remote configuration request not sent: ${r.error.message}")
        if (r.network != null) return failed(7003, r.network)
        if (r.status == 304 && cached != null) return RemoteResult(RemoteLayer(cached.doc, cached.signed), fromCache = true)
        if (r.status == null || r.status == 0 || r.status < 200 || r.status > 299) return failed(7003, "HTTP ${r.status}")
        val doc: JsonElement = try {
            JsonUtil.parse(r.text ?: "")
        } catch (e: Exception) {
            return failed(7003, "invalid JSON: ${e.message}")
        }
        if (doc !is JsonObject) return failed(7003, "remote document is not a JSON object")
        var sig: String? = r.headers?.get("x-openplayer-signature")
        if (sig.isNullOrEmpty() && required && r.url != null) {
            // The expanded URL plus ".jws" is expanded again as a template, so its macro openers are escaped
            // ("$${" is a literal "${", §S4.5), as in the TypeScript reference.
            val s = get("${r.url}.jws".replace("\${", "\$\${"), m5, "config", timeoutMs)
            if (s.error == null && s.network == null && s.status != null && s.status >= 200 && s.status < 300) sig = (s.text ?: "").trim()
        }
        var signed = false
        if (!sig.isNullOrEmpty()) {
            val v = Jws.verifyDetached(sig, r.body ?: Encoding.utf8(r.text ?: ""), Jws.elements(security, "trustedKeys"), Jws.elements(security, "revokedKids"), crypto)
            if (!v.ok) {
                warnings.add(mk(7002, ErrorExtras(message = "remote configuration signature rejected (${v.reason}${if (v.kid != null) ", kid ${v.kid}" else ""}); cached/bundled configuration kept", severity = "recoverable")))
                if (onFailure == "cached-then-bundled" && cached != null) return RemoteResult(RemoteLayer(cached.doc, cached.signed), fromCache = true)
                if (onFailure == "fail") return RemoteResult(null, mk(7003, ErrorExtras(message = "remote configuration signature rejected", severity = "fatal")))
                return RemoteResult(null)
            }
            signed = true
        } else if (required) {
            warnings.add(mk(7002, ErrorExtras(message = "remote configuration has no signature (remote.signature.required); cached/bundled configuration kept", severity = "recoverable")))
            if (onFailure == "cached-then-bundled" && cached != null) return RemoteResult(RemoteLayer(cached.doc, cached.signed), fromCache = true)
            if (onFailure == "fail") return RemoteResult(null, mk(7003, ErrorExtras(message = "remote configuration unsigned", severity = "fatal")))
            return RemoteResult(null)
        }
        writeCache(key, r.headers?.get("etag"), doc, signed)
        return RemoteResult(RemoteLayer(doc, signed))
    }
}
