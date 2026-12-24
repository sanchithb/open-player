package dev.openplayer.core

import dev.openplayer.core.config.ActiveConfig
import dev.openplayer.core.config.ApplyClass
import dev.openplayer.core.config.ConfigManager
import dev.openplayer.core.config.ConfigSchema
import dev.openplayer.core.config.ConfigureResult
import dev.openplayer.core.config.DeferredPointer
import dev.openplayer.core.config.DeviceFacts
import dev.openplayer.core.config.KeyedPaths
import dev.openplayer.core.config.Locks
import dev.openplayer.core.config.Merge
import dev.openplayer.core.config.Overrides
import dev.openplayer.core.config.RejectedPointer
import dev.openplayer.core.config.RemoteLayer
import dev.openplayer.core.config.SchemaRegistry
import dev.openplayer.core.config.SchemaWalk
import dev.openplayer.core.policy.ComplianceProfile
import dev.openplayer.core.util.Digest
import dev.openplayer.core.util.Pointer
import dev.openplayer.core.util.jsonEquals
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Configuration layering, merge, locks, overrides and configure() (§S4): mirrors packages/js/core/test/config.test.ts. */
class ConfigTest {
    private val reg = SchemaRegistry(listOf(TestSupport.readJson("packages/js/core/test/fixtures/config.schema.json"), TestSupport.readJson("schemas/common.schema.json")))
    private val id = ConfigSchema.CONFIG_SCHEMA_ID
    private val device = DeviceFacts("dev-1", "web", "web", "desktop", "mid", "10.0", "UE55MU8000")

    private fun assertJson(expected: String, actual: JsonElement?) = assertTrue(jsonEquals(j(expected), actual), "expected $expected, got $actual")

    @Test
    fun `extracts layer-1 defaults like a validator that fills defaults`() {
        val d = SchemaWalk.extractDefaults(reg, id)
        assertJson("{'autoplay': false, 'muted': false, 'startPosition': null, 'engine': {'default': 'auto'}}", d["playback"])
        assertJson("2000", Pointer.get(d, "/streaming/stallWatchdogMs"))
        assertJson("{'default': 200, 'tv': 90}", Pointer.get(d, "/streaming/buffer/maxMemoryMB"))
        assertJson("{'enabled': true, 'sinks': []}", d["analytics"])
        assertNull(d["app"])
        assertNull(d["version"])
        assertNull(Pointer.get(d, "/drm/keySystems"))
    }

    @Test
    fun `collects keyed array paths`() {
        assertEquals(listOf("/analytics/sinks", "/overrides", "/security/trustedKeys"), SchemaWalk.collectKeyedPaths(reg, id).sorted())
    }

    @Test
    fun `resolves x-apply by inheritance, the nearest annotation winning`() {
        assertEquals(ApplyClass.HOT, SchemaWalk.applyClassAt(reg, id, "/playback/autoplay"))
        assertEquals(ApplyClass.NEXT_LOAD, SchemaWalk.applyClassAt(reg, id, "/playback/startPosition"))
        assertEquals(ApplyClass.HOT, SchemaWalk.applyClassAt(reg, id, "/analytics/sinks/0/url"))
        assertEquals(ApplyClass.RESTART, SchemaWalk.applyClassAt(reg, id, "/security/trustedKeys"))
        assertEquals(ApplyClass.HOT, SchemaWalk.applyClassAt(reg, id, "/overlays/fingerprint/schedule/intervalSec"))
        assertEquals(ApplyClass.RESTART, SchemaWalk.applyClassAt(reg, id, "/app/version"))
        assertEquals(ApplyClass.NEXT_LOAD, SchemaWalk.applyClassAt(reg, id, "/unknown/member"))
    }

    @Test
    fun `the full config schema - defaults the vectors rely on (config-layering-defaults-001)`() {
        val full = SchemaRegistry(TestSupport.file("schemas").walkTopDown().filter { it.name.endsWith(".schema.json") && "examples" !in it.path && "node_modules" !in it.path }.map { TestSupport.readJson(it.relativeTo(TestSupport.repoRoot).path) }.toList())
        val d = SchemaWalk.extractDefaults(full, id)
        assertJson("false", Pointer.get(d, "/playback/autoplay"))
        assertJson("60", Pointer.get(d, "/playback/offlineTimeoutSec"))
        assertJson("{'url': null, 'refreshIntervalSec': 900, 'timeoutMs': 3000, 'signature': {'required': true}, 'onFailure': 'cached-then-bundled'}", d["remote"])
        assertJson("'app'", Pointer.get(d, "/overlays/host/scope"))
        assertJson("8", Pointer.get(d, "/overlays/fingerprint/minChars"))
        assertJson("{'pauseTimeoutSec': 1800, 'maxHours': 12}", Pointer.get(d, "/analytics/session"))
        assertJson("2000", Pointer.get(d, "/logging/ringBufferSize"))
        assertJson("[]", Pointer.get(d, "/compliance/profiles"))
        val schema = ConfigSchema(full)
        assertEquals(ApplyClass.HOT, schema.applyClass("/ui/controls/autoHideMs"))
        assertEquals(ApplyClass.NEXT_LOAD, schema.applyClass("/streaming/buffer/forwardGoalSec"))
        assertEquals(ApplyClass.RESTART, schema.applyClass("/identity/hash"))
        assertEquals(ApplyClass.RESTART, schema.applyClass("/remote/url"))
    }

    private val keyed = KeyedPaths(listOf("/analytics/sinks", "/overrides"))

    @Test
    fun `deep-merges objects, replaces scalars, null and plain arrays`() {
        assertJson("{'a': {'b': 1, 'c': [3], 'd': null, 'e': true}}", Merge.mergeAll(listOf(jo("{'a': {'b': 1, 'c': [1, 2], 'd': 'x'}}"), jo("{'a': {'c': [3], 'd': null, 'e': true}}")), keyed))
    }

    @Test
    fun `merges keyed arrays by id, appends new ids and deletes with $delete`() {
        val base = jo("{'analytics': {'sinks': [{'id': 'a', 'url': 'u1', 'headers': {'x': '1'}}, {'id': 'b', 'url': 'u2'}]}}")
        val layer = jo("{'analytics': {'sinks': [{'id': 'b', '\$delete': true}, {'id': 'a', 'headers': {'y': '2'}}, {'id': 'c', 'url': 'u3'}, {'id': 'zz', '\$delete': true}]}}")
        assertJson("{'analytics': {'sinks': [{'id': 'a', 'url': 'u1', 'headers': {'x': '1', 'y': '2'}}, {'id': 'c', 'url': 'u3'}]}}", Merge.mergeLayer(base, layer, keyed))
        assertJson("{'overrides': [{'id': 'y', 'set': {}}]}", Merge.mergeLayer(jo("{'overrides': []}"), jo("{'overrides': [{'id': 'x', '\$delete': true}, {'id': 'y', '\$delete': false, 'set': {}}]}"), keyed))
    }

    @Test
    fun `locks drop members at, below and replacing a lock, and keep the rest`() {
        val r = Locks.strip(
            jo("{'overlays': {'fingerprint': {'enabled': false, 'minChars': 10}}, 'compliance': {'strict': false, 'other': 1}, 'security': {'lockedKeys': []}}"),
            Locks.ALWAYS_LOCKED + "/overlays/fingerprint/enabled",
        )
        assertJson("{'overlays': {'fingerprint': {'minChars': 10}}, 'compliance': {'other': 1}}", r.layer)
        assertEquals(listOf("/compliance/strict", "/overlays/fingerprint/enabled", "/security/lockedKeys"), r.violations.map { it.pointer })
        val r2 = Locks.strip(jo("{'overlays': null}"), listOf("/overlays/fingerprint/enabled"))
        assertJson("{}", r2.layer)
        assertEquals(listOf(Locks.Violation("/overlays", "/overlays/fingerprint/enabled")), r2.violations)
    }

    @Test
    fun `overrides AND fields, OR list entries, compare versions and test regex with search semantics`() {
        val exps = mapOf("abr-v2" to "treatment")
        fun ev(w: String, oid: String = "o") = Overrides.evaluate(oid, jo(w), device, "4.2.0", exps)
        assertTrue(ev("{'platform': ['tizen', 'web'], 'deviceClass': ['mid']}").matched)
        assertEquals(listOf("platform"), ev("{'platform': ['tizen'], 'deviceClass': ['mid']}").failed)
        assertTrue(ev("{'appVersion': {'gte': '4.0.0'}, 'osVersion': {'lt': '10.1'}}").matched)
        assertTrue(ev("{'model': {'regex': '^UE..MU'}}").matched)
        assertFalse(ev("{'model': {'regex': '^QE'}}").matched)
        assertFalse(ev("{'country': ['IN']}").matched)
        assertFalse(ev("{'firmware': ['x']}").matched)
        assertTrue(ev("{'experiment': 'abr-v2:treatment'}").matched)
        val b = Digest.bucketOf("dev-1:roll")
        assertTrue(ev("{'percent': ${b + 1}}", "roll").matched)
        assertFalse(ev("{'percent': $b}", "roll").matched)
    }

    @Test
    fun `experiments - cumulative weights in JCS order of the variant names`() {
        val b = Digest.bucketOf("dev-1:exp")
        val a = Overrides.assignExperiments(jo("{'exp': {'unit': 'device', 'variants': {'treatment': 50, 'control': 50}}}"), "dev-1", null)
        assertEquals(if (b < 50) "control" else "treatment", a["exp"])
        assertEquals(emptyMap<String, String>(), Overrides.assignExperiments(jo("{'exp': {'unit': 'session', 'variants': {'control': 100}}}"), "dev-1", null))
    }

    private val profile = ComplianceProfile.fromJson(
        jo(
            """{'id': 'test-profile',
               'preset': {'overlays': {'fingerprint': {'enabled': true, 'schedule': {'intervalSec': 600, 'jitterSec': 0}}}, 'compliance': {'strict': false}},
               'locks': ['/overlays/fingerprint/enabled', '/overlays/fingerprint/schedule'],
               'guards': [
                 {'id': 'fp-enabled', 'target': 'config', 'rule': {'eq': [{'ptr': '/overlays/fingerprint/enabled'}, true]}},
                 {'id': 'fp-max-gap', 'target': 'config', 'rule': {'lte': [{'add': [{'ptr': '/overlays/fingerprint/schedule/intervalSec'}, {'ptr': '/overlays/fingerprint/schedule/jitterSec'}]}, 600]}},
                 {'id': 'min-chars', 'target': 'config', 'rule': {'gte': [{'ptr': '/overlays/fingerprint/minChars'}, 8]}}]}""",
        ),
    )!!

    private fun mk(platformDefaults: String = "{}") = ConfigManager(ConfigSchema(reg), null, { if (it == profile.id) profile else null }, device, jo(platformDefaults))

    @Test
    fun `applies the nine layers in order`() {
        val r = mk("{'playback': {'muted': true}, 'streaming': {'stallWatchdogMs': 1500}}").resolve(
            extends = listOf(jo("{'streaming': {'stallMaxRecoveries': 4}}")),
            main = jo("{'version': 1, 'app': {'version': '4.2.0'}, 'streaming': {'stallWatchdogMs': 2500}, 'overrides': [{'id': 'o1', 'when': {'platform': ['web']}, 'set': {'streaming': {'stallMaxRecoveries': 5}}}]}"),
            remote = RemoteLayer(jo("{'playback': {'startPosition': 10}}"), false),
            configOverrides = jo("{'playback': {'autoplay': true}}"),
        )
        assertTrue(r.ok)
        assertJson("{'autoplay': true, 'muted': true, 'startPosition': 10, 'engine': {'default': 'auto'}}", r.config["playback"])
        assertJson("2500", Pointer.get(r.config, "/streaming/stallWatchdogMs"))
        assertJson("5", Pointer.get(r.config, "/streaming/stallMaxRecoveries"))
        assertEquals(listOf("defaults", "platform-defaults", "extends:0", "main", "remote", "override:o1", "configOverrides"), r.layers.map { it.name })
    }

    @Test
    fun `inserts profile presets at layer 3, locks their keys and evaluates guards`() {
        val r = mk().resolve(
            main = jo("{'version': 1, 'compliance': {'profiles': ['test-profile'], 'strict': true}, 'overlays': {'fingerprint': {'minChars': 10}}}"),
            configOverrides = jo("{'overlays': {'fingerprint': {'enabled': false}}, 'compliance': {'strict': false}}"),
        )
        assertTrue(r.ok)
        assertEquals(listOf(7006 to "/compliance/strict", 7006 to "/overlays/fingerprint/enabled"), r.issues.map { it.code to it.pointer })
        assertJson("{'enabled': true, 'minChars': 10, 'schedule': {'intervalSec': 600, 'jitterSec': 0}}", Pointer.get(r.config, "/overlays/fingerprint"))
    }

    @Test
    fun `a guard failure at create is fatal 7001 under strict and a warning otherwise`() {
        val strict = mk().resolve(main = jo("{'version': 1, 'compliance': {'profiles': ['test-profile'], 'strict': true}, 'overlays': {'fingerprint': {'schedule': {'intervalSec': 700}}}}"))
        assertFalse(strict.ok)
        assertEquals(listOf(Triple(7001, "fatal", "fp-max-gap")), strict.issues.map { Triple(it.code, it.severity, it.reason) })
        val lax = mk().resolve(main = jo("{'version': 1, 'compliance': {'profiles': ['test-profile']}, 'overlays': {'fingerprint': {'schedule': {'intervalSec': 700}}}}"))
        assertTrue(lax.ok)
        assertEquals(listOf(Triple(7001, "warning", "fp-max-gap")), lax.issues.map { Triple(it.code, it.severity, it.reason) })
    }

    @Test
    fun `configure classifies leaves by x-apply, rejects locked keys and guard failures`() {
        val cm = mk()
        val r = cm.resolve(main = jo("{'version': 1, 'compliance': {'profiles': ['test-profile'], 'strict': true}}"))
        val active = ActiveConfig(r.config, r.locks, r.profiles)
        val c1 = cm.configure(active, jo("{'playback': {'autoplay': true, 'startPosition': 5}, 'app': {'version': '9'}, 'overlays': {'fingerprint': {'enabled': false}}}"))
        assertEquals(
            ConfigureResult(
                applied = listOf("/playback/autoplay"),
                deferred = listOf(DeferredPointer("/app/version", ApplyClass.RESTART), DeferredPointer("/playback/startPosition", ApplyClass.NEXT_LOAD)), // §S1 JCS order
                rejected = listOf(RejectedPointer("/overlays/fingerprint/enabled", 7006, "locked:/overlays/fingerprint/enabled")),
            ),
            c1.result,
        )
        val c2 = cm.configure(active.copy(config = c1.config), jo("{'overlays': {'fingerprint': {'minChars': 4}}}"))
        assertEquals(listOf(RejectedPointer("/overlays/fingerprint/minChars", 7001, "guard:min-chars")), c2.result.rejected)
        assertSame(c1.config, c2.config)
    }

    @Test
    fun `patchLeaves lists leaves only`() {
        assertEquals(listOf("/a/b", "/a/c/d", "/e"), ConfigManager.patchLeaves(jo("{'a': {'b': 1, 'c': {'d': null}}, 'e': [1], 'f': {}}")))
        assertEquals(JsonPrimitive(1), JsonPrimitive(1))
    }
}
