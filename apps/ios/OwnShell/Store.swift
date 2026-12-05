import Foundation
import OwnShellKit
import Security

/// Device keys and team settings live in the Keychain, only on this device and only while it
/// is unlocked. The last server response is cached for offline use: it is encrypted and signed,
/// so the file alone reveals nothing.
enum Store {
    private static let service = "com.ownshell.ios.team"
    private static let account = "team-config"

    static func loadConfig() -> TeamConfig? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account, kSecReturnData as String: true]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(TeamConfig.self, from: data)
    }

    static func saveConfig(_ config: TeamConfig) throws {
        let data = try JSONEncoder().encode(config)
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        let update: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        var status = SecItemUpdate(base as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(base.merging(update) { $1 } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    private static var cacheURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("team-cache.json")
    }

    static func loadCache() -> JSONValue? {
        (try? Data(contentsOf: cacheURL)).flatMap { try? JSONValue.parse($0) }
    }

    static func saveCache(_ raw: JSONValue) {
        guard let data = try? JSONEncoder().encode(raw) else { return }
        try? FileManager.default.createDirectory(at: cacheURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: cacheURL, options: [.atomic, .completeFileProtection])
    }

    static func clear() {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        SecItemDelete(query as CFDictionary)
        try? FileManager.default.removeItem(at: cacheURL)
        HostKeys.clearTeam()
    }
}
