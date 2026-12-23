// swift-tools-version: 6.0
// OpenPlayer Apple packages (plan.md §9: SwiftPM).
// OpenPlayerSchema: Codable types generated from schemas/ (G0.7). Sources/OpenPlayerSchema/Generated
// is GENERATED; regenerate it with `node tools/schema-tools/src/cli.mjs generate`.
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
    ],
    targets: [
        .target(
            name: "OpenPlayerSchema",
            path: "Sources/OpenPlayerSchema"
        ),
        .testTarget(
            name: "OpenPlayerSchemaTests",
            dependencies: ["OpenPlayerSchema"],
            path: "Tests/OpenPlayerSchemaTests"
        ),
    ]
)
