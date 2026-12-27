// swift-tools-version: 6.0
// OpenPlayer Apple packages (plan.md §9: SwiftPM; APPLE track layout).
// - OpenPlayerSchema: Codable types generated from schemas/ (G0.7). Sources/OpenPlayerSchema/Generated is GENERATED;
//   regenerate it with `node tools/schema-tools/src/cli.mjs generate`.
// - OpenPlayerCore: the spec logic without AVFoundation (Swift port of the TypeScript reference core and of the Kotlin
//   port, APPLE-1): configuration, macros, guards, the state machine, the engine contract, the overlay scheduler, DRM,
//   errors, the player facade, and the scripted engine and network mock used by conformance agents.
// - OpenPlayerAVFoundation: the AVPlayer engine (APPLE-1); empty where AVFoundation does not exist.
// - OpenPlayerConformanceHarness: the harness side of the conformance protocol (§S19.2), shared by the agents.
// - openplayer-conformance-agent: the Swift reference agent (scripted engine, any OS with Swift).
// - openplayer-conformance-agent-avfoundation: the product agent with the AVPlayer engine (macOS; real media).
// Swift 6 language mode (strict concurrency) for every target.
import PackageDescription

let package = Package(
    name: "OpenPlayer",
    platforms: [
        .iOS(.v16),
        .tvOS(.v16),
        .macOS(.v13),
        .visionOS(.v1),
    ],
    products: [
        .library(name: "OpenPlayerSchema", targets: ["OpenPlayerSchema"]),
        .library(name: "OpenPlayerCore", targets: ["OpenPlayerCore"]),
        .library(name: "OpenPlayerAVFoundation", targets: ["OpenPlayerAVFoundation"]),
        .library(name: "OpenPlayerKit", targets: ["OpenPlayerCore", "OpenPlayerAVFoundation"]),
        .library(name: "OpenPlayerConformanceHarness", targets: ["OpenPlayerConformanceHarness"]),
        .executable(name: "openplayer-conformance-agent", targets: ["OpenPlayerConformanceAgent"]),
        .executable(name: "openplayer-conformance-agent-avfoundation", targets: ["OpenPlayerConformanceAgentAVFoundation"]),
    ],
    dependencies: [
        // Ed25519 and P-256 (JWS verification, §S4.3) where CryptoKit does not exist (Linux, Windows). Apple builds use
        // CryptoKit and do not build this package.
        .package(url: "https://github.com/apple/swift-crypto.git", exact: "5.4.0"),
    ],
    targets: [
        .target(
            name: "OpenPlayerSchema",
            path: "Sources/OpenPlayerSchema"
        ),
        .target(
            name: "OpenPlayerCore",
            dependencies: [
                "OpenPlayerSchema",
                .product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.linux, .windows, .android, .openbsd])),
            ],
            path: "Sources/OpenPlayerCore"
        ),
        .target(
            name: "OpenPlayerAVFoundation",
            dependencies: ["OpenPlayerCore"],
            path: "Sources/OpenPlayerAVFoundation"
        ),
        .target(
            name: "OpenPlayerConformanceHarness",
            dependencies: ["OpenPlayerCore", "OpenPlayerSchema"],
            path: "Sources/OpenPlayerConformanceHarness"
        ),
        .executableTarget(
            name: "OpenPlayerConformanceAgent",
            dependencies: ["OpenPlayerConformanceHarness", "OpenPlayerCore"],
            path: "Sources/OpenPlayerConformanceAgent"
        ),
        .executableTarget(
            name: "OpenPlayerConformanceAgentAVFoundation",
            dependencies: ["OpenPlayerConformanceHarness", "OpenPlayerAVFoundation", "OpenPlayerCore"],
            path: "Sources/OpenPlayerConformanceAgentAVFoundation"
        ),
        .testTarget(
            name: "OpenPlayerSchemaTests",
            dependencies: ["OpenPlayerSchema"],
            path: "Tests/OpenPlayerSchemaTests"
        ),
        .testTarget(
            name: "OpenPlayerCoreTests",
            dependencies: ["OpenPlayerCore", "OpenPlayerConformanceHarness"],
            path: "Tests/OpenPlayerCoreTests"
        ),
    ]
)
