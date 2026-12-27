#if canImport(AVFoundation) && !os(watchOS)
import AVFoundation
import Foundation
import OpenPlayerCore

/// AVPlayerItem access and error logs → §S5 events and statistics (APPLE-1 "accessLog() for bitrate, stalls and dropped
/// frames"). AVFoundation does not report individual requests (`requestTimings` false); its logs give one access-log
/// entry per variant switch with running counters, and one error-log entry per failed request.
///
/// Exact rules (proposed for the APPLE track, see the APPLE-1 report):
///  - The variant being played is the indicated bitrate of the newest access-log entry: video track ID
///    "variant-<indicated bitrate in bit/s>", bitrateKbps from it, width and height from the item's presentation size.
///    A new entry with another indicated bitrate emits `variantchange` (reason startup for the first variant of the load,
///    constraint for the first switch after new caps excluded the playing variant, abr otherwise).
///  - `bandwidth`: the newest entry's observed bitrate (kbit/s) when it is known and changed since the last report,
///    checked at each new entry and each time update.
///  - A new error-log entry emits `request {requestType, url, status}` for the failed request (status: the HTTP status,
///    0 for failures without one) and becomes the context of the next mapped error.
///  - Statistics: dropped frames, stalls and transferred bytes summed over the entries; bandwidth the last observed bitrate.
@MainActor
final class AccessLogBridge {
    private(set) var variant: EngineVideoTrack?
    private(set) var observedKbps: Double?
    private(set) var lastFailure: FailedRequest?
    /// New caps excluded the playing variant: the next switch is a `constraint` switch.
    var constraintPending = false

    private static func positive(_ v: Double) -> Double? { v.isFinite && v > 0 ? v : nil }

    /// A new access-log entry.
    func onNewEntry(_ log: AVPlayerItemAccessLog?, presentationSize: CGSize) -> [EngineEvent] {
        guard let entry = log?.events.last else { return [] }
        var out: [EngineEvent] = []
        if let bps = Self.positive(entry.indicatedBitrate) {
            let id = "variant-\(Int64(bps.rounded()))"
            if variant?.id != id {
                let to = EngineVideoTrack(id: id, width: Self.positive(Double(presentationSize.width)), height: Self.positive(Double(presentationSize.height)),
                                          bitrateKbps: bps / 1000, active: true)
                let reason = variant == nil ? "startup" : constraintPending ? "constraint" : "abr"
                constraintPending = false
                var from = variant
                from?.active = false
                out.append(.variantChange(from: from, to: to, reason: reason))
                variant = to
            }
        }
        if let event = bandwidth(log) { out.append(event) }
        return out
    }

    /// `bandwidth` when the observed bitrate of the newest entry changed.
    func bandwidth(_ log: AVPlayerItemAccessLog?) -> EngineEvent? {
        guard let entry = log?.events.last, let bps = Self.positive(entry.observedBitrate) else { return nil }
        let kbps = bps / 1000
        if kbps == observedKbps { return nil }
        observedKbps = kbps
        return .bandwidth(estimateKbps: kbps)
    }

    /// A new error-log entry: the `request` event of the failed request.
    func onNewError(_ log: AVPlayerItemErrorLog?, sourceUrl: String, now: Double) -> EngineEvent? {
        guard let entry = log?.events.last else { return nil }
        let failure = AVFoundationErrors.failedRequest(entry, sourceUrl: sourceUrl)
        lastFailure = failure
        guard let url = failure.url else { return nil }
        return .request(requestType: failure.requestType, url: url, status: failure.httpStatus ?? 0, startTs: now, cdnHost: entry.serverAddress)
    }

    /// Counters of the access log: (dropped frames, stalls, bytes transferred).
    func counters(_ log: AVPlayerItemAccessLog?) -> (dropped: Double?, stalls: Double?, bytes: Double?) {
        guard let events = log?.events, !events.isEmpty else { return (nil, nil, nil) }
        var dropped = 0
        var stalls = 0
        var bytes: Int64 = 0
        for e in events {
            dropped += max(0, e.numberOfDroppedVideoFrames)
            stalls += max(0, e.numberOfStalls)
            bytes += max(0, e.numberOfBytesTransferred)
        }
        return (Double(dropped), Double(stalls), bytes > 0 ? Double(bytes) : nil)
    }

    /// The variant being played with the current presentation size (it can be known only after the first entry).
    func currentVariant(presentationSize: CGSize) -> EngineVideoTrack? {
        guard var v = variant else { return nil }
        if let w = Self.positive(Double(presentationSize.width)), let h = Self.positive(Double(presentationSize.height)) {
            v.width = w
            v.height = h
        }
        return v
    }
}
#endif
