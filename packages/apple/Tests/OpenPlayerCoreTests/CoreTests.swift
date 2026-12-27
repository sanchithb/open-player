import XCTest
@testable import OpenPlayerCore

/// The reference test generator (§S1), macros (§S4.5), layering (§S4.2), layout (§S7.8): check values shared with the
/// TypeScript reference and the Kotlin port.
@MainActor
final class CoreTests: XCTestCase {
    func testReferenceGeneratorCheckValues() {
        let g = ReferenceGenerator(seed: 42)
        XCTAssertEqual(g.next(), 0xA91E_1CAC)
        XCTAssertEqual(g.next(), 0x207B_36E9)
        XCTAssertEqual(g.next(), 0x1C98_7FFA)
        let r = ReferenceGenerator(seed: 42)
        XCTAssertEqual(r.rand(), 0.6606156826019287)
        XCTAssertEqual(r.rand(), 0.12688004970550537)
        XCTAssertEqual(r.rand(), 0.11170190572738647)
        let a = ReferenceGenerator(seed: 7), b = ReferenceGenerator(seed: 7)
        for _ in 0..<1000 {
            let v = a.rand()
            XCTAssertEqual(v, Double(b.next() >> 8) / 16_777_216)
            XCTAssertEqual(v, Double(Float(v)))
        }
        XCTAssertNotEqual(ReferenceGenerator(seed: 0).state(), [0, 0, 0, 0])
    }

    private let rt = MacroRuntime(randomBytes: { n in [UInt8](repeating: 7, count: n) }, wallNow: { 1_797_588_000_000 })

    func testMacrosExpandWithFiltersFallbacksAndUrlEncoding() throws {
        let values: MacroValues = [
            "app": [("id", .string("demo app")), ("version", .string("4.2.0"))],
            "device": [("model", .null), ("id", .string("dev-1"))],
            "user": [("groups", .list([.string("a"), .null, .number(1.5)]))],
        ]
        let url = ExpandContext(kind: .url, values: values)
        XCTAssertEqual(try Macros.expand("https://x/${app.id}?v=${app.version|raw}", url, rt), "https://x/demo%20app?v=4.2.0")
        XCTAssertEqual(try Macros.expand("m=${device.model|unknown|x}", url, rt), "m=unknown|x")
        XCTAssertEqual(try Macros.expand("${app.id|upper}", ExpandContext(kind: .text, values: values), rt), "DEMO APP")
        XCTAssertEqual(try Macros.expand("${user.groups}", ExpandContext(kind: .text, values: values), rt), "a,null,1.5")
        XCTAssertEqual(try Macros.expand("$${literal}", ExpandContext(kind: .text, values: values), rt), "${literal}")
        XCTAssertEqual(try Macros.expand("${time.epochMs}/${time.now}", ExpandContext(kind: .text, values: values), rt), "1797588000000/2026-12-18T10:00:00.000Z")
        XCTAssertThrowsError(try Macros.expand("https://x/${device.id}", url, rt)) { e in
            XCTAssertEqual((e as? MacroError)?.reason, "identifier-in-url")
        }
        XCTAssertEqual(try Macros.expand("https://x/${device.id|sha256}", url, rt), "https://x/" + Digest.sha256Hex("dev-1"))
        XCTAssertThrowsError(try Macros.expand("${app.missing}", url, rt)) { e in XCTAssertEqual((e as? MacroError)?.code, 7004) }
        XCTAssertThrowsError(try Macros.expand("${overlay.id}", url, rt)) { e in XCTAssertEqual((e as? MacroError)?.reason, "namespace-not-allowed") }
        XCTAssertThrowsError(try Macros.expand("${unterminated", url, rt))
        XCTAssertEqual(Macros.tokenNames("${token:a}${token:b|raw}${token:a}"), ["a", "b"])
    }

    func testTokenProvidersAreCalledOncePerRequest() async throws {
        var calls: [String] = []
        let providers: [String: TokenProvider] = ["t": { ctx in
            calls.append(ctx.url)
            return "tok en"
        }]
        let out = try await Macros.expandRequest(
            RequestTemplate(url: "https://x/${app.id}?a=${token:t}", headers: ["Authorization": "Bearer ${token:t}"]),
            RequestExpandOptions(purpose: "license", values: ["app": [("id", .string("a b"))]], tokenProviders: providers), rt)
        XCTAssertEqual(calls, ["https://x/a%20b?a=${token:t}"])
        XCTAssertEqual(out.url, "https://x/a%20b?a=tok%20en")
        XCTAssertEqual(out.headers["Authorization"], "Bearer tok en")
    }

    func testMergeKeyedArraysAndLocks() throws {
        let keyed = KeyedPaths(["/overrides"])
        let base = try JSONParser.parse(#"{"a":{"b":1,"c":[1]},"overrides":[{"id":"x","v":1},{"id":"y","v":1}]}"#).objectValue!
        let layer = try JSONParser.parse(#"{"a":{"c":[2],"d":null},"overrides":[{"id":"y","w":2},{"id":"x","$delete":true},{"id":"z"}]}"#).objectValue!
        let merged = Merge.mergeLayer(base, layer, keyed)
        XCTAssertEqual(JSON.object(merged).stringify(), #"{"a":{"b":1,"c":[2],"d":null},"overrides":[{"id":"y","v":1,"w":2},{"id":"z"}]}"#)
        let patch = try JSONParser.parse(#"{"security":{"lockedKeys":["/x"]},"playback":{"muted":true},"compliance":{"strict":false}}"#).objectValue!
        let s = Locks.strip(patch, Locks.alwaysLocked)
        // A locked leaf empties its parent, which is then dropped (an object above a lock is kept only when something remains).
        XCTAssertEqual(JSON.object(s.layer).stringify(), #"{"playback":{"muted":true}}"#)
        XCTAssertEqual(s.violations.map(\.pointer), ["/compliance/strict", "/security/lockedKeys"])
    }

    func testOverridesAndExperiments() {
        let facts = DeviceFacts(deviceId: "conformance-device-0001", platform: "ios", family: "apple", formFactor: "mobile", model: "iPhone15,2")
        let pass = Overrides.evaluate("o", ["appVersion": ["gte": "4.0", "lt": "5.0"], "model": ["regex": "^iPhone"], "platform": ["tvos", "ios"]], facts, "4.10.1", [:])
        XCTAssertTrue(pass.matched)
        let fail = Overrides.evaluate("o", ["appVersion": ["gt": "4.2.0"], "country": "IN"], facts, "4.2", [:])
        XCTAssertEqual(fail.failed, ["appVersion", "country"])
        XCTAssertEqual(Versions.compare("4.10", "4.2"), 1)
        XCTAssertEqual(Versions.compare("4.2.0.0", "4.2"), 0)
        XCTAssertNil(Versions.compare("v4", "4"))
        let exps = Overrides.assignExperiments(["e": ["variants": ["b": 50, "a": 50]]], "conformance-device-0001", nil)
        XCTAssertEqual(exps["e"], Double(Digest.bucketOf("conformance-device-0001:e")) < 50 ? "a" : "b")
    }

    func testGuards() throws {
        let doc = try JSONParser.parse(#"{"a":{"n":3,"list":[1,2]},"s":"x"}"#)
        func ev(_ text: String) throws -> JSON? { try Guards.evaluate(try JSONParser.parse(text), doc) }
        XCTAssertEqual(try ev(#"{"gte":[{"ptr":"/a/n"},3]}"#), .bool(true))
        XCTAssertEqual(try ev(#"{"lt":[{"ptr":"/missing"},3]}"#), .bool(false))
        XCTAssertEqual(try ev(#"{"and":[{"exists":"/s"},{"in":[2,{"ptr":"/a/list"}]}]}"#), .bool(true))
        XCTAssertEqual(try ev(#"{"count":[{"ptr":"/a/list"}]}"#), .number(2))
        XCTAssertEqual(try ev(#"{"sub":[10,{"ptr":"/a/n"},2]}"#), .number(5))
        XCTAssertNil(try ev(#"{"add":[1,"x"]}"#))
        XCTAssertThrowsError(try ev(#"{"nope":1}"#))
    }

    func testFixedTextBoxAndPresetLayoutMatchTheVectorDerivation() throws {
        // overlay.layout.preset.001: 12 code points at R.h = 1080 → box 257.472 × 50.112; R = (96, 54, 1728, 972).
        let view = Size(1920, 1080)
        let font = try Geometry.resolveLength(.text("3.2%"), 1080, view)
        let pad = try Geometry.resolveLength(.text("0.4%"), 1080, view)
        let box = Geometry.fixedTextBox("PRESET-TOPCT", font, pad, 1382.4)
        XCTAssertEqual(box.w, 257.472, accuracy: 1e-9)
        XCTAssertEqual(box.h, 50.112, accuracy: 1e-9)
        let ctx = PlacementContext(view: view, anchorRect: Rect(0, 0, 1920, 1080), avoid: [], rng: ReferenceGenerator(seed: 1))
        let p = try Layout.place(BoxSize(box.w, box.h), LayoutSpec(mode: "preset", preset: "top-center"), ctx)
        XCTAssertEqual(p.rect.x, 831.264, accuracy: 1e-9)
        XCTAssertEqual(p.rect.y, 54, accuracy: 1e-9)
        let fixed = try Layout.place(BoxSize(100, 50), LayoutSpec(mode: "fixed", position: LayoutPosition(x: .text("100%"), y: .text("100%")), align: "start", valign: "top"), ctx)
        XCTAssertEqual(fixed.rect, Rect(1724, 976, 100, 50))
        let wrapped = Geometry.fixedTextBox("aaaa bbbb", 10, 0, 30)
        XCTAssertEqual(wrapped.lines, ["aaaa", "bbbb"])
    }

    func testSeededRandomPlacement() throws {
        // §S19.1 sample: (96 + 0.66062 × 1470.528) / 1920 ≈ 0.556 with seed 42 and a 257.472 px wide box.
        let ctx = PlacementContext(view: Size(1920, 1080), anchorRect: Rect(0, 0, 1920, 1080), avoid: [], rng: ReferenceGenerator(seed: 42))
        let p = try Layout.place(BoxSize(257.472, 50.112), LayoutSpec(mode: "random"), ctx)
        XCTAssertEqual(p.rect.x / 1920, 0.556, accuracy: 0.01)
    }
}

/// The player loop primitives the harness relies on (settle, yield order, deferreds, virtual timers).
@MainActor
final class LoopTests: XCTestCase {
    func testYieldRunsQueuedWorkFirstAndSettleDrains() async {
        var order: [String] = []
        PlayerLoop.main.launch { order.append("launched") }
        PlayerLoop.main.launchImmediate {
            order.append("immediate")
            try? await PlayerLoop.main.yield()
            order.append("after-yield")
            try? await PlayerLoop.main.yield()
            order.append("after-second-yield")
        }
        order.append("sync")
        await PlayerLoop.main.settle()
        if PlayerLoop.startsImmediately {
            XCTAssertEqual(order, ["immediate", "sync", "launched", "after-yield", "after-second-yield"])
        } else {
            // Apple OS versions before 26: launchImmediate starts the task on the next turn, after the earlier launch.
            XCTAssertEqual(order, ["sync", "launched", "immediate", "after-yield", "after-second-yield"])
        }
        XCTAssertEqual(PlayerLoop.main.pending, 0)
    }

    func testDeferredAndVirtualClock() async throws {
        let clock = VirtualClock(wallStartMs: 1000)
        let d = Deferred<Int>()
        var fired: [Double] = []
        clock.setTimer(20) { fired.append(clock.now()) }
        clock.setTimer(10) {
            fired.append(clock.now())
            clock.setTimer(5) { fired.append(clock.now()) }
            d.complete(42)
        }
        PlayerLoop.main.launchImmediate {
            try? await clock.sleep(30)
            fired.append(-1)
        }
        await clock.advanceAsync(30) { await PlayerLoop.main.settle() }
        XCTAssertEqual(fired, [10, 15, 20, -1])
        let value = try await d.value()
        XCTAssertEqual(value, 42)
        XCTAssertEqual(clock.wallNow(), 1030)
    }

    func testRaceTimeoutCancelsTheLoser() async {
        let clock = VirtualClock(wallStartMs: 0)
        var finished = false
        let task = PlayerLoop.main.launchImmediate {
            do {
                _ = try await raceTimeout(clock, 100, "late") {
                    try await clock.sleep(500)
                    finished = true
                    return 1
                }
                XCTFail("expected a timeout")
            } catch let e as ClockTimeoutError {
                XCTAssertEqual(e.message, "late")
            } catch {
                XCTFail("\(error)")
            }
        }
        await clock.advanceAsync(1000) { await PlayerLoop.main.settle() }
        await task.value
        XCTAssertFalse(finished)
        XCTAssertEqual(clock.pending, 0)
    }
}
