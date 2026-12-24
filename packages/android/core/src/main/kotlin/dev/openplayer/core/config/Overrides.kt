package dev.openplayer.core.config

import dev.openplayer.core.util.Digest
import dev.openplayer.core.util.Versions
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Facts about the device and app that override conditions are evaluated against (§S4.4). */
public data class DeviceFacts(
    val deviceId: String,
    val platform: String,
    val family: String,
    val formFactor: String,
    val deviceClass: String? = null,
    val osVersion: String? = null,
    val model: String? = null,
    val manufacturer: String? = null,
    /** ISO 3166-1 alpha-2, from HostContext.geo.country. */
    val country: String? = null,
    /** ISO 3166-2, from HostContext.geo.region. */
    val region: String? = null,
)

public data class OverrideEvaluation(val id: String, val matched: Boolean, val failed: List<String>)

/**
 * Device overrides and experiments (§S4.4, Appendix C3; port of packages/js/core/src/config/overrides.ts).
 *
 * Condition fields of `when` are AND-ed; inside one field, list entries are OR-ed. Version fields (osVersion,
 * appVersion) take an object of operators lt/lte/gt/gte/eq that must all hold (a list of such objects is
 * OR-ed). Pattern fields (model, manufacturer) take {regex} (ECMAScript syntax, unanchored search) or a list
 * of exact strings. percent uses the stable bucket of deviceId + ":" + override.id. experiment
 * ("name:variant" or a list) matches the device's experiment assignments. A condition on a fact the device
 * does not know is false, and an unknown condition field never matches.
 */
public object Overrides {
    /**
     * Experiment assignment (§S4.4, ConfigExperiment): bucket b = sha256(unitId + ":" + name) mod 100, unitId =
     * device ID, or the session ID when unit is "session". Variants are taken in §S1 member order of their names
     * (JCS order: UTF-16 code units, Kotlin's natural String order)
     * with cumulative weights; the first whose cumulative weight exceeds b is assigned. A session-unit experiment
     * has no assignment while no session exists.
     */
    public fun assignExperiments(experiments: JsonObject?, deviceId: String, sessionId: String?): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        if (experiments == null) return out
        for (name in experiments.keys.sorted()) {
            val def = experiments[name] as? JsonObject ?: continue
            val variants = def["variants"] as? JsonObject ?: continue
            val unitId = if (def["unit"].asString() == "session") sessionId else deviceId
            if (unitId.isNullOrEmpty()) continue
            val b = Digest.bucketOf("$unitId:$name")
            var acc = 0.0
            for (variant in variants.keys.sorted()) {
                val w = variants[variant].asNumber() ?: continue
                acc += w
                if (b < acc) {
                    out[name] = variant
                    break
                }
            }
        }
        return out
    }

    private fun asList(v: JsonElement): List<JsonElement> = if (v is JsonArray) v else listOf(v)

    private fun versionCond(c: JsonElement): Map<String, String?>? {
        val o = c as? JsonObject ?: return null
        return Versions.OPERATORS.associateWith { op -> o[op].asString() }
    }

    private fun matchVersion(actual: String?, cond: JsonElement): Boolean {
        if (actual == null) return false
        return asList(cond).any { c -> versionCond(c)?.let { Versions.matches(actual, it) } ?: false }
    }

    private fun matchPattern(actual: String?, cond: JsonElement): Boolean {
        if (actual == null) return false
        return asList(cond).any { c ->
            val s = c.asString()
            if (s != null) return@any s == actual
            val re = (c as? JsonObject)?.get("regex").asString() ?: return@any false
            runCatching { Regex(re).containsMatchIn(actual) }.getOrDefault(false)
        }
    }

    private fun matchEnum(actual: String?, cond: JsonElement): Boolean {
        if (actual == null) return false
        return asList(cond).any { it is JsonPrimitive && it.isString && it.content == actual }
    }

    /** Evaluates one override's `when`; an absent or empty `when` matches every device. */
    public fun evaluate(
        id: String,
        whenCond: JsonObject?,
        facts: DeviceFacts,
        appVersion: String?,
        experiments: Map<String, String>,
    ): OverrideEvaluation {
        val failed = mutableListOf<String>()
        for ((field, cond) in whenCond ?: JsonObject(emptyMap())) {
            val ok = when (field) {
                "platform" -> matchEnum(facts.platform, cond)
                "family" -> matchEnum(facts.family, cond)
                "formFactor" -> matchEnum(facts.formFactor, cond)
                "deviceClass" -> matchEnum(facts.deviceClass, cond)
                "country" -> matchEnum(facts.country, cond)
                "region" -> matchEnum(facts.region, cond)
                "osVersion" -> matchVersion(facts.osVersion, cond)
                "appVersion" -> matchVersion(appVersion, cond)
                "model" -> matchPattern(facts.model, cond)
                "manufacturer" -> matchPattern(facts.manufacturer, cond)
                "percent" -> cond.asNumber()?.let { Digest.inBucket("${facts.deviceId}:$id", it) } ?: false
                "experiment" -> asList(cond).any { c ->
                    val s = c.asString() ?: return@any false
                    val i = s.indexOf(':')
                    if (i <= 0) return@any false
                    experiments[s.substring(0, i)] == s.substring(i + 1)
                }
                else -> false
            }
            if (!ok) failed.add(field)
        }
        return OverrideEvaluation(id, failed.isEmpty(), failed)
    }

    /** Evaluates every entry of `overrides` (entries with a string id) in array order. */
    public fun evaluateAll(overrides: JsonElement?, facts: DeviceFacts, appVersion: String?, experiments: Map<String, String>): List<OverrideEvaluation> {
        val out = mutableListOf<OverrideEvaluation>()
        if (overrides !is JsonArray) return out
        for (e in overrides) {
            val o = e as? JsonObject ?: continue
            val id = o["id"].asString() ?: continue
            out.add(evaluate(id, o["when"] as? JsonObject, facts, appVersion, experiments))
        }
        return out
    }
}
