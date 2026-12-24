package dev.openplayer.core.config

import dev.openplayer.core.policy.ComplianceProfile
import dev.openplayer.core.policy.GuardResult
import dev.openplayer.core.policy.Guards
import dev.openplayer.core.util.Pointer
import dev.openplayer.core.util.asArray
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.isTrue
import dev.openplayer.core.util.jsonEquals
import dev.openplayer.core.util.jsonNum
import dev.openplayer.core.util.section
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

public data class ValidationIssue(val pointer: String, val message: String)

/** Validates a configuration document (JSON Schema, config.schema.json); injected by the platform layer. */
public fun interface ConfigValidator {
    public fun validate(doc: JsonObject): List<ValidationIssue>
}

/** A problem found while resolving or changing the configuration; becomes an OpenPlayerException upstream. */
public data class ConfigIssue(
    val code: Int,
    /** "fatal" | "warning". */
    val severity: String,
    val message: String,
    /** platform-defaults, profile:<id>, extends:<n>, main, remote, override:<id>, configOverrides, configure, guards. */
    val layer: String,
    val pointer: String? = null,
    /** Guard id, lock pointer or "validation". */
    val reason: String? = null,
)

public data class NamedLayer(val name: String, val doc: JsonObject)

public data class RemoteLayer(val doc: JsonObject, val signed: Boolean)

public data class ResolvedConfig(
    val ok: Boolean,
    /** M8 when ok; the best-effort merge otherwise. */
    val config: JsonObject,
    val issues: List<ConfigIssue>,
    val profiles: List<ComplianceProfile>,
    val locks: List<String>,
    val overrides: List<OverrideEvaluation>,
    val experiments: Map<String, String>,
    val guards: List<GuardResult>,
    /** The layers in precedence order, as merged (diagnostics and config dumps). */
    val layers: List<NamedLayer>,
)

public data class DeferredPointer(val pointer: String, val apply: ApplyClass)

public data class RejectedPointer(val pointer: String, val code: Int, val reason: String)

/** ConfigureResult of §S2.1: applied (hot), deferred (next-load, restart) and rejected (7006 / 7001). */
public data class ConfigureResult(
    val applied: List<String>,
    val deferred: List<DeferredPointer>,
    val rejected: List<RejectedPointer>,
) {
    public fun toJson(): JsonObject = JsonObject(
        linkedMapOf(
            "applied" to JsonArray(applied.map { JsonPrimitive(it) }),
            "deferred" to JsonArray(deferred.map { JsonObject(linkedMapOf("pointer" to JsonPrimitive(it.pointer), "apply" to JsonPrimitive(it.apply.wire))) }),
            "rejected" to rejectedJson(),
        ),
    )

    public fun rejectedJson(): JsonArray = JsonArray(
        rejected.map { JsonObject(linkedMapOf("pointer" to JsonPrimitive(it.pointer), "code" to jsonNum(it.code), "reason" to JsonPrimitive(it.reason))) },
    )

    public fun deferredJson(): JsonArray = JsonArray(
        deferred.map { JsonObject(linkedMapOf("pointer" to JsonPrimitive(it.pointer), "apply" to JsonPrimitive(it.apply.wire))) },
    )
}

public data class ConfigureOutcome(val config: JsonObject, val result: ConfigureResult, val issues: List<ConfigIssue>, val changed: Boolean)

/** What configure() changes against: the active configuration, its locks and its profiles. */
public data class ActiveConfig(val config: JsonObject, val locks: List<String>, val profiles: List<ComplianceProfile>)

/**
 * The configuration schema as the config module needs it: the registry, layer 1 (defaults) and the keyed array
 * templates, computed once per registry.
 */
public class ConfigSchema(public val registry: SchemaRegistry?) {
    public val available: Boolean = registry != null && registry.has(CONFIG_SCHEMA_ID)
    public val defaults: JsonObject by lazy { if (available) SchemaWalk.extractDefaults(registry!!, CONFIG_SCHEMA_ID) else JsonObject(emptyMap()) }
    public val keyed: KeyedPaths by lazy {
        KeyedPaths(if (available) SchemaWalk.collectKeyedPaths(registry!!, CONFIG_SCHEMA_ID) + SchemaWalk.SPEC_KEYED_PATHS else SchemaWalk.SPEC_KEYED_PATHS)
    }
    private val applyCache = java.util.concurrent.ConcurrentHashMap<String, ApplyClass>()

    /** x-apply class of a pointer (§S4.6); the §S4.6 fallback table without a schema. */
    public fun applyClass(pointer: String): ApplyClass = applyCache.getOrPut(pointer) {
        if (available) SchemaWalk.applyClassAt(registry!!, CONFIG_SCHEMA_ID, pointer)?.let { return@getOrPut it }
        var best: Pair<String, ApplyClass>? = null
        for (e in SPEC_APPLY_FALLBACK) {
            if ((pointer == e.first || pointer.startsWith(e.first + "/")) && (best == null || e.first.length > best.first.length)) best = e
        }
        best?.second ?: ApplyClass.NEXT_LOAD
    }

    public companion object {
        public const val CONFIG_SCHEMA_ID: String = "https://openplayer.dev/schemas/config/v1.json"

        /** §S4.6 classes used when no schema is available (prefix match, longest wins; anything else next-load). */
        public val SPEC_APPLY_FALLBACK: List<Pair<String, ApplyClass>> = listOf(
            "/overlays" to ApplyClass.HOT, "/commands/allowedTypes" to ApplyClass.HOT, "/analytics" to ApplyClass.HOT,
            "/logging" to ApplyClass.HOT, "/ui" to ApplyClass.HOT, "/accessibility/captions/style" to ApplyClass.HOT,
            "/streaming/abr" to ApplyClass.HOT, "/parental/maxAllowedRating" to ApplyClass.HOT,
            "/drm" to ApplyClass.NEXT_LOAD, "/streaming/buffer" to ApplyClass.NEXT_LOAD, "/playback/engine" to ApplyClass.NEXT_LOAD,
            "/ads" to ApplyClass.NEXT_LOAD, "/liveTv" to ApplyClass.NEXT_LOAD,
            "/identity" to ApplyClass.RESTART, "/security/trustedKeys" to ApplyClass.RESTART, "/remote/url" to ApplyClass.RESTART,
        )
    }
}

/**
 * Configuration layering, locks, guards and runtime changes (§S4.2, §S4.4, §S4.6, §S18.0; port of
 * packages/js/core/src/config/config-manager.ts).
 *
 * Layers, lowest precedence first: 1 schema defaults, 2 platform defaults, 3 compliance-profile presets,
 * 4 `extends` documents in order, 5 the main document, 6 remote config, 7 matching `overrides[]` entries in
 * array order, 8 `configOverrides`, 9 runtime configure() patches.
 *
 * Resolution algorithm:
 *  a. M5 = L1 ⊕ L2 ⊕ L4… ⊕ L5. L6 is taken whole when signed; an unsigned L6 is first stripped of the locked
 *     members (always-locked pointers, M5's security.lockedKeys and the locks of the profiles named so far).
 *  b. Active profiles P = /compliance/profiles of M5 ⊕ L6 ⊕ L7, where L7 is evaluated on M5 ⊕ L6.
 *  c. M6 = L1 ⊕ L2 ⊕ L3(P) ⊕ L4… ⊕ L5 ⊕ L6; presets merge in the order of P without their /compliance,
 *     /overrides and /experiments members.
 *  d. Experiments are assigned from M6's `experiments`; matching overrides of M6 are merged in order: M7.
 *  e. Locks = always-locked ∪ M7's security.lockedKeys ∪ the locks of P. L8 is stripped of locked members
 *     (one 7006 per dropped leaf) and merged: M8, the configuration at create().
 *  f. Validation (injected) runs on M5 (fatal 7001), M5 ⊕ L6 (rejects L6), after each override (skips it) and
 *     after L8 (rejects L8).
 *  g. Config guards of every profile in P run on M8: fatal 7001 under compliance.strict, else warnings.
 */
public class ConfigManager(
    public val schema: ConfigSchema,
    private val validator: ConfigValidator?,
    /** Loads a compliance profile by id (schemas/profiles/<id>.json); null when unknown. */
    private val loadProfile: (String) -> ComplianceProfile?,
    private val device: DeviceFacts,
    /** Layer 2. */
    private val platformDefaults: JsonObject?,
) {
    public val keyed: KeyedPaths get() = schema.keyed
    public val defaults: JsonObject get() = schema.defaults

    public fun applyClass(pointer: String): ApplyClass = schema.applyClass(pointer)

    private fun validate(doc: JsonObject): List<ValidationIssue> {
        val v = validator ?: return emptyList()
        return v.validate(doc)
    }

    private fun profilesFor(ids: JsonElement?, issues: MutableList<ConfigIssue>?): List<ComplianceProfile> {
        val out = mutableListOf<ComplianceProfile>()
        val list = ids as? JsonArray ?: return out
        for (idEl in list) {
            val id = idEl.asString() ?: continue
            val p = loadProfile(id)
            if (p == null) {
                issues?.add(ConfigIssue(7001, "fatal", "compliance profile $id is not available", "profile:$id", reason = "unknown-profile:$id"))
                continue
            }
            out.add(p)
        }
        return out
    }

    private fun presetLayer(p: ComplianceProfile): JsonObject {
        val preset = p.preset ?: return JsonObject(emptyMap())
        return JsonObject(preset.filterKeys { it !in PRESET_IGNORED })
    }

    private class OverrideOutcome(
        val doc: JsonObject,
        val evaluations: List<OverrideEvaluation>,
        val experiments: Map<String, String>,
        val sets: List<Pair<String, JsonObject>>,
    )

    private fun applyOverrides(base: JsonObject, sessionId: String?, issues: MutableList<ConfigIssue>?): OverrideOutcome {
        val experiments = Overrides.assignExperiments(base["experiments"] as? JsonObject, device.deviceId, sessionId)
        val app = base.section("app")
        val evaluations = Overrides.evaluateAll(base["overrides"], device, app["version"].asString(), experiments)
        var doc = base
        val sets = mutableListOf<Pair<String, JsonObject>>()
        val list = base["overrides"] as? JsonArray ?: JsonArray(emptyList())
        for (ev in evaluations) {
            if (!ev.matched) continue
            val entry = list.firstOrNull { it is JsonObject && it["id"].asString() == ev.id } as? JsonObject
            val set = entry?.get("set") as? JsonObject ?: JsonObject(emptyMap())
            val candidate = Merge.mergeLayer(doc, set, keyed)
            if (issues != null) {
                val v = validate(candidate)
                if (v.isNotEmpty()) {
                    issues.add(ConfigIssue(7001, "warning", "override ${ev.id} rejected: ${v[0].message}", "override:${ev.id}", v[0].pointer, "validation"))
                    continue
                }
            }
            sets.add(ev.id to set)
            doc = candidate
        }
        return OverrideOutcome(doc, evaluations, experiments, sets)
    }

    private fun namedProfiles(doc: JsonObject): JsonElement? = (doc["compliance"] as? JsonObject)?.get("profiles")

    private fun lockedKeysOf(doc: JsonObject): List<JsonElement> = (doc["security"] as? JsonObject)?.get("lockedKeys").asArray() ?: emptyList()

    private fun profileLocks(ps: List<ComplianceProfile>): List<String> = Locks.collectStrings(*ps.map { it.locks }.toTypedArray())

    /** Resolves layers 1–8 (create()). */
    public fun resolve(
        extends: List<JsonObject> = emptyList(),
        main: JsonObject,
        remote: RemoteLayer? = null,
        configOverrides: JsonObject? = null,
        sessionId: String? = null,
    ): ResolvedConfig {
        val issues = mutableListOf<ConfigIssue>()
        val l1 = defaults
        val l2 = platformDefaults ?: JsonObject(emptyMap())
        val layers = mutableListOf<NamedLayer>()

        // a. M5 and the remote layer.
        val m5pre = Merge.mergeAll(listOf(l1, l2) + extends + listOf(main), keyed)
        val v5 = validate(m5pre)
        if (v5.isNotEmpty()) {
            issues.add(ConfigIssue(7001, "fatal", "configuration invalid at ${v5[0].pointer.ifEmpty { "/" }}: ${v5[0].message}", "main", v5[0].pointer, "validation"))
        }

        var l6: JsonObject? = null
        val remoteViolations = mutableListOf<Locks.Violation>()
        if (remote != null) {
            var doc = remote.doc
            if (!remote.signed) {
                val pre = profilesFor(namedProfiles(m5pre), null)
                val locks = Locks.collectStrings(Locks.ALWAYS_LOCKED, Locks.collect(lockedKeysOf(m5pre)), profileLocks(pre))
                val r = Locks.strip(doc, locks)
                doc = r.layer
                remoteViolations.addAll(r.violations)
            }
            val v6 = validate(Merge.mergeLayer(m5pre, doc, keyed))
            if (v6.isNotEmpty()) {
                issues.add(ConfigIssue(7001, "warning", "remote configuration rejected: ${v6[0].message}", "remote", v6[0].pointer, "validation"))
            } else l6 = doc
        }
        for (v in remoteViolations) {
            issues.add(ConfigIssue(7006, "warning", "${v.pointer} is locked (${v.lock}); the unsigned remote layer cannot change it", "remote", v.pointer, v.lock))
        }

        // b. Active profiles.
        val pre6 = if (l6 != null) Merge.mergeLayer(m5pre, l6, keyed) else m5pre
        val pre7 = applyOverrides(pre6, sessionId, null)
        val profiles = profilesFor(namedProfiles(pre7.doc), issues)

        // c. M6 with the profile presets at layer 3.
        layers.add(NamedLayer("defaults", l1))
        layers.add(NamedLayer("platform-defaults", l2))
        for (p in profiles) layers.add(NamedLayer("profile:${p.id}", presetLayer(p)))
        extends.forEachIndexed { i, d -> layers.add(NamedLayer("extends:$i", d)) }
        layers.add(NamedLayer("main", main))
        if (l6 != null) layers.add(NamedLayer("remote", l6))
        val m6 = Merge.mergeAll(layers.map { it.doc }, keyed)

        // d. Overrides.
        val o = applyOverrides(m6, sessionId, issues)
        for ((id, set) in o.sets) layers.add(NamedLayer("override:$id", set))
        var config = o.doc

        // e. Locks and configOverrides.
        val locks = Locks.collectStrings(Locks.ALWAYS_LOCKED, Locks.collect(lockedKeysOf(config)), profileLocks(profiles))
        if (configOverrides != null && configOverrides.isNotEmpty()) {
            val r = Locks.strip(configOverrides, locks)
            for (v in r.violations) issues.add(ConfigIssue(7006, "warning", "${v.pointer} is locked (${v.lock})", "configOverrides", v.pointer, v.lock))
            val candidate = Merge.mergeLayer(config, r.layer, keyed)
            val v8 = validate(candidate)
            if (v8.isNotEmpty()) {
                issues.add(ConfigIssue(7001, "warning", "configOverrides rejected: ${v8[0].message}", "configOverrides", v8[0].pointer, "validation"))
            } else {
                config = candidate
                layers.add(NamedLayer("configOverrides", r.layer))
            }
        }

        // g. Guards.
        val strict = (config["compliance"] as? JsonObject)?.get("strict").isTrue()
        val guards = Guards.evaluateProfiles(profiles, "config", config, device.platform)
        for (g in guards) {
            if (g.passed) continue
            issues.add(
                ConfigIssue(
                    7001, if (strict) "fatal" else "warning",
                    "guard ${g.profileId}/${g.guardId} failed: ${g.message}${if (g.error != null) " (${g.error})" else ""}",
                    "guards", reason = g.guardId,
                ),
            )
        }
        val ok = issues.none { it.severity == "fatal" }
        return ResolvedConfig(ok, config, issues, profiles, locks, o.evaluations, o.experiments, guards, layers)
    }

    /**
     * Applies a runtime patch (layer 9, §S4.2 and §S4.6). Locked members are dropped (7006 each); the remaining
     * patch is merged, validated and checked against the config guards of the active profiles. A validation
     * failure, or a guard failure under compliance.strict, rejects the patch as a whole: the configuration is
     * returned unchanged and every leaf is reported rejected with 7001. Otherwise each leaf is applied (hot) or
     * deferred (next-load, restart); non-strict guard failures are warnings.
     */
    /** §S1: lists built from JSON member names are in JCS member-name order (UTF-16 code units) of the pointer. */
    private fun ordered(applied: List<String>, deferred: List<DeferredPointer>, rejected: List<RejectedPointer>): ConfigureResult =
        ConfigureResult(applied.sorted(), deferred.sortedBy { it.pointer }, rejected.sortedBy { it.pointer })

    public fun configure(active: ActiveConfig, patch: JsonObject): ConfigureOutcome {
        val issues = mutableListOf<ConfigIssue>()
        val applied = mutableListOf<String>()
        val deferred = mutableListOf<DeferredPointer>()
        val rejected = mutableListOf<RejectedPointer>()
        val stripped = Locks.strip(patch, active.locks)
        for (v in stripped.violations) {
            issues.add(ConfigIssue(7006, "warning", "${v.pointer} is locked (${v.lock})", "configure", v.pointer, v.lock))
            rejected.add(RejectedPointer(v.pointer, 7006, "locked:${v.lock}"))
        }
        val leaves = patchLeaves(stripped.layer)
        if (leaves.isEmpty()) return ConfigureOutcome(active.config, ordered(applied, deferred, rejected), issues, false)
        val candidate = Merge.mergeLayer(active.config, stripped.layer, keyed)
        fun rejectAll(reason: String, message: String): ConfigureOutcome {
            issues.add(ConfigIssue(7001, "warning", message, "configure", reason = reason))
            for (p in leaves) rejected.add(RejectedPointer(p, 7001, reason))
            return ConfigureOutcome(active.config, ordered(applied, deferred, rejected), issues, false)
        }
        val v = validate(candidate)
        if (v.isNotEmpty()) return rejectAll("validation", "configure() rejected: ${v[0].pointer.ifEmpty { "/" }} ${v[0].message}")
        val strict = (candidate["compliance"] as? JsonObject)?.get("strict").isTrue()
        val failed = Guards.evaluateProfiles(active.profiles, "config", candidate, device.platform).filter { !it.passed }
        if (failed.isNotEmpty() && strict) {
            val g = failed[0]
            return rejectAll("guard:${g.guardId}", "configure() rejected by guard ${g.profileId}/${g.guardId}: ${g.message}")
        }
        for (g in failed) issues.add(ConfigIssue(7001, "warning", "guard ${g.profileId}/${g.guardId} failed: ${g.message}", "configure", reason = "guard:${g.guardId}"))
        for (p in leaves) {
            val c = applyClass(p)
            if (c == ApplyClass.HOT) applied.add(p) else deferred.add(DeferredPointer(p, c))
        }
        return ConfigureOutcome(candidate, ordered(applied, deferred, rejected), issues, !jsonEquals(candidate, active.config))
    }

    public companion object {
        public const val CONFIG_SCHEMA_ID: String = ConfigSchema.CONFIG_SCHEMA_ID
        private val PRESET_IGNORED = setOf("compliance", "overrides", "experiments")

        /** Leaf pointers of a patch: objects recurse, every other value (null and arrays included) is a leaf. */
        public fun patchLeaves(patch: JsonObject, base: String = ""): List<String> {
            val out = mutableListOf<String>()
            for ((k, v) in patch) {
                val p = "$base/${Pointer.escape(k)}"
                if (v is JsonObject && v.isNotEmpty()) out.addAll(patchLeaves(v, p))
                else if (v !is JsonObject) out.add(p)
            }
            return out
        }
    }
}
