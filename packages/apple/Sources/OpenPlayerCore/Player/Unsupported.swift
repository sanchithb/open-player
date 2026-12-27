/// Sub-APIs whose phase has not been reached (§S2.1 table; port of packages/js/core/src/player/unsupported.ts): they exist
/// with their full shape so applications compile against the final API, and every method throws OpenPlayerError 9002
/// FEATURE_UNSUPPORTED with a message naming the phase that brings it.
public enum SubApiPhases {
    public static let drm = "P2 (APPLE-2)"
    public static let overlaysUpdate = "P3 (APPLE-3)"
    public static let commands = "P3 (APPLE-3)"
    public static let analytics = "P4 (APPLE-4)"
    public static let statsOverlay = "P4/P5 (APPLE-4, APPLE-5)"
    public static let timeline = "P5 (APPLE-5)"
    public static let thumbnails = "P5 (APPLE-5)"
    public static let captions = "P5 (APPLE-5)"
    public static let ui = "P5 (APPLE-5)"
    public static let ads = "P6 (APPLE-6)"
    public static let liveTv = "P8 (APPLE-8)"
    public static let offline = "P8 (APPLE-8)"

    /// Method names of each sub-API (§S2.1 table); the harness maps `<api>.<method>` with them.
    public static let methods: [String: [String]] = [
        "config": ["get", "configure", "refresh", "getLocks"],
        "drm": ["getKeySystem", "getSecurityLevel", "getHdcpLevel", "prefetchLicense", "setRequestFilter", "setResponseFilter", "listOfflineLicenses", "removeOfflineLicense"],
        "overlays": ["show", "update", "hide", "clear", "list", "setAppScreen"],
        "commands": ["connect", "disconnect", "status", "registerHandler", "getInbox", "markRead", "deleteMessage"],
        "timeline": ["addMarker", "addMarkers", "removeMarker", "getMarkers", "getChapters", "setSpoilerFree", "setHeatmap"],
        "thumbnails": ["get", "preload"],
        "ads": ["setEnabled", "scheduleBreak", "getBreaks", "skip", "clickThrough", "showPauseAd"],
        "analytics": ["track", "setUser", "setGroups", "setConsent", "flush"],
        "captions": ["getStyle", "setStyle", "resetStyle", "getSystemStyle"],
        "liveTv": ["setChannels", "zap", "getEpg", "startOver"],
        "offline": ["download", "list", "pause", "resume", "remove", "renewLicense"],
        "diagnostics": ["setLogLevel", "getLogs", "uploadLogs", "setStatsOverlay"],
        "ui": ["setTheme", "setControls", "show", "hide", "setLocale", "addSlot"],
    ]
}

/// Builds the not-yet-available sub-APIs; `raise` creates the 9002 error.
@MainActor
final class UnsupportedApis: CommandApi, TimelineApi, ThumbnailApi, AdsApi, AnalyticsApi, CaptionsApi, LiveTvApi, OfflineApi {
    private let raise: @MainActor (String) -> OpenPlayerError

    init(_ raise: @escaping @MainActor (String) -> OpenPlayerError) { self.raise = raise }

    private func fail(_ api: String, _ method: String, _ phase: String) -> OpenPlayerError { raise("\(api).\(method)() is not available yet: \(phase)") }

    // CommandApi (P3)
    func connect() async throws { throw fail("commands", "connect", SubApiPhases.commands) }
    func disconnect() async throws { throw fail("commands", "disconnect", SubApiPhases.commands) }
    func status() throws -> JSONObject { throw fail("commands", "status", SubApiPhases.commands) }
    func registerHandler(_ type: String, _ fn: @escaping @MainActor (JSONObject) -> Void) throws -> Unsubscribe { throw fail("commands", "registerHandler", SubApiPhases.commands) }
    func getInbox() async throws -> [JSONObject] { throw fail("commands", "getInbox", SubApiPhases.commands) }
    func markRead(_ id: String) async throws { throw fail("commands", "markRead", SubApiPhases.commands) }
    func deleteMessage(_ id: String) async throws { throw fail("commands", "deleteMessage", SubApiPhases.commands) }

    // TimelineApi (P5)
    func addMarker(_ m: JSONObject) throws { throw fail("timeline", "addMarker", SubApiPhases.timeline) }
    func addMarkers(_ ms: [JSONObject]) throws { throw fail("timeline", "addMarkers", SubApiPhases.timeline) }
    func removeMarker(_ id: String) throws { throw fail("timeline", "removeMarker", SubApiPhases.timeline) }
    func getMarkers(_ range: TimeRange?) throws -> [JSONObject] { throw fail("timeline", "getMarkers", SubApiPhases.timeline) }
    func getChapters() throws -> [JSONObject] { throw fail("timeline", "getChapters", SubApiPhases.timeline) }
    func setSpoilerFree(_ on: Bool) throws { throw fail("timeline", "setSpoilerFree", SubApiPhases.timeline) }
    func setHeatmap(_ bins: [Double]) throws { throw fail("timeline", "setHeatmap", SubApiPhases.timeline) }

    // ThumbnailApi (P5)
    func get(_ time: Double) async throws -> JSONObject? { throw fail("thumbnails", "get", SubApiPhases.thumbnails) }
    func preload(_ range: TimeRange) async throws { throw fail("thumbnails", "preload", SubApiPhases.thumbnails) }

    // AdsApi (P6)
    func setEnabled(_ on: Bool) throws { throw fail("ads", "setEnabled", SubApiPhases.ads) }
    func scheduleBreak(_ b: JSONObject) throws { throw fail("ads", "scheduleBreak", SubApiPhases.ads) }
    func getBreaks() throws -> [JSONObject] { throw fail("ads", "getBreaks", SubApiPhases.ads) }
    func skip() async throws { throw fail("ads", "skip", SubApiPhases.ads) }
    func clickThrough() async throws { throw fail("ads", "clickThrough", SubApiPhases.ads) }
    func showPauseAd() async throws { throw fail("ads", "showPauseAd", SubApiPhases.ads) }

    // AnalyticsApi (P4)
    func track(_ name: String, _ props: JSONObject?) throws { throw fail("analytics", "track", SubApiPhases.analytics) }
    func setUser(_ id: String?) throws { throw fail("analytics", "setUser", SubApiPhases.analytics) }
    func setGroups(_ groups: [String]) throws { throw fail("analytics", "setGroups", SubApiPhases.analytics) }
    func setConsent(_ state: JSONObject) throws { throw fail("analytics", "setConsent", SubApiPhases.analytics) }
    func flush() async throws { throw fail("analytics", "flush", SubApiPhases.analytics) }

    // CaptionsApi (P5)
    func getStyle() throws -> JSONObject { throw fail("captions", "getStyle", SubApiPhases.captions) }
    func setStyle(_ style: JSONObject) throws { throw fail("captions", "setStyle", SubApiPhases.captions) }
    func resetStyle() throws { throw fail("captions", "resetStyle", SubApiPhases.captions) }
    func getSystemStyle() async throws -> JSONObject? { throw fail("captions", "getSystemStyle", SubApiPhases.captions) }

    // LiveTvApi (P8)
    func setChannels(_ list: [JSONObject]) throws { throw fail("liveTv", "setChannels", SubApiPhases.liveTv) }
    func zap(_ channelId: String) async throws { throw fail("liveTv", "zap", SubApiPhases.liveTv) }
    func getEpg(_ channelId: String, _ range: TimeRange) async throws -> [JSONObject] { throw fail("liveTv", "getEpg", SubApiPhases.liveTv) }
    func startOver() async throws { throw fail("liveTv", "startOver", SubApiPhases.liveTv) }

    // OfflineApi (P8)
    func download(_ source: Source, _ opts: JSONObject?) async throws -> String { throw fail("offline", "download", SubApiPhases.offline) }
    func list() async throws -> [JSONObject] { throw fail("offline", "list", SubApiPhases.offline) }
    func pause(_ id: String) async throws { throw fail("offline", "pause", SubApiPhases.offline) }
    func resume(_ id: String) async throws { throw fail("offline", "resume", SubApiPhases.offline) }
    func remove(_ id: String) async throws { throw fail("offline", "remove", SubApiPhases.offline) }
    func renewLicense(_ id: String) async throws { throw fail("offline", "renewLicense", SubApiPhases.offline) }
}
