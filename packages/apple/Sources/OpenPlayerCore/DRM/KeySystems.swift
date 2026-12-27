import Foundation

/// Key systems and the §S6.3 order (port of packages/js/core/src/drm/keysystems.ts and selection.ts, without the platform
/// probe: the reference agents have no CDM, so every candidate counts as supported).
public enum KeySystems {
    public static let strings: [(String, [String])] = [
        ("widevine", ["com.widevine.alpha"]),
        ("playready", [
            "com.microsoft.playready.recommendation", "com.microsoft.playready.recommendation.3000", "com.microsoft.playready.recommendation.3000.clearlead",
            "com.microsoft.playready", "com.microsoft.playready.hardware", "com.microsoft.playready.software", "com.chromecast.playready", "com.youtube.playready",
        ]),
        ("fairplay", ["com.apple.fps", "com.apple.fps.1_0", "com.apple.fps.2_0", "com.apple.fps.3_0"]),
        ("clearkey", ["org.w3.clearkey", "webkit-org.w3.clearkey"]),
        ("wiseplay", ["com.huawei.wiseplay", "com.wiseplay.drm"]),
    ]

    public static let systemIds: [String: [String]] = [
        "edef8ba9-79d6-4ace-a3c8-27dcd51d21ed": ["widevine"],
        "9a04f079-9840-4286-ab92-e65be0885f95": ["playready"],
        "79f0049a-4098-8642-ab92-e65be0885f95": ["playready"],
        "94ce86fb-07ff-4f43-adb8-93d2fa968ca2": ["fairplay"],
        "e2719d58-a985-b3c9-781a-b030af78d30e": ["clearkey"],
        "1077efec-c0b2-4d02-ace3-3c1e52e2fb4b": ["clearkey"],
        "3d5e6d35-9b9a-41e8-b843-dd3c6e72c42c": ["wiseplay", "chinadrm"],
        "644fe7b5-260f-4fad-949a-0762ffb054b4": ["omadrm"],
        "5e629af5-38da-4063-8977-97ffbd9902d4": ["marlin"],
    ]

    public static let hlsAes128 = "hls-aes-128"
    public static let mp4Protection = "urn:mpeg:dash:mp4protection:2011"

    public static let hlsKeyFormats: [String: String] = [
        "com.apple.streamingkeydelivery": "fairplay",
        "urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed": "widevine",
        "com.microsoft.playready": "playready",
        "urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95": "playready",
        "identity": hlsAes128,
    ]

    public static func firstString(_ name: String) -> String? { strings.first { $0.0 == name }?.1.first }

    /// drm.keySystemsMapping: name → platform string, in member order.
    public static func mapping(_ drm: JSONObject) -> [(String, String)] {
        guard let m = drm["keySystemsMapping"]?.objectValue else { return [] }
        return m.compactMap { k, v in v.stringValue.map { (k, $0) } }
    }

    private static func lookup(_ mapping: [(String, String)], _ key: String) -> String? { mapping.first { $0.0 == key }?.1 }

    public static func nameOfString(_ s: String, _ mapping: [(String, String)] = []) -> String? {
        var candidates = [s]
        candidates += mapping.filter { $0.1 == s }.map(\.0)
        if let m = lookup(mapping, s) { candidates.append(m) }
        for c in candidates { for (name, list) in strings where list.contains(c) { return name } }
        return nil
    }

    public static func configured(_ drm: JSONObject) -> [String] {
        guard let kss = drm["keySystems"]?.objectValue else { return [] }
        return kss.filter { k, v in v.isObject && k != hlsAes128 }.keys
    }

    public static func config(_ drm: JSONObject, _ name: String) -> JSONObject { drm["keySystems"]?.objectValue?[name]?.objectValue ?? JSONObject() }

    public static func preferred(_ drm: JSONObject, _ chain: [String]) -> [String] {
        let p = KeyChain.resolvePerPlatform(drm["preferred"], chain)
        return p?.arrayValue?.compactMap(\.stringValue) ?? []
    }

    public static func namesOfSignal(_ s: ContentProtectionSignal, _ mapping: [(String, String)]) -> [String] {
        if let ks = s.keySystem, !ks.isEmpty { return [ks] }
        if let str = s.keySystemString, let n = nameOfString(str, mapping) { return [n] }
        if let f = s.keyFormat, let n = hlsKeyFormats[f] ?? hlsKeyFormats[f.lowercased()] { return [n] }
        guard var id = s.systemId?.trimmingCharacters(in: .whitespaces).lowercased() else { return [] }
        if id.hasPrefix("urn:uuid:") { id = String(id.dropFirst(9)) }
        if id == mp4Protection { return [] }
        return systemIds[id] ?? []
    }

    /// The §S6.3 order: (P ∩ M ∩ C) in P order, then (M ∩ C) \ P in manifest order; generic cenc ⇒ M = C.
    public static func order(_ signals: [ContentProtectionSignal], _ drm: JSONObject, _ chain: [String]) -> [String] {
        let mapping = mapping(drm)
        let configured = configured(drm)
        let preferred = preferred(drm, chain)
        var signalled: [String] = []
        for s in signals { for n in namesOfSignal(s, mapping) where !signalled.contains(n) && n != hlsAes128 { signalled.append(n) } }
        let keySignals = signals.filter { s in !namesOfSignal(s, mapping).contains(hlsAes128) }
        let m = signalled.isEmpty && !keySignals.isEmpty ? configured : signalled
        var out: [String] = []
        for k in preferred where m.contains(k) && configured.contains(k) && !out.contains(k) { out.append(k) }
        for k in m where configured.contains(k) && !out.contains(k) { out.append(k) }
        return out
    }

    /// First §S6.3 candidate of a system: (key-system string, video robustness, audio robustness).
    public static func firstCandidate(_ name: String, _ cfg: JSONObject, _ mapping: [(String, String)]) -> (String, String, String) {
        func m(_ s: String) -> String { lookup(mapping, s) ?? s }
        switch name {
        case "widevine":
            let rob = cfg["robustness"]?.objectValue
            return (m("com.widevine.alpha"), rob?["video"]?.arrayValue?.first?.stringValue ?? "", rob?["audio"]?.arrayValue?.first?.stringValue ?? "")
        case "playready":
            let level = cfg["robustness"]?.arrayValue?.first?.stringValue ?? "3000"
            switch level {
            case "3000": return (m("com.microsoft.playready.recommendation.3000"), "", "")
            case "150": return (m("com.microsoft.playready.recommendation"), "150", "150")
            default: return (m("com.microsoft.playready.recommendation"), "", "")
            }
        default:
            return (m(firstString(name) ?? name), "", "")
        }
    }

    /// Uniform security level (§S6.3).
    public static func securityLevel(_ name: String, _ keySystemString: String, _ videoRobustness: String, _ cfg: JSONObject = JSONObject()) -> String {
        switch name {
        case "widevine":
            if videoRobustness == "HW_SECURE_ALL" || videoRobustness == "HW_SECURE_DECODE" { return "hardware" }
            if videoRobustness == "HW_SECURE_CRYPTO" { return "hardware-crypto" }
            if videoRobustness.hasPrefix("SW_SECURE") { return "software" }
            return "unknown"
        case "playready":
            let is3000 = keySystemString.hasSuffix(".3000") || keySystemString.contains(".3000.")
            return is3000 || videoRobustness == "3000" ? "hardware" : "software"
        case "fairplay": return "hardware"
        case "clearkey": return "software"
        case "wiseplay":
            switch cfg["securityLevel"]?.stringValue {
            case "sw-crypto": return "software"
            case "hw-crypto", "enhanced-hw-crypto": return "hardware"
            default: return "unknown"
            }
        default: return "unknown"
        }
    }
}
