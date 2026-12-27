import Foundation
import OwnShellKit
import Security

/// Device-only values use separate accounts so leaving a team clears all its local records.
struct LocalRecord<Value: Codable> {
    let account: String
    let service: String

    init(_ account: String, service: String) {
        self.account = account
        self.service = service
    }

    init(_ account: String, host: TeamProtocol.Item? = nil) {
        self.account = account + (host.map { "." + $0.id } ?? "")
        service = host?.isPersonal == false ? Store.service : PersonalItems.service
    }

    private var query: [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: account]
    }

    var exists: Bool { SecItemCopyMatching(query as CFDictionary, nil) != errSecItemNotFound }

    func load() throws -> Value? {
        var request = query
        request[kSecReturnData] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        return try JSONDecoder().decode(Value.self, from: data)
    }

    func save(_ value: Value?) throws {
        let request = query
        var status: OSStatus
        if value == nil {
            status = SecItemDelete(request as CFDictionary)
            if status == errSecItemNotFound { return }
        } else {
            let update: [CFString: Any] = [kSecValueData: try JSONEncoder().encode(value),
                                         kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
            status = SecItemUpdate(request as CFDictionary, update as CFDictionary)
            if status == errSecItemNotFound {
                status = SecItemAdd(request.merging(update) { $1 } as CFDictionary, nil)
            }
        }
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }
}
