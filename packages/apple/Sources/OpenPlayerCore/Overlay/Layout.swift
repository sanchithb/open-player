import Foundation

/// Layout algorithm (§S7.8, normative; port of packages/js/core/src/overlay/layout.ts):
///
///   R ← anchor == video ? videoContentRect : screenRect;  R ← shrink(R, safeArea);
///   if region: R ← intersect(R, resolve(region, R));  A ← avoid rectangles;
///   fixed → clampInto(alignBox(resolve(position, R), box), R); preset → 9-point grid inside R;
///   random / random-hop → up to 32 attempts drawing x then y, else gridFallback(4, 4); grid → random valid cell.
///
/// Every rand() call goes through the injected ``RandomSource`` in the order written here (§S1, §S7.7 rule 12), so
/// seeded runs are identical on every platform. Exact choices: a cell is valid when the (possibly scaled) box centred in
/// it does not intersect A; a box that fits no cell is scaled by s = min(cellW/box.w, cellH/box.h), allowed when
/// s ≥ 0.6; the 6008 fallback puts the box at R's top-left scaled by max(0.6, min(1, R.w/box.w, R.h/box.h)); clampInto
/// uses x = max(R.x, min(x, R.x + R.w − box.w)) (likewise y).
public struct LayoutPosition: Sendable {
    public var x: Length
    public var y: Length
}

public struct LayoutRegion: Sendable {
    public var x: Length
    public var y: Length
    public var w: Length
    public var h: Length
}

public struct LayoutSpec: Sendable {
    public var anchor = "video"
    public var mode: String
    public var position: LayoutPosition?
    public var align = "center"
    public var valign = "middle"
    public var preset: String?
    public var gridCols: Int?
    public var gridRows: Int?
    public var safeArea = "graphics"
    public var region: LayoutRegion?
}

@MainActor
public struct PlacementContext {
    public let view: Size
    /// The anchor box before the safe-area shrink: videoContentRect or the screen.
    public let anchorRect: Rect
    /// Avoid rectangles A (already filtered by the caller per §S7.8).
    public let avoid: [Rect]
    public let rng: RandomSource
}

public struct Placement: Sendable {
    public var rect: Rect
    /// Scale applied to the box (1 unless a grid cell or the 6008 fallback scaled it).
    public var scale: Double
    /// R after shrink and region.
    public var r: Rect
    /// true when the 6008 fallback was used.
    public var fallback: Bool
    /// How the rectangle was found (diagnostics).
    public var how: String
    public var retries = 0
}

public struct LayoutError: Error, CustomStringConvertible {
    public let description: String
}

@MainActor
public enum Layout {
    /// R for a layout: shrink the anchor box by the safe area, then intersect with the region.
    public static func placementRect(_ spec: LayoutSpec, _ anchorRect: Rect, _ view: Size) throws -> Rect {
        var r = Geometry.shrink(anchorRect, spec.safeArea)
        if let region = spec.region {
            let reg = Rect(
                r.x + (try Geometry.resolveLength(region.x, r.w, view)),
                r.y + (try Geometry.resolveLength(region.y, r.h, view)),
                try Geometry.resolveLength(region.w, r.w, view),
                try Geometry.resolveLength(region.h, r.h, view)
            )
            r = Geometry.intersect(r, reg) ?? Rect(reg.x, reg.y, 0, 0)
        }
        return r
    }

    private static func clampInto(_ b: Rect, _ r: Rect) -> Rect {
        Rect(max(r.x, min(b.x, r.x + r.w - b.w)), max(r.y, min(b.y, r.y + r.h - b.h)), b.w, b.h)
    }

    private static func presetRect(_ preset: String, _ r: Rect, _ box: BoxSize) -> Rect {
        let v: String
        let hz: String
        if preset == "center" {
            v = "middle"
            hz = "center"
        } else {
            let parts = preset.split(separator: "-", omittingEmptySubsequences: false).map(String.init)
            v = parts[0]
            hz = parts.count > 1 ? parts[1] : "center"
        }
        let x: Double
        switch hz {
        case "left": x = r.x
        case "center": x = r.x + (r.w - box.w) / 2
        default: x = r.x + r.w - box.w
        }
        let y: Double
        switch v {
        case "top": y = r.y
        case "middle": y = r.y + (r.h - box.h) / 2
        default: y = r.y + r.h - box.h
        }
        return Rect(x, y, box.w, box.h)
    }

    /// Grid pick shared by `grid` and gridFallback (row-major cells; no draw when no cell is valid).
    private static func gridPick(_ box: BoxSize, _ cols: Int, _ rows: Int, _ r: Rect, _ ctx: PlacementContext, _ label: String) -> Placement {
        let cw = r.w / Double(cols)
        let ch = r.h / Double(rows)
        var s = 1.0
        if box.w > cw || box.h > ch {
            s = min(cw / box.w, ch / box.h)
            if s < 0.6 { return topLeftFallback(box, r, "\(label):box-too-large") }
        }
        let bw = box.w * s
        let bh = box.h * s
        var valid: [Rect] = []
        for i in 0..<(cols * rows) {
            let cx = r.x + Double(i % cols) * cw
            let cy = r.y + (Double(i) / Double(cols)).rounded(.down) * ch
            let rect = Rect(cx + (cw - bw) / 2, cy + (ch - bh) / 2, bw, bh)
            if !Geometry.intersectsAny(rect, ctx.avoid) { valid.append(rect) }
        }
        if valid.isEmpty { return topLeftFallback(box, r, "\(label):no-valid-cell") }
        let idx = Int((ctx.rng.rand() * Double(valid.count)).rounded(.down))
        return Placement(rect: valid[idx], scale: s, r: r, fallback: false, how: "\(label):cell \(idx + 1)/\(valid.count)")
    }

    private static func topLeftFallback(_ box: BoxSize, _ r: Rect, _ how: String) -> Placement {
        let s = max(0.6, min(1.0, r.w / box.w, r.h / box.h))
        return Placement(rect: Rect(r.x, r.y, box.w * s, box.h * s), scale: s, r: r, fallback: true, how: how)
    }

    /// place(box, ctx) of §S7.8 for one instance; `box` is the overlay's measured size in view pixels.
    public static func place(_ box: BoxSize, _ spec: LayoutSpec, _ ctx: PlacementContext) throws -> Placement {
        let r = try placementRect(spec, ctx.anchorRect, ctx.view)
        switch spec.mode {
        case "fixed":
            let pos = spec.position ?? LayoutPosition(x: .text("50%"), y: .text("50%"))
            let px = r.x + (try Geometry.resolveLength(pos.x, r.w, ctx.view))
            let py = r.y + (try Geometry.resolveLength(pos.y, r.h, ctx.view))
            let x: Double
            switch spec.align {
            case "start": x = px
            case "center": x = px - box.w / 2
            default: x = px - box.w
            }
            let y: Double
            switch spec.valign {
            case "top": y = py
            case "middle": y = py - box.h / 2
            default: y = py - box.h
            }
            return Placement(rect: clampInto(Rect(x, y, box.w, box.h), r), scale: 1, r: r, fallback: false, how: "fixed")
        case "preset":
            let p = spec.preset ?? "center"
            return Placement(rect: presetRect(p, r, box), scale: 1, r: r, fallback: false, how: "preset:\(p)")
        case "grid":
            return gridPick(box, spec.gridCols ?? 4, spec.gridRows ?? 4, r, ctx, "grid")
        case "random", "random-hop":
            for attempt in 1...32 {
                let x = r.x + ctx.rng.rand() * (r.w - box.w)
                let y = r.y + ctx.rng.rand() * (r.h - box.h)
                let rect = Rect(x, y, box.w, box.h)
                if !Geometry.intersectsAny(rect, ctx.avoid) { return Placement(rect: rect, scale: 1, r: r, fallback: false, how: "random:attempt \(attempt)") }
            }
            return gridPick(box, 4, 4, r, ctx, "gridFallback")
        default:
            throw LayoutError(description: "unknown layout mode \(spec.mode)")
        }
    }

    /// One random-hop step (§S7.8): place() again; while the new centre is closer than 25 % of R's diagonal to the
    /// previous centre, place() again, at most 16 more times; the last result is kept.
    public static func hop(_ box: BoxSize, _ spec: LayoutSpec, _ ctx: PlacementContext, _ previous: Rect) throws -> Placement {
        var p = try place(box, spec, ctx)
        let diag = hypot(p.r.w, p.r.h)
        let (c0x, c0y) = Geometry.centre(previous)
        var retries = 0
        func far(_ rect: Rect) -> Bool {
            let (cx, cy) = Geometry.centre(rect)
            return hypot(cx - c0x, cy - c0y) >= 0.25 * diag
        }
        while !far(p.rect) && retries < 16 {
            p = try place(box, spec, ctx)
            retries += 1
        }
        p.retries = retries
        return p
    }
}
