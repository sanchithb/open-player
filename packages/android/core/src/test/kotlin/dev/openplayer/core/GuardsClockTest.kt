package dev.openplayer.core

import dev.openplayer.core.clock.EventLoop
import dev.openplayer.core.clock.VirtualClock
import dev.openplayer.core.policy.Guard
import dev.openplayer.core.policy.GuardEvaluationException
import dev.openplayer.core.policy.Guards
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows

/** Guard language (§S18.0) and the virtual clock (§S19.2): mirrors packages/js/core/test/guards-clock.test.ts. */
class GuardsClockTest {
    private val doc = j("{'overlays': {'fingerprint': {'enabled': true, 'schedule': {'intervalSec': 540, 'jitterSec': 60}}}, 'list': ['a', 'b'], 'n': null}")
    private fun ev(e: String) = Guards.evaluate(j(e), doc)
    private fun t(e: String) = assertEquals(JsonPrimitive(true), ev(e), e)
    private fun f(e: String) = assertEquals(JsonPrimitive(false), ev(e), e)

    @Test
    fun `reads pointers and does arithmetic`() {
        assertEquals(600.0, ev("{'add': [{'ptr': '/overlays/fingerprint/schedule/intervalSec'}, {'ptr': '/overlays/fingerprint/schedule/jitterSec'}]}").toString().toDouble())
        assertEquals("5", ev("{'sub': [10, 3, 2]}").toString())
        assertEquals("6", ev("{'mul': [2, 3]}").toString())
        assertEquals("1", ev("{'min': [3, 1, 2]}").toString())
        assertEquals("3", ev("{'max': [3, 1, 2]}").toString())
        assertNull(ev("{'add': [1, {'ptr': '/missing'}]}"))
    }

    @Test
    fun `S18-1 boundary - 540 + 60 lte 600 passes, 601 fails`() {
        t("{'lte': [{'add': [{'ptr': '/overlays/fingerprint/schedule/intervalSec'}, {'ptr': '/overlays/fingerprint/schedule/jitterSec'}]}, 600]}")
        assertEquals(JsonPrimitive(false), Guards.evaluate(j("{'lte': [{'add': [601, 0]}, 600]}"), jo("{}")))
    }

    @Test
    fun `comparisons fail closed on undefined or wrong types`() {
        f("{'eq': [{'ptr': '/missing'}, null]}")
        f("{'ne': [{'ptr': '/missing'}, 1]}")
        t("{'eq': [{'ptr': '/n'}, null]}")
        f("{'lt': ['1', 2]}")
        f("{'gte': [{'ptr': '/missing'}, 0]}")
    }

    @Test
    fun `logic, sets and count`() {
        t("{'and': [true, {'eq': [{'ptr': '/overlays/fingerprint/enabled'}, true]}]}")
        f("{'or': [false, 'x']}")
        t("{'not': {'eq': [1, 2]}}")
        f("{'not': 3}")
        t("{'in': ['b', {'ptr': '/list'}]}")
        f("{'contains': [{'ptr': '/list'}, 'c']}")
        t("{'subset': [['a'], {'ptr': '/list'}]}")
        assertEquals("2", ev("{'count': [{'ptr': '/list'}]}").toString())
        t("{'exists': '/n'}")
        f("{'exists': '/zz'}")
    }

    @Test
    fun `unknown operators are evaluation errors that fail the guard`() {
        assertThrows<GuardEvaluationException> { ev("{'regex': ['a', 'b']}") }
        val r = Guards.evaluateGuard(Guard("g", "config", j("{'foo': 1}")), "p", doc, "web")
        assertTrue(r.applies)
        assertFalse(r.passed)
    }

    @Test
    fun `platforms and when restrict where a guard applies`() {
        val g = Guard("g", "overlay", rule = JsonPrimitive(false), whenExpr = j("{'in': [{'ptr': '/command/kind'}, ['ticker']]}"), platforms = listOf("rdk"))
        Guards.evaluateGuard(g, "p", j("{'command': {'kind': 'ticker'}}"), "web").let { assertFalse(it.applies); assertTrue(it.passed) }
        Guards.evaluateGuard(g, "p", j("{'command': {'kind': 'osd'}}"), "rdk").let { assertFalse(it.applies); assertTrue(it.passed) }
        Guards.evaluateGuard(g, "p", j("{'command': {'kind': 'ticker'}}"), "rdk").let { assertTrue(it.applies); assertFalse(it.passed) }
    }

    @Test
    fun `virtual clock fires timers in time order, ties in scheduling order, including timers added during the span`() {
        val c = VirtualClock(1797552000000.0)
        val log = mutableListOf<String>()
        c.setTimer(20.0) { log.add("b@${c.now().toInt()}") }
        c.setTimer(10.0) {
            log.add("a@${c.now().toInt()}")
            c.setTimer(5.0) { log.add("c@${c.now().toInt()}") }
        }
        c.setTimer(20.0) { log.add("b2@${c.now().toInt()}") }
        val h = c.setTimer(15.0) { log.add("never") }
        c.clearTimer(h)
        c.advance(30.0)
        assertEquals(listOf("a@10", "c@15", "b@20", "b2@20"), log)
        assertEquals(30.0, c.now())
        assertEquals(1797552000000.0 + 30, c.wallNow())
    }

    @Test
    fun `virtual clock does not fire timers beyond the span`() {
        val c = VirtualClock(0.0)
        var fired = false
        c.setTimer(100.0) { fired = true }
        c.advance(99.0)
        assertFalse(fired)
        c.advance(1.0)
        assertTrue(fired)
    }

    @Test
    fun `advanceAsync settles between timers`() {
        val loop = EventLoop("test-loop")
        val log = mutableListOf<String>()
        runBlocking(loop) {
            val scope = CoroutineScope(coroutineContext)
            val c = VirtualClock(0.0)
            c.setTimer(10.0) { scope.launch { log.add("async-1") } }
            c.setTimer(10.0) { log.add("sync-2") }
            c.advanceAsync(10.0) { loop.settle() }
        }
        assertEquals(listOf("async-1", "sync-2"), log)
    }
}
