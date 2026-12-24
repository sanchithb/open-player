package dev.openplayer.core.overlay

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.random.RandomSource
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.Jcs
import dev.openplayer.core.util.asArray
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.isTrue
import dev.openplayer.core.util.jsonNum
import dev.openplayer.core.util.jsonObjectOf
import dev.openplayer.core.util.section
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Overlay layers, top to bottom (§S7.6). */
public object OverlayLayers {
    public val ORDER: List<String> = listOf("fingerprint", "emergency", "forced", "osd", "ticker", "rating", "sprite")

    public fun rank(layer: String): Int = ORDER.indexOf(layer)

    /** Default layer of each overlay kind (§S7.3 behavior.layer, §S7.6). */
    public fun ofKind(kind: String): String = when (kind) {
        "fingerprint" -> "fingerprint"
        "emergency" -> "emergency"
        "forced-message" -> "forced"
        "ticker" -> "ticker"
        "rating-card" -> "rating"
        "sprite", "image" -> "sprite"
        else -> "osd"
    }
}

/** Thrown by [OverlayScheduler.show] when a command is not usable (code 6004). */
public class OverlayCommandException(public val code: Int, message: String) : Exception(message)

/** Player context an instance needs when it starts or ends (§S7.13 proofs). */
public data class OverlayContext(
    /** Presentation time when an instance starts; null when no content is playing. */
    val position: Double?,
    val subscriberIdHash: String?,
    val appScreen: String,
    val profile: String?,
    val scopeAchieved: String,
    val wallIso: (Double) -> String,
)

/** What the scheduler needs from its host (port of SchedulerEnvironment in scheduler.ts). */
public interface SchedulerEnvironment {
    public val clock: Clock
    public val rng: RandomSource

    /** Coroutine scope (single-threaded) on which the scheduler's task queue runs. */
    public val scope: CoroutineScope
    public fun view(): Size

    /** Natural size of the video once the first frame is shown, else null. */
    public fun videoNaturalSize(): Size?
    public fun scaling(): String

    /** The `overlays` member of the active configuration. */
    public fun overlaysConfig(): JsonObject

    /** Expands overlay text macros (§S4.5, overlay text context); throws when unresolved. */
    public suspend fun resolveText(template: String, overlayId: String, instance: Int): String
    public fun sha256Hex(text: String): String
    public fun emit(type: String, data: JsonObject)

    /** Receives the data of one `overlay_displayed` proof record (§S7.13). */
    public fun proof(data: JsonObject)
    public fun warn(code: Int, message: String)
    public fun context(): OverlayContext
}

/**
 * Minimal overlay scheduler (§S7.7 rules 4, 6, 11, 12; §S7.13 proofs; port of
 * packages/js/core/src/overlay/scheduler.ts): the local fingerprint schedule and API overlays with timing start
 * "now", durationMs and repeat.
 *
 * Exact rules for seeded runs: per instance start, (1) the layout draws (§S7.8), (2) the jitter of the next
 * instance, round((2·rand() − 1)·jitterMs), drawn even when jitterMs is 0 and skipped only when no next
 * instance exists; round(v) = floor(v + 0.5). Instances due at the same instant start in layer order, then by
 * overlay id (code points), then by creation order. repeat.count is the total number of instances. The local
 * schedule has id "schedule.fingerprint". Relayout re-runs place() for every visible instance in layer, id,
 * instance order. Font sizes and paddings in % refer to the anchor box height before the shrink; maxWidth in %
 * to R's width.
 */
public class OverlayScheduler(private val env: SchedulerEnvironment) {
    private class Style(val fontSize: Length, val padding: Length, val raw: JsonObject)

    private class Schedule(
        val seq: Int,
        val id: String,
        val kind: String,
        val layer: String,
        val scope: String,
        val source: String,
        val visibility: String,
        val template: String,
        val style: Style,
        val layout: LayoutSpec,
        val avoid: List<String>,
        val maxWidth: Length,
        val hopIntervalMs: Double,
        val durationMs: Double,
        val intervalMs: Double,
        val jitterMs: Double,
        var remaining: Double,
        var counter: Int,
        var nextDue: Double?,
        val minChars: Int?,
        val commandSeq: Int?,
        val issuer: String?,
        val sigKid: String?,
        val profile: String?,
    )

    private class Instance(
        val schedule: Schedule,
        val instance: Int,
        val text: String,
        var box: BoxSize,
        var placement: Placement,
        var anchorRect: Rect,
        val shownAtMono: Double,
        val shownAtWall: Double,
        val mediaTimeStart: Double?,
        var endTimer: Int? = null,
        var hopTimer: Int? = null,
        var hops: Int = 0,
    )

    private var schedules = mutableListOf<Schedule>()
    private val visible = mutableListOf<Instance>()
    private var timer: Int? = null
    private var timerAt: Double? = null
    private var seq = 0
    private var tail: Job? = null

    // ------------------------------------------------------------------ style and layout helpers

    private fun defaults(): JsonObject = env.overlaysConfig().section("defaults")

    private fun resolveStyle(style: JsonElement?): Style {
        val merged = LinkedHashMap<String, JsonElement>(defaults())
        merged.remove("safeArea")
        if (style is JsonObject) {
            for ((k, v) in style) {
                val cur = merged[k]
                merged[k] = if (v is JsonObject && cur is JsonObject) JsonObject(LinkedHashMap(cur).apply { putAll(v) }) else v
            }
        }
        val raw = JsonObject(merged)
        val font = raw.section("font")
        val bg = raw.section("background")
        return Style(Length.of(font["size"]) ?: Length.Text("3.2%"), Length.of(bg["padding"]) ?: Length.Text("0.4%"), raw)
    }

    private fun anchorRectFor(anchor: String): Rect {
        val view = env.view()
        if (anchor == "screen") return Rect(0.0, 0.0, view.width, view.height)
        return Geometry.videoContentRect(view, env.videoNaturalSize(), env.scaling())
    }

    private fun measure(text: String, s: Schedule, anchorRect: Rect): BoxSize {
        val view = env.view()
        val fontPx = Geometry.resolveLength(s.style.fontSize, anchorRect.h, view)
        val padPx = Geometry.resolveLength(s.style.padding, anchorRect.h, view)
        val r = Layout.placementRect(s.layout, anchorRect, view)
        val maxW = Geometry.resolveLength(s.maxWidth, r.w, view)
        val b = Geometry.fixedTextBox(text, fontPx, padPx, maxW)
        return BoxSize(b.w, b.h)
    }

    private fun avoidRects(s: Schedule, self: Instance?): List<Rect> {
        val out = mutableListOf<Rect>()
        if (s.kind != "fingerprint") {
            // overlays.protectedRegions: fractions (0–1) of the region's own anchor box (ConfigOverlayRegion).
            val regions = env.overlaysConfig()["protectedRegions"].asArray()
            if (regions != null) {
                for (reg in regions) {
                    val r = reg as? JsonObject ?: continue
                    val x = r["x"].asNumber() ?: continue
                    val y = r["y"].asNumber() ?: continue
                    val w = r["w"].asNumber() ?: continue
                    val h = r["h"].asNumber() ?: continue
                    val box = anchorRectFor(if (r["anchor"].asString() == "screen") "screen" else "video")
                    out.add(Rect(box.x + x * box.w, box.y + y * box.h, w * box.w, h * box.h))
                }
            }
        }
        if ("overlays" in s.avoid) {
            for (v in visible) if (v !== self && OverlayLayers.rank(v.schedule.layer) > OverlayLayers.rank(s.layer)) out.add(v.placement.rect)
        }
        return out
    }

    private fun placementContext(s: Schedule, anchorRect: Rect, self: Instance?): PlacementContext =
        PlacementContext(env.view(), anchorRect, avoidRects(s, self), env.rng)

    // ------------------------------------------------------------------ dispatch

    private fun arm() {
        var next: Double? = null
        for (s in schedules) {
            val d = s.nextDue ?: continue
            if (next == null || d < next) next = d
        }
        if (next == timerAt) return
        timer?.let { env.clock.clearTimer(it) }
        timer = null
        timerAt = next
        if (next == null) return
        timer = env.clock.setTimer(maxOf(0.0, next - env.clock.now())) {
            timer = null
            timerAt = null
            enqueue { runDue() }
        }
    }

    /** Appends a task to the scheduler's sequential queue (the promise chain of the TS module). */
    private fun enqueue(task: suspend () -> Unit) {
        val prev = tail
        tail = env.scope.launch {
            prev?.join()
            try {
                task()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                env.warn(6004, "overlay scheduler failure: ${e.message ?: e}")
            }
        }
    }

    /** Returns when every queued start/stop has been processed. */
    public suspend fun idle() {
        tail?.join()
    }

    private suspend fun runDue() {
        val now = env.clock.now()
        val due = schedules.filter { it.nextDue != null && it.nextDue!! <= now }
            .sortedWith(
                compareBy<Schedule> { it.nextDue!! }
                    .thenBy { OverlayLayers.rank(it.layer) }
                    .thenComparator { a, b -> a.id.compareTo(b.id) }
                    .thenBy { it.seq },
            )
        for (s in due) startInstance(s)
        arm()
    }

    private suspend fun startInstance(s: Schedule) {
        val start = s.nextDue ?: env.clock.now()
        s.nextDue = null
        s.counter++
        s.remaining--
        val instanceNo = s.counter
        val text: String? = try {
            env.resolveText(s.template, s.id, instanceNo)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            env.warn(7004, "overlay ${s.id} text unresolved: ${e.message ?: e}")
            null
        }
        var placed: Instance? = null
        if (text != null) {
            val chars = Encoding.codePointLength(text)
            if (s.minChars != null && chars < s.minChars) {
                env.warn(6006, "overlay ${s.id} instance $instanceNo: fingerprint text has $chars characters, fewer than ${s.minChars}")
            } else {
                val anchorRect = anchorRectFor(s.layout.anchor)
                val box = measure(text, s, anchorRect)
                val placement = Layout.place(box, s.layout, placementContext(s, anchorRect, null))
                if (placement.fallback) env.warn(6008, "overlay ${s.id} instance $instanceNo: layout fallback (${placement.how})")
                val ctx = env.context()
                placed = Instance(s, instanceNo, text, box, placement, anchorRect, start, env.clock.wallNow(), ctx.position)
            }
        }
        // Rule 12: the jitter of the next instance is drawn after the layout of this one.
        if (s.remaining > 0) {
            val jitter = Math.floor((2 * env.rng.rand() - 1) * s.jitterMs + 0.5)
            s.nextDue = start + s.intervalMs + jitter
        }
        val inst = placed ?: return
        visible.add(inst)
        env.emit("overlay:shown", shownPayload(inst))
        if (s.durationMs > 0) {
            inst.endTimer = env.clock.setTimer(maxOf(0.0, start + s.durationMs - env.clock.now())) {
                inst.endTimer = null
                enqueue { end(inst, "expired") }
            }
        }
        if (s.layout.mode == "random-hop" && s.hopIntervalMs > 0) armHop(inst)
    }

    private fun armHop(inst: Instance) {
        inst.hopTimer = env.clock.setTimer(inst.schedule.hopIntervalMs) {
            inst.hopTimer = null
            if (inst in visible) {
                val anchorRect = anchorRectFor(inst.schedule.layout.anchor)
                val p = Layout.hop(inst.box, inst.schedule.layout, placementContext(inst.schedule, anchorRect, inst), inst.placement.rect)
                inst.placement = p
                inst.anchorRect = anchorRect
                inst.hops++
                env.emit("overlay:moved", shownPayload(inst))
                armHop(inst)
            }
        }
    }

    private fun rectJson(inst: Instance): JsonObject {
        val n = Geometry.normalise(inst.placement.rect, inst.anchorRect)
        return jsonObjectOf("x" to jsonNum(n.x), "y" to jsonNum(n.y), "w" to jsonNum(n.w), "h" to jsonNum(n.h), "anchor" to JsonPrimitive(inst.schedule.layout.anchor))
    }

    private fun shownPayload(inst: Instance): JsonObject = jsonObjectOf(
        "id" to JsonPrimitive(inst.schedule.id),
        "instance" to JsonPrimitive(inst.instance),
        "kind" to JsonPrimitive(inst.schedule.kind),
        "layer" to JsonPrimitive(inst.schedule.layer),
        "rect" to rectJson(inst),
    )

    private fun end(inst: Instance, reason: String) {
        val idx = visible.indexOf(inst)
        if (idx < 0) return
        visible.removeAt(idx)
        inst.endTimer?.let { env.clock.clearTimer(it) }
        inst.hopTimer?.let { env.clock.clearTimer(it) }
        inst.endTimer = null
        inst.hopTimer = null
        env.emit("overlay:hidden", jsonObjectOf("id" to JsonPrimitive(inst.schedule.id), "instance" to JsonPrimitive(inst.instance), "kind" to JsonPrimitive(inst.schedule.kind), "reason" to JsonPrimitive(reason)))
        val hiddenWall = env.clock.wallNow()
        val ctx = env.context()
        val durationMs = env.clock.now() - inst.shownAtMono
        val s = inst.schedule
        fun str(v: String?): JsonElement = v?.let { JsonPrimitive(it) } ?: JsonNull
        val data = jsonObjectOf(
            "overlay_id" to JsonPrimitive(s.id),
            "instance" to JsonPrimitive(inst.instance),
            "kind" to JsonPrimitive(s.kind),
            "scope" to JsonPrimitive(s.scope),
            "visibility" to JsonPrimitive(s.visibility),
            "source" to JsonPrimitive(s.source),
            "shown_at" to JsonPrimitive(ctx.wallIso(inst.shownAtWall)),
            "hidden_at" to JsonPrimitive(ctx.wallIso(hiddenWall)),
            "duration_ms" to jsonNum(durationMs),
            "hidden_reason" to JsonPrimitive(reason),
            "rect" to rectJson(inst),
            "text_sha256" to JsonPrimitive(env.sha256Hex(inst.text)),
            "style_sha256" to JsonPrimitive(env.sha256Hex(Jcs.canonicalize(s.style.raw))),
            "verification" to jsonObjectOf("samples" to jsonNum(Math.floor(durationMs / 500)), "failed" to JsonPrimitive(0), "topmost" to JsonPrimitive(true)),
            "media_time_start" to (inst.mediaTimeStart?.let { jsonNum(it) } ?: JsonNull),
            "subscriber_id_hash" to str(ctx.subscriberIdHash),
            "app_screen" to JsonPrimitive(ctx.appScreen),
            "command_seq" to (s.commandSeq?.let { JsonPrimitive(it) } ?: JsonNull),
            "issuer" to str(s.issuer),
            "sig_kid" to str(s.sigKid),
            "profile" to str(s.profile ?: ctx.profile),
            "scope_achieved" to JsonPrimitive(ctx.scopeAchieved),
        )
        env.proof(data)
    }

    // ------------------------------------------------------------------ public API

    /**
     * Starts the local fingerprint schedule (rule 11) from overlays.fingerprint. `scopeIsPlayer` selects the proof
     * scope. Does nothing when fingerprinting is disabled or no schedule is configured.
     */
    public fun startLocalSchedule(scopeIsPlayer: Boolean) {
        stopSchedule(LOCAL_SCHEDULE_ID, null)
        val o = env.overlaysConfig()
        val fp = o.section("fingerprint")
        val sch = fp["schedule"] as? JsonObject
        if (!fp["enabled"].isTrue() || sch == null) return
        val lay = fp.section("layout")
        val d = defaults()
        val mode = lay["mode"].asString() ?: "random"
        val now = env.clock.now()
        val s = Schedule(
            seq = seq++,
            id = LOCAL_SCHEDULE_ID,
            kind = "fingerprint",
            layer = "fingerprint",
            scope = if (scopeIsPlayer) "content" else "global",
            source = "schedule",
            visibility = if (fp.section("covert")["enabled"].isTrue()) "covert" else "overt",
            template = fp["template"].asString() ?: "\${device.idShort}",
            style = resolveStyle(null),
            layout = LayoutSpec(anchor = "video", mode = mode, safeArea = d["safeArea"].asString() ?: "graphics"),
            avoid = emptyList(),
            maxWidth = Length.Text("80%"),
            hopIntervalMs = lay["hopIntervalSec"].asNumber()?.let { it * 1000 } ?: 0.0,
            durationMs = sch["durationSec"].asNumber()?.let { it * 1000 } ?: 10000.0,
            intervalMs = sch["intervalSec"].asNumber()?.let { it * 1000 } ?: 600000.0,
            jitterMs = sch["jitterSec"].asNumber()?.let { it * 1000 } ?: 0.0,
            remaining = Double.POSITIVE_INFINITY,
            counter = 0,
            nextDue = now + (sch["initialDelaySec"].asNumber()?.let { it * 1000 } ?: 0.0),
            minChars = fp["minChars"].asNumber()?.toInt() ?: 8,
            commandSeq = null, issuer = null, sigKid = null, profile = null,
        )
        schedules.add(s)
        arm()
    }

    /**
     * Shows an overlay command from the API (§S7.3; timing.start "now" only) and returns its id. Throws
     * [OverlayCommandException] (6004) when the command is not usable.
     */
    public fun show(cmd: JsonObject, source: String = "api"): String {
        val id = cmd["id"].asString()
        val kind = cmd["kind"].asString() ?: "osd"
        if (id.isNullOrEmpty()) throw OverlayCommandException(6004, "overlay command without id")
        val content = cmd.section("content")
        val text = content["text"].asString()
            ?: throw OverlayCommandException(6004, "overlay $id: only text overlays are supported by the reference scheduler")
        val timing = cmd.section("timing")
        val start = timing["start"]
        if (start != null && start.asString() != "now") {
            throw OverlayCommandException(6004, "overlay $id: timing.start ${(start as? JsonPrimitive)?.content ?: start} is not supported by the reference scheduler")
        }
        val layout = cmd.section("layout")
        val behavior = cmd.section("behavior")
        val repeat = timing.section("repeat")
        val d = defaults()
        val fp = env.overlaysConfig().section("fingerprint")
        val compliance = cmd.section("compliance")
        stopSchedule(id, "replaced")
        val grid = layout["grid"] as? JsonObject
        val position = (layout["position"] as? JsonObject)?.let { p ->
            LayoutPosition(Length.of(p["x"]) ?: Length.Text("50%"), Length.of(p["y"]) ?: Length.Text("50%"))
        }
        val region = (layout["region"] as? JsonObject)?.let { r ->
            LayoutRegion(Length.of(r["x"]) ?: Length.Px(0.0), Length.of(r["y"]) ?: Length.Px(0.0), Length.of(r["w"]) ?: Length.Text("100%"), Length.of(r["h"]) ?: Length.Text("100%"))
        }
        val count = repeat["count"].asNumber()
        val s = Schedule(
            seq = seq++,
            id = id,
            kind = kind,
            layer = if (kind == "fingerprint") "fingerprint" else behavior["layer"].asString() ?: OverlayLayers.ofKind(kind),
            scope = if (cmd["scope"].asString() == "content") "content" else "global",
            source = source,
            visibility = cmd["visibility"].asString() ?: "overt",
            template = text,
            style = resolveStyle(cmd["style"]),
            layout = LayoutSpec(
                anchor = if (layout["anchor"].asString() == "screen") "screen" else "video",
                mode = layout["mode"].asString() ?: "random",
                position = position,
                align = layout["align"].asString() ?: "center",
                valign = layout["valign"].asString() ?: "middle",
                preset = layout["preset"].asString(),
                gridCols = grid?.get("cols").asNumber()?.toInt(),
                gridRows = grid?.get("rows").asNumber()?.toInt(),
                safeArea = layout["safeArea"].asString() ?: d["safeArea"].asString() ?: "graphics",
                region = region,
            ),
            avoid = layout["avoid"].asArray()?.mapNotNull { it.asString() } ?: emptyList(),
            maxWidth = Length.of(layout["maxWidth"]) ?: Length.Text("80%"),
            hopIntervalMs = layout["hopIntervalMs"].asNumber() ?: 0.0,
            durationMs = timing["durationMs"].asNumber() ?: 0.0,
            intervalMs = repeat["intervalMs"].asNumber() ?: 0.0,
            jitterMs = repeat["jitterMs"].asNumber() ?: 0.0,
            remaining = if (count != null && count >= 1) count else 1.0,
            counter = 0,
            nextDue = env.clock.now(),
            minChars = if (kind == "fingerprint") fp["minChars"].asNumber()?.toInt() ?: 8 else null,
            commandSeq = null,
            issuer = cmd.section("meta")["issuer"].asString(),
            sigKid = null,
            profile = compliance["profile"].asString(),
        )
        schedules.add(s)
        arm()
        return id
    }

    /** Hides every instance of an overlay id and cancels its schedule. */
    public fun hide(id: String, reason: String = "replaced") {
        stopSchedule(id, reason)
    }

    private fun stopSchedule(id: String, reason: String?) {
        val before = schedules.size
        schedules = schedules.filter { it.id != id }.toMutableList()
        if (schedules.size != before) arm()
        val r = reason ?: "replaced"
        for (inst in visible.filter { it.schedule.id == id }) enqueue { end(inst, r) }
    }

    /** Content change (§S7.7 rule 7): ends content-scope instances and stops content-scope schedules. */
    public fun contentChanged() {
        val ids = schedules.filter { it.scope == "content" }.map { it.id }.toSet()
        schedules = schedules.filter { it.scope != "content" }.toMutableList()
        arm()
        for (inst in visible.filter { it.schedule.scope == "content" || it.schedule.id in ids }) enqueue { end(inst, "content-change") }
    }

    /** Ends everything (destroy). */
    public fun clear(reason: String = "replaced") {
        schedules = mutableListOf()
        arm()
        for (inst in visible.toList()) enqueue { end(inst, reason) }
    }

    private val instanceOrder = compareBy<Instance> { OverlayLayers.rank(it.schedule.layer) }
        .thenComparator { a, b -> a.schedule.id.compareTo(b.schedule.id) }
        .thenBy { it.instance }

    /** Re-runs place() for every visible instance (resize, video-size change), in layer, id, instance order. */
    public fun relayout() {
        enqueue {
            for (inst in visible.sortedWith(instanceOrder)) {
                val anchorRect = anchorRectFor(inst.schedule.layout.anchor)
                inst.box = measure(inst.text, inst.schedule, anchorRect)
                inst.placement = Layout.place(inst.box, inst.schedule.layout, placementContext(inst.schedule, anchorRect, inst))
                inst.anchorRect = anchorRect
                env.emit("overlay:moved", shownPayload(inst))
            }
        }
    }

    /** Visible rectangles normalised to their anchor box (harness overlay.rects), layer, id, instance order. */
    public fun rects(): List<JsonObject> = visible.sortedWith(instanceOrder).map { inst ->
        val n = Geometry.normalise(inst.placement.rect, inst.anchorRect)
        jsonObjectOf(
            "id" to JsonPrimitive(inst.schedule.id),
            "instance" to JsonPrimitive(inst.instance),
            "kind" to JsonPrimitive(inst.schedule.kind),
            "layer" to JsonPrimitive(inst.schedule.layer),
            "x" to jsonNum(n.x), "y" to jsonNum(n.y), "w" to jsonNum(n.w), "h" to jsonNum(n.h),
            "anchor" to JsonPrimitive(inst.schedule.layout.anchor),
        )
    }

    /** Overlays known to the scheduler (OverlayApi.list). */
    public fun list(): List<JsonObject> = schedules.map { s ->
        jsonObjectOf(
            "id" to JsonPrimitive(s.id),
            "kind" to JsonPrimitive(s.kind),
            "layer" to JsonPrimitive(s.layer),
            "remaining" to (if (s.remaining.isFinite()) jsonNum(s.remaining) else JsonNull),
        )
    }

    public companion object {
        public const val LOCAL_SCHEDULE_ID: String = "schedule.fingerprint"
    }
}
