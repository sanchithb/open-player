import Foundation
import OpenPlayerCore

/// A public API method that this package does not offer (harness -32005).
public struct NotSupportedError: Error, CustomStringConvertible {
    public let description: String
    public init(_ message: String) { description = message }
}

/// Not a public API method (harness -32004).
public struct UnknownMethodError: Error, CustomStringConvertible {
    public let method: String
    public let description: String
    public init(_ method: String, _ message: String) {
        self.method = method
        self.description = message
    }
}

/// `player.call`: maps a method name of §S2.1 (sub-APIs as `config.get`) and its JSON arguments onto the Swift API (§S2.3),
/// and the result back to JSON (undefined → null, non-finite numbers → null), as the Node agent's HarnessPlayer.call does
/// with JavaScript's dynamic dispatch and the Kotlin `PlayerCalls` with its typed API. Arguments of a JSON type the typed
/// API cannot take are converted the way JavaScript would read them where the reference checks types (`=== true`,
/// `String(v)`), or rejected with the reference's own error through ``PlayerInternals/callError(_:_:)``.
@MainActor
public enum PlayerCalls {
    private static let subApis = ["config", "drm", "overlays", "commands", "timeline", "thumbnails", "ads", "analytics", "captions", "liveTv", "offline", "diagnostics", "ui"]
    private static let playerMethods: Set<String> = [
        "load", "unload", "destroy", "play", "pause", "togglePlay", "seek", "seekBy", "seekToLive", "setPlaybackRate", "setVolume", "setMuted",
        "getPosition", "getDuration", "getSeekableRange", "getBufferedRanges", "getLiveLatency", "getProgramDateTime", "isLive", "isPlayingAd",
        "getPlaybackRate", "getVolume", "isMuted", "getVideoTracks", "getAudioTracks", "getTextTracks", "selectVideoTrack", "selectAudioTrack",
        "selectTextTrack", "setAbrConstraints", "addTextTrack", "setFullscreen", "setPictureInPicture", "setVideoRect", "getStats",
    ]

    private static func obj(_ e: JSON?) -> JSONObject { e?.objectValue ?? JSONObject() }

    private static func range(_ e: JSON?) -> TimeRange? {
        e?.objectValue.map { TimeRange($0["start"]?.numberValue ?? .nan, $0["end"]?.numberValue ?? .nan) }
    }

    /// `String(v)` of an argument (undefined for a missing one); strings as they are.
    private static func str(_ e: JSON?) -> String { e?.stringValue ?? jsString(e) }

    private static let unit: JSON = .null

    public static func invoke(_ player: Player, _ internals: PlayerInternals, _ method: String, _ args: [JSON]) async throws -> JSON {
        let a0 = args.count > 0 ? args[0] : nil
        let a1 = args.count > 1 ? args[1] : nil
        switch method {
        case "state", "getState": return .string(player.state)
        case "id": return .string(player.id)
        case "destroy":
            try await player.destroy()
            return unit
        default: break
        }
        if let dot = method.firstIndex(of: "."), dot != method.startIndex {
            let api = String(method[..<dot])
            let name = String(method[method.index(after: dot)...])
            if !subApis.contains(api) { throw UnknownMethodError(method, "\(method) is not a public API method (§S2.1)") }
            if api == "ui" && player.ui == nil { throw NotSupportedError("ui is not available in this package (player.ui is null)") }
            if !(SubApiPhases.methods[api] ?? []).contains(name) { throw UnknownMethodError(method, "\(method) is not a public API method (§S2.1)") }
            return try await subApi(player, internals, api, name, a0, a1)
        }
        if method == "on" || method == "once" { throw NotSupportedError("\(method) takes a listener function and cannot be called through the harness; use events.subscribe") }
        if !playerMethods.contains(method) { throw UnknownMethodError(method, "\(method) is not a public API method (§S2.1)") }
        switch method {
        case "load":
            try await player.load(Source(json: obj(a0)))
            return unit
        case "unload":
            try await player.unload()
            return unit
        case "play":
            try await player.play()
            return unit
        case "pause":
            try player.pause()
            return unit
        case "togglePlay":
            try player.togglePlay()
            return unit
        case "seek":
            let opts = obj(a1)
            if a0?.numberValue == nil && player.state != "destroyed" { throw internals.callError(9010, "seek() needs a finite position, got \(jsString(a0))") }
            try await player.seek(a0?.numberValue ?? .nan, mode: opts["mode"]?.stringValue ?? "accurate", reason: opts["reason"]?.stringValue ?? "api")
            return unit
        case "seekBy":
            try await player.seekBy(jsNumber(a0), reason: a1?.stringValue ?? "api")
            return unit
        case "seekToLive":
            try await player.seekToLive()
            return unit
        case "setPlaybackRate":
            if a0?.numberValue == nil && player.state != "destroyed" { throw internals.callError(9010, "invalid playback rate \(jsString(a0))") }
            try player.setPlaybackRate(a0?.numberValue ?? .nan)
            return unit
        case "setVolume":
            if a0?.numberValue == nil && player.state != "destroyed" { throw internals.callError(9010, "invalid volume \(jsString(a0))") }
            try player.setVolume(a0?.numberValue ?? .nan)
            return unit
        case "setMuted":
            try player.setMuted(a0?.boolValue == true)
            return unit
        case "getPosition": return .num(try player.getPosition())
        case "getDuration": return .num(try player.getDuration())
        case "getSeekableRange": return try player.getSeekableRange().map { .object($0.toJSON()) } ?? .null
        case "getBufferedRanges": return .array(try player.getBufferedRanges().map { .object($0.toJSON()) })
        case "getLiveLatency": return try player.getLiveLatency().map { JSON.num($0) } ?? .null
        case "getProgramDateTime": return try player.getProgramDateTime().map { JSON.string($0) } ?? .null
        case "isLive": return .bool(try player.isLive())
        case "isPlayingAd": return .bool(try player.isPlayingAd())
        case "getPlaybackRate": return .num(try player.getPlaybackRate())
        case "getVolume": return .num(try player.getVolume())
        case "isMuted": return .bool(try player.isMuted())
        case "getVideoTracks": return .array(try player.getVideoTracks().map { .object($0.toJSON()) })
        case "getAudioTracks": return .array(try player.getAudioTracks().map { .object($0.toJSON()) })
        case "getTextTracks": return .array(try player.getTextTracks().map { .object($0.toJSON()) })
        case "selectVideoTrack":
            try player.selectVideoTrack(str(a0))
            return unit
        case "selectAudioTrack":
            try player.selectAudioTrack(str(a0))
            return unit
        case "selectTextTrack":
            try player.selectTextTrack(a0 == nil || a0!.isNull ? nil : str(a0))
            return unit
        case "setAbrConstraints":
            let c = obj(a0)
            try player.setAbrConstraints(AbrConstraints(
                minBitrateKbps: c["minBitrateKbps"]?.numberValue, maxBitrateKbps: c["maxBitrateKbps"]?.numberValue, minHeight: c["minHeight"]?.numberValue,
                maxHeight: c["maxHeight"]?.numberValue, maxWidth: c["maxWidth"]?.numberValue, maxFrameRate: c["maxFrameRate"]?.numberValue))
            return unit
        case "addTextTrack":
            let t = SideloadedTextTrack.fromJSON(a0)
            if t == nil && player.state != "destroyed" { throw internals.callError(9010, "addTextTrack() needs {url, language}") }
            return .object(try await player.addTextTrack(t ?? SideloadedTextTrack(url: "", language: "")).toJSON())
        case "setFullscreen":
            try await player.setFullscreen(a0?.boolValue == true)
            return unit
        case "setPictureInPicture":
            try await player.setPictureInPicture(a0?.boolValue == true)
            return unit
        case "setVideoRect":
            let r = obj(a0)
            try player.setVideoRect(jsNumber(r["x"]), jsNumber(r["y"]), jsNumber(r["w"]), jsNumber(r["h"]))
            return unit
        case "getStats": return .object(try player.getStats().toJSON())
        default: throw UnknownMethodError(method, "\(method) is not a public API method (§S2.1)")
        }
    }

    private static func subApi(_ p: Player, _ internals: PlayerInternals, _ api: String, _ name: String, _ a0: JSON?, _ a1: JSON?) async throws -> JSON {
        let s = str(a0)
        switch api {
        case "config":
            switch name {
            case "get": return .object(try p.config.get())
            case "getLocks": return .strings(try p.config.getLocks())
            case "configure": return .object(try p.config.configure(obj(a0)).toJSON())
            default: return ["updated": .bool(try await p.config.refresh().updated)]
            }
        case "overlays":
            switch name {
            case "show":
                if a0?.objectValue == nil && p.state != "destroyed" { throw internals.callError(6004, "overlays.show needs an overlay command object") }
                return ["id": .string(try await p.overlays.show(obj(a0)).id)]
            case "update":
                try await p.overlays.update(s, obj(a1))
                return unit
            case "hide":
                try await p.overlays.hide(s)
                return unit
            case "clear":
                try await p.overlays.clear(a0?.objectValue)
                return unit
            case "list": return .array(try p.overlays.list().map { .object($0) })
            default:
                try p.overlays.setAppScreen(s)
                return unit
            }
        case "diagnostics":
            switch name {
            case "setLogLevel":
                try p.diagnostics.setLogLevel(s)
                return unit
            case "getLogs": return .array(try p.diagnostics.getLogs(a0?.numberValue).map { .object($0.toJSON()) })
            case "uploadLogs":
                let o = obj(a0)
                return ["ticketId": .string(try await p.diagnostics.uploadLogs(ticket: o["ticket"]?.stringValue, since: o["since"]?.stringValue, level: o["level"]?.stringValue))]
            default:
                try p.diagnostics.setStatsOverlay(a0?.boolValue == true)
                return unit
            }
        case "drm":
            switch name {
            case "getKeySystem": return .str(try p.drm.getKeySystem())
            case "getSecurityLevel": return .str(try p.drm.getSecurityLevel())
            case "getHdcpLevel": return .str(try await p.drm.getHdcpLevel())
            case "prefetchLicense": try await p.drm.prefetchLicense(Source(json: obj(a0)))
            case "setRequestFilter": try p.drm.setRequestFilter(nil)
            case "setResponseFilter": try p.drm.setResponseFilter(nil)
            case "listOfflineLicenses": return .array(try await p.drm.listOfflineLicenses().map { .object($0) })
            default: try await p.drm.removeOfflineLicense(s)
            }
        case "commands":
            switch name {
            case "connect": try await p.commands.connect()
            case "disconnect": try await p.commands.disconnect()
            case "status": return .object(try p.commands.status())
            case "registerHandler": _ = try p.commands.registerHandler(s) { _ in }
            case "getInbox": return .array(try await p.commands.getInbox().map { .object($0) })
            case "markRead": try await p.commands.markRead(s)
            default: try await p.commands.deleteMessage(s)
            }
        case "timeline":
            switch name {
            case "addMarker": try p.timeline.addMarker(obj(a0))
            case "addMarkers": try p.timeline.addMarkers(a0?.arrayValue?.compactMap(\.objectValue) ?? [])
            case "removeMarker": try p.timeline.removeMarker(s)
            case "getMarkers": return .array(try p.timeline.getMarkers(range(a0)).map { .object($0) })
            case "getChapters": return .array(try p.timeline.getChapters().map { .object($0) })
            case "setSpoilerFree": try p.timeline.setSpoilerFree(a0?.boolValue == true)
            default: try p.timeline.setHeatmap(a0?.arrayValue?.compactMap(\.numberValue) ?? [])
            }
        case "thumbnails":
            switch name {
            case "get": return try await p.thumbnails.get(jsNumber(a0)).map { .object($0) } ?? .null
            default: try await p.thumbnails.preload(range(a0) ?? TimeRange(0, 0))
            }
        case "ads":
            switch name {
            case "setEnabled": try p.ads.setEnabled(a0?.boolValue == true)
            case "scheduleBreak": try p.ads.scheduleBreak(obj(a0))
            case "getBreaks": return .array(try p.ads.getBreaks().map { .object($0) })
            case "skip": try await p.ads.skip()
            case "clickThrough": try await p.ads.clickThrough()
            default: try await p.ads.showPauseAd()
            }
        case "analytics":
            switch name {
            case "track": try p.analytics.track(s, a1?.objectValue)
            case "setUser": try p.analytics.setUser(a0?.stringValue)
            case "setGroups": try p.analytics.setGroups(a0?.arrayValue?.compactMap(\.stringValue) ?? [])
            case "setConsent": try p.analytics.setConsent(obj(a0))
            default: try await p.analytics.flush()
            }
        case "captions":
            switch name {
            case "getStyle": return .object(try p.captions.getStyle())
            case "setStyle": try p.captions.setStyle(obj(a0))
            case "resetStyle": try p.captions.resetStyle()
            default: return try await p.captions.getSystemStyle().map { .object($0) } ?? .null
            }
        case "liveTv":
            switch name {
            case "setChannels": try p.liveTv.setChannels(a0?.arrayValue?.compactMap(\.objectValue) ?? [])
            case "zap": try await p.liveTv.zap(s)
            case "getEpg": return .array(try await p.liveTv.getEpg(s, range(a1) ?? TimeRange(0, 0)).map { .object($0) })
            default: try await p.liveTv.startOver()
            }
        case "offline":
            switch name {
            case "download": return .string(try await p.offline.download(Source(json: obj(a0)), a1?.objectValue))
            case "list": return .array(try await p.offline.list().map { .object($0) })
            case "pause": try await p.offline.pause(s)
            case "resume": try await p.offline.resume(s)
            case "remove": try await p.offline.remove(s)
            default: try await p.offline.renewLicense(s)
            }
        case "ui":
            guard let ui = p.ui else { throw NotSupportedError("ui is not available in this package (player.ui is null)") }
            switch name {
            case "setTheme": try ui.setTheme(obj(a0))
            case "setControls": try ui.setControls(obj(a0))
            case "show": try ui.show()
            case "hide": try ui.hide()
            case "setLocale": try ui.setLocale(s)
            default: try ui.addSlot(s, a1 ?? .null)
            }
        default:
            break
        }
        // The stubs above throw; a package that implements a later sub-API answers here with null.
        return unit
    }
}
