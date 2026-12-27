#if canImport(AVFoundation) && !os(watchOS)
import AVFoundation
import Foundation
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// A weak reference that crosses into the `@Sendable` callbacks of AVFoundation (KVO, notifications, completion handlers)
/// and is read only on the main actor.
final class WeakRef<T: AnyObject>: @unchecked Sendable {
    weak var value: T?
    init(_ value: T) { self.value = value }
}

/// Runs `fn` on the main actor on a later turn of the main queue. AVFoundation calls observers on any thread, and some of
/// them synchronously inside the engine's own calls (a KVO change while the engine sets a property): every callback goes
/// through here, so the engine handles it after its own call returned, in arrival order (the main queue is FIFO).
func onMainQueue(_ fn: @escaping @MainActor @Sendable () -> Void) {
    DispatchQueue.main.async {
        MainActor.assumeIsolated { fn() }
    }
}

extension CMTime {
    /// Seconds of a numeric, finite time; nil for invalid, indefinite and infinite times.
    var finiteSeconds: Double? {
        guard isNumeric else { return nil }
        let s = seconds
        return s.isFinite ? s : nil
    }

    /// A time in seconds at millisecond precision or better.
    static func at(_ seconds: Double) -> CMTime { CMTime(seconds: seconds, preferredTimescale: 90_000) }
}

/// A media view whose backing layer is an `AVPlayerLayer`: what ``AVPlayerEngine`` attaches its player to
/// (``OpenPlayerCore/DisplayService/mediaView()`` returns one, or a bare `AVPlayerLayer`).
@MainActor
public protocol PlayerLayerHost: AnyObject {
    var playerLayer: AVPlayerLayer { get }
}

#if canImport(UIKit)
/// A UIKit view backed by an `AVPlayerLayer` (iOS, iPadOS, tvOS, visionOS).
public final class PlayerLayerView: UIView, PlayerLayerHost {
    public override class var layerClass: AnyClass { AVPlayerLayer.self }

    // The layer class above makes the backing layer an AVPlayerLayer.
    // swiftlint:disable:next force_cast
    public var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
}
#elseif canImport(AppKit)
/// An AppKit view hosting an `AVPlayerLayer` (macOS): a layer-hosting view whose layer is the player layer.
public final class PlayerLayerView: NSView, PlayerLayerHost {
    public let playerLayer = AVPlayerLayer()

    public override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        layer = playerLayer
        wantsLayer = true
    }

    public required init?(coder: NSCoder) {
        super.init(coder: coder)
        layer = playerLayer
        wantsLayer = true
    }
}
#endif
#endif
