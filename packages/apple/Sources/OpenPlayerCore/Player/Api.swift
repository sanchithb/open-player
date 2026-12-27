import OpenPlayerSchema
#if canImport(Combine)
import Combine
#endif

/// The public API of §S2.1 and the events of §S2.2 in Swift (§S2.3 mapping; port of packages/js/core/src/player/api.ts and
/// the Kotlin `Api.kt`): every member is `@MainActor`, asynchronous methods are `async throws`, events are an
/// `AsyncStream<PlayerEvent>` (``Player/events``) plus a Combine publisher where Combine exists
/// (``Player/eventsPublisher``) and listeners (``Player/addListener(_:)``), and every failure is an
/// ``OpenPlayerError``.
///
/// Phase availability (methods not yet available throw OpenPlayerError 9002 FEATURE_UNSUPPORTED):
///   Player (lifecycle, transport, getters, tracks, ABR caps), ConfigApi, DiagnosticsApi (except setStatsOverlay) and
///   OverlayApi (show, hide, clear, list, setAppScreen), DrmApi (key system, security level, filters) — APPLE-1/APPLE-2
///   core. OverlayApi.update, CommandApi — P3. AnalyticsApi, DiagnosticsApi.setStatsOverlay — P4. TimelineApi,
///   ThumbnailApi, CaptionsApi, ui — P5. AdsApi — P6. LiveTvApi, OfflineApi — P8. addTextTrack — where the engine
///   supports it.

/// A player event (§S2.2): its type and JSON payload.
public struct PlayerEvent: Sendable {
    public let type: String
    public let data: JSONObject
    public init(type: String, data: JSONObject) {
        self.type = type
        self.data = data
    }
}

/// Removes a listener.
public struct Unsubscribe: Sendable {
    private let fn: @MainActor @Sendable () -> Void
    public init(_ fn: @escaping @MainActor @Sendable () -> Void) { self.fn = fn }
    @MainActor public func callAsFunction() { fn() }
    @MainActor public func unsubscribe() { fn() }
}

/// §S2.1 Source (schemas/api/source.schema.json). JSON-backed (C30, as in the Kotlin port): the player treats a source as
/// the document the application passed (`loadstart {source}` repeats it); the typed initializers build that document,
/// including one from the type generated from the schema.
public struct Source: Sendable {
    public let json: JSONObject

    public init(json: JSONObject) { self.json = json }

    public init(url: String, type: String? = nil, contentId: String? = nil, channelId: String? = nil, title: String? = nil, isLive: Bool? = nil,
                startPosition: Double? = nil, drm: JSONObject? = nil, headers: StringMap? = nil, engine: String? = nil, textTracks: [SideloadedTextTrack]? = nil,
                metadata: JSONObject? = nil) {
        var m = JSONObject()
        m["url"] = .string(url)
        if let type { m["type"] = .string(type) }
        if let contentId { m["contentId"] = .string(contentId) }
        if let channelId { m["channelId"] = .string(channelId) }
        if let title { m["title"] = .string(title) }
        if let isLive { m["isLive"] = .bool(isLive) }
        if let startPosition { m["startPosition"] = .num(startPosition) }
        if let drm { m["drm"] = .object(drm) }
        if let headers { m["headers"] = .object(headers.json) }
        if let engine { m["engine"] = .string(engine) }
        if let textTracks { m["textTracks"] = .array(textTracks.map { .object($0.toJSON()) }) }
        if let metadata { m["metadata"] = .object(metadata) }
        json = m
    }

    /// A source from the type generated from schemas/api/source.schema.json.
    public init(_ typed: OpenPlayerSchema.Source) throws {
        json = try JSON(encoding: typed).objectValue ?? JSONObject()
    }

    public var url: String? { json["url"]?.stringValue }
    public var type: String? { json["type"]?.stringValue }
    public var contentId: String? { json["contentId"]?.stringValue }
    public var channelId: String? { json["channelId"]?.stringValue }
    public var isLive: Bool? { json["isLive"]?.boolValue }
    public var startPosition: Double? { json["startPosition"]?.numberValue }
    public var engine: String? { json["engine"]?.stringValue }

    /// The source as the generated type (members the schema does not know are dropped).
    public var typed: OpenPlayerSchema.Source? { try? JSON.object(json).decode(OpenPlayerSchema.Source.self) }
}

/// A plugin (§S2.1 registerPlugin, §7 module 20); engine plugins contribute ``EngineFactory`` entries (§S5).
@MainActor
public protocol Plugin: AnyObject {
    /// What configuration `plugins[].name` refers to; a configuration naming a plugin that is not registered fails with 7007.
    var name: String { get }
    var version: String? { get }
    var engines: [EngineFactory] { get }
    /// Called once per player at create(), with the options of the configuration entries that name the plugin.
    func setup(_ ctx: PluginContext) async throws
    /// Called at destroy().
    func teardown() async throws
}

extension Plugin {
    public var version: String? { nil }
    public var engines: [EngineFactory] { [] }
    public func setup(_ ctx: PluginContext) async throws {}
    public func teardown() async throws {}
}

@MainActor
public protocol PluginContext: AnyObject {
    var player: Player { get }
    /// `options` of the configuration entry (plugins[]) naming this plugin; {} when none does.
    var options: JSONObject { get }
    /// `id` of that entry, or the plugin name.
    var id: String { get }
    func log(_ level: String, _ message: String, _ data: JSONObject?)
    /// License-pipeline filters of the plugin (§S6.4 step 4): plugin request filters run in registration order before
    /// the DrmApi filter; plugin response filters run after it.
    func addDrmRequestFilter(_ fn: @escaping DrmRequestFilter)
    func addDrmResponseFilter(_ fn: @escaping DrmResponseFilter)
}

/// §S2.1 CreateOptions.
public struct CreateOptions {
    /// The configuration document (layer 5).
    public var config: JSONObject?
    /// A "https://…" URL or "bundle://path.json" of the main document, used instead of `config` when set.
    public var configUrl: String?
    public var configOverrides: JSONObject?
    /// Referenced as ${token:<name>} (§S4.5).
    public var tokenProviders: [String: TokenProvider]
    /// §S2.1 HostContext (schemas/api/host-context.schema.json).
    public var host: JSONObject?
    public var plugins: [Plugin]
    /// The platform view (a UIView or NSView); the platform package turns it into a DisplayService.
    public var container: AnyObject?

    public init(config: JSONObject? = nil, configUrl: String? = nil, configOverrides: JSONObject? = nil, tokenProviders: [String: TokenProvider] = [:],
                host: JSONObject? = nil, plugins: [Plugin] = [], container: AnyObject? = nil) {
        self.config = config
        self.configUrl = configUrl
        self.configOverrides = configOverrides
        self.tokenProviders = tokenProviders
        self.host = host
        self.plugins = plugins
        self.container = container
    }

    /// Options from the types generated from config.schema.json and host-context.schema.json.
    public init(config: OpenPlayerSchema.Config, host: OpenPlayerSchema.HostContext? = nil, tokenProviders: [String: TokenProvider] = [:], plugins: [Plugin] = []) throws {
        self.init(config: try JSON(encoding: config).objectValue, tokenProviders: tokenProviders, host: try host.map { try JSON(encoding: $0).objectValue ?? JSONObject() },
                  plugins: plugins)
    }
}

// ---------------------------------------------------------------- tracks and stats

private func opt(_ v: String?) -> JSON { v.map { .string($0) } ?? .null }
private func opt(_ v: Double?) -> JSON { v.map { .num($0) } ?? .null }

/// A video variant (§S2.1 getVideoTracks).
public struct VideoTrack: Sendable {
    public let id: String
    public let width: Double?
    public let height: Double?
    public let bitrateKbps: Double?
    public let codecs: String?
    public let frameRate: Double?
    /// sdr | pq | hlg.
    public let hdr: String?
    public let label: String?
    /// The variant being rendered.
    public let active: Bool

    public func toJSON() -> JSONObject {
        ["id": .string(id), "width": opt(width), "height": opt(height), "bitrateKbps": opt(bitrateKbps), "codecs": opt(codecs), "frameRate": opt(frameRate),
         "hdr": opt(hdr), "label": opt(label), "active": .bool(active)]
    }
}

/// An audio track (§S2.1 getAudioTracks).
public struct AudioTrack: Sendable {
    public let id: String
    public let language: String?
    public let label: String?
    /// main, description, commentary, alternate, dub …
    public let kind: String
    public let roles: [String]
    public let codecs: String?
    public let channels: Double?
    public let active: Bool

    public func toJSON() -> JSONObject {
        ["id": .string(id), "language": opt(language), "label": opt(label), "kind": .string(kind), "roles": .strings(roles), "codecs": opt(codecs),
         "channels": opt(channels), "active": .bool(active)]
    }
}

/// A text track (§S2.1 getTextTracks).
public struct TextTrack: Sendable {
    public let id: String
    public let language: String?
    public let label: String?
    /// subtitles, captions, descriptions, chapters, metadata.
    public let kind: String
    /// Forced-narrative track.
    public let forced: Bool
    public let sideloaded: Bool
    public let active: Bool

    public func toJSON() -> JSONObject {
        ["id": .string(id), "language": opt(language), "label": opt(label), "kind": .string(kind), "forced": .bool(forced), "sideloaded": .bool(sideloaded),
         "active": .bool(active)]
    }
}

/// §S2.1 getStats(): engine statistics plus the player's own counters. Unknown values are nil.
public struct PlaybackStats: Sendable {
    public let engine: String?
    public let format: String?
    public let state: String
    public let sessionId: String?
    public let position: Double
    public let durationSec: Double?
    public let bufferSec: Double?
    public let bandwidthKbps: Double?
    public let variant: VideoTrack?
    public let decodedFrames: Double?
    public let droppedFrames: Double?
    public let bytesDownloaded: Double?
    public let liveLatencySec: Double?
    /// Startup time of the current source (play intent → first frame), nil before the first frame.
    public let startupMs: Double?
    /// Rebuffering events (cause rebuffer) and their total duration in the current source.
    public let rebufferCount: Int
    public let rebufferMs: Double
    public let playbackRate: Double
    public let volume: Double
    public let muted: Bool
    /// Auto-retry attempts made for the current content (§S13.4).
    public let retryAttempts: Int

    public func toJSON() -> JSONObject {
        ["engine": opt(engine), "format": opt(format), "state": .string(state), "sessionId": opt(sessionId), "position": .num(position),
         "durationSec": opt(durationSec), "bufferSec": opt(bufferSec), "bandwidthKbps": opt(bandwidthKbps), "variant": variant.map { .object($0.toJSON()) } ?? .null,
         "decodedFrames": opt(decodedFrames), "droppedFrames": opt(droppedFrames), "bytesDownloaded": opt(bytesDownloaded), "liveLatencySec": opt(liveLatencySec),
         "startupMs": opt(startupMs), "rebufferCount": .int(rebufferCount), "rebufferMs": .num(rebufferMs), "playbackRate": .num(playbackRate),
         "volume": .num(volume), "muted": .bool(muted), "retryAttempts": .int(retryAttempts)]
    }
}

// ---------------------------------------------------------------- sub-APIs (§S2.1 table)

/// Result of ``ConfigApi/refresh()`` (§S2.1: `refresh()` → `{updated}`).
public struct RefreshResult: Sendable {
    public let updated: Bool
}

/// Handle of an overlay shown with ``OverlayApi/show(_:)`` (§S2.1: `show(cmd)` → handle).
public struct OverlayHandle: Sendable {
    public let id: String
}

@MainActor
public protocol ConfigApi: AnyObject {
    /// The configuration including deferred values.
    func get() throws -> JSONObject
    func configure(_ patch: JSONObject) throws -> ConfigureResult
    /// Fetches layer 6 again and re-resolves layers 1–9 (§S4.3); `updated` tells whether a remote layer was applied.
    func refresh() async throws -> RefreshResult
    func getLocks() throws -> [String]
}

@MainActor
public protocol DrmApi: AnyObject {
    func getKeySystem() throws -> String?
    func getSecurityLevel() throws -> String?
    func getHdcpLevel() async throws -> String?
    func prefetchLicense(_ source: Source) async throws
    func setRequestFilter(_ fn: (@MainActor (JSONObject) async throws -> JSONObject)?) throws
    func setResponseFilter(_ fn: (@MainActor (JSONObject) async throws -> JSONObject)?) throws
    func listOfflineLicenses() async throws -> [JSONObject]
    func removeOfflineLicense(_ id: String) async throws
}

@MainActor
public protocol OverlayApi: AnyObject {
    /// Shows an overlay command (§S7); returns its handle.
    func show(_ cmd: JSONObject) async throws -> OverlayHandle
    func update(_ id: String, _ patch: JSONObject) async throws
    func hide(_ id: String) async throws
    func clear(_ filter: JSONObject?) async throws
    func list() throws -> [JSONObject]
    /// player, menu, epg, settings, other (recorded in proofs, §S7.13).
    func setAppScreen(_ name: String) throws
}

/// P3.
@MainActor
public protocol CommandApi: AnyObject {
    func connect() async throws
    func disconnect() async throws
    func status() throws -> JSONObject
    func registerHandler(_ type: String, _ fn: @escaping @MainActor (JSONObject) -> Void) throws -> Unsubscribe
    func getInbox() async throws -> [JSONObject]
    func markRead(_ id: String) async throws
    func deleteMessage(_ id: String) async throws
}

/// P5.
@MainActor
public protocol TimelineApi: AnyObject {
    func addMarker(_ m: JSONObject) throws
    func addMarkers(_ ms: [JSONObject]) throws
    func removeMarker(_ id: String) throws
    func getMarkers(_ range: TimeRange?) throws -> [JSONObject]
    func getChapters() throws -> [JSONObject]
    func setSpoilerFree(_ on: Bool) throws
    func setHeatmap(_ bins: [Double]) throws
}

/// P5.
@MainActor
public protocol ThumbnailApi: AnyObject {
    func get(_ time: Double) async throws -> JSONObject?
    func preload(_ range: TimeRange) async throws
}

/// P6.
@MainActor
public protocol AdsApi: AnyObject {
    func setEnabled(_ on: Bool) throws
    func scheduleBreak(_ b: JSONObject) throws
    func getBreaks() throws -> [JSONObject]
    func skip() async throws
    func clickThrough() async throws
    func showPauseAd() async throws
}

/// P4.
@MainActor
public protocol AnalyticsApi: AnyObject {
    func track(_ name: String, _ props: JSONObject?) throws
    func setUser(_ id: String?) throws
    func setGroups(_ groups: [String]) throws
    func setConsent(_ state: JSONObject) throws
    func flush() async throws
}

/// P5.
@MainActor
public protocol CaptionsApi: AnyObject {
    func getStyle() throws -> JSONObject
    func setStyle(_ style: JSONObject) throws
    func resetStyle() throws
    func getSystemStyle() async throws -> JSONObject?
}

/// P8.
@MainActor
public protocol LiveTvApi: AnyObject {
    func setChannels(_ list: [JSONObject]) throws
    /// A channel ID, "next" or "prev".
    func zap(_ channelId: String) async throws
    func getEpg(_ channelId: String, _ range: TimeRange) async throws -> [JSONObject]
    func startOver() async throws
}

/// P8.
@MainActor
public protocol OfflineApi: AnyObject {
    func download(_ source: Source, _ opts: JSONObject?) async throws -> String
    func list() async throws -> [JSONObject]
    func pause(_ id: String) async throws
    func resume(_ id: String) async throws
    func remove(_ id: String) async throws
    func renewLicense(_ id: String) async throws
}

/// P1, except setStatsOverlay (P4/P5).
@MainActor
public protocol DiagnosticsApi: AnyObject {
    /// trace | debug | info | warn | error | fatal; anything else throws 9010.
    func setLogLevel(_ level: String) throws
    /// The newest `n` stored records (all when nil).
    func getLogs(_ n: Double?) throws -> [LogRecord]
    /// POSTs a diagnostics bundle to logging.remote.url; throws 9002 when it is not configured (§S11). Returns the ticket ID.
    func uploadLogs(ticket: String?, since: String?, level: String?) async throws -> String
    func setStatsOverlay(_ on: Bool) throws
}

/// P5; `player.ui` is nil until then.
@MainActor
public protocol UiApi: AnyObject {
    func setTheme(_ tokens: JSONObject) throws
    func setControls(_ layout: JSONObject) throws
    func show() throws
    func hide() throws
    func setLocale(_ tag: String) throws
    func addSlot(_ slot: String, _ component: Any) throws
}

/// §S2.1 Player. Methods throw OpenPlayerError 9010 on a destroyed player (destroy() excepted).
@MainActor
public protocol Player: AnyObject {
    var id: String { get }
    /// §S3 state: idle, loading, ready, playing, paused, buffering, seeking, ended, stopped, error, destroyed.
    var state: String { get }
    /// Every player event (§S2.2) from the moment of the call: each access returns a new stream.
    var events: AsyncStream<PlayerEvent> { get }
    /// Adds a listener called synchronously for every event.
    func addListener(_ listener: @escaping @MainActor (PlayerEvent) -> Void) throws -> Unsubscribe

    /// Returns at `ready` (§S3 rule 9); throws the fatal error, 9009 when superseded, 9010 on a destroyed player.
    func load(_ source: Source) async throws
    func unload() async throws
    func destroy() async throws
    /// Returns when the state next becomes `playing`; throws 9005, 9009 or the fatal error.
    func play() async throws
    func pause() throws
    func togglePlay() throws
    /// mode: accurate | fast; reason: a §S2.1 SeekMethod.
    func seek(_ position: Double, mode: String, reason: String) async throws
    func seekBy(_ deltaSec: Double, reason: String) async throws
    func seekToLive() async throws
    func setPlaybackRate(_ rate: Double) throws
    func setVolume(_ v: Double) throws
    func setMuted(_ m: Bool) throws
    func getPosition() throws -> Double
    /// +Infinity for live.
    func getDuration() throws -> Double
    func getSeekableRange() throws -> TimeRange?
    func getBufferedRanges() throws -> [TimeRange]
    func getLiveLatency() throws -> Double?
    func getProgramDateTime() throws -> String?
    func isLive() throws -> Bool
    func isPlayingAd() throws -> Bool
    func getPlaybackRate() throws -> Double
    func getVolume() throws -> Double
    func isMuted() throws -> Bool
    func getVideoTracks() throws -> [VideoTrack]
    func getAudioTracks() throws -> [AudioTrack]
    func getTextTracks() throws -> [TextTrack]
    /// A video track ID or "auto".
    func selectVideoTrack(_ id: String) throws
    func selectAudioTrack(_ id: String) throws
    /// nil = text off.
    func selectTextTrack(_ id: String?) throws
    func setAbrConstraints(_ c: AbrConstraints) throws
    func addTextTrack(_ t: SideloadedTextTrack) async throws -> TextTrack
    func setFullscreen(_ on: Bool) async throws
    func setPictureInPicture(_ on: Bool) async throws
    /// Hardware-plane engines only; 9002 elsewhere.
    func setVideoRect(_ x: Double, _ y: Double, _ w: Double, _ h: Double) throws
    var config: ConfigApi { get }
    var drm: DrmApi { get }
    var overlays: OverlayApi { get }
    var commands: CommandApi { get }
    var timeline: TimelineApi { get }
    var thumbnails: ThumbnailApi { get }
    var ads: AdsApi { get }
    var analytics: AnalyticsApi { get }
    var captions: CaptionsApi { get }
    var liveTv: LiveTvApi { get }
    var offline: OfflineApi { get }
    var diagnostics: DiagnosticsApi { get }
    var ui: UiApi? { get }
    func getStats() throws -> PlaybackStats
}

extension Player {
    public func seek(_ position: Double) async throws { try await seek(position, mode: "accurate", reason: "api") }
    public func seekBy(_ deltaSec: Double) async throws { try await seekBy(deltaSec, reason: "api") }
}

#if canImport(Combine)
extension Player {
    /// The events of ``Player/events`` as a Combine publisher (§S2.3 `eventsPublisher`): a listener feeds a subject
    /// from the moment of the call; cancelling the subscription removes the listener.
    public var eventsPublisher: AnyPublisher<PlayerEvent, Never> {
        let subject = PassthroughSubject<PlayerEvent, Never>()
        let token = try? addListener { event in subject.send(event) }
        return subject
            // Combine may cancel on any thread: the handler is nonisolated and removes the listener on the main actor.
            .handleEvents(receiveCancel: { @Sendable in Task { @MainActor in token?() } })
            .eraseToAnyPublisher()
    }
}
#endif
