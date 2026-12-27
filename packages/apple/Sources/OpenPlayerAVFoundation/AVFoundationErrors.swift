#if canImport(AVFoundation) && !os(watchOS)
import AVFoundation
import Foundation
import OpenPlayerCore

/// A request AVFoundation reported as failed in the item's error log.
public struct FailedRequest: Sendable {
    public var url: String?
    /// manifest | key | segment (from the URI; see ``AVFoundationErrors/requestType(uri:sourceUrl:)``).
    public var requestType: String
    /// HTTP status when the failure was an HTTP response, else nil.
    public var httpStatus: Int?
    /// The error-log status code (a CoreMedia error code or an HTTP status) and domain.
    public var statusCode: Int
    public var domain: String
    public var comment: String?
}

/// AVFoundation error mapping (§S13.2, the `avfoundation` rows of schemas/errors/platform-mappings.json): an `NSError` of
/// AVPlayerItem (status failed, failed-to-play-to-end) becomes a namespaced platform code with the HTTP status and the
/// context the rows use; the shared table (EngineServices.mapError, common rules first) gives the OpenPlayer code.
///
/// Exact rules (proposed for the APPLE track, see the APPLE-1 report):
///  - platformCode: `coremedia:<code>` of the innermost CoreMediaErrorDomain error of the underlying-error chain
///    (NSUnderlyingErrorKey), else `avfoundation:<code>` of the outermost AVFoundationErrorDomain error, else
///    `avfoundation:-11800` (AVError.unknown) with the foreign domain and code in the message.
///  - httpStatus: 404 for coremedia:-12938 and 403 for coremedia:-12660 (the §S13.2 table rows), else the status of an
///    "HTTP nnn" text in the last error-log entry's comment or in the error descriptions.
///  - requestType: the type of the last failed request of the error log (a playlist URI → manifest, a key URI → key,
///    anything else → segment); when the error log names none, "manifest" while the item never became ready (the source
///    itself failed), else unknown.
///  - online: the platform's DeviceService.online(), when known. fatal: AVPlayerItem errors end playback (true).
public enum AVFoundationErrors {
    public static let source = "avfoundation"
    /// The source's fallbackCode in the table (MEDIA_PIPELINE_ERROR), used when the table does not know a code.
    public static let fallbackCode = 3003
    static let coreMediaDomain = "CoreMediaErrorDomain"
    static let unknownCode = -11800

    /// The error and its underlying errors, outermost first.
    public static func chain(_ error: Error?) -> [NSError] {
        var out: [NSError] = []
        var current = error.map { $0 as NSError }
        while let e = current, out.count < 16 {
            out.append(e)
            current = e.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return out
    }

    public static func platformCode(_ error: Error?) -> String {
        let errors = chain(error)
        if let cm = errors.last(where: { $0.domain == coreMediaDomain }) { return "coremedia:\(cm.code)" }
        if let av = errors.first(where: { $0.domain == AVFoundationErrorDomain }) { return "avfoundation:\(av.code)" }
        return "avfoundation:\(unknownCode)"
    }

    /// The status of an "HTTP nnn" text (error-log comments read "HTTP 404: File Not Found").
    public static func statusIn(_ text: String?) -> Int? {
        guard let text, let range = text.range(of: "HTTP ") else { return nil }
        let digits = text[range.upperBound...].prefix(3)
        guard digits.count == 3, digits.allSatisfy({ $0.isASCII && $0.isNumber }), let status = Int(digits), (100...599).contains(status) else { return nil }
        return status
    }

    public static func httpStatus(_ error: Error?, _ failure: FailedRequest?) -> Int? {
        for e in chain(error) where e.domain == coreMediaDomain {
            switch e.code {
            case -12938: return 404
            case -12660: return 403
            default: break
            }
        }
        if let status = failure?.httpStatus { return status }
        for e in chain(error) {
            if let status = statusIn(e.localizedDescription) ?? statusIn(e.userInfo[NSLocalizedFailureReasonErrorKey] as? String) { return status }
        }
        return nil
    }

    /// Request type of a URI AVFoundation loaded: manifest for playlists and the source itself, key for key URIs,
    /// segment otherwise.
    public static func requestType(uri: String?, sourceUrl: String) -> String {
        guard let uri, !uri.isEmpty else { return "segment" }
        if uri == sourceUrl { return "manifest" }
        let path = (URL(string: uri)?.path ?? uri).lowercased()
        if path.hasSuffix(".m3u8") || path.hasSuffix(".m3u") { return "manifest" }
        if path.hasSuffix(".key") || uri.hasPrefix("skd:") { return "key" }
        return "segment"
    }

    /// The failed request of an error-log entry.
    public static func failedRequest(_ e: AVPlayerItemErrorLogEvent, sourceUrl: String) -> FailedRequest {
        let comment = e.errorComment
        var status: Int?
        if (100...599).contains(e.errorStatusCode) {
            status = e.errorStatusCode
        } else if e.errorDomain == coreMediaDomain && e.errorStatusCode == -12938 {
            status = 404
        } else if e.errorDomain == coreMediaDomain && e.errorStatusCode == -12660 {
            status = 403
        } else {
            status = statusIn(comment)
        }
        return FailedRequest(url: e.uri, requestType: requestType(uri: e.uri, sourceUrl: sourceUrl), httpStatus: status, statusCode: e.errorStatusCode,
                             domain: e.errorDomain, comment: comment)
    }

    /// The §S13.2 mapping input of an AVFoundation error.
    public static func inputOf(_ error: Error?, failure: FailedRequest?, requestType: String?, online: Bool?) -> MapInput {
        MapInput(source: source, platformCode: platformCode(error), httpStatus: httpStatus(error, failure),
                 context: MapContext(requestType: requestType, fatal: true, online: online))
    }

    /// Developer message of an AVFoundation error (never shown to end users).
    public static func messageOf(_ error: Error?, _ failure: FailedRequest?) -> String {
        let errors = chain(error)
        var base = errors.map { "\($0.domain) \($0.code)" }.joined(separator: " ← ")
        if base.isEmpty { base = "AVPlayerItem failed" }
        if let first = errors.first { base += ": \(first.localizedDescription)" }
        if let failure {
            base += " (\(failure.comment ?? "\(failure.domain) \(failure.statusCode)")\(failure.url.map { " \($0)" } ?? ""))"
        }
        return base
    }
}
#endif
