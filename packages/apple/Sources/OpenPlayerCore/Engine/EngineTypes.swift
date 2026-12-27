/// Engine adapter contract (§S5; Swift port of packages/js/core/src/engine/types.ts and the Kotlin `EngineTypes.kt`): the
/// normalised commands, events and capability flags every engine implements, the DRM bridge engines call (§S5, §S6),
/// and the request/response filter types (`networkHooks`).
///
/// Rules (as in the TypeScript contract, Appendix C25):
///  - Every event an adapter emits carries `generation`, the value of the ``EngineLoadRequest`` that produced it
///    (§S3 rule 14). Adapters emit through ``EngineEventEmitter`` so the tag is never forgotten.
///  - The §S5 `request` event names its request type `requestType` (the member `type` is the event tag).
///  - `load()` returns after the manifest was parsed and the tracks were published: the adapter emits `manifestloaded`
///    and `tracks` before it returns. It fails with an ``EngineError``; code 2002 makes the source resolver try the next
///    engine of the `playback.engine` list.
///  - Optional members are separate protocols (§S2.3, C30): ``RecoverableEngine`` (the §S3 rule-3 ladder; the player
///    emulates it with seeks otherwise), ``FilterableEngine`` (request/response filters), ``SideloadingEngine``
///    (`addTextTrack`) and ``AbrAlgorithmEngine``.
///
/// Threading (§S2.3): the player calls an adapter on the main actor; an adapter emits its events there too (engines
/// whose callbacks arrive elsewhere hop back to the main actor first).

/// Delivery formats of a source (§S2.1 Source.type without "auto"). Formats are plain strings, as on the wire.
public enum MediaFormats {
    public static let dash = "dash"
    public static let hls = "hls"
    public static let mss = "mss"
    public static let progressive = "progressive"
    public static let mpegtsUdp = "mpegts-udp"
    public static let rtp = "rtp"
    public static let rtsp = "rtsp"
    public static let whep = "whep"
    public static let local = "local"
    public static let all = [dash, hls, mss, progressive, mpegtsUdp, rtp, rtsp, whep, local]
}

/// Every capability flag of the §S5 table; an absent capability falls back as the table says.
public struct EngineCapabilities: Sendable, Hashable {
    public var managedStreaming = false
    public var customAbr = false
    public var networkHooks = false
    public var requestTimings = false
    public var inbandEvents = false
    public var scte35 = false
    public var nativeInterstitials = false
    public var keyStatusEvents = false
    public var hdcpQuery = false
    public var persistentLicenses = false
    public var multicast = false
    public var secureSurface = false
    public var pip = false
    public var trickPlay = false
    public var lowLatency = false
    public var textRenderingNative = false
    public var cea608 = false

    public init() {}

    /// The flags in §S5 table order.
    public static let flags = [
        "managedStreaming", "customAbr", "networkHooks", "requestTimings", "inbandEvents", "scte35", "nativeInterstitials",
        "keyStatusEvents", "hdcpQuery", "persistentLicenses", "multicast", "secureSurface", "pip", "trickPlay", "lowLatency",
        "textRenderingNative", "cea608",
    ]

    public static let none = EngineCapabilities()

    /// Names of the flags that are true, in §S5 table order (harness capabilities, runtime guard documents).
    public func names() -> [String] { Self.flags.filter { flag($0) } }

    public func flag(_ name: String) -> Bool {
        switch name {
        case "managedStreaming": return managedStreaming
        case "customAbr": return customAbr
        case "networkHooks": return networkHooks
        case "requestTimings": return requestTimings
        case "inbandEvents": return inbandEvents
        case "scte35": return scte35
        case "nativeInterstitials": return nativeInterstitials
        case "keyStatusEvents": return keyStatusEvents
        case "hdcpQuery": return hdcpQuery
        case "persistentLicenses": return persistentLicenses
        case "multicast": return multicast
        case "secureSurface": return secureSurface
        case "pip": return pip
        case "trickPlay": return trickPlay
        case "lowLatency": return lowLatency
        case "textRenderingNative": return textRenderingNative
        case "cea608": return cea608
        default: return false
        }
    }
}

// ---------------------------------------------------------------- tracks, ranges, ABR

/// Seconds on the presentation timeline.
public struct TimeRange: Sendable, Hashable {
    public var start: Double
    public var end: Double
    public init(_ start: Double, _ end: Double) {
        self.start = start
        self.end = end
    }
    public func toJSON() -> JSONObject { ["start": .num(start), "end": .num(end)] }
}

extension JSONObject {
    fileprivate mutating func opt(_ key: String, _ v: String?) { if let v { self[key] = .string(v) } }
    fileprivate mutating func opt(_ key: String, _ v: Double?) { if let v { self[key] = .num(v) } }
    fileprivate mutating func opt(_ key: String, _ v: Bool?) { if let v { self[key] = .bool(v) } }
    fileprivate mutating func opt(_ key: String, _ v: [String]?) { if let v { self[key] = .strings(v) } }
    fileprivate func strings(_ key: String) -> [String]? { self[key]?.arrayValue?.compactMap(\.stringValue) }
}

/// Video variant as an engine reports it (manifestloaded variants, tracks video, variantchange from/to).
public struct EngineVideoTrack: Sendable, Hashable {
    public var id: String
    public var width: Double?
    public var height: Double?
    public var bitrateKbps: Double?
    /// RFC 6381 codecs string.
    public var codecs: String?
    public var frameRate: Double?
    /// sdr, pq (HDR10, Dolby Vision PQ) or hlg.
    public var hdr: String?
    public var label: String?
    /// True for the variant being rendered (when the engine knows it).
    public var active: Bool?

    public init(id: String, width: Double? = nil, height: Double? = nil, bitrateKbps: Double? = nil, codecs: String? = nil, frameRate: Double? = nil,
                hdr: String? = nil, label: String? = nil, active: Bool? = nil) {
        self.id = id
        self.width = width
        self.height = height
        self.bitrateKbps = bitrateKbps
        self.codecs = codecs
        self.frameRate = frameRate
        self.hdr = hdr
        self.label = label
        self.active = active
    }

    public func toJSON() -> JSONObject {
        var m = JSONObject()
        m["id"] = .string(id)
        m.opt("width", width)
        m.opt("height", height)
        m.opt("bitrateKbps", bitrateKbps)
        m.opt("codecs", codecs)
        m.opt("frameRate", frameRate)
        m.opt("hdr", hdr)
        m.opt("label", label)
        m.opt("active", active)
        return m
    }

    /// Reads a track the way the TypeScript reference does (`typeof` checks); nil when `id` is not a string.
    public static func fromJSON(_ e: JSON?) -> EngineVideoTrack? {
        guard let o = e?.objectValue, let id = o["id"]?.stringValue else { return nil }
        return EngineVideoTrack(
            id: id, width: o["width"]?.numberValue, height: o["height"]?.numberValue, bitrateKbps: o["bitrateKbps"]?.numberValue,
            codecs: o["codecs"]?.stringValue, frameRate: o["frameRate"]?.numberValue, hdr: o["hdr"]?.stringValue, label: o["label"]?.stringValue,
            active: o["active"]?.boolValue
        )
    }
}

/// Audio track as an engine reports it.
public struct EngineAudioTrack: Sendable, Hashable {
    public var id: String
    /// BCP-47 tag.
    public var language: String?
    public var label: String?
    /// main, description, commentary, alternate, dub … (DASH Role, HLS CHARACTERISTICS).
    public var kind: String?
    public var roles: [String]?
    public var codecs: String?
    public var channels: Double?
    /// Manifest default (DASH Role main, HLS DEFAULT=YES).
    public var isDefault: Bool?
    /// True for the selected track.
    public var active: Bool?

    public init(id: String, language: String? = nil, label: String? = nil, kind: String? = nil, roles: [String]? = nil, codecs: String? = nil,
                channels: Double? = nil, isDefault: Bool? = nil, active: Bool? = nil) {
        self.id = id
        self.language = language
        self.label = label
        self.kind = kind
        self.roles = roles
        self.codecs = codecs
        self.channels = channels
        self.isDefault = isDefault
        self.active = active
    }

    public func toJSON() -> JSONObject {
        var m = JSONObject()
        m["id"] = .string(id)
        m.opt("language", language)
        m.opt("label", label)
        m.opt("kind", kind)
        m.opt("roles", roles)
        m.opt("codecs", codecs)
        m.opt("channels", channels)
        m.opt("default", isDefault)
        m.opt("active", active)
        return m
    }

    public static func fromJSON(_ e: JSON?) -> EngineAudioTrack? {
        guard let o = e?.objectValue, let id = o["id"]?.stringValue else { return nil }
        return EngineAudioTrack(
            id: id, language: o["language"]?.stringValue, label: o["label"]?.stringValue, kind: o["kind"]?.stringValue, roles: o.strings("roles"),
            codecs: o["codecs"]?.stringValue, channels: o["channels"]?.numberValue, isDefault: o["default"]?.boolValue, active: o["active"]?.boolValue
        )
    }
}

/// Text track as an engine reports it.
public struct EngineTextTrack: Sendable, Hashable {
    public var id: String
    public var language: String?
    public var label: String?
    /// subtitles, captions, descriptions, chapters, metadata, forced.
    public var kind: String?
    public var roles: [String]?
    /// Forced-narrative track (HLS FORCED=YES, DASH Role forced-subtitle).
    public var forced: Bool?
    public var codecs: String?
    public var mimeType: String?
    public var isDefault: Bool?
    public var active: Bool?
    /// Added with addTextTrack() or Source.textTracks.
    public var sideloaded: Bool?

    public init(id: String, language: String? = nil, label: String? = nil, kind: String? = nil, roles: [String]? = nil, forced: Bool? = nil,
                codecs: String? = nil, mimeType: String? = nil, isDefault: Bool? = nil, active: Bool? = nil, sideloaded: Bool? = nil) {
        self.id = id
        self.language = language
        self.label = label
        self.kind = kind
        self.roles = roles
        self.forced = forced
        self.codecs = codecs
        self.mimeType = mimeType
        self.isDefault = isDefault
        self.active = active
        self.sideloaded = sideloaded
    }

    public func toJSON() -> JSONObject {
        var m = JSONObject()
        m["id"] = .string(id)
        m.opt("language", language)
        m.opt("label", label)
        m.opt("kind", kind)
        m.opt("roles", roles)
        m.opt("forced", forced)
        m.opt("codecs", codecs)
        m.opt("mimeType", mimeType)
        m.opt("default", isDefault)
        m.opt("active", active)
        m.opt("sideloaded", sideloaded)
        return m
    }

    public static func fromJSON(_ e: JSON?) -> EngineTextTrack? {
        guard let o = e?.objectValue, let id = o["id"]?.stringValue else { return nil }
        return EngineTextTrack(
            id: id, language: o["language"]?.stringValue, label: o["label"]?.stringValue, kind: o["kind"]?.stringValue, roles: o.strings("roles"),
            forced: o["forced"]?.boolValue, codecs: o["codecs"]?.stringValue, mimeType: o["mimeType"]?.stringValue, isDefault: o["default"]?.boolValue,
            active: o["active"]?.boolValue, sideloaded: o["sideloaded"]?.boolValue
        )
    }
}

/// A track-list update: lists that are nil are absent from the update (and kept by the player).
public struct EngineTrackLists: Sendable {
    public var video: [EngineVideoTrack]?
    public var audio: [EngineAudioTrack]?
    public var text: [EngineTextTrack]?
    public init(video: [EngineVideoTrack]? = nil, audio: [EngineAudioTrack]? = nil, text: [EngineTextTrack]? = nil) {
        self.video = video
        self.audio = audio
        self.text = text
    }
}

/// ABR constraints (§S2.1 setAbrConstraints, §S5.1 rule 4). nil means no limit. Caps apply after the algorithm;
/// maxWidth/maxHeight also carry capToViewport and data-saver caps.
public struct AbrConstraints: Sendable, Hashable {
    public var minBitrateKbps: Double?
    public var maxBitrateKbps: Double?
    public var minHeight: Double?
    public var maxHeight: Double?
    public var maxWidth: Double?
    public var maxFrameRate: Double?

    public init(minBitrateKbps: Double? = nil, maxBitrateKbps: Double? = nil, minHeight: Double? = nil, maxHeight: Double? = nil, maxWidth: Double? = nil,
                maxFrameRate: Double? = nil) {
        self.minBitrateKbps = minBitrateKbps
        self.maxBitrateKbps = maxBitrateKbps
        self.minHeight = minHeight
        self.maxHeight = maxHeight
        self.maxWidth = maxWidth
        self.maxFrameRate = maxFrameRate
    }

    public static let none = AbrConstraints()

    /// JSON form; `explicitNulls` writes absent limits as null (the player's effective caps), else omits them.
    public func toJSON(explicitNulls: Bool = true) -> JSONObject {
        var m = JSONObject()
        for (k, v) in [("minBitrateKbps", minBitrateKbps), ("maxBitrateKbps", maxBitrateKbps), ("minHeight", minHeight), ("maxHeight", maxHeight),
                       ("maxWidth", maxWidth), ("maxFrameRate", maxFrameRate)] {
            if let v { m[k] = .num(v) } else if explicitNulls { m[k] = .null }
        }
        return m
    }
}

/// A pluggable ABR algorithm (capability customAbr, §S5.1).
public protocol AbrAlgorithm {
    var id: String { get }
    var options: JSONObject? { get }
}

// ---------------------------------------------------------------- network hooks

/// Request types of §S5 `request` events and filters.
public enum NetRequestTypes {
    public static let manifest = "manifest"
    public static let initialization = "init"
    public static let segment = "segment"
    public static let license = "license"
    public static let certificate = "certificate"
    public static let key = "key"
    public static let thumbnail = "thumbnail"
    public static let other = "other"
}

/// What a segment request holds.
public struct SegmentInfo: Sendable {
    public var mediaType: String?
    public var startTime: Double?
    public var endTime: Double?
    public var trackId: String?
    public init(mediaType: String? = nil, startTime: Double? = nil, endTime: Double? = nil, trackId: String? = nil) {
        self.mediaType = mediaType
        self.startTime = startTime
        self.endTime = endTime
        self.trackId = trackId
    }
}

/// A request an engine is about to send (§S5 RequestFilter input).
public struct NetRequest: Sendable {
    public var type: String
    public var url: String
    public var method: String
    public var headers: StringMap
    public var body: [UInt8]?
    public var segment: SegmentInfo?
    public init(type: String, url: String, method: String = "GET", headers: StringMap = StringMap(), body: [UInt8]? = nil, segment: SegmentInfo? = nil) {
        self.type = type
        self.url = url
        self.method = method
        self.headers = headers
        self.body = body
        self.segment = segment
    }
}

/// A response an engine received (§S5 ResponseFilter input).
public struct NetResponse: Sendable {
    public var type: String
    /// Final URL after redirects.
    public var url: String
    public var originalUrl: String?
    public var status: Int
    public var headers: StringMap
    public var body: [UInt8]
    public var fromCache: Bool?
    public init(type: String, url: String, originalUrl: String? = nil, status: Int, headers: StringMap = StringMap(), body: [UInt8] = [], fromCache: Bool? = nil) {
        self.type = type
        self.url = url
        self.originalUrl = originalUrl
        self.status = status
        self.headers = headers
        self.body = body
        self.fromCache = fromCache
    }
}

public typealias RequestFilter = @MainActor (NetRequest) async throws -> NetRequest
public typealias ResponseFilter = @MainActor (NetResponse) async throws -> NetResponse

// ---------------------------------------------------------------- DRM bridge (§S5, §S6)

/// Security level reported uniformly across key systems (§S6.3): hardware | hardware-crypto | software | unknown.
public enum SecurityLevels {
    public static let hardware = "hardware"
    public static let hardwareCrypto = "hardware-crypto"
    public static let software = "software"
    public static let unknown = "unknown"
}

/// One content-protection signal found in the manifest or the media (§S6.2).
public struct ContentProtectionSignal: Sendable {
    /// DASH-IF system ID (UUID, lower case, with or without the urn:uuid: prefix).
    public var systemId: String?
    /// Key system name when the engine already knows it.
    public var keySystem: String?
    /// Platform key-system string when the engine knows it (e.g. com.apple.fps).
    public var keySystemString: String?
    /// HLS KEYFORMAT (§S6.2).
    public var keyFormat: String?
    /// cenc, cbcs, cbcs-1-9 (ISO-BMFF), aes-128 / sample-aes (HLS).
    public var scheme: String?
    public var initDataType: String?
    public var initData: [UInt8]?
    /// Key IDs, lower-case hex without dashes.
    public var kids: [String]?
    /// License URL signalled by the manifest.
    public var licenseUrl: String?

    public init(systemId: String? = nil, keySystem: String? = nil, keySystemString: String? = nil, keyFormat: String? = nil, scheme: String? = nil,
                initDataType: String? = nil, initData: [UInt8]? = nil, kids: [String]? = nil, licenseUrl: String? = nil) {
        self.systemId = systemId
        self.keySystem = keySystem
        self.keySystemString = keySystemString
        self.keyFormat = keyFormat
        self.scheme = scheme
        self.initDataType = initDataType
        self.initData = initData
        self.kids = kids
        self.licenseUrl = licenseUrl
    }
}

/// Media the selection probes with (§S6.3 "codecs of those variants"): full content types with codecs.
public struct SelectionMedia: Sendable {
    public var videoTypes: [String] = []
    public var audioTypes: [String] = []
    /// Encryption schemes of the playable variants (cenc, cbcs, cbcs-1-9).
    public var schemes: [String] = []
    public var initDataTypes: [String] = []
    public init() {}
}

/// Result of key-system selection (§S6.3).
public struct KeySystemSelection: Sendable {
    public var keySystem: String
    /// Platform key-system string, e.g. com.apple.fps.
    public var cdmId: String
    public var robustnessVideo: String?
    public var robustnessAudio: String?
    public var encryptionScheme: String?
    /// ``SecurityLevels``.
    public var securityLevel: String?
    public var licenseUrl: String?
    /// temporary | persistent-license.
    public var sessionType: String?
    /// optional | required.
    public var persistentState: String?

    public init(keySystem: String, cdmId: String, robustnessVideo: String? = nil, robustnessAudio: String? = nil, encryptionScheme: String? = nil,
                securityLevel: String? = nil, licenseUrl: String? = nil, sessionType: String? = nil, persistentState: String? = nil) {
        self.keySystem = keySystem
        self.cdmId = cdmId
        self.robustnessVideo = robustnessVideo
        self.robustnessAudio = robustnessAudio
        self.encryptionScheme = encryptionScheme
        self.securityLevel = securityLevel
        self.licenseUrl = licenseUrl
        self.sessionType = sessionType
        self.persistentState = persistentState
    }
}

/// A CDM message the engine needs exchanged with a server (§S6.4).
public struct LicenseMessage: Sendable {
    /// license | renewal | release | provisioning | individualization.
    public var kind: String
    public var keySystem: String
    /// The CDM's request bytes (challenge; the SPC for FairPlay).
    public var message: [UInt8]
    public var sessionId: String?
    /// License URL signalled by the content, used when the configuration has none (§S6.2 precedence).
    public var url: String?
    /// Key IDs of the session (lower-case hex), when known.
    public var kids: [String]?
    /// FairPlay: the skd:// URI of the key (contentIdFrom, §S6.4 step 3).
    public var contentId: String?

    public init(kind: String, keySystem: String, message: [UInt8], sessionId: String? = nil, url: String? = nil, kids: [String]? = nil, contentId: String? = nil) {
        self.kind = kind
        self.keySystem = keySystem
        self.message = message
        self.sessionId = sessionId
        self.url = url
        self.kids = kids
        self.contentId = contentId
    }
}

/// A key request of HLS METHOD=AES-128 / SAMPLE-AES with KEYFORMAT identity (§S6.1 hls-aes-128).
public struct KeyRequest: Sendable {
    public var url: String
    public var method: String
    public var headers: StringMap
    public init(url: String, method: String = "GET", headers: StringMap = StringMap()) {
        self.url = url
        self.method = method
        self.headers = headers
    }
}

public struct KeyStatus: Sendable {
    /// Key ID, lower-case hex without dashes.
    public var kid: String
    /// usable, expired, released, output-restricted, output-downscaled, status-pending, internal-error, usable-in-future.
    public var status: String
    public var keySystem: String?
    public var sessionId: String?
    public init(kid: String, status: String, keySystem: String? = nil, sessionId: String? = nil) {
        self.kid = kid
        self.status = status
        self.keySystem = keySystem
        self.sessionId = sessionId
    }
}

/// Implemented by the player's DRM manager, called by engines (§S5). Every request of the license pipeline (licences,
/// renewals, releases, server certificates, HLS AES-128 keys) goes through these methods, whatever the engine.
@MainActor
public protocol DrmBridge: AnyObject {
    /// §S6.3 selection: nil when no protection is signalled; throws 4001 when no configured system is supported.
    func selectKeySystem(_ signals: [ContentProtectionSignal], _ media: SelectionMedia?) async throws -> KeySystemSelection?
    /// Server certificate of the selected system (§S6.4 step 2): nil when none is configured; 4002 on failure.
    func getServerCertificate(_ keySystem: String) async throws -> [UInt8]?
    /// License / renewal / release / provisioning exchange; throws an OpenPlayerError (4xxx, 7004, 7009).
    func exchange(_ msg: LicenseMessage) async throws -> [UInt8]
    func onKeyStatuses(_ statuses: [KeyStatus])
    /// HLS AES-128 key through the license pipeline as request type `key` (§S6.1); tokens and filters apply.
    func fetchKey(_ req: KeyRequest) async throws -> [UInt8]
}

// ---------------------------------------------------------------- load, snapshot, stats

/// Language and text preferences the engine applies at load (§S4.7 playback.*).
public struct EnginePreferences: Sendable {
    public var audioLanguages: [String] = []
    public var textLanguages: [String] = []
    /// off | forced-only | on.
    public var textTrackDefault = "forced-only"
    public init(audioLanguages: [String] = [], textLanguages: [String] = [], textTrackDefault: String = "forced-only") {
        self.audioLanguages = audioLanguages
        self.textLanguages = textLanguages
        self.textTrackDefault = textTrackDefault
    }
}

/// A sideloaded text track (§S2.1 SideloadedTextTrack).
public struct SideloadedTextTrack: Sendable {
    public var url: String
    public var language: String
    /// subtitles | captions | descriptions | chapters.
    public var kind: String?
    public var label: String?
    /// auto | webvtt | ttml | srt | ssa.
    public var format: String?
    public var forced: Bool?
    public var offsetSec: Double?

    public init(url: String, language: String, kind: String? = nil, label: String? = nil, format: String? = nil, forced: Bool? = nil, offsetSec: Double? = nil) {
        self.url = url
        self.language = language
        self.kind = kind
        self.label = label
        self.format = format
        self.forced = forced
        self.offsetSec = offsetSec
    }

    public func toJSON() -> JSONObject {
        var m = JSONObject()
        m["url"] = .string(url)
        m["language"] = .string(language)
        m.opt("kind", kind)
        m.opt("label", label)
        m.opt("format", format)
        m.opt("forced", forced)
        m.opt("offsetSec", offsetSec)
        return m
    }

    public static func fromJSON(_ e: JSON?) -> SideloadedTextTrack? {
        guard let o = e?.objectValue, let url = o["url"]?.stringValue, let language = o["language"]?.stringValue else { return nil }
        return SideloadedTextTrack(url: url, language: language, kind: o["kind"]?.stringValue, label: o["label"]?.stringValue, format: o["format"]?.stringValue,
                                   forced: o["forced"]?.boolValue, offsetSec: o["offsetSec"]?.numberValue)
    }
}

/// streaming.buffer with maxMemoryMB resolved by the key chain.
public struct BufferSettings: Sendable {
    public var forwardGoalSec: Double?
    public var rebufferGoalSec: Double?
    public var backwardSec: Double?
    public var maxMemoryMB: Double?
    public init(forwardGoalSec: Double? = nil, rebufferGoalSec: Double? = nil, backwardSec: Double? = nil, maxMemoryMB: Double? = nil) {
        self.forwardGoalSec = forwardGoalSec
        self.rebufferGoalSec = rebufferGoalSec
        self.backwardSec = backwardSec
        self.maxMemoryMB = maxMemoryMB
    }
}

/// What `load()` gives the engine: the resolved source plus the settings that apply to it (§S5).
public struct EngineLoadRequest: Sendable {
    /// §S3 rule 14: attach to every event of this load.
    public var generation: Int
    public var url: String
    /// Declared or detected format.
    public var format: String
    /// MIME type when known (Source type, URL extension or Content-Type probe).
    public var mimeType: String?
    /// Seconds; negative = offset back from the end (VOD) or the live edge (live); nil = default.
    public var startPosition: Double?
    /// The Source exactly as passed to load().
    public var source: JSONObject
    /// Headers for manifest and segment requests (streaming.requestHeaders then Source.headers), macros expanded at
    /// load(). Empty when the player installed a request filter that adds them per request (networkHooks engines).
    public var headers: StringMap
    public var preferences: EnginePreferences
    /// Effective ABR caps (configuration caps intersected with setAbrConstraints).
    public var abr: AbrConstraints
    /// streaming.abr.algorithm.
    public var abrAlgorithm: String
    /// streaming.abr.startBitrateKbps: nil = "auto".
    public var startBitrateKbps: Double?
    public var buffer: BufferSettings
    /// streaming.retry.
    public var retry: JSONObject
    /// streaming.lowLatency.
    public var lowLatency: JSONObject
    /// drm section merged with Source.drm (§S6.2), or nil when empty.
    public var drm: JSONObject?
    public var textTracks: [SideloadedTextTrack]
    public var muted: Bool
    public var volume: Double
    public var playbackRate: Double

    public init(generation: Int, url: String, format: String, mimeType: String? = nil, startPosition: Double?, source: JSONObject, headers: StringMap = StringMap(),
                preferences: EnginePreferences = EnginePreferences(), abr: AbrConstraints = .none, abrAlgorithm: String = "dynamic", startBitrateKbps: Double? = nil,
                buffer: BufferSettings = BufferSettings(), retry: JSONObject = JSONObject(), lowLatency: JSONObject = JSONObject(), drm: JSONObject? = nil,
                textTracks: [SideloadedTextTrack] = [], muted: Bool = false, volume: Double = 1, playbackRate: Double = 1) {
        self.generation = generation
        self.url = url
        self.format = format
        self.mimeType = mimeType
        self.startPosition = startPosition
        self.source = source
        self.headers = headers
        self.preferences = preferences
        self.abr = abr
        self.abrAlgorithm = abrAlgorithm
        self.startBitrateKbps = startBitrateKbps
        self.buffer = buffer
        self.retry = retry
        self.lowLatency = lowLatency
        self.drm = drm
        self.textTracks = textTracks
        self.muted = muted
        self.volume = volume
        self.playbackRate = playbackRate
    }
}

public struct EngineLoadResult: Sendable {
    public var format: String
    public var isLive: Bool
    /// nil for live or unknown.
    public var durationSec: Double?
    public var tracks: EngineTrackLists?
    public init(format: String, isLive: Bool, durationSec: Double?, tracks: EngineTrackLists? = nil) {
        self.format = format
        self.isLive = isLive
        self.durationSec = durationSec
        self.tracks = tracks
    }
}

/// Point-in-time view of the engine (§S5 snapshot).
public struct EngineSnapshot: Sendable {
    public var position: Double = 0
    /// nil when unknown; +Infinity for live.
    public var durationSec: Double?
    public var buffered: [TimeRange] = []
    public var seekable: TimeRange?
    public var rate: Double = 1
    public var volume: Double = 1
    public var muted = false
    /// Live latency in seconds, nil for VOD.
    public var latencySec: Double?
    /// ISO-8601 program date time of the current position, when the stream carries one.
    public var programDateTime: String?
    public var paused = true
    public var ended = false
    /// Natural size of the rendered video, when known.
    public var videoWidth: Double?
    public var videoHeight: Double?

    public init(position: Double = 0, durationSec: Double? = nil, buffered: [TimeRange] = [], seekable: TimeRange? = nil, rate: Double = 1, volume: Double = 1,
                muted: Bool = false, latencySec: Double? = nil, programDateTime: String? = nil, paused: Bool = true, ended: Bool = false,
                videoWidth: Double? = nil, videoHeight: Double? = nil) {
        self.position = position
        self.durationSec = durationSec
        self.buffered = buffered
        self.seekable = seekable
        self.rate = rate
        self.volume = volume
        self.muted = muted
        self.latencySec = latencySec
        self.programDateTime = programDateTime
        self.paused = paused
        self.ended = ended
        self.videoWidth = videoWidth
        self.videoHeight = videoHeight
    }

    public static let empty = EngineSnapshot()
}

/// Engine statistics (§S5 stats). Unknown values are nil.
public struct EngineStats: Sendable {
    public var bandwidthKbps: Double?
    public var decodedFrames: Double?
    public var droppedFrames: Double?
    public var corruptedFrames: Double?
    public var variant: EngineVideoTrack?
    public var bytesDownloaded: Double?
    public var decoderName: String?
    public var bufferSec: Double?
    public var latencySec: Double?
    /// Manifest request + parse time of the current load.
    public var manifestTimeMs: Double?

    public init(bandwidthKbps: Double? = nil, decodedFrames: Double? = nil, droppedFrames: Double? = nil, corruptedFrames: Double? = nil, variant: EngineVideoTrack? = nil,
                bytesDownloaded: Double? = nil, decoderName: String? = nil, bufferSec: Double? = nil, latencySec: Double? = nil, manifestTimeMs: Double? = nil) {
        self.bandwidthKbps = bandwidthKbps
        self.decodedFrames = decodedFrames
        self.droppedFrames = droppedFrames
        self.corruptedFrames = corruptedFrames
        self.variant = variant
        self.bytesDownloaded = bytesDownloaded
        self.decoderName = decoderName
        self.bufferSec = bufferSec
        self.latencySec = latencySec
        self.manifestTimeMs = manifestTimeMs
    }

    public static let empty = EngineStats()
}

// ---------------------------------------------------------------- the adapter (§S5)

/// Engine-supplied rows of the platform mapping (schemas/errors/platform-mappings.json row format).
public struct EngineMappingTable: Sendable, Hashable {
    public let sources: [MappingSource]
    public let rows: [MappingRule]
    public init(sources: [MappingSource], rows: [MappingRule]) {
        self.sources = sources
        self.rows = rows
    }
}

public struct EngineErrorMapping: Sendable {
    /// OpenPlayer code, or nil when the native error is ignored.
    public let code: Int?
    /// Catalogue severity (escalated to fatal for 1002–1004 on manifests).
    public let severity: String
    public let via: String
    public let rule: String?
}

/// Services the player gives an engine at attach().
@MainActor
public protocol EngineServices: AnyObject {
    var platform: PlatformServices { get }
    /// The player's clock (virtual under the conformance harness).
    var clock: Clock { get }
    /// Writes a log record in category `engine` (redaction applies).
    func log(_ level: String, _ message: String, _ data: JSONObject?)
    /// Maps a native error with the §S13.2 table (schemas/errors/platform-mappings.json, common rules first). Engines
    /// whose source is not in the shared table pass their own `table` (same row format); its rows are evaluated after
    /// the shared common rules. Returns nil when the source or namespace is unknown.
    func mapError(_ input: MapInput, _ table: EngineMappingTable?) -> EngineErrorMapping?
    /// Active configuration (read-only; sections streaming, playback, drm …).
    func config() -> JSONObject
}

/// An engine adapter (§S5). Optional members are the protocols below.
@MainActor
public protocol EngineAdapter: AnyObject {
    var id: String { get }
    var capabilities: EngineCapabilities { get }
    /// Attaches to the platform view (``DisplayService/mediaView()``); nil under the scripted engine.
    func attach(_ view: AnyObject?, _ services: EngineServices) async throws
    func load(_ req: EngineLoadRequest) async throws -> EngineLoadResult
    func play() async throws
    func pause()
    /// mode: accurate | fast.
    func seek(_ t: Double, _ mode: String) async throws
    func setPlaybackRate(_ r: Double)
    func setVolume(_ v: Double)
    func setMuted(_ m: Bool)
    /// A video track ID or "auto".
    func selectVideo(_ id: String)
    func selectAudio(_ id: String)
    /// nil = text off.
    func selectText(_ id: String?)
    func setAbrConstraints(_ c: AbrConstraints)
    func setDrmBridge(_ b: DrmBridge)
    func snapshot() -> EngineSnapshot
    func stats() -> EngineStats
    func unload() async throws
    func destroy() async throws
    /// Subscribes to the engine's normalised events; returns the unsubscribe function.
    func on(_ fn: @escaping @MainActor (EngineEvent) -> Void) -> @MainActor () -> Void
}

/// One step of the stall-recovery ladder (§S3 rule 3). Engines without it get the player's seek emulation.
@MainActor
public protocol RecoverableEngine: AnyObject {
    func recover(_ step: RecoveryStep, _ attempt: Int) async throws
}

/// Request/response filters on manifests and segments (capability networkHooks).
@MainActor
public protocol FilterableEngine: AnyObject {
    func setRequestFilter(_ f: RequestFilter?)
    func setResponseFilter(_ f: ResponseFilter?)
}

/// Engines that can add a sideloaded text track to the current load (§S2.1 addTextTrack).
@MainActor
public protocol SideloadingEngine: AnyObject {
    func addTextTrack(_ t: SideloadedTextTrack) async throws -> EngineTextTrack
}

/// Engines with a pluggable ABR algorithm (capability customAbr).
@MainActor
public protocol AbrAlgorithmEngine: AnyObject {
    func setAbrAlgorithm(_ a: AbrAlgorithm)
}

/// What the source resolver knows about a source when it picks an engine.
public struct SourceInfo: Sendable {
    public var url: String
    public var format: String
    public var mimeType: String?
    /// True when the source carries DRM settings or the manifest is known to be protected.
    public var isProtected: Bool
    public var isLive: Bool?
    public init(url: String, format: String, mimeType: String? = nil, isProtected: Bool = false, isLive: Bool? = nil) {
        self.url = url
        self.format = format
        self.mimeType = mimeType
        self.isProtected = isProtected
        self.isLive = isLive
    }
}

/// An engine registration: how the source resolver asks whether the engine can play a source, and how the player
/// creates its adapter (one adapter per player, created at first use).
@MainActor
public protocol EngineFactory: AnyObject {
    var id: String { get }
    var capabilities: EngineCapabilities { get }
    /// Preference for a source: 0 = cannot play it. With playback.engine "auto" the engines are tried in descending
    /// preference (registration order breaks ties). Conventions: 100 platform-native preferred path, 50
    /// general-purpose engine, 10 last resort.
    func canPlay(_ info: SourceInfo, _ platform: PlatformServices) async throws -> Double
    func create() -> EngineAdapter
}

/// Reads a JSON array of tracks with `reader`; nil when the member is not an array (absent from the update).
public func readTrackList<T>(_ e: JSON?, _ reader: (JSON?) -> T?) -> [T]? {
    guard let a = e?.arrayValue else { return nil }
    return a.compactMap { reader($0) }
}
