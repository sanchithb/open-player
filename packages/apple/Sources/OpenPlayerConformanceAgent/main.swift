// openplayer-conformance-agent — the Swift reference conformance agent (§S19.2, APPLE-1).
//
//   openplayer-conformance-agent --runner ws://127.0.0.1:7711/agent [--repo <dir>] [--schemas <dir>] [--once] [--verbose]
//
// Connects to the runner as a WebSocket client, answers the harness protocol with the shared harness
// (OpenPlayerConformanceHarness) over the OpenPlayerCore player facade, its scripted engine and its mocked network service.
// kind "reference", platform "ios" (family apple, form factor mobile, model swift-reference): it runs on Windows, Linux and
// macOS, needs no device and plays no media. Its capability matrix is conformance/capabilities/swift-reference.json.
import Foundation
import OpenPlayerConformanceHarness
import OpenPlayerCore

/// The Swift reference agent's platform: platform ios, family apple (the Swift package family), form factor mobile; the
/// host is not an iPhone, so os and model say what it is. Scripted engine only (no product engines).
@MainActor
final class ReferencePlatform: AgentPlatform {
    /// Package coordinate reported by agent.hello; selects conformance/capabilities/swift-reference.json.
    static let agentPackage = "OpenPlayer/openplayer-conformance-agent"
    static let agentVersion = "0.0.0"

    let kind = "reference"
    let packageName = ReferencePlatform.agentPackage
    let version = ReferencePlatform.agentVersion
    let device: DeviceInfo
    let productEngines: [String] = []
    let productCapabilities: [String] = []
    let crypto: CryptoService = SystemCrypto()
    private let bundleDir: URL?

    init(bundleDir: URL?) {
        self.bundleDir = bundleDir
        let v = ProcessInfo.processInfo.operatingSystemVersion
        let osVersion = "\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)"
        device = DeviceInfo(platform: "ios", family: "apple", formFactor: "mobile", deviceClass: "mid", os: Self.hostOS, osVersion: osVersion,
                            model: "swift-reference", manufacturer: "OpenPlayer", locale: "en-US", timezone: "UTC", runtime: "swift-\(Self.hostOS)")
    }

    var model: String { device.model ?? "swift-reference" }
    var osVersion: String { "swift-\(Self.hostOS)-\(device.osVersion ?? "0")" }

    func bundle(_ path: String) -> String? {
        guard let dir = bundleDir, let data = FileManager.default.contents(atPath: dir.appendingPathComponent(path).path) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    static var hostOS: String {
        #if os(Windows)
        return "windows"
        #elseif os(Linux)
        return "linux"
        #elseif os(macOS)
        return "macos"
        #else
        return "unknown"
        #endif
    }
}

guard let options = AgentOptions.parse(CommandLine.arguments) else { exit(0) }

Task { @MainActor in
    await AgentRunner.run(platform: ReferencePlatform(bundleDir: options.bundleDir), options: options)
}
dispatchMain()
