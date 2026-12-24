package dev.openplayer.core

import dev.openplayer.core.clock.EventLoop
import dev.openplayer.core.clock.VirtualClock
import dev.openplayer.core.overlay.BoxSize
import dev.openplayer.core.overlay.Geometry
import dev.openplayer.core.overlay.Layout
import dev.openplayer.core.overlay.LayoutPosition
import dev.openplayer.core.overlay.LayoutSpec
import dev.openplayer.core.overlay.Length
import dev.openplayer.core.overlay.OverlayContext
import dev.openplayer.core.overlay.OverlayScheduler
import dev.openplayer.core.overlay.PlacementContext
import dev.openplayer.core.overlay.Rect
import dev.openplayer.core.overlay.SchedulerEnvironment
import dev.openplayer.core.overlay.Size
import dev.openplayer.core.random.RandomSource
import dev.openplayer.core.random.RecordingRandom
import dev.openplayer.core.random.ReferenceGenerator
import dev.openplayer.core.util.Digest
import dev.openplayer.core.util.Time
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Overlay geometry, layout and scheduler (§S7.7, §S7.8, §S7.13): mirrors packages/js/core/test/overlay.test.ts. */
class OverlayTest {
    private val view = Size(1920.0, 1080.0)
    private val seed42 = listOf(0.6606156826019287, 0.12688004970550537, 0.11170190572738647)
    private fun close(expected: Double, actual: Double, eps: Double = 1e-9) = assertTrue(Math.abs(expected - actual) < eps, "expected $expected, got $actual")

    @Test
    fun `videoContentRect - contain letterboxes, cover crops to the view, fill and no-size give the view`() {
        assertEquals(Rect(0.0, 140.0, 1920.0, 800.0), Geometry.videoContentRect(view, Size(1920.0, 800.0), "contain"))
        assertEquals(Rect(240.0, 0.0, 1440.0, 1080.0), Geometry.videoContentRect(view, Size(1440.0, 1080.0), "contain"))
        assertEquals(Rect(0.0, 0.0, 1920.0, 1080.0), Geometry.videoContentRect(view, Size(1920.0, 800.0), "cover"))
        assertEquals(Rect(0.0, 0.0, 1920.0, 1080.0), Geometry.videoContentRect(view, Size(1920.0, 800.0), "fill"))
        assertEquals(Rect(0.0, 0.0, 1920.0, 1080.0), Geometry.videoContentRect(view, null, "contain"))
    }

    @Test
    fun `shrink keeps the centre and touching edges do not intersect`() {
        val g = Geometry.shrink(Rect(0.0, 0.0, 1920.0, 1080.0), "graphics")
        listOf(96.0 to g.x, 54.0 to g.y, 1728.0 to g.w, 972.0 to g.h).forEach { (e, a) -> close(e, a) }
        close(67.2, Geometry.shrink(Rect(0.0, 140.0, 1920.0, 800.0), "action").x)
        assertEquals(Rect(0.0, 0.0, 10.0, 10.0), Geometry.shrink(Rect(0.0, 0.0, 10.0, 10.0), "full"))
        assertFalse(Geometry.intersects(Rect(0.0, 0.0, 10.0, 10.0), Rect(10.0, 0.0, 5.0, 5.0)))
        assertTrue(Geometry.intersects(Rect(0.0, 0.0, 10.0, 10.0), Rect(9.999, 0.0, 5.0, 5.0)))
    }

    @Test
    fun `lengths - percent of the reference, px scaled by min(W over 1920, H over 1080), vh and vw`() {
        close(34.56, Geometry.resolveLength(Length.Text("3.2%"), 1080.0, view))
        assertEquals(8.0, Geometry.resolveLength(Length.Px(12.0), 0.0, Size(1280.0, 720.0)))
        close(8.0, Geometry.resolveLength(Length.Text("12px"), 0.0, Size(1280.0, 1080.0)))
        close(108.0, Geometry.resolveLength(Length.Text("10vh"), 0.0, view))
        close(192.0, Geometry.resolveLength(Length.Text("10vw"), 0.0, view))
    }

    @Test
    fun `fixed text metrics - 0,6 x font per code point, 1,2 x font per line, greedy wrapping`() {
        val b = Geometry.fixedTextBox("ABCDEFGHIJKL", 34.56, 4.32, 1382.4)
        assertEquals(listOf("ABCDEFGHIJKL"), b.lines)
        close(257.472, b.w)
        close(50.112, b.h)
        val wrapped = Geometry.fixedTextBox("aaaa bbbb cccc", 10.0, 0.0, 6.0 * 8)
        assertEquals(listOf("aaaa", "bbbb", "cccc"), wrapped.lines)
        close(36.0, wrapped.h)
    }

    private val box = BoxSize(257.472, 50.112)
    private val anchor = Rect(0.0, 0.0, 1920.0, 1080.0)
    private val random = LayoutSpec(mode = "random", safeArea = "graphics", anchor = "video")
    private fun ctx(rng: RandomSource, avoid: List<Rect> = emptyList()) = PlacementContext(view, anchor, avoid, rng)

    @Test
    fun `random - first attempt with draws 1 and 2 (hand-derived, overlay-layout-random-seed42-001)`() {
        val rng = RecordingRandom(ReferenceGenerator(42))
        val p = Layout.place(box, random, ctx(rng))
        assertEquals(seed42.take(2), rng.drawn)
        close(1067.4538585052492, p.rect.x)
        close(170.96919526290895, p.rect.y)
        val n = Geometry.normalise(p.rect, anchor)
        close(0.5559655513, n.x)
        close(0.1583048104, n.y)
    }

    @Test
    fun `random - an avoided first draw consumes two draws and retries`() {
        val rng = RecordingRandom(ReferenceGenerator(42))
        val p = Layout.place(box, random, ctx(rng, listOf(Rect(1000.0, 100.0, 400.0, 200.0))))
        assertEquals(4, rng.drawn.size)
        assertEquals("random:attempt 2", p.how)
        close(96 + seed42[2] * 1470.528, p.rect.x)
    }

    @Test
    fun `random - 32 failed attempts fall back to the grid, then to 6008 when no cell is valid`() {
        val rng = RecordingRandom(ReferenceGenerator(42))
        val p = Layout.place(box, random, ctx(rng, listOf(Rect(0.0, 0.0, 1920.0, 1000.0))))
        assertEquals(64, rng.drawn.size)
        assertTrue(p.fallback)
        assertEquals("gridFallback:no-valid-cell", p.how)
    }

    @Test
    fun `grid - valid cells only in the bottom row, one draw picks among 4`() {
        val rng = RecordingRandom(ReferenceGenerator(42))
        val p = Layout.place(box, LayoutSpec(mode = "grid", gridCols = 4, gridRows = 4), ctx(rng, listOf(Rect(0.0, 0.0, 1920.0, 700.0))))
        assertEquals(listOf(seed42[0]), rng.drawn)
        assertEquals("grid:cell 3/4", p.how)
        close(96 + 2 * 432 + (432 - box.w) / 2, p.rect.x)
        close(54 + 3 * 243 + (243 - box.h) / 2, p.rect.y)
    }

    @Test
    fun `grid with no valid cell - 6008 fallback at R's top-left, no draw, and scaling when allowed`() {
        val rng = RecordingRandom(ReferenceGenerator(42))
        val p = Layout.place(box, LayoutSpec(mode = "grid", gridCols = 2, gridRows = 2), ctx(rng, listOf(anchor)))
        assertTrue(p.fallback)
        assertEquals(0, rng.drawn.size)
        close(96.0, p.rect.x)
        close(54.0, p.rect.y)
        val big = Layout.place(BoxSize(500.0, 50.0), LayoutSpec(mode = "grid", gridCols = 4, gridRows = 4), ctx(ReferenceGenerator(1)))
        close(432.0 / 500, big.scale, 1e-12)
        close(432.0, big.rect.w)
    }

    @Test
    fun `preset and fixed with clamp (overlay-layout-preset-001, fixed-clamp-001)`() {
        val br = Layout.place(box, LayoutSpec(mode = "preset", preset = "bottom-right"), ctx(ReferenceGenerator(1)))
        close(96 + 1728 - box.w, br.rect.x)
        close(54 + 972 - box.h, br.rect.y)
        val fx = Layout.place(box, LayoutSpec(mode = "fixed", position = LayoutPosition(Length.Text("98%"), Length.Text("50%")), align = "start", valign = "middle"), ctx(ReferenceGenerator(1)))
        close(96 + 1728 - box.w, fx.rect.x)
        close(54 + 486 - box.h / 2, fx.rect.y)
    }

    @Test
    fun `random-hop keeps the centre at least 25 percent of R's diagonal away (overlay-layout-random-hop-001)`() {
        val rng = RecordingRandom(ReferenceGenerator(42))
        val spec = LayoutSpec(mode = "random-hop")
        val first = Layout.place(box, spec, ctx(rng))
        val next = Layout.hop(box, spec, ctx(rng), first.rect)
        assertTrue(Math.hypot(next.rect.x - first.rect.x, next.rect.y - first.rect.y) >= 0.25 * Math.hypot(1728.0, 972.0))
        assertEquals(4 + 2 * next.retries, rng.drawn.size)
        close(0.135552, Geometry.normalise(next.rect, anchor).x, 1e-6)
        close(0.745632, Geometry.normalise(next.rect, anchor).y, 1e-6)
    }

    // ------------------------------------------------------------------ scheduler

    private class Env(override val clock: VirtualClock, override val rng: RecordingRandom, override val scope: CoroutineScope, private val overlays: JsonObject) : SchedulerEnvironment {
        val events = mutableListOf<Pair<String, JsonObject>>()
        val proofs = mutableListOf<JsonObject>()
        override fun view(): Size = Size(1920.0, 1080.0)
        override fun videoNaturalSize(): Size? = null
        override fun scaling(): String = "contain"
        override fun overlaysConfig(): JsonObject = overlays
        override suspend fun resolveText(template: String, overlayId: String, instance: Int): String = template
        override fun sha256Hex(text: String): String = Digest.sha256Hex(text)
        override fun emit(type: String, data: JsonObject) { events.add(type to data) }
        override fun proof(data: JsonObject) { proofs.add(data) }
        override fun warn(code: Int, message: String) { events.add("warning" to JsonObject(mapOf("code" to JsonPrimitive(code)))) }
        override fun context(): OverlayContext = OverlayContext(0.0, null, "player", null, "player", Time::isoMs)
    }

    private fun overlays(fingerprint: String) = jo("{'defaults': {'font': {'size': '3.2%'}, 'background': {'padding': '0.4%'}, 'safeArea': 'graphics'}, 'fingerprint': $fingerprint}")

    private fun withScheduler(fingerprint: String, body: suspend (Env, OverlayScheduler, suspend (Double) -> Unit) -> Unit) {
        val loop = EventLoop("overlay-test")
        runBlocking(loop) {
            val env = Env(VirtualClock(1797588000000.0), RecordingRandom(ReferenceGenerator(42)), CoroutineScope(coroutineContext), overlays(fingerprint))
            val s = OverlayScheduler(env)
            val tick: suspend (Double) -> Unit = { ms -> env.clock.advanceAsync(ms) { loop.settle(); s.idle() } }
            body(env, s, tick)
        }
    }

    @Test
    fun `local schedule - instance 1 at start, jitter drawn after layout, instance 2 at +60 s, proofs at hide`() = withScheduler(
        "{'enabled': true, 'template': 'ABCDEFGHIJKL', 'minChars': 8, 'schedule': {'intervalSec': 60, 'durationSec': 10, 'jitterSec': 0, 'initialDelaySec': 0}, 'layout': {'mode': 'random'}}",
    ) { e, s, tick ->
        s.startLocalSchedule(true)
        tick(0.0)
        assertEquals(seed42, e.rng.drawn)
        tick(61000.0)
        assertEquals(listOf("overlay:shown", "overlay:hidden", "overlay:shown"), e.events.map { it.first })
        tick(10000.0)
        assertEquals(listOf("1|10000|2026-12-18T10:00:00.000Z", "2|10000|2026-12-18T10:01:00.000Z"), e.proofs.map { "${it["instance"]}|${it["duration_ms"]}|${(it["shown_at"] as JsonPrimitive).content}" })
        val r1 = e.proofs[0]["rect"] as JsonObject
        close(0.5559655513048173, (r1["x"] as JsonPrimitive).content.toDouble(), 1e-12)
        close(0.1583048104286194, (r1["y"] as JsonPrimitive).content.toDouble(), 1e-12)
        assertEquals(listOf("schedule.fingerprint", "content", "schedule", "expired", "fingerprint"), listOf("overlay_id", "scope", "source", "hidden_reason", "kind").map { (e.proofs[0][it] as JsonPrimitive).content })
    }

    @Test
    fun `jitter - next start = previous + interval + round((2 rand - 1) jitter)`() = withScheduler(
        "{'enabled': true, 'template': 'ABCDEFGHIJKL', 'schedule': {'intervalSec': 60, 'durationSec': 1, 'jitterSec': 10}, 'layout': {'mode': 'random'}}",
    ) { e, s, tick ->
        s.startLocalSchedule(false)
        tick(0.0)
        val j = Math.floor((2 * seed42[2] - 1) * 10000 + 0.5)
        assertEquals(-7766.0, j)
        tick(60000 + j - 1)
        assertEquals(1, e.events.count { it.first == "overlay:shown" })
        tick(1.0)
        assertEquals(2, e.events.count { it.first == "overlay:shown" })
    }

    @Test
    fun `too-short fingerprint text is rejected with 6006`() = withScheduler(
        "{'enabled': true, 'template': 'SHORT', 'minChars': 8, 'schedule': {'intervalSec': 60, 'durationSec': 10}}",
    ) { e, s, tick ->
        s.startLocalSchedule(false)
        tick(0.0)
        assertEquals(listOf("warning" to "6006"), e.events.map { it.first to it.second["code"].toString() })
    }

    @Test
    fun `API overlays - repeat count instances, rects in layer order`() = withScheduler("{'enabled': false}") { e, s, tick ->
        s.show(jo("{'id': 'osd-1', 'kind': 'osd', 'content': {'text': 'Hello'}, 'layout': {'mode': 'preset', 'preset': 'top-left'}, 'timing': {'start': 'now', 'durationMs': 1000, 'repeat': {'count': 2, 'intervalMs': 5000, 'jitterMs': 0}}}"))
        tick(0.0)
        val rects = s.rects()
        assertEquals(1, rects.size)
        assertEquals(listOf("osd-1", "1", "video", "osd"), listOf("id", "instance", "anchor", "layer").map { (rects[0][it] as JsonPrimitive).content })
        close(0.05, (rects[0]["x"] as JsonPrimitive).content.toDouble(), 1e-12)
        close(0.05, (rects[0]["y"] as JsonPrimitive).content.toDouble(), 1e-12)
        tick(10000.0)
        assertEquals(listOf("1", "2"), e.proofs.map { it["instance"].toString() })
        assertEquals(0, s.rects().size)
    }
}
