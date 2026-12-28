// openplayer-conformance-agent-avfoundation — the product conformance agent of the Apple package (APPLE-1): the harness of
// OpenPlayerConformanceHarness over the OpenPlayerCore facade with the AVPlayer engine (OpenPlayerAVFoundation) for real
// media, plus the scripted engine.
//
//   openplayer-conformance-agent-avfoundation --runner ws://127.0.0.1:7711/agent [--media http://127.0.0.1:8700] [--repo <dir>]
//                                             [--once] [--verbose]
//
// macOS only: it runs an AppKit application (an accessory app with one window holding the player views), whose main run
// loop serves the main actor and Core Animation. Elsewhere it exits with status 2. --verbose also prints the AVPlayer
// engine's trace (lines starting with [avplayer]: item and time-control status, layer readiness, access and error logs).
import Foundation
import OpenPlayerConformanceHarness

#if canImport(AVFoundation) && os(macOS)
import AppKit

guard let options = AgentOptions.parse(CommandLine.arguments) else { exit(0) }

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
Task { @MainActor in
    let platform = AVFoundationAgentPlatform(bundleDir: options.bundleDir, mediaOrigin: options.mediaOrigin, verbose: options.verbose)
    await AgentRunner.run(platform: platform, options: options, http: platform.http)
}
app.run()
#else
FileHandle.standardError.write(Data("openplayer-conformance-agent-avfoundation needs AVFoundation on macOS; use openplayer-conformance-agent elsewhere\n".utf8))
exit(2)
#endif
