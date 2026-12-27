import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import OpenPlayerCore

/// Command-line options shared by the Swift conformance agents.
public struct AgentOptions: Sendable {
    /// ws://host:port/agent of the runner.
    public var runnerUrl: String
    /// The repository's schemas/ directory.
    public var schemasDir: URL
    /// conformance/bundle/ (bundle:// documents).
    public var bundleDir: URL?
    /// Exit when the runner closes the connection (instead of reconnecting).
    public var once: Bool
    public var verbose: Bool
    /// The media origin of real-media runs (requests to it that no mock answers go to the network).
    public var mediaOrigin: String?

    public static let usage = "usage: <agent> --runner ws://127.0.0.1:7700/agent [--repo <dir>] [--schemas <dir>] [--media <origin>] [--once] [--verbose]"

    /// Parses `--runner`, `--repo`, `--schemas`, `--media`, `--once`, `--verbose` (OP_RUNNER_URL and OPENPLAYER_REPO_ROOT
    /// as fallbacks); nil after printing the usage for `--help`.
    public static func parse(_ args: [String]) -> AgentOptions? {
        func arg(_ name: String) -> String? {
            guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
            return args[i + 1]
        }
        if args.contains("--help") || args.contains("-h") {
            print(usage)
            return nil
        }
        let env = ProcessInfo.processInfo.environment
        let runner = arg("--runner") ?? env["OP_RUNNER_URL"] ?? "ws://localhost:7700/agent"
        let repo = arg("--repo").map { URL(fileURLWithPath: $0) } ?? env["OPENPLAYER_REPO_ROOT"].map { URL(fileURLWithPath: $0) } ?? findRepoRoot()
        let schemas = arg("--schemas").map { URL(fileURLWithPath: $0) } ?? repo.appendingPathComponent("schemas")
        return AgentOptions(runnerUrl: runner, schemasDir: schemas, bundleDir: repo.appendingPathComponent("conformance").appendingPathComponent("bundle"),
                            once: args.contains("--once"), verbose: args.contains("--verbose"), mediaOrigin: arg("--media"))
    }

    /// The nearest ancestor of the working directory (then of the executable) that contains schemas/ and conformance/.
    public static func findRepoRoot() -> URL {
        let fm = FileManager.default
        func search(_ start: URL) -> URL? {
            var dir = start.standardizedFileURL
            for _ in 0..<32 {
                var isDir: ObjCBool = false
                let s = fm.fileExists(atPath: dir.appendingPathComponent("schemas").path, isDirectory: &isDir) && isDir.boolValue
                var isDir2: ObjCBool = false
                let c = fm.fileExists(atPath: dir.appendingPathComponent("conformance").path, isDirectory: &isDir2) && isDir2.boolValue
                if s && c { return dir }
                let parent = dir.deletingLastPathComponent()
                if parent.path == dir.path { return nil }
                dir = parent
            }
            return nil
        }
        let cwd = URL(fileURLWithPath: fm.currentDirectoryPath)
        if let r = search(cwd) { return r }
        if let exe = CommandLine.arguments.first, let r = search(URL(fileURLWithPath: exe).deletingLastPathComponent()) { return r }
        return cwd
    }
}

/// Writes one line to standard error.
public func agentLog(_ line: String) {
    FileHandle.standardError.write(Data((line + "\n").utf8))
}

/// Serialises outgoing frames: one `send` at a time, in the order the harness produced them.
@MainActor
private final class FrameSender {
    private let task: URLSessionWebSocketTask
    private var queue: [String] = []
    private var head = 0
    private var draining = false
    private let verbose: Bool

    init(_ task: URLSessionWebSocketTask, verbose: Bool) {
        self.task = task
        self.verbose = verbose
    }

    func send(_ text: String) {
        queue.append(text)
        if draining { return }
        draining = true
        Task { @MainActor in await self.drain() }
    }

    private func drain() async {
        while head < queue.count {
            let t = queue[head]
            head += 1
            do {
                try await task.send(.string(t))
            } catch {
                if verbose { agentLog("[agent] send failed: \(error)") }
            }
        }
        queue.removeAll()
        head = 0
        draining = false
    }
}

/// The conformance agents' main loop (§S19.2): connects to the runner as a WebSocket client (URLSessionWebSocketTask,
/// which swift-corelibs-foundation implements on Linux and Windows too), answers the harness protocol with
/// ``HarnessAgent`` and reconnects with a 1 s → 10 s backoff when the connection drops (unless `--once`).
@MainActor
public enum AgentRunner {
    public static func run(platform: AgentPlatform, options: AgentOptions, http: MockHttp = MockHttp()) async -> Never {
        let bundleDir = options.bundleDir
        let resources = AgentResources.load(FileTree(options.schemasDir)) { rel in
            guard let dir = bundleDir, let data = FileManager.default.contents(atPath: dir.appendingPathComponent(rel).path) else { return nil }
            return String(decoding: data, as: UTF8.self)
        }
        for p in resources.problems { agentLog("[agent] warning: \(p)") }
        guard let url = URL(string: options.runnerUrl) else {
            agentLog("[agent] invalid runner URL \(options.runnerUrl)")
            exit(2)
        }
        var backoff: UInt64 = 1000
        while true {
            let connected = await connectOnce(url, resources: resources, platform: platform, options: options, http: http)
            if connected {
                backoff = 1000
                if options.once {
                    agentLog("[agent] connection closed")
                    exit(0)
                }
            } else if options.once {
                agentLog("[agent] cannot connect to \(options.runnerUrl)")
                exit(2)
            }
            try? await Task.sleep(nanoseconds: backoff * 1_000_000)
            backoff = min(backoff * 2, 10000)
        }
    }

    /// One connection: true when the runner talked to the agent before the connection closed.
    private static func connectOnce(_ url: URL, resources: AgentResources, platform: AgentPlatform, options: AgentOptions, http: MockHttp) async -> Bool {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 3600
        config.timeoutIntervalForResource = 7 * 24 * 3600
        let session = URLSession(configuration: config)
        let task = session.webSocketTask(with: url)
        task.maximumMessageSize = 64 << 20
        task.resume()
        let sender = FrameSender(task, verbose: options.verbose)
        let agent = HarnessAgent(resources: resources, send: { msg in sender.send(JSON.object(msg).stringify()) }, platform: platform, verbose: options.verbose,
                                 http: http)
        var received = false
        while true {
            let message: URLSessionWebSocketTask.Message
            do {
                message = try await task.receive()
            } catch {
                if options.verbose || received { agentLog("[agent] \(received ? "connection closed" : "connection failed"): \(error)") }
                break
            }
            if !received {
                received = true
                agentLog("[agent] connected to \(options.runnerUrl)")
            }
            switch message {
            case .string(let text): agent.receive(text)
            case .data(let data): agent.receive(String(decoding: data, as: UTF8.self))
            @unknown default: break
            }
        }
        await agent.shutdown()
        task.cancel(with: .normalClosure, reason: nil)
        session.invalidateAndCancel()
        return received
    }
}
