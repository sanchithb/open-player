/// Overlay layers, top to bottom (§S7.6).
public enum OverlayLayers {
    public static let order = ["fingerprint", "emergency", "forced", "osd", "ticker", "rating", "sprite"]

    public static func rank(_ layer: String) -> Int { order.firstIndex(of: layer) ?? -1 }

    /// Default layer of each overlay kind (§S7.3 behavior.layer, §S7.6).
    public static func ofKind(_ kind: String) -> String {
        switch kind {
        case "fingerprint": return "fingerprint"
        case "emergency": return "emergency"
        case "forced-message": return "forced"
        case "ticker": return "ticker"
        case "rating-card": return "rating"
        case "sprite", "image": return "sprite"
        default: return "osd"
        }
    }
}

/// Thrown by ``OverlayScheduler/show(_:source:)`` when a command is not usable (code 6004).
public struct OverlayCommandError: Error, CustomStringConvertible {
    public let code: Int
    public let message: String
    public var description: String { message }
}

/// Player context an instance needs when it starts or ends (§S7.13 proofs).
public struct OverlayContext {
    /// Presentation time when an instance starts; nil when no content is playing.
    public let position: Double?
    public let subscriberIdHash: String?
    public let appScreen: String
    public let profile: String?
    public let scopeAchieved: String
    public let wallIso: (Double) -> String
}

/// What the scheduler needs from its host (port of SchedulerEnvironment in scheduler.ts).
@MainActor
public protocol SchedulerEnvironment: AnyObject {
    var clock: Clock { get }
    var rng: RandomSource { get }
    func view() -> Size
    /// Natural size of the video once the first frame is shown, else nil.
    func videoNaturalSize() -> Size?
    func scaling() -> String
    /// The `overlays` member of the active configuration.
    func overlaysConfig() -> JSONObject
    /// Expands overlay text macros (§S4.5, overlay text context); throws when unresolved.
    func resolveText(_ template: String, _ overlayId: String, _ instance: Int) async throws -> String
    func sha256Hex(_ text: String) -> String
    func emit(_ type: String, _ data: JSONObject)
    /// Receives the data of one `overlay_displayed` proof record (§S7.13).
    func proof(_ data: JSONObject)
    func warn(_ code: Int, _ message: String)
    func context() -> OverlayContext
}

/// Minimal overlay scheduler (§S7.7 rules 4, 6, 11, 12; §S7.13 proofs; port of packages/js/core/src/overlay/scheduler.ts
/// and the Kotlin `Scheduler.kt`): the local fingerprint schedule and API overlays with timing start "now", durationMs and
/// repeat.
///
/// Exact rules for seeded runs: per instance start, (1) the layout draws (§S7.8), (2) the jitter of the next instance,
/// round((2·rand() − 1)·jitterMs), drawn even when jitterMs is 0 and skipped only when no next instance exists;
/// round(v) = floor(v + 0.5). Instances due at the same instant start in layer order, then by overlay id (UTF-16 code
/// units), then by creation order. repeat.count is the total number of instances. The local schedule has id
/// "schedule.fingerprint". Relayout re-runs place() for every visible instance in layer, id, instance order. Font sizes
/// and paddings in % refer to the anchor box height before the shrink; maxWidth in % to R's width.
@MainActor
public final class OverlayScheduler {
    private struct Style {
        let fontSize: Length
        let padding: Length
        let raw: JSONObject
    }

    private final class Schedule {
        let seq: Int
        let id: String
        let kind: String
        let layer: String
        let scope: String
        let source: String
        let visibility: String
        let template: String
        let style: Style
        let layout: LayoutSpec
        let avoid: [String]
        let maxWidth: Length
        let hopIntervalMs: Double
        let durationMs: Double
        let intervalMs: Double
        let jitterMs: Double
        var remaining: Double
        var counter: Int
        var nextDue: Double?
        let minChars: Int?
        let commandSeq: Int?
        let issuer: String?
        let sigKid: String?
        let profile: String?

        init(seq: Int, id: String, kind: String, layer: String, scope: String, source: String, visibility: String, template: String, style: Style,
             layout: LayoutSpec, avoid: [String], maxWidth: Length, hopIntervalMs: Double, durationMs: Double, intervalMs: Double, jitterMs: Double,
             remaining: Double, counter: Int, nextDue: Double?, minChars: Int?, commandSeq: Int?, issuer: String?, sigKid: String?, profile: String?) {
            self.seq = seq
            self.id = id
            self.kind = kind
            self.layer = layer
            self.scope = scope
            self.source = source
            self.visibility = visibility
            self.template = template
            self.style = style
            self.layout = layout
            self.avoid = avoid
            self.maxWidth = maxWidth
            self.hopIntervalMs = hopIntervalMs
            self.durationMs = durationMs
            self.intervalMs = intervalMs
            self.jitterMs = jitterMs
            self.remaining = remaining
            self.counter = counter
            self.nextDue = nextDue
            self.minChars = minChars
            self.commandSeq = commandSeq
            self.issuer = issuer
            self.sigKid = sigKid
            self.profile = profile
        }
    }

    private final class Instance {
        let schedule: Schedule
        let instance: Int
        let text: String
        var box: BoxSize
        var placement: Placement
        var anchorRect: Rect
        let shownAtMono: Double
        let shownAtWall: Double
        let mediaTimeStart: Double?
        var endTimer: Int?
        var hopTimer: Int?
        var hops = 0

        init(schedule: Schedule, instance: Int, text: String, box: BoxSize, placement: Placement, anchorRect: Rect, shownAtMono: Double, shownAtWall: Double,
             mediaTimeStart: Double?) {
            self.schedule = schedule
            self.instance = instance
            self.text = text
            self.box = box
            self.placement = placement
            self.anchorRect = anchorRect
            self.shownAtMono = shownAtMono
            self.shownAtWall = shownAtWall
            self.mediaTimeStart = mediaTimeStart
        }
    }

    public static let localScheduleId = "schedule.fingerprint"

    private let env: SchedulerEnvironment
    private var schedules: [Schedule] = []
    private var visible: [Instance] = []
    private var timer: Int?
    private var timerAt: Double?
    private var seq = 0
    private var tail: Deferred<Void>?

    public init(_ env: SchedulerEnvironment) { self.env = env }

    // ------------------------------------------------------------------ style and layout helpers

    private func defaults() -> JSONObject { env.overlaysConfig().section("defaults") }

    private func resolveStyle(_ style: JSON?) -> Style {
        var merged = defaults()
        merged["safeArea"] = nil
        if let so = style?.objectValue {
            for (k, v) in so {
                if let vo = v.objectValue, let cur = merged[k]?.objectValue {
                    var m = cur
                    for (k2, v2) in vo { m[k2] = v2 }
                    merged[k] = .object(m)
                } else {
                    merged[k] = v
                }
            }
        }
        let font = merged.section("font")
        let bg = merged.section("background")
        return Style(fontSize: Length.of(font["size"]) ?? .text("3.2%"), padding: Length.of(bg["padding"]) ?? .text("0.4%"), raw: merged)
    }

    private func anchorRectFor(_ anchor: String) -> Rect {
        let view = env.view()
        if anchor == "screen" { return Rect(0, 0, view.width, view.height) }
        return Geometry.videoContentRect(view, env.videoNaturalSize(), env.scaling())
    }

    private func measure(_ text: String, _ s: Schedule, _ anchorRect: Rect) throws -> BoxSize {
        let view = env.view()
        let fontPx = try Geometry.resolveLength(s.style.fontSize, anchorRect.h, view)
        let padPx = try Geometry.resolveLength(s.style.padding, anchorRect.h, view)
        let r = try Layout.placementRect(s.layout, anchorRect, view)
        let maxW = try Geometry.resolveLength(s.maxWidth, r.w, view)
        let b = Geometry.fixedTextBox(text, fontPx, padPx, maxW)
        return BoxSize(b.w, b.h)
    }

    private func avoidRects(_ s: Schedule, _ selfInstance: Instance?) -> [Rect] {
        var out: [Rect] = []
        if s.kind != "fingerprint" {
            // overlays.protectedRegions: fractions (0–1) of the region's own anchor box (ConfigOverlayRegion).
            if let regions = env.overlaysConfig()["protectedRegions"]?.arrayValue {
                for reg in regions {
                    guard let r = reg.objectValue, let x = r["x"]?.numberValue, let y = r["y"]?.numberValue, let w = r["w"]?.numberValue,
                          let h = r["h"]?.numberValue else { continue }
                    let box = anchorRectFor(r["anchor"]?.stringValue == "screen" ? "screen" : "video")
                    out.append(Rect(box.x + x * box.w, box.y + y * box.h, w * box.w, h * box.h))
                }
            }
        }
        if s.avoid.contains("overlays") {
            for v in visible where v !== selfInstance && OverlayLayers.rank(v.schedule.layer) > OverlayLayers.rank(s.layer) { out.append(v.placement.rect) }
        }
        return out
    }

    private func placementContext(_ s: Schedule, _ anchorRect: Rect, _ selfInstance: Instance?) -> PlacementContext {
        PlacementContext(view: env.view(), anchorRect: anchorRect, avoid: avoidRects(s, selfInstance), rng: env.rng)
    }

    // ------------------------------------------------------------------ dispatch

    private func arm() {
        var next: Double?
        for s in schedules {
            guard let d = s.nextDue else { continue }
            if next == nil || d < next! { next = d }
        }
        if next == timerAt { return }
        if let t = timer { env.clock.clearTimer(t) }
        timer = nil
        timerAt = next
        guard let next else { return }
        timer = env.clock.setTimer(max(0, next - env.clock.now())) { [weak self] in
            guard let self else { return }
            self.timer = nil
            self.timerAt = nil
            self.enqueue { [weak self] in try await self?.runDue() }
        }
    }

    /// Appends a task to the scheduler's sequential queue (the promise chain of the TS module). The task starts on a
    /// later turn of the loop, after the previous task.
    private func enqueue(_ task: @escaping @MainActor () async throws -> Void) {
        let prev = tail
        let done = Deferred<Void>()
        tail = done
        PlayerLoop.main.launch { [weak self] in
            await prev?.join()
            do {
                try await task()
            } catch {
                self?.env.warn(6004, "overlay scheduler failure: \(errorMessage(error))")
            }
            done.complete(())
        }
    }

    /// Returns when every queued start/stop has been processed.
    public func idle() async {
        await tail?.join()
    }

    private static func idLess(_ a: String, _ b: String) -> Bool { jcsLess(a, b) }

    private func runDue() async throws {
        let now = env.clock.now()
        let due = schedules.filter { $0.nextDue != nil && $0.nextDue! <= now }.sorted { a, b in
            if a.nextDue! != b.nextDue! { return a.nextDue! < b.nextDue! }
            let ra = OverlayLayers.rank(a.layer), rb = OverlayLayers.rank(b.layer)
            if ra != rb { return ra < rb }
            if a.id != b.id { return Self.idLess(a.id, b.id) }
            return a.seq < b.seq
        }
        for s in due { try await startInstance(s) }
        arm()
    }

    private func startInstance(_ s: Schedule) async throws {
        let start = s.nextDue ?? env.clock.now()
        s.nextDue = nil
        s.counter += 1
        s.remaining -= 1
        let instanceNo = s.counter
        var text: String?
        do {
            text = try await env.resolveText(s.template, s.id, instanceNo)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            env.warn(7004, "overlay \(s.id) text unresolved: \(errorMessage(error))")
            text = nil
        }
        var placed: Instance?
        if let text {
            let chars = Encoding.codePointLength(text)
            if let minChars = s.minChars, chars < minChars {
                env.warn(6006, "overlay \(s.id) instance \(instanceNo): fingerprint text has \(chars) characters, fewer than \(minChars)")
            } else {
                let anchorRect = anchorRectFor(s.layout.anchor)
                let box = try measure(text, s, anchorRect)
                let placement = try Layout.place(box, s.layout, placementContext(s, anchorRect, nil))
                if placement.fallback { env.warn(6008, "overlay \(s.id) instance \(instanceNo): layout fallback (\(placement.how))") }
                let ctx = env.context()
                placed = Instance(schedule: s, instance: instanceNo, text: text, box: box, placement: placement, anchorRect: anchorRect, shownAtMono: start,
                                  shownAtWall: env.clock.wallNow(), mediaTimeStart: ctx.position)
            }
        }
        // Rule 12: the jitter of the next instance is drawn after the layout of this one.
        if s.remaining > 0 {
            let jitter = ((2 * env.rng.rand() - 1) * s.jitterMs + 0.5).rounded(.down)
            s.nextDue = start + s.intervalMs + jitter
        }
        guard let inst = placed else { return }
        visible.append(inst)
        env.emit("overlay:shown", shownPayload(inst))
        if s.durationMs > 0 {
            inst.endTimer = env.clock.setTimer(max(0, start + s.durationMs - env.clock.now())) { [weak self] in
                guard let self else { return }
                inst.endTimer = nil
                self.enqueue { [weak self] in self?.end(inst, "expired") }
            }
        }
        if s.layout.mode == "random-hop" && s.hopIntervalMs > 0 { armHop(inst) }
    }

    private func armHop(_ inst: Instance) {
        inst.hopTimer = env.clock.setTimer(inst.schedule.hopIntervalMs) { [weak self] in
            guard let self else { return }
            inst.hopTimer = nil
            guard self.visible.contains(where: { $0 === inst }) else { return }
            let anchorRect = self.anchorRectFor(inst.schedule.layout.anchor)
            guard let p = try? Layout.hop(inst.box, inst.schedule.layout, self.placementContext(inst.schedule, anchorRect, inst), inst.placement.rect) else { return }
            inst.placement = p
            inst.anchorRect = anchorRect
            inst.hops += 1
            self.env.emit("overlay:moved", self.shownPayload(inst))
            self.armHop(inst)
        }
    }

    private func rectJson(_ inst: Instance) -> JSONObject {
        let n = Geometry.normalise(inst.placement.rect, inst.anchorRect)
        return ["x": .num(n.x), "y": .num(n.y), "w": .num(n.w), "h": .num(n.h), "anchor": .string(inst.schedule.layout.anchor)]
    }

    private func shownPayload(_ inst: Instance) -> JSONObject {
        ["id": .string(inst.schedule.id), "instance": .int(inst.instance), "kind": .string(inst.schedule.kind), "layer": .string(inst.schedule.layer),
         "rect": .object(rectJson(inst))]
    }

    private func end(_ inst: Instance, _ reason: String) {
        guard let idx = visible.firstIndex(where: { $0 === inst }) else { return }
        visible.remove(at: idx)
        if let t = inst.endTimer { env.clock.clearTimer(t) }
        if let t = inst.hopTimer { env.clock.clearTimer(t) }
        inst.endTimer = nil
        inst.hopTimer = nil
        env.emit("overlay:hidden", ["id": .string(inst.schedule.id), "instance": .int(inst.instance), "kind": .string(inst.schedule.kind), "reason": .string(reason)])
        let hiddenWall = env.clock.wallNow()
        let ctx = env.context()
        let durationMs = env.clock.now() - inst.shownAtMono
        let s = inst.schedule
        let data: JSONObject = [
            "overlay_id": .string(s.id),
            "instance": .int(inst.instance),
            "kind": .string(s.kind),
            "scope": .string(s.scope),
            "visibility": .string(s.visibility),
            "source": .string(s.source),
            "shown_at": .string(ctx.wallIso(inst.shownAtWall)),
            "hidden_at": .string(ctx.wallIso(hiddenWall)),
            "duration_ms": .num(durationMs),
            "hidden_reason": .string(reason),
            "rect": .object(rectJson(inst)),
            "text_sha256": .string(env.sha256Hex(inst.text)),
            "style_sha256": .string(env.sha256Hex(Jcs.canonicalize(.object(s.style.raw)))),
            "verification": ["samples": .num((durationMs / 500).rounded(.down)), "failed": 0, "topmost": true],
            "media_time_start": inst.mediaTimeStart.map { JSON.num($0) } ?? .null,
            "subscriber_id_hash": .str(ctx.subscriberIdHash),
            "app_screen": .string(ctx.appScreen),
            "command_seq": s.commandSeq.map { JSON.int($0) } ?? .null,
            "issuer": .str(s.issuer),
            "sig_kid": .str(s.sigKid),
            "profile": .str(s.profile ?? ctx.profile),
            "scope_achieved": .string(ctx.scopeAchieved),
        ]
        env.proof(data)
    }

    // ------------------------------------------------------------------ public API

    /// Starts the local fingerprint schedule (rule 11) from overlays.fingerprint. `scopeIsPlayer` selects the proof scope.
    /// Does nothing when fingerprinting is disabled or no schedule is configured.
    public func startLocalSchedule(_ scopeIsPlayer: Bool) {
        stopSchedule(Self.localScheduleId, nil)
        let o = env.overlaysConfig()
        let fp = o.section("fingerprint")
        guard fp["enabled"]?.boolValue == true, let sch = fp["schedule"]?.objectValue else { return }
        let lay = fp.section("layout")
        let d = defaults()
        let mode = lay["mode"]?.stringValue ?? "random"
        let now = env.clock.now()
        let s = Schedule(
            seq: seq, id: Self.localScheduleId, kind: "fingerprint", layer: "fingerprint", scope: scopeIsPlayer ? "content" : "global", source: "schedule",
            visibility: fp.section("covert")["enabled"]?.boolValue == true ? "covert" : "overt",
            template: fp["template"]?.stringValue ?? "${device.idShort}",
            style: resolveStyle(nil),
            layout: LayoutSpec(anchor: "video", mode: mode, safeArea: d["safeArea"]?.stringValue ?? "graphics"),
            avoid: [], maxWidth: .text("80%"),
            hopIntervalMs: lay["hopIntervalSec"]?.numberValue.map { $0 * 1000 } ?? 0,
            durationMs: sch["durationSec"]?.numberValue.map { $0 * 1000 } ?? 10000,
            intervalMs: sch["intervalSec"]?.numberValue.map { $0 * 1000 } ?? 600_000,
            jitterMs: sch["jitterSec"]?.numberValue.map { $0 * 1000 } ?? 0,
            remaining: .infinity, counter: 0,
            nextDue: now + (sch["initialDelaySec"]?.numberValue.map { $0 * 1000 } ?? 0),
            minChars: fp["minChars"]?.numberValue.map(\.toInt) ?? 8,
            commandSeq: nil, issuer: nil, sigKid: nil, profile: nil
        )
        seq += 1
        schedules.append(s)
        arm()
    }

    /// Shows an overlay command from the API (§S7.3; timing.start "now" only) and returns its id. Throws
    /// ``OverlayCommandError`` (6004) when the command is not usable.
    public func show(_ cmd: JSONObject, source: String = "api") throws -> String {
        let id = cmd["id"]?.stringValue
        let kind = cmd["kind"]?.stringValue ?? "osd"
        guard let id, !id.isEmpty else { throw OverlayCommandError(code: 6004, message: "overlay command without id") }
        let content = cmd.section("content")
        guard let text = content["text"]?.stringValue else {
            throw OverlayCommandError(code: 6004, message: "overlay \(id): only text overlays are supported by the reference scheduler")
        }
        let timing = cmd.section("timing")
        if let start = timing["start"], start.stringValue != "now" {
            throw OverlayCommandError(code: 6004, message: "overlay \(id): timing.start \(primitiveContent(start)) is not supported by the reference scheduler")
        }
        let layout = cmd.section("layout")
        let behavior = cmd.section("behavior")
        let repeatSection = timing.section("repeat")
        let d = defaults()
        let fp = env.overlaysConfig().section("fingerprint")
        let compliance = cmd.section("compliance")
        stopSchedule(id, "replaced")
        let grid = layout["grid"]?.objectValue
        let position = layout["position"]?.objectValue.map { p in
            LayoutPosition(x: Length.of(p["x"]) ?? .text("50%"), y: Length.of(p["y"]) ?? .text("50%"))
        }
        let region = layout["region"]?.objectValue.map { r in
            LayoutRegion(x: Length.of(r["x"]) ?? .px(0), y: Length.of(r["y"]) ?? .px(0), w: Length.of(r["w"]) ?? .text("100%"), h: Length.of(r["h"]) ?? .text("100%"))
        }
        let count = repeatSection["count"]?.numberValue
        let s = Schedule(
            seq: seq, id: id, kind: kind,
            layer: kind == "fingerprint" ? "fingerprint" : (behavior["layer"]?.stringValue ?? OverlayLayers.ofKind(kind)),
            scope: cmd["scope"]?.stringValue == "content" ? "content" : "global",
            source: source,
            visibility: cmd["visibility"]?.stringValue ?? "overt",
            template: text,
            style: resolveStyle(cmd["style"]),
            layout: LayoutSpec(
                anchor: layout["anchor"]?.stringValue == "screen" ? "screen" : "video",
                mode: layout["mode"]?.stringValue ?? "random",
                position: position,
                align: layout["align"]?.stringValue ?? "center",
                valign: layout["valign"]?.stringValue ?? "middle",
                preset: layout["preset"]?.stringValue,
                gridCols: grid?["cols"]?.numberValue.map(\.toInt),
                gridRows: grid?["rows"]?.numberValue.map(\.toInt),
                safeArea: layout["safeArea"]?.stringValue ?? d["safeArea"]?.stringValue ?? "graphics",
                region: region
            ),
            avoid: layout["avoid"]?.arrayValue?.compactMap(\.stringValue) ?? [],
            maxWidth: Length.of(layout["maxWidth"]) ?? .text("80%"),
            hopIntervalMs: layout["hopIntervalMs"]?.numberValue ?? 0,
            durationMs: timing["durationMs"]?.numberValue ?? 0,
            intervalMs: repeatSection["intervalMs"]?.numberValue ?? 0,
            jitterMs: repeatSection["jitterMs"]?.numberValue ?? 0,
            remaining: count.flatMap { $0 >= 1 ? $0 : nil } ?? 1,
            counter: 0,
            nextDue: env.clock.now(),
            minChars: kind == "fingerprint" ? (fp["minChars"]?.numberValue.map(\.toInt) ?? 8) : nil,
            commandSeq: nil,
            issuer: cmd.section("meta")["issuer"]?.stringValue,
            sigKid: nil,
            profile: compliance["profile"]?.stringValue
        )
        seq += 1
        schedules.append(s)
        arm()
        return id
    }

    /// Hides every instance of an overlay id and cancels its schedule.
    public func hide(_ id: String, _ reason: String = "replaced") { stopSchedule(id, reason) }

    private func stopSchedule(_ id: String, _ reason: String?) {
        let before = schedules.count
        schedules = schedules.filter { $0.id != id }
        if schedules.count != before { arm() }
        let r = reason ?? "replaced"
        for inst in visible where inst.schedule.id == id { enqueue { [weak self] in self?.end(inst, r) } }
    }

    /// Content change (§S7.7 rule 7): ends content-scope instances and stops content-scope schedules.
    public func contentChanged() {
        let ids = Set(schedules.filter { $0.scope == "content" }.map(\.id))
        schedules = schedules.filter { $0.scope != "content" }
        arm()
        for inst in visible where inst.schedule.scope == "content" || ids.contains(inst.schedule.id) {
            enqueue { [weak self] in self?.end(inst, "content-change") }
        }
    }

    /// Ends everything (destroy).
    public func clear(_ reason: String = "replaced") {
        schedules = []
        arm()
        for inst in visible { enqueue { [weak self] in self?.end(inst, reason) } }
    }

    private func sortedInstances() -> [Instance] {
        visible.enumerated().sorted { a, b in
            let x = a.element, y = b.element
            let rx = OverlayLayers.rank(x.schedule.layer), ry = OverlayLayers.rank(y.schedule.layer)
            if rx != ry { return rx < ry }
            if x.schedule.id != y.schedule.id { return Self.idLess(x.schedule.id, y.schedule.id) }
            if x.instance != y.instance { return x.instance < y.instance }
            return a.offset < b.offset
        }.map(\.element)
    }

    /// Re-runs place() for every visible instance (resize, video-size change), in layer, id, instance order.
    public func relayout() {
        enqueue { [weak self] in
            guard let self else { return }
            for inst in self.sortedInstances() {
                let anchorRect = self.anchorRectFor(inst.schedule.layout.anchor)
                inst.box = try self.measure(inst.text, inst.schedule, anchorRect)
                inst.placement = try Layout.place(inst.box, inst.schedule.layout, self.placementContext(inst.schedule, anchorRect, inst))
                inst.anchorRect = anchorRect
                self.env.emit("overlay:moved", self.shownPayload(inst))
            }
        }
    }

    /// Visible rectangles normalised to their anchor box (harness overlay.rects), layer, id, instance order.
    public func rects() -> [JSONObject] {
        sortedInstances().map { inst in
            let n = Geometry.normalise(inst.placement.rect, inst.anchorRect)
            return ["id": .string(inst.schedule.id), "instance": .int(inst.instance), "kind": .string(inst.schedule.kind), "layer": .string(inst.schedule.layer),
                    "x": .num(n.x), "y": .num(n.y), "w": .num(n.w), "h": .num(n.h), "anchor": .string(inst.schedule.layout.anchor)]
        }
    }

    /// Overlays known to the scheduler (OverlayApi.list).
    public func list() -> [JSONObject] {
        schedules.map { s in
            ["id": .string(s.id), "kind": .string(s.kind), "layer": .string(s.layer), "remaining": s.remaining.isFinite ? .num(s.remaining) : .null]
        }
    }
}
