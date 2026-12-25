package dev.openplayer.core.drm

import dev.openplayer.core.engine.ContentProtectionSignal
import dev.openplayer.core.platform.KeyChain
import dev.openplayer.core.util.asArray
import dev.openplayer.core.util.asString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

/**
 * Key systems and the §S6.3 order (port of packages/js/core/src/drm/keysystems.ts and selection.ts, without the
 * platform probe: the reference agents have no CDM, so every candidate counts as supported).
 */
public object KeySystems {
    public val STRINGS: Map<String, List<String>> = mapOf(
        "widevine" to listOf("com.widevine.alpha"),
        "playready" to listOf(
            "com.microsoft.playready.recommendation", "com.microsoft.playready.recommendation.3000", "com.microsoft.playready.recommendation.3000.clearlead",
            "com.microsoft.playready", "com.microsoft.playready.hardware", "com.microsoft.playready.software", "com.chromecast.playready", "com.youtube.playready",
        ),
        "fairplay" to listOf("com.apple.fps", "com.apple.fps.1_0", "com.apple.fps.2_0", "com.apple.fps.3_0"),
        "clearkey" to listOf("org.w3.clearkey", "webkit-org.w3.clearkey"),
        "wiseplay" to listOf("com.huawei.wiseplay", "com.wiseplay.drm"),
    )

    public val SYSTEM_IDS: Map<String, List<String>> = mapOf(
        "edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" to listOf("widevine"),
        "9a04f079-9840-4286-ab92-e65be0885f95" to listOf("playready"),
        "79f0049a-4098-8642-ab92-e65be0885f95" to listOf("playready"),
        "94ce86fb-07ff-4f43-adb8-93d2fa968ca2" to listOf("fairplay"),
        "e2719d58-a985-b3c9-781a-b030af78d30e" to listOf("clearkey"),
        "1077efec-c0b2-4d02-ace3-3c1e52e2fb4b" to listOf("clearkey"),
        "3d5e6d35-9b9a-41e8-b843-dd3c6e72c42c" to listOf("wiseplay", "chinadrm"),
        "644fe7b5-260f-4fad-949a-0762ffb054b4" to listOf("omadrm"),
        "5e629af5-38da-4063-8977-97ffbd9902d4" to listOf("marlin"),
    )

    public val HLS_KEY_FORMATS: Map<String, String> = mapOf(
        "com.apple.streamingkeydelivery" to "fairplay",
        "urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" to "widevine",
        "com.microsoft.playready" to "playready",
        "urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95" to "playready",
        "identity" to HLS_AES_128,
    )

    public const val HLS_AES_128: String = "hls-aes-128"
    public const val MP4_PROTECTION: String = "urn:mpeg:dash:mp4protection:2011"

    public fun mapping(drm: JsonObject): Map<String, String> =
        (drm["keySystemsMapping"] as? JsonObject)?.mapNotNull { (k, v) -> v.asString()?.let { k to it } }?.toMap() ?: emptyMap()

    public fun nameOfString(s: String, mapping: Map<String, String> = emptyMap()): String? {
        val candidates = mutableListOf(s)
        candidates.addAll(mapping.filterValues { it == s }.keys)
        mapping[s]?.let { candidates.add(it) }
        for (c in candidates) for ((name, strings) in STRINGS) if (c in strings) return name
        return null
    }

    public fun configured(drm: JsonObject): List<String> {
        val kss = drm["keySystems"] as? JsonObject ?: return emptyList()
        return kss.filter { (k, v) -> v is JsonObject && k != HLS_AES_128 }.keys.toList()
    }

    public fun config(drm: JsonObject, name: String): JsonObject = ((drm["keySystems"] as? JsonObject)?.get(name) as? JsonObject) ?: JsonObject(emptyMap())

    public fun preferred(drm: JsonObject, chain: List<String>): List<String> {
        val p = drm["preferred"].let { if (it is JsonObject) KeyChain.resolveMap(it, chain) else it }
        return (p as? JsonArray)?.mapNotNull { it.asString() } ?: emptyList()
    }

    public fun namesOfSignal(s: ContentProtectionSignal, mapping: Map<String, String>): List<String> {
        if (!s.keySystem.isNullOrEmpty()) return listOf(s.keySystem)
        s.keySystemString?.let { nameOfString(it, mapping)?.let { n -> return listOf(n) } }
        s.keyFormat?.let { f -> (HLS_KEY_FORMATS[f] ?: HLS_KEY_FORMATS[f.lowercase()])?.let { return listOf(it) } }
        val id = s.systemId?.trim()?.lowercase()?.removePrefix("urn:uuid:") ?: return emptyList()
        if (id == MP4_PROTECTION) return emptyList()
        return SYSTEM_IDS[id] ?: emptyList()
    }

    /** The §S6.3 order: (P ∩ M ∩ C) in P order, then (M ∩ C) \ P in manifest order; generic cenc ⇒ M = C. */
    public fun order(signals: List<ContentProtectionSignal>, drm: JsonObject, chain: List<String>): List<String> {
        val mapping = mapping(drm)
        val configured = configured(drm)
        val preferred = preferred(drm, chain)
        val signalled = mutableListOf<String>()
        for (s in signals) for (n in namesOfSignal(s, mapping)) if (n !in signalled && n != HLS_AES_128) signalled.add(n)
        val keySignals = signals.filter { s -> namesOfSignal(s, mapping).none { it == HLS_AES_128 } }
        val m = if (signalled.isEmpty() && keySignals.isNotEmpty()) configured else signalled
        val out = mutableListOf<String>()
        for (k in preferred) if (k in m && k in configured && k !in out) out.add(k)
        for (k in m) if (k in configured && k !in out) out.add(k)
        return out
    }

    /** First §S6.3 candidate of a system: (key-system string, video robustness, audio robustness). */
    public fun firstCandidate(name: String, cfg: JsonObject, mapping: Map<String, String>): Triple<String, String, String> {
        fun m(s: String): String = mapping[s] ?: s
        return when (name) {
            "widevine" -> {
                val rob = cfg["robustness"] as? JsonObject
                Triple(m("com.widevine.alpha"), rob?.get("video").asArray()?.firstOrNull().asString() ?: "", rob?.get("audio").asArray()?.firstOrNull().asString() ?: "")
            }
            "playready" -> {
                val level = cfg["robustness"].asArray()?.firstOrNull().asString() ?: "3000"
                when (level) {
                    "3000" -> Triple(m("com.microsoft.playready.recommendation.3000"), "", "")
                    "150" -> Triple(m("com.microsoft.playready.recommendation"), "150", "150")
                    else -> Triple(m("com.microsoft.playready.recommendation"), "", "")
                }
            }
            else -> Triple(m(STRINGS[name]?.firstOrNull() ?: name), "", "")
        }
    }

    /** Uniform security level (§S6.3). */
    public fun securityLevel(name: String, keySystemString: String, videoRobustness: String, cfg: JsonObject = JsonObject(emptyMap())): String = when (name) {
        "widevine" -> when {
            videoRobustness == "HW_SECURE_ALL" || videoRobustness == "HW_SECURE_DECODE" -> "hardware"
            videoRobustness == "HW_SECURE_CRYPTO" -> "hardware-crypto"
            videoRobustness.startsWith("SW_SECURE") -> "software"
            else -> "unknown"
        }
        "playready" -> if (Regex("\\.3000(\\.|$)").containsMatchIn(keySystemString) || videoRobustness == "3000") "hardware" else "software"
        "fairplay" -> "hardware"
        "clearkey" -> "software"
        "wiseplay" -> when (cfg["securityLevel"].asString()) {
            "sw-crypto" -> "software"
            "hw-crypto", "enhanced-hw-crypto" -> "hardware"
            else -> "unknown"
        }
        else -> "unknown"
    }
}
