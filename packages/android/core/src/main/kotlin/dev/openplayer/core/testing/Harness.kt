package dev.openplayer.core.testing

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.clock.sleep
import dev.openplayer.core.config.TokenProvider
import dev.openplayer.core.overlay.Size
import dev.openplayer.core.platform.DisplayService
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Harness helpers shared by the conformance agents (§S19.2; port of packages/js/core/src/testing/harness.ts): token
 * providers from `harness.tokenProviders` and a settable display for `view.resize`.
 */

/** One `harness.tokenProviders` entry: `{value | error, delayMs}`. */
public data class HarnessTokenProvider(val value: String? = null, val error: String? = null, val delayMs: Double? = null)

/** harness.tokenProviders → providers that answer on the player clock (after [HarnessTokenProvider.delayMs]). */
public fun harnessTokenProviders(defs: Map<String, HarnessTokenProvider>, clock: () -> Clock): Map<String, TokenProvider> {
    val out = LinkedHashMap<String, TokenProvider>()
    for ((name, def) in defs) {
        out[name] = { _ ->
            val d = def.delayMs
            if (d != null && d > 0) clock().sleep(d)
            if (def.error != null) throw Exception(def.error)
            def.value ?: ""
        }
    }
    return out
}

/** A [DisplayService] whose size the harness sets (`view.resize`); it has no media view unless one is given. */
public class HarnessDisplay(
    width: Double = 1920.0,
    height: Double = 1080.0,
    override val overlayScopes: List<String> = listOf("player", "app"),
    private val view: Any? = null,
) : DisplayService {
    private var size = Size(width, height)
    private val listeners = CopyOnWriteArrayList<(Size) -> Unit>()

    override fun mediaView(): Any? = view

    override fun viewSize(): Size = size

    override fun onViewResize(cb: (Size) -> Unit): () -> Unit {
        listeners.add(cb)
        return { listeners.remove(cb) }
    }

    /** view.resize: sets the size and notifies the player (which emits `resize` and relayouts overlays). */
    public fun resize(width: Double, height: Double) {
        size = Size(width, height)
        for (cb in listeners) cb(size)
    }
}

/**
 * Test plugin `test-drm-filters` (harness capability testPlugins; port of packages/js/core/src/testing/harness.ts):
 * agents register it in every player so vectors can observe license-pipeline filters (§S6.4 step 4) through the
 * configuration entry's options: `types` (license, certificate, key; default all), `requestHeaders` (set on each
 * request), `responseBodyBase64` (the response body replaced, status 200), `responseHeaders`. Without options the
 * plugin installs no filter.
 */
public const val TEST_DRM_FILTERS_PLUGIN: String = "test-drm-filters"

public fun testDrmFiltersPlugin(): dev.openplayer.core.player.Plugin = object : dev.openplayer.core.player.Plugin {
    override val name: String = TEST_DRM_FILTERS_PLUGIN
    override val version: String = "1.0.0"
    override suspend fun setup(ctx: dev.openplayer.core.player.PluginContext) {
        val o = ctx.options
        fun strMap(e: kotlinx.serialization.json.JsonElement?): Map<String, String> =
            (e as? kotlinx.serialization.json.JsonObject)?.mapNotNull { (k, v) -> (v as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.let { k to it.content } }?.toMap() ?: emptyMap()
        val types = (o["types"] as? kotlinx.serialization.json.JsonArray)?.mapNotNull { (it as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { p -> p.isString }?.content }
            ?: listOf("license", "certificate", "key")
        val reqHeaders = strMap(o["requestHeaders"])
        val respHeaders = strMap(o["responseHeaders"])
        val body = (o["responseBodyBase64"] as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.let { dev.openplayer.core.util.Encoding.base64Decode(it.content) }
        if (reqHeaders.isNotEmpty()) ctx.addDrmRequestFilter { r -> if (r.type in types) r.copy(headers = r.headers + reqHeaders) else r }
        if (body != null || respHeaders.isNotEmpty()) {
            ctx.addDrmResponseFilter { r -> if (r.type in types) r.copy(body = body ?: r.body, status = if (body != null) 200 else r.status, headers = r.headers + respHeaders) else r }
        }
    }
}
