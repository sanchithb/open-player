package dev.openplayer.core.platform

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * Canonical platform identifiers and families (§S1, schemas/common.schema.json PlatformId), and the per-platform
 * key chain (§S1 "Per-platform maps", Appendix C1; port of packages/js/core/src/platform/key-chain.ts).
 */
public object Platforms {
    public val PLATFORM_IDS: List<String> = listOf(
        "web", "tizen", "webos", "vidaa", "titan", "vizio", "whale", "foxxum", "hbbtv", "opapp", "cast", "playstation", "kaios",
        "android", "androidtv", "fireos", "vega",
        "ios", "ipados", "tvos", "macos", "visionos",
        "linux", "rdk", "windows", "xbox",
        "roku", "harmony",
    )
    public val FAMILIES: List<String> = listOf("web", "android", "apple", "native", "roku", "harmony")
    public val FORM_FACTORS: List<String> = listOf("tv", "mobile", "desktop")
}

/** The facts a key chain is built from. `browser` is set only inside one of the six named browsers. */
public data class KeyChainDevice(
    val deviceClass: String? = null,
    val browser: String? = null,
    val platform: String,
    val family: String,
    val formFactor: String,
)

public object KeyChain {
    /** device class, web-<browser> and <browser>, platform, family, form factor, then "default"; duplicates dropped. */
    public fun of(device: KeyChainDevice): List<String> {
        val keys = mutableListOf<String>()
        fun add(k: String?) {
            if (!k.isNullOrEmpty() && k !in keys) keys.add(k)
        }
        add(device.deviceClass)
        if (!device.browser.isNullOrEmpty()) {
            add("web-${device.browser}")
            add(device.browser)
        }
        add(device.platform)
        add(device.family)
        add(device.formFactor)
        add("default")
        return keys
    }

    /** The entry of the first chain key present in the map, or null. */
    public fun resolveMap(map: JsonObject, chain: List<String>): JsonElement? {
        for (k in chain) if (map.containsKey(k)) return map[k]
        return null
    }

    /** A value that is either a plain value or a per-platform map: objects are resolved with the chain. */
    public fun resolvePerPlatform(value: JsonElement?, chain: List<String>): JsonElement? =
        if (value is JsonObject) resolveMap(value, chain) else value
}
