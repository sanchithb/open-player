import Foundation
import XCTest
@testable import OpenPlayerConformanceHarness
@testable import OpenPlayerCore

/// The harness protocol in process (§S19.2): requests go straight to ``HarnessAgent/handle(_:)`` on the main actor, so the
/// frame order (notifications before the response that caused them) and the error codes are checked without the Node
/// runner (port of the Kotlin HarnessAgentTest). The full vector suite runs through conformance/scripts/e2e-swift.mjs.
@MainActor
final class HarnessAgentTests: XCTestCase {
    /// The repository root: the nearest ancestor of this file holding schemas/ and conformance/.
    private static let repoRoot: URL = {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let fm = FileManager.default
        for _ in 0..<12 {
            if fm.fileExists(atPath: dir.appendingPathComponent("schemas").path) && fm.fileExists(atPath: dir.appendingPathComponent("conformance").path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        return dir
    }()

    private static let resources = AgentResources.load(FileTree(repoRoot.appendingPathComponent("schemas")))

    private final class TestPlatform: AgentPlatform {
        let kind = "reference"
        let packageName = "OpenPlayer/openplayer-conformance-agent"
        let version = "0.0.0"
        let model = "swift-reference"
        let osVersion = "test"
        let device = DeviceInfo(platform: "ios", family: "apple", formFactor: "mobile", deviceClass: "mid", os: "test", model: "swift-reference")
        let productEngines: [String] = []
        let productCapabilities: [String] = []
        let crypto: CryptoService = SystemCrypto()
    }

    @MainActor
    private final class Session {
        var out: [JSONObject] = []
        var agent: HarnessAgent!
        private var nextId = 0

        init() {
            agent = HarnessAgent(resources: HarnessAgentTests.resources, send: { [unowned self] in self.out.append($0) }, platform: TestPlatform())
        }

        /// Sends a request; returns (the frames sent while handling it, the response).
        func rpc(_ method: String, _ params: String = "{}") async -> ([JSONObject], JSONObject) {
            nextId += 1
            let id = nextId
            let start = out.count
            let p = params.replacingOccurrences(of: "'", with: "\"")
            await agent.handle(#"{"jsonrpc":"2.0","id":\#(id),"method":"\#(method)","params":\#(p)}"#)
            let frames = Array(out[start...])
            let isResponse = { (f: JSONObject) in f["id"]?.numberValue == Double(id) }
            let response = frames.last(where: isResponse) ?? [:]
            return (frames.filter { !isResponse($0) }, response)
        }

        func result(_ method: String, _ params: String = "{}") async -> JSONObject {
            await rpc(method, params).1["result"]?.objectValue ?? [:]
        }

        func errorCode(_ method: String, _ params: String = "{}") async -> Int? {
            await rpc(method, params).1.section("error")["code"]?.numberValue?.toInt
        }
    }

    private func events(_ frames: [JSONObject]) -> [String] {
        frames.filter { $0["method"]?.stringValue == "event" }.compactMap { $0.section("params")["type"]?.stringValue }
    }

    func testHelloIdentifiesAReferenceAgentForPlatformIos() async {
        let s = Session()
        let hello = await s.result("agent.hello")
        XCTAssertEqual(["kind", "package", "platform", "family", "formFactor"].map { hello[$0]?.stringValue ?? "" },
                       ["reference", "OpenPlayer/openplayer-conformance-agent", "ios", "apple", "mobile"])
        let caps = hello["capabilities"]?.arrayValue?.compactMap(\.stringValue) ?? []
        for c in ["scriptedEngine", "virtualClock", "seededRandom", "errorMapping:avfoundation", "errorMapping:media3", "errorMapping:harmony"] {
            XCTAssertTrue(caps.contains(c), c)
        }
        XCTAssertEqual(hello["engines"]?.arrayValue?.compactMap(\.stringValue), ["scripted"])
    }

    func testProtocolErrorCodes() async {
        let s = Session()
        let a = await s.errorCode("screenshot")
        XCTAssertEqual(a, Rpc.methodNotFound)
        let b = await s.errorCode("player.call", "{'method': 'play', 'args': []}")
        XCTAssertEqual(b, Rpc.noPlayer)
        let c = await s.errorCode("player.create", "{'config': 3}")
        XCTAssertEqual(c, Rpc.invalidParams)
        _ = await s.result("player.create", "{'config': {'version': 1}, 'harness': {'clock': 'virtual', 'now': '2026-12-18T10:00:00.000Z'}}")
        let d = await s.errorCode("player.create", "{'config': {'version': 1}}")
        XCTAssertEqual(d, Rpc.playerExists)
        let e = await s.errorCode("player.call", "{'method': 'fly', 'args': []}")
        XCTAssertEqual(e, Rpc.unknownApiMethod)
        let f = await s.errorCode("player.call", "{'method': 'ui.show', 'args': []}")
        XCTAssertEqual(f, Rpc.notSupported)
        let g = await s.errorCode("player.call", "{'method': 'on', 'args': ['playing']}")
        XCTAssertEqual(g, Rpc.notSupported)
        let h = await s.errorCode("player.call", "{'method': 'commands.status', 'args': []}")
        XCTAssertEqual(h, Rpc.playerError)
        let i = await s.errorCode("player.call", "{'method': 'play', 'args': []}")
        XCTAssertEqual(i, Rpc.playerError)
        let j = await s.errorCode("errors.map", "{'source': 'nope', 'platformCode': 'x:1'}")
        XCTAssertEqual(j, Rpc.capabilityMissing)
        await s.agent.handle("{not json")
        XCTAssertEqual(s.out.last?.section("error")["code"]?.numberValue?.toInt, Rpc.parse)
        XCTAssertEqual(s.out.last?["id"], .null)
        await s.agent.handle(#"{"jsonrpc":"1.0","id":7,"method":"reset"}"#)
        XCTAssertEqual(s.out.last?.section("error")["code"]?.numberValue?.toInt, Rpc.invalidRequest)
        _ = await s.result("reset")
    }

    func testAutoplayNotificationsPrecedeTheResponseThatCausedThem() async {
        let s = Session()
        _ = await s.result("reset")
        _ = await s.result("events.subscribe", "{'types': ['*']}")
        let config = "{'version': 1, 'playback': {'autoplay': true}}"
        _ = await s.result("player.create", "{'config': \(config), 'harness': {'clock': 'virtual', 'now': '2026-12-18T10:00:00.000Z', 'engine': 'scripted', 'deviceId': 'conformance-device-0001'}}")
        let (loadFrames, load) = await s.rpc("player.call", "{'method': 'load', 'args': [{'url': 'https://media.example.com/vod/bbb/manifest.mpd', 'type': 'dash', 'contentId': 'bbb'}], 'await': false, 'callId': 'load1'}")
        XCTAssertEqual(load.section("result")["status"]?.stringValue, "pending")
        XCTAssertEqual(events(loadFrames), ["statechange", "loadstart", "play"])
        _ = await s.result("clock.advance", "{'ms': 120}")
        let (emitFrames, emit) = await s.rpc("engine.emit", "{'events': [{'type': 'manifestloaded', 'durationSec': 596.48}, {'type': 'tracks', 'video': [], 'audio': [], 'text': []}]}")
        XCTAssertEqual(emit.section("result")["accepted"]?.numberValue, 2)
        XCTAssertEqual(events(emitFrames), ["statechange", "loaded", "statechange", "buffering", "tracks"])
        let settled = emitFrames.first { $0["method"]?.stringValue == "call.settled" }?.section("params") ?? [:]
        XCTAssertEqual([settled["callId"]?.stringValue, settled["status"]?.stringValue], ["load1", "fulfilled"])
        _ = await s.result("clock.advance", "{'ms': 180}")
        let (ffFrames, _) = await s.rpc("engine.emit", "{'events': [{'type': 'firstframe'}]}")
        XCTAssertEqual(events(ffFrames), ["firstframe", "bufferingend", "statechange", "playing"])
        let firstframe = ffFrames.first { $0["method"]?.stringValue == "event" }?.section("params").section("data") ?? [:]
        XCTAssertEqual(firstframe["startupMs"]?.numberValue, 300)
        let state = await s.result("capture.state")
        XCTAssertEqual(state["state"]?.stringValue, "playing")
        XCTAssertEqual(state["isStarting"]?.boolValue, false)
        _ = await s.result("reset")
    }

    func testErrorsMapEvaluatesTheSharedTable() async {
        let s = Session()
        let r = await s.result("errors.map", "{'source': 'media3', 'platformCode': 'media3:2004', 'httpStatus': 404, 'context': {'requestType': 'manifest'}}")
        XCTAssertEqual([r["via"]?.stringValue, r["rule"]?.stringValue], ["common", "manifest-not-found"])
        XCTAssertEqual(r.section("error")["code"]?.numberValue, 2009)
        XCTAssertEqual(r.section("error")["severity"]?.stringValue, "fatal")
        let av = await s.result("errors.map", "{'source': 'avfoundation', 'platformCode': 'coremedia:-12660'}")
        XCTAssertEqual([av["via"]?.stringValue, av["rule"]?.stringValue], ["row", "coremedia-403"])
        XCTAssertEqual(av.section("error")["code"]?.numberValue, 1002)
    }

    func testSeededRandomOverlayLandsWhereTheGeneratorSays() async {
        let s = Session()
        _ = await s.result("events.subscribe", "{'types': ['*']}")
        let config = "{'version': 1, 'overlays': {'defaults': {'font': {'size': '3.2%'}, 'background': {'padding': '0.4%'}, 'safeArea': 'graphics'}}}"
        _ = await s.result("player.create", "{'config': \(config), 'harness': {'seed': 42, 'clock': 'virtual', 'now': '2026-12-18T10:00:00.000Z', 'fixedTextMetrics': true, 'view': {'width': 1920, 'height': 1080}}}")
        _ = await s.result("player.call", "{'method': 'overlays.show', 'args': [{'id': 'osd-random', 'kind': 'osd', 'timing': {'start': 'now', 'durationMs': 60000}, 'content': {'text': 'RANDOM-SEED1'}, 'layout': {'anchor': 'video', 'safeArea': 'graphics', 'mode': 'random'}}]}")
        let (frames, _) = await s.rpc("clock.advance", "{'ms': 0}")
        XCTAssertEqual(events(frames), ["overlay:shown"])
        let rects = await s.result("overlay.rects")["rects"]?.arrayValue ?? []
        XCTAssertEqual(rects.count, 1)
        let rect = rects.first?.objectValue ?? [:]
        func num(_ k: String) -> Double { rect[k]?.numberValue ?? .nan }
        XCTAssertEqual(num("x"), 0.555966, accuracy: 1e-6)
        XCTAssertEqual(num("y"), 0.158305, accuracy: 1e-6)
        XCTAssertEqual(num("w"), 0.1341, accuracy: 1e-9)
        XCTAssertEqual(num("h"), 0.0464, accuracy: 1e-9)
        _ = await s.result("reset")
    }
}
