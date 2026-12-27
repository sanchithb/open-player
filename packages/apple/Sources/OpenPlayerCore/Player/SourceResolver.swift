import Foundation

/// SourceResolver (§7 module 4; port of packages/js/core/src/player/source-resolver.ts): format detection (§S2.1
/// Source.type "auto") and engine choice (§S5, playback.engine resolved with the §S1 key chain).
///
/// Format detection, in order: the declared Source.type (anything but "auto"); the URL scheme (udp:// → mpegts-udp,
/// rtp:// → rtp, rtsp:// and rtsps:// → rtsp, file:, content:, pkg: → local); the path extension of the URL without query
/// and fragment (.mpd → dash; .m3u8, .m3u → hls; …/.ism/Manifest and .isml/Manifest → mss; .mp4 .m4v .m4a .mp3 .webm .ogg …
/// → progressive); then the Content-Type of a HEAD response, when a probe is available (application/dash+xml → dash;
/// application/vnd.apple.mpegurl, application/x-mpegurl, audio/mpegurl, audio/x-mpegurl → hls;
/// application/vnd.ms-sstr+xml → mss; any video or audio type → progressive); anything else is progressive.
///
/// Engine choice: Source.engine (when not "auto") names the only engine; otherwise playback.engine, resolved with the key
/// chain, is "auto", one engine ID or an ordered list. "auto" (alone or inside a list) expands to the registered engines
/// in descending ``EngineFactory/canPlay(_:_:)`` preference, registration order breaking ties, without repeating engines
/// already listed. Engines that are not registered are skipped (logged); engines whose canPlay() is 0 count as a 2002
/// failure and the next one is tried.
@MainActor
public enum SourceResolver {
    public static let formatMime: [String: String] = [
        MediaFormats.dash: "application/dash+xml",
        MediaFormats.hls: "application/x-mpegurl",
        MediaFormats.mss: "application/vnd.ms-sstr+xml",
    ]

    private static let progressiveExt: [String: String] = [
        "mp4": "video/mp4", "m4v": "video/mp4", "m4a": "audio/mp4", "mp4a": "audio/mp4", "mov": "video/quicktime",
        "webm": "video/webm", "weba": "audio/webm", "mkv": "video/x-matroska", "ogv": "video/ogg", "ogg": "audio/ogg", "oga": "audio/ogg",
        "opus": "audio/ogg", "mp3": "audio/mpeg", "aac": "audio/aac", "flac": "audio/flac", "wav": "audio/wav", "ts": "video/mp2t",
    ]

    public struct Detected: Sendable {
        public let format: String
        public let mimeType: String?
        public let via: String
    }

    private static func pathOf(_ url: String) -> String {
        let noHash = url.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? url
        let noQuery = noHash.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? noHash
        return noQuery.lowercased()
    }

    private static let schemeRe = try! JSRegex("^([a-zA-Z][a-zA-Z0-9+.-]*):")
    private static let mssRe = try! JSRegex("\\.isml?/manifest$")
    private static let extRe = try! JSRegex("\\.([a-z0-9]+)$")

    /// Scheme in lower case ("https"), or "" for relative URLs.
    public static func schemeOf(_ url: String) -> String { schemeRe.firstMatch(url)?[1]?.lowercased() ?? "" }

    /// Format from the URL alone (scheme, then extension); nil when undecided.
    public static func formatFromUrl(_ url: String) -> (String, String?)? {
        let scheme = schemeOf(url)
        if scheme == "udp" { return (MediaFormats.mpegtsUdp, "video/mp2t") }
        if scheme == "rtp" { return (MediaFormats.rtp, "video/mp2t") }
        if scheme == "rtsp" || scheme == "rtsps" { return (MediaFormats.rtsp, nil) }
        if scheme == "file" || scheme == "content" || scheme == "pkg" { return (MediaFormats.local, nil) }
        let path = pathOf(url)
        if path.hasSuffix(".mpd") { return (MediaFormats.dash, formatMime[MediaFormats.dash]) }
        if path.hasSuffix(".m3u8") || path.hasSuffix(".m3u") { return (MediaFormats.hls, formatMime[MediaFormats.hls]) }
        if mssRe.test(path) { return (MediaFormats.mss, formatMime[MediaFormats.mss]) }
        if let ext = extRe.firstMatch(path)?[1], let mime = progressiveExt[ext] { return (MediaFormats.progressive, mime) }
        if scheme == "data" || scheme == "blob" { return (MediaFormats.progressive, nil) }
        return nil
    }

    /// Format from a Content-Type value; nil when it says nothing.
    public static func formatFromMime(_ contentType: String?) -> String? {
        guard let contentType, !contentType.isEmpty else { return nil }
        let t = (contentType.split(separator: ";", omittingEmptySubsequences: false).first.map(String.init) ?? "").trimmingCharacters(in: .whitespaces).lowercased()
        if t == "application/dash+xml" { return MediaFormats.dash }
        if ["application/vnd.apple.mpegurl", "application/x-mpegurl", "audio/mpegurl", "audio/x-mpegurl"].contains(t) { return MediaFormats.hls }
        if t == "application/vnd.ms-sstr+xml" { return MediaFormats.mss }
        if t.hasPrefix("video/") || t.hasPrefix("audio/") { return MediaFormats.progressive }
        return nil
    }

    /// Detects the format of a source; `probeContentType` is the HEAD probe (nil: no network probe).
    public static func detectFormat(_ url: String, _ type: String?, _ probeContentType: (@MainActor (String) async throws -> String?)? = nil) async throws -> Detected {
        if let type, type != "auto" {
            let fromUrl = formatFromUrl(url)
            let mime = formatMime[type] ?? ((fromUrl != nil && fromUrl!.0 == type) ? fromUrl!.1 : nil)
            return Detected(format: type, mimeType: mime, via: "declared")
        }
        if let f = formatFromUrl(url) { return Detected(format: f.0, mimeType: f.1, via: "url") }
        let scheme = schemeOf(url)
        if let probeContentType, scheme == "http" || scheme == "https" {
            do {
                let ct = try await probeContentType(url)
                if let f = formatFromMime(ct) {
                    let mime = f == MediaFormats.progressive
                        ? (ct ?? "").split(separator: ";", omittingEmptySubsequences: false).first.map { String($0).trimmingCharacters(in: .whitespaces) }
                        : formatMime[f]
                    return Detected(format: f, mimeType: mime, via: "content-type")
                }
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                // a failed probe leaves the default
            }
        }
        return Detected(format: MediaFormats.progressive, mimeType: nil, via: "default")
    }

    /// Normalises a ConfigEngineChoice ("auto", an ID or a list) to a list.
    public static func engineChoiceList(_ choice: JSON?) -> [String] {
        if let s = choice?.stringValue, !s.isEmpty { return [s] }
        if let a = choice?.arrayValue { return a.compactMap { $0.stringValue.flatMap { $0.isEmpty ? nil : $0 } } }
        return ["auto"]
    }

    /// The engine choice for a source: Source.engine, else playback.engine resolved with the key chain.
    public static func engineChoice(_ source: JSONObject, _ playback: JSONObject, _ chain: [String]) -> [String] {
        if let e = source["engine"]?.stringValue, !e.isEmpty, e != "auto" { return [e] }
        let resolved = KeyChain.resolvePerPlatform(playback["engine"], chain)
        return engineChoiceList(resolved ?? .string("auto"))
    }

    public struct EngineOrder {
        public let candidates: [EngineFactory]
        /// Engines named by the choice but not registered.
        public let unknown: [String]
        /// Engines that declared they cannot play the source (canPlay 0).
        public let rejected: [String]
    }

    /// Orders the registered engines for a source (see the type rules).
    public static func orderEngines(_ choice: [String], _ factories: [EngineFactory], _ info: SourceInfo, _ platform: PlatformServices) async throws -> EngineOrder {
        var prefs: [String: Double] = [:]
        for f in factories {
            var p = 0.0
            do {
                p = try await f.canPlay(info, platform)
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                p = 0
            }
            prefs[f.id] = p.isFinite && p > 0 ? p : 0
        }
        var out: [EngineFactory] = []
        var unknown: [String] = []
        var rejected: [String] = []
        func push(_ f: EngineFactory) {
            if out.contains(where: { $0 === f }) || rejected.contains(f.id) { return }
            if (prefs[f.id] ?? 0) <= 0 {
                rejected.append(f.id)
                return
            }
            out.append(f)
        }
        for id in choice {
            if id == "auto" {
                var auto: [(factory: EngineFactory, index: Int, pref: Double)] = []
                for (i, f) in factories.enumerated() {
                    let p = prefs[f.id] ?? 0
                    if p > 0 { auto.append((f, i, p)) }
                }
                auto.sort { a, b in a.pref != b.pref ? a.pref > b.pref : a.index < b.index }
                for a in auto where !choice.contains(a.factory.id) { push(a.factory) }
                continue
            }
            guard let f = factories.first(where: { $0.id == id }) else {
                if !unknown.contains(id) { unknown.append(id) }
                continue
            }
            push(f)
        }
        return EngineOrder(candidates: out, unknown: unknown, rejected: rejected)
    }
}
