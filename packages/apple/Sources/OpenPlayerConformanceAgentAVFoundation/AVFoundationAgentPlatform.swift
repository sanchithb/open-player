#if canImport(AVFoundation) && os(macOS)
import AppKit
import AVFoundation
import Foundation
import OpenPlayerAVFoundation
import OpenPlayerConformanceHarness
import OpenPlayerCore

/// The AVFoundation product agent's platform (§S19.2, APPLE-1): platform macos, family apple, form factor desktop, the
/// Mac's model and OS; product engine AVPlayer (real media, §S19.3) next to the harness's scripted engine; the §S5 flags
/// of the AVPlayer engine; one player view per real-media player in the agent's window. The agent holds a
/// user-initiated, latency-critical activity, so App Nap does not throttle its timers while real media plays in real
/// time; with `verbose` the AVPlayer engine's trace goes to standard error.
@MainActor
final class AVFoundationAgentPlatform: AgentPlatform {
    /// The product package this agent proves (the OpenPlayerKit Swift package).
    static let agentPackage = "OpenPlayer/OpenPlayerKit"
    static let agentVersion = "0.0.0"

    let kind = "product"
    let packageName = AVFoundationAgentPlatform.agentPackage
    let version = AVFoundationAgentPlatform.agentVersion
    let device: DeviceInfo
    let model: String
    let osVersion: String
    let productEngines = [AVPlayerEngine.engineId]
    let productCapabilities: [String]
    let crypto: CryptoService = SystemCrypto()
    /// The agent's network service (net.mock, with the media origin passed to the network).
    let http: MockHttp
    private let window: NSWindow
    private let bundleDir: URL?
    private let engineOptions: AVPlayerEngineOptions
    /// The App Nap opt-out, held for the agent's lifetime.
    private let activity: NSObjectProtocol

    init(bundleDir: URL?, mediaOrigin: String?, verbose: Bool) {
        self.bundleDir = bundleDir
        activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .latencyCritical], reason: "OpenPlayer conformance agent: real-time playback")
        var trace: (@MainActor @Sendable (String) -> Void)?
        if verbose {
            trace = { message in agentLog("[avplayer] \(message)") }
        }
        engineOptions = AVPlayerEngineOptions(trace: trace)
        let v = ProcessInfo.processInfo.operatingSystemVersion
        let os = "\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)"
        let hardware = Self.hardwareModel()
        model = hardware
        osVersion = "macos-\(os)"
        device = DeviceInfo(
            platform: "macos", family: "apple", formFactor: "desktop", deviceClass: "high", os: "macos", osVersion: os, model: hardware,
            manufacturer: "Apple", locale: Locale.current.identifier.replacingOccurrences(of: "_", with: "-"), timezone: TimeZone.current.identifier,
            devicePixelRatio: Double(NSScreen.main?.backingScaleFactor ?? 1), runtime: "macos-\(os)"
        )
        productCapabilities = ["realMedia", "format:hls", "format:progressive", "engineFormat:avplayer.hls", "engineFormat:avplayer.progressive"]
            + AVPlayerEngine.engineCapabilities.names()
        http = MediaHttp(origins: mediaOrigin.map { [$0] } ?? [])
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 960, height: 540), styleMask: [.titled], backing: .buffered, defer: false)
        window.title = "OpenPlayer conformance agent (AVFoundation)"
        window.isReleasedWhenClosed = false
        window.orderFrontRegardless()
    }

    func engines(_ engine: String?) -> [EngineFactory] { [AVPlayerEngineFactory(options: engineOptions)] }

    func productDisplay(_ view: HarnessViewSpec) async throws -> ProductDisplay? {
        guard let content = window.contentView else { return nil }
        return MacDisplay(container: content, view: view)
    }

    func productHttp(_ mock: MockHttp) -> HttpService { mock }

    func bundle(_ path: String) -> String? {
        guard let dir = bundleDir, let data = FileManager.default.contents(atPath: dir.appendingPathComponent(path).path) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    /// hw.model of the Mac (e.g. Mac14,2).
    static func hardwareModel() -> String {
        var size = 0
        guard sysctlbyname("hw.model", nil, &size, nil, 0) == 0, size > 0 else { return "mac" }
        var buffer = [UInt8](repeating: 0, count: size)
        guard sysctlbyname("hw.model", &buffer, &size, nil, 0) == 0 else { return "mac" }
        return String(decoding: buffer.prefix { $0 != 0 }, as: UTF8.self)
    }
}

/// The view of a real-media player: a ``PlayerLayerView`` of the harness view size (points) in the agent's window, with
/// the video gravity of the harness scaling (contain → resizeAspect, cover → resizeAspectFill, fill → resize).
/// view.resize sets the new size and reports it.
@MainActor
final class MacDisplay: ProductDisplay {
    private let view: PlayerLayerView
    private var size: Size
    private var listeners: [(Int, @MainActor (Size) -> Void)] = []
    private var nextListener = 0
    let overlayScopes = ["player", "app"]

    init(container: NSView, view spec: HarnessViewSpec) {
        size = Size(spec.width, spec.height)
        view = PlayerLayerView(frame: NSRect(x: 0, y: 0, width: spec.width, height: spec.height))
        switch spec.scaling {
        case "cover": view.playerLayer.videoGravity = .resizeAspectFill
        case "fill": view.playerLayer.videoGravity = .resize
        default: view.playerLayer.videoGravity = .resizeAspect
        }
        container.addSubview(view)
    }

    func mediaView() -> AnyObject? { view }

    func viewSize() -> Size { size }

    func onViewResize(_ cb: @escaping @MainActor (Size) -> Void) -> @MainActor () -> Void {
        let id = nextListener
        nextListener += 1
        listeners.append((id, cb))
        return { [weak self] in self?.listeners.removeAll { $0.0 == id } }
    }

    func resizeView(_ width: Double, _ height: Double) async {
        view.setFrameSize(NSSize(width: width, height: height))
        size = Size(width, height)
        for (_, cb) in listeners { cb(size) }
    }

    func release() {
        view.removeFromSuperview()
    }
}

/// The agent's network service: `net.mock` routes; a request no route answers goes to the network when it is for the
/// media server (licence and key requests of real-media vectors), otherwise it fails with a network error. Every
/// request is captured. AVPlayer's own requests do not use it; the runner sees them in the media server's log.
final class MediaHttp: MockHttp {
    private let origins: [String]

    init(origins: [String]) {
        self.origins = origins
        super.init()
    }

    override func passThrough(_ req: HttpRequest) async throws -> HttpResponse? {
        guard origins.contains(where: { req.url.hasPrefix($0) }), let url = URL(string: req.url) else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = req.method
        for (name, value) in req.headers { request.setValue(value, forHTTPHeaderField: name) }
        if let body = req.body { request.httpBody = Data(body) }
        if let ms = req.timeoutMs, ms > 0 { request.timeoutInterval = ms / 1000 }
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw HttpError("network", "\(req.method) \(req.url): not an HTTP response") }
            var headers = StringMap()
            for (key, value) in http.allHeaderFields {
                if let name = key as? String { headers[name.lowercased()] = "\(value)" }
            }
            return HttpResponse(status: http.statusCode, url: http.url?.absoluteString ?? req.url, headers: headers, body: [UInt8](data))
        } catch let e as HttpError {
            throw e
        } catch {
            throw HttpError("network", "\(req.method) \(req.url): \(error.localizedDescription)")
        }
    }
}
#endif
