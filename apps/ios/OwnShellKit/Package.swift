// swift-tools-version: 6.0
// Team server protocol for the OwnShell iOS app: the same bytes, keys and checks as
// packages/sync-protocol (TypeScript). Tested against vectors made by the desktop code.
import PackageDescription

let package = Package(
    name: "OwnShellKit",
    platforms: [.iOS(.v17), .macOS(.v15)],
    products: [
        .library(name: "OwnShellKit", targets: ["OwnShellKit"]),
        .library(name: "OwnShellSSH", targets: ["OwnShellSSH"]),
    ],
    dependencies: [
        .package(url: "https://github.com/orlandos-nl/Citadel.git", exact: "0.12.1"),
        .package(url: "https://github.com/migueldeicaza/SwiftTerm.git", exact: "1.21.0"),
        // Includes the fix for server-initiated shutdown after 0.1.8.
        .package(url: "https://github.com/wiedymi/swift-mosh.git", revision: "966bd6fc9c7e4a7cf0ff514e313ca1e456e45494"),
    ],
    targets: [
        .target(name: "OwnShellKit"),
        // SSH sessions (Citadel on SwiftNIO SSH) and the terminal view (SwiftTerm).
        .target(name: "OwnShellSSH", dependencies: [
            .product(name: "Citadel", package: "Citadel"),
            .product(name: "MoshCore", package: "swift-mosh"),
            .product(name: "MoshBootstrap", package: "swift-mosh"),
            .product(name: "SwiftTerm", package: "SwiftTerm", condition: .when(platforms: [.iOS])),
        ]),
        .testTarget(name: "OwnShellSSHTests", dependencies: ["OwnShellSSH"]),
        .testTarget(name: "OwnShellKitTests", dependencies: ["OwnShellKit"], resources: [.copy("vectors.json")]),
    ],
    swiftLanguageModes: [.v5]
)
