// swift-tools-version: 5.10
// Team server protocol for the OwnShell iOS app: the same bytes, keys and checks as
// packages/sync-protocol (TypeScript). Tested against vectors made by the desktop code.
import PackageDescription

let package = Package(
    name: "OwnShellKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "OwnShellKit", targets: ["OwnShellKit"])],
    targets: [
        .target(name: "OwnShellKit"),
        .testTarget(name: "OwnShellKitTests", dependencies: ["OwnShellKit"], resources: [.copy("vectors.json")]),
    ]
)
