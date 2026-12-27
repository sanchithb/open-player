import Foundation
import OpenPlayerCore
import OpenPlayerSchema

/// JSON-RPC error codes of the harness protocol (§S19.2, conformance/README.md "How an agent connects").
public enum Rpc {
    public static let parse = -32700
    public static let invalidRequest = -32600
    public static let methodNotFound = -32601
    public static let invalidParams = -32602
    public static let internalError = -32603
    public static let playerError = -32000
    public static let noPlayer = -32001
    public static let playerExists = -32002
    public static let capabilityMissing = -32003
    public static let unknownApiMethod = -32004
    public static let notSupported = -32005
    public static let timeout = -32006
}

public struct RpcError: Error, CustomStringConvertible {
    public let code: Int
    public let message: String
    public let data: JSON?
    public init(_ code: Int, _ message: String, _ data: JSON? = nil) {
        self.code = code
        self.message = message
        self.data = data
    }
    public var description: String { message }
}

func capabilityData(_ name: String) -> JSON { ["capability": .string(name)] }

/// Harness protocol server side (§S19.2; port of conformance/agents/stub-node/src/agent.ts and the Kotlin `HarnessAgent`):
/// answers the runner's JSON-RPC requests on one connection with ``HarnessPlayer``s. Shared by the Swift reference agent
/// and the AVFoundation product agent; the transport (WebSockets) stays in the agents.
///
/// Every request is handled on the main actor; notifications caused by a request are sent before its response (the
/// handler flushes the player first).
@MainActor
public final class HarnessAgent {
    public static let specVersion = "1.0"

    private let resources: AgentResources
    private let send: @MainActor (JSONObject) -> Void
    private let platform: AgentPlatform
    private let verbose: Bool
    private let diagnostics: @MainActor (String) -> Void
    /// The agent's network service (the mock; a subclass may pass media-server requests to the network).
    private let http: MockHttp
    private var player: HarnessPlayer?
    private var subscribed: Set<String>?
    private var eventSeq = 0
    private var analytics: [JSONObject] = []
    private var logs: [JSONObject] = []

    public let capabilities: [String]

    public init(resources: AgentResources, send: @escaping @MainActor (JSONObject) -> Void, platform: AgentPlatform, verbose: Bool = false,
                diagnostics: @escaping @MainActor (String) -> Void = { FileHandle.standardError.write(Data(($0 + "\n").utf8)) }, http: MockHttp = MockHttp()) {
        self.resources = resources
        self.send = send
        self.platform = platform
        self.verbose = verbose
        self.diagnostics = diagnostics
        self.http = http
        var caps = [
            "scriptedEngine", "virtualClock", "seededRandom", "fixedTextMetrics", "netMock", "overlayRects", "stateCapture",
            "analyticsCapture", "logCapture", "viewResize", "tokenProviders", "platformDefaults", "profileInjection", "testPlugins",
        ] + resources.mapper.sourceIds().map { "errorMapping:" + $0 } + platform.productCapabilities
        var seen = Set<String>()
        caps = caps.filter { seen.insert($0).inserted }
        capabilities = caps
    }

    // ------------------------------------------------------------------ transport

    /// Handles one text frame; call on the main actor. The handler runs at once, up to its first suspension.
    public func receive(_ raw: String) {
        PlayerLoop.main.launchImmediate { [self] in await handle(raw) }
    }

    private func reply(_ id: JSON, result: JSON) {
        send(["jsonrpc": "2.0", "id": id, "result": result])
    }

    public func handle(_ raw: String) async {
        let msg: JSON
        do {
            msg = try JSONParser.parse(raw)
        } catch {
            send(["jsonrpc": "2.0", "id": .null, "error": ["code": .int(Rpc.parse), "message": "parse error"]])
            return
        }
        let obj = msg.objectValue
        var idEl: JSON?
        if let i = obj?["id"], i.stringValue != nil || i.numberValue != nil { idEl = i }
        guard let obj, obj["jsonrpc"]?.stringValue == "2.0", let method = obj["method"]?.stringValue else {
            send(["jsonrpc": "2.0", "id": idEl ?? .null, "error": ["code": .int(Rpc.invalidRequest), "message": "invalid request"]])
            return
        }
        let params = obj["params"]?.objectValue ?? JSONObject()
        do {
            let result = try await dispatch(method, params)
            if let idEl { reply(idEl, result: result) }
        } catch {
            guard let idEl else { return }
            let err = toRpcError(error)
            if verbose || err.code == Rpc.internalError { diagnostics("[agent] \(method) → \(err.code) \(err.message)") }
            send(["jsonrpc": "2.0", "id": idEl, "error": ["code": .int(err.code), "message": .string(err.message), "data": err.data]])
        }
    }

    private func toRpcError(_ e: Error) -> RpcError {
        switch e {
        case let x as RpcError: return x
        case let x as OpenPlayerError: return RpcError(Rpc.playerError, "\(x.code) \(x.name): \(x.message)", .object(x.toJSON()))
        case let x as NotSupportedError: return RpcError(Rpc.notSupported, x.description)
        case let x as UnknownMethodError: return RpcError(Rpc.unknownApiMethod, x.description, ["method": .string(x.method)])
        default: return RpcError(Rpc.internalError, errorMessage(e))
        }
    }

    private func notify(_ method: String, _ params: JSONObject) {
        send(["jsonrpc": "2.0", "method": .string(method), "params": .object(params)])
    }

    // ------------------------------------------------------------------ services given to the player

    private func wallNowMs() -> Double { (Date().timeIntervalSince1970 * 1000).rounded(.down) }

    private func emitEvent(_ type: String, _ data: JSONObject) {
        if let subs = subscribed, subs.contains("*") || subs.contains(type) {
            let clock = player?.clock
            eventSeq += 1
            notify("event", [
                "type": .string(type), "data": .object(data), "seq": .int(eventSeq), "mono": .num(clock?.now() ?? 0),
                "wall": .string(Time.isoMs(clock?.wallNow() ?? wallNowMs())),
            ])
        }
        if verbose { diagnostics("[agent] event \(type) \(JSON.object(data))") }
    }

    private func requirePlayer() throws -> HarnessPlayer {
        guard let p = player else { throw RpcError(Rpc.noPlayer, "no player: call player.create first") }
        return p
    }

    private func destroyPlayer() async {
        guard let pl = player else { return }
        try? await pl.destroy()
        await pl.flush()
        pl.release()
        player = nil
    }

    // ------------------------------------------------------------------ methods

    private func hello() throws -> JSON {
        let d = platform.device
        let result = HarnessHelloResult(
            kind: HarnessHelloResultKind(rawValue: platform.kind), package: platform.packageName, version: platform.version,
            specVersion: Self.specVersion, platform: PlatformId(rawValue: d.platform) ?? .ios, family: PlatformFamily(rawValue: d.family),
            formFactor: FormFactor(rawValue: d.formFactor), model: platform.model, osVersion: platform.osVersion,
            engines: platform.productEngines + ["scripted"], capabilities: capabilities
        )
        return try JSON(encoding: result)
    }

    private func dispatch(_ method: String, _ p: JSONObject) async throws -> JSON {
        switch method {
        case "agent.hello":
            return try hello()
        case "player.create":
            return try await create(p)
        case "player.destroy":
            if let pl = player {
                try await pl.destroy()
                await pl.flush()
                pl.release()
            }
            player = nil
            return .emptyObject
        case "player.call":
            return try await call(p)
        case "events.subscribe":
            guard let types = p["types"]?.arrayValue, !types.isEmpty else { throw RpcError(Rpc.invalidParams, "types must be a non-empty array") }
            subscribed = Set(types.map { primitiveContent($0) })
            return .emptyObject
        case "capture.analytics":
            let records = JSON.array(analytics.map { .object($0) })
            if p["clear"]?.boolValue == true { analytics.removeAll() }
            return ["records": records]
        case "capture.logs":
            let records = JSON.array(logs.map { .object($0) })
            if p["clear"]?.boolValue == true { logs.removeAll() }
            return ["records": records]
        case "capture.requests":
            let requests = JSON.array(http.captured.map { .object($0.toJSON()) })
            if p["clear"]?.boolValue == true { http.captured.removeAll() }
            return ["requests": requests]
        case "capture.state":
            if let pl = player { return .object(pl.snapshot()) }
            return ["state": "idle", "context": "content", "isStarting": false, "position": 0, "generation": 0]
        case "overlay.rects":
            return ["rects": .array((player?.rects() ?? []).map { .object($0) })]
        case "clock.advance":
            let pl = try requirePlayer()
            guard let virtual = pl.virtual else { throw RpcError(Rpc.notSupported, "clock.advance needs harness.clock virtual") }
            let ms = p["ms"]?.numberValue ?? .nan
            if !(ms >= 0) { throw RpcError(Rpc.invalidParams, "ms must be ≥ 0") }
            await virtual.advanceAsync(ms) {
                await PlayerLoop.main.settle()
                await pl.flush()
            }
            await pl.flush()
            return ["mono": .num(pl.clock.now()), "wall": .string(Time.isoMs(pl.clock.wallNow()))]
        case "engine.emit":
            let pl = try requirePlayer()
            guard let events = p["events"]?.arrayValue else { throw RpcError(Rpc.invalidParams, "events must be an array") }
            let (accepted, discarded) = try pl.emitEngine(events.compactMap(\.objectValue))
            await pl.flush()
            return ["accepted": .int(accepted), "discarded": .int(discarded)]
        case "view.resize":
            let pl = try requirePlayer()
            await pl.resize(p["width"]?.numberValue ?? .nan, p["height"]?.numberValue ?? .nan)
            await pl.flush()
            return .emptyObject
        case "net.mock":
            guard let routes = p["routes"]?.arrayValue else { throw RpcError(Rpc.invalidParams, "routes must be an array") }
            do {
                try http.addRoutes(routes, replace: p["replace"]?.boolValue == true)
            } catch let e as MockHttp.InvalidRoute {
                throw RpcError(Rpc.invalidParams, e.description)
            }
            return .emptyObject
        case "errors.map":
            return try mapError(p)
        case "reset":
            await destroyPlayer()
            http.reset()
            analytics.removeAll()
            logs.removeAll()
            subscribed = nil
            return .emptyObject
        default:
            throw RpcError(Rpc.methodNotFound, "method not found: \(method)", ["method": .string(method)])
        }
    }

    private func mapError(_ p: JSONObject) throws -> JSON {
        guard let source = p["source"]?.stringValue, let platformCode = p["platformCode"]?.stringValue else {
            throw RpcError(Rpc.invalidParams, "source and platformCode are required")
        }
        if !capabilities.contains("errorMapping:" + source) {
            throw RpcError(Rpc.capabilityMissing, "errorMapping:\(source) is not supported", capabilityData("errorMapping:" + source))
        }
        let c = p["context"]?.objectValue
        let input = MapInput(
            source: source, platformCode: platformCode, httpStatus: p["httpStatus"]?.numberValue?.toInt,
            context: c.map { MapContext(requestType: $0["requestType"]?.stringValue, fatal: $0["fatal"]?.boolValue, online: $0["online"]?.boolValue,
                                        codecSupported: $0["codecSupported"]?.boolValue, reasonHeader: $0["reasonHeader"]?.stringValue) }
        )
        let wall = player?.clock.wallNow() ?? wallNowMs()
        let out = resources.mapper.map(input, resources.catalogue, ErrorRuntime(ts: Time.isoMs(wall), sessionId: nil, supportSuffix: nil, position: nil))
        if out.via == "unknown-source" || out.via == "namespace-mismatch" { throw RpcError(Rpc.invalidParams, "\(out.via): \(source) / \(platformCode)") }
        return ["error": out.error.map { .object($0.toJSON()) } ?? .null, "via": .string(out.via), "rule": .str(out.rule?.id)]
    }

    private func harnessHooks(_ h: JSONObject) throws -> HarnessHooks {
        var o = HarnessHooks()
        if let seed = h["seed"]?.numberValue {
            if seed != seed.rounded(.down) || seed < 0 || seed > 4_294_967_295 { throw RpcError(Rpc.invalidParams, "seed must be an unsigned 32-bit integer") }
            o.seed = UInt32(seed)
        }
        o.clock = h["clock"]?.stringValue ?? "real"
        o.now = h["now"]?.stringValue
        o.deviceId = h["deviceId"]?.stringValue
        if let view = h["view"]?.objectValue {
            o.view = HarnessViewSpec(width: view["width"]?.numberValue ?? 1920, height: view["height"]?.numberValue ?? 1080, scaling: view["scaling"]?.stringValue ?? "contain")
        }
        o.fixedTextMetrics = h["fixedTextMetrics"]?.boolValue == true
        o.engine = h["engine"]?.stringValue
        o.platformDefaults = h["platformDefaults"]?.objectValue
        if let tps = h["tokenProviders"]?.objectValue {
            o.tokenProviders = tps.compactMap { name, def in
                guard let d = def.objectValue else { return nil }
                return (name, OpenPlayerCore.HarnessTokenProvider(value: d["value"]?.stringValue, error: d["error"].map(primitiveContent), delayMs: d["delayMs"]?.numberValue))
            }
        }
        o.profiles = h["profiles"]?.arrayValue?.compactMap { $0.objectValue.flatMap(OpenPlayerCore.ComplianceProfile.fromJSON) } ?? []
        return o
    }

    private func create(_ p: JSONObject) async throws -> JSON {
        if player != nil { throw RpcError(Rpc.playerExists, "a player exists: call player.destroy first") }
        guard let config = p["config"]?.objectValue else { throw RpcError(Rpc.invalidParams, "config must be an object") }
        let h = p.section("harness")
        if let engineReq = h["engine"], engineReq.stringValue != "scripted", !platform.productEngines.contains(engineReq.stringValue ?? "\u{0}") {
            throw RpcError(Rpc.capabilityMissing, "engine \(primitiveContent(engineReq)) is not available", capabilityData("scriptedEngine"))
        }
        let params = CreateParams(config: config, configOverrides: p["configOverrides"]?.objectValue, host: p["host"]?.objectValue, harness: try harnessHooks(h))
        let pl = try await HarnessPlayer.create(
            params, platform, resources, http,
            emit: { [weak self] type, data in self?.emitEvent(type, data) },
            log: { [weak self] record in
                guard let self else { return }
                self.logs.append(record.toJSON())
                if self.verbose { self.diagnostics("[agent] log \(record.level) \(record.cat) \(record.msg)") }
            },
            analytics: { [weak self] sink, purpose, event in
                self?.analytics.append(["sink": .string(sink), "purpose": .string(purpose), "event": .object(event)])
            }
        )
        player = pl
        await pl.flush()
        return ["playerId": .string(pl.id), "state": .string(pl.player.state)]
    }

    private func call(_ p: JSONObject) async throws -> JSON {
        let pl = try requirePlayer()
        guard let method = p["method"]?.stringValue else { throw RpcError(Rpc.invalidParams, "method must be a string") }
        let args = p["args"]?.arrayValue ?? []
        if p["await"]?.boolValue == false {
            let callId = p["callId"]?.stringValue ?? "call-" + Encoding.hex(Ids.randomBytes(4))
            // Runs synchronously until the call first suspends, like a JavaScript async call.
            PlayerLoop.main.launchImmediate { [weak self] in
                do {
                    let value = try await PlayerCalls.invoke(pl.player, pl.internals, method, args)
                    self?.notify("call.settled", ["callId": .string(callId), "status": "fulfilled", "value": value])
                } catch {
                    guard let self else { return }
                    let err = self.toRpcError(error)
                    let errorJson: JSON = err.code == Rpc.playerError && err.data?.objectValue != nil ? err.data! : .object(self.harnessError(err.message))
                    self.notify("call.settled", ["callId": .string(callId), "status": "rejected", "error": errorJson])
                }
            }
            await pl.flush()
            return ["status": "pending", "callId": .string(callId)]
        }
        let value = try await PlayerCalls.invoke(pl.player, pl.internals, method, args)
        await pl.flush()
        return ["status": "fulfilled", "value": value]
    }

    /// Error object for a deferred call that failed in the harness rather than in the player.
    private func harnessError(_ message: String) -> JSONObject {
        ["code": 9999, "name": "HARNESS_ERROR", "category": "platform", "severity": "warning", "message": .string(message), "retryable": false, "attempts": 0,
         "sessionId": .null, "position": .null, "ts": .string(Time.isoMs(wallNowMs())), "supportCode": "OP-9999", "userMessageKey": "error.generic"]
    }

    /// Destroys the current player (the runner closed the connection).
    public func shutdown() async { await destroyPlayer() }
}
