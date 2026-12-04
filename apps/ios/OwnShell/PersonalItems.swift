import OwnShellKit
import Security
import SwiftUI
import UniformTypeIdentifiers

/// The person's own hosts and keys on this phone, not shared with any team. They use the same
/// fields as team items, so terminal, files and Docker work on both. Kept in the Keychain, only
/// on this device and only while it is unlocked.
enum PersonalItems {
    static let prefix = "local-"
    private static let service = "com.ownshell.ios.personal"
    private static let account = "items"

    static func load() -> [TeamProtocol.Item] {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account, kSecReturnData as String: true]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data,
              let list = (try? JSONValue.parse(data))?.array else { return [] }
        return list.compactMap { value in
            guard let kind = value["kind"]?.string, let id = value["id"]?.string, let fields = value["fields"] else { return nil }
            return TeamProtocol.Item(kind: kind, id: id, updatedAt: value["updatedAt"]?.int ?? 0, fields: fields)
        }
    }

    static func save(_ items: [TeamProtocol.Item]) {
        let list = JSONValue.array(items.map { .object(["kind": .string($0.kind), "id": .string($0.id), "updatedAt": .int($0.updatedAt), "fields": $0.fields]) })
        guard let data = try? JSONEncoder().encode(list) else { return }
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        let update: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        if SecItemUpdate(base as CFDictionary, update as CFDictionary) == errSecItemNotFound {
            SecItemAdd(base.merging(update) { $1 } as CFDictionary, nil)
        }
    }

    static func clear() {
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service] as CFDictionary)
    }
}

extension TeamProtocol.Item {
    var isPersonal: Bool { id.hasPrefix(PersonalItems.prefix) }
}

/// Add or change one of the person's own hosts.
struct HostForm: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let existing: TeamProtocol.Item?
    @State private var label = ""
    @State private var hostname = ""
    @State private var port = "22"
    @State private var username = ""
    @State private var useKey = false
    @State private var password = ""
    @State private var keyID = ""
    @State private var jumpID = ""

    private var keys: [TeamProtocol.Item] { model.items.filter { $0.kind == "key" } }
    private var jumpHosts: [TeamProtocol.Item] { model.items.filter { $0.kind == "host" && $0.id != existing?.id } }
    private var valid: Bool {
        !hostname.trimmingCharacters(in: .whitespaces).isEmpty && !username.trimmingCharacters(in: .whitespaces).isEmpty
            && (Int(port).map { (1...65535).contains($0) } ?? false) && (!useKey || !keyID.isEmpty)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("field.label", text: $label).accessibilityIdentifier("hostLabel")
                    TextField("field.hostname", text: $hostname).accessibilityIdentifier("hostHostname")
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("field.port", text: $port).accessibilityIdentifier("hostPort").keyboardType(.numberPad)
                    TextField("field.username", text: $username).accessibilityIdentifier("hostUsername")
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                Section {
                    Picker("form.auth", selection: $useKey) {
                        Text("form.authPassword").tag(false)
                        Text("form.authKey").tag(true)
                    }
                    .pickerStyle(.segmented)
                    if useKey {
                        Picker("form.key", selection: $keyID) {
                            Text("form.choose").tag("")
                            ForEach(keys) { Text($0.title).tag($0.id) }
                        }
                        .accessibilityIdentifier("hostKey")
                        if keys.isEmpty { Text("form.noKeys").font(.footnote).foregroundStyle(.secondary) }
                    } else {
                        SecureField("field.password", text: $password).accessibilityIdentifier("hostPassword")
                    }
                }
                Section {
                    Picker("form.jumpHost", selection: $jumpID) {
                        Text("form.none").tag("")
                        ForEach(jumpHosts) { Text($0.title).tag($0.id) }
                    }
                    .accessibilityIdentifier("hostJump")
                } footer: {
                    Text("form.jumpHostHint")
                }
            }
            .navigationTitle(existing == nil ? "form.newHost" : "form.editHost")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("common.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("form.save") { save() }.disabled(!valid).accessibilityIdentifier("hostSave") }
            }
            .onAppear(perform: fill)
        }
    }

    private func fill() {
        guard let item = existing else { return }
        label = item.field("label")
        hostname = item.field("hostname")
        port = item.field("port")
        username = item.field("username")
        useKey = item.field("auth_type") == "key"
        password = item.field("password")
        keyID = item.field("key_id")
        jumpID = item.field("jump_host_id")
    }

    private func save() {
        let host = hostname.trimmingCharacters(in: .whitespaces)
        var fields: [String: JSONValue] = [
            "label": .string(label.trimmingCharacters(in: .whitespaces).isEmpty ? host : label.trimmingCharacters(in: .whitespaces)),
            "hostname": .string(host),
            "port": .int(Int64(port) ?? 22),
            "username": .string(username.trimmingCharacters(in: .whitespaces)),
            "auth_type": .string(useKey ? "key" : "password"),
            "connection_type": .string("ssh"),
            "jump_host_id": jumpID.isEmpty ? .null : .string(jumpID),
        ]
        if useKey { fields["key_id"] = .string(keyID) } else { fields["password"] = .string(password) }
        model.savePersonal(kind: "host", id: existing?.id, fields: fields)
        dismiss()
    }
}

/// Add or change one of the person's own private keys (pasted or from a file).
struct KeyForm: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let existing: TeamProtocol.Item?
    @State private var label = ""
    @State private var privateKey = ""
    @State private var passphrase = ""
    @State private var importing = false
    @State private var problem: LocalizedStringResource?

    private var valid: Bool { !label.trimmingCharacters(in: .whitespaces).isEmpty && privateKey.contains("PRIVATE KEY") }
    /// A pasted .pub line: the most common mix-up, worth naming.
    private var isPublicKey: Bool { ["ssh-", "ecdsa-", "sk-"].contains { privateKey.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix($0) } }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("field.label", text: $label).accessibilityIdentifier("keyLabel")
                }
                Section {
                    TextEditor(text: $privateKey)
                        .font(.footnote.monospaced())
                        .frame(minHeight: 120)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("keyText")
                    Button("form.importKey", systemImage: "doc") { importing = true }
                } header: {
                    Text("form.privateKey")
                } footer: {
                    if isPublicKey {
                        Text("form.publicKeyPasted").foregroundStyle(.red)
                    } else {
                        Text("form.keyFormats")
                    }
                }
                Section {
                    SecureField("field.passphrase", text: $passphrase).accessibilityIdentifier("keyPassphrase")
                }
                if let problem { Section { Text(problem).foregroundStyle(.red) } }
            }
            .navigationTitle(existing == nil ? "form.newKey" : "form.editKey")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("common.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("form.save") { save() }.disabled(!valid).accessibilityIdentifier("keySave") }
            }
            .fileImporter(isPresented: $importing, allowedContentTypes: [.item]) { result in
                guard case .success(let url) = result else { return }
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                // Key files are small; anything large is not a key.
                if let data = try? Data(contentsOf: url), data.count < 64_000, let text = String(data: data, encoding: .utf8), text.contains("PRIVATE KEY") {
                    privateKey = text
                    if label.isEmpty { label = url.deletingPathExtension().lastPathComponent }
                    problem = nil
                } else {
                    problem = "form.notAKey"
                }
            }
            .onAppear {
                guard let item = existing else { return }
                label = item.field("label")
                privateKey = item.field("private_key")
                passphrase = item.field("passphrase")
            }
        }
    }

    private func save() {
        model.savePersonal(kind: "key", id: existing?.id, fields: [
            "label": .string(label.trimmingCharacters(in: .whitespaces)),
            "private_key": .string(privateKey.trimmingCharacters(in: .whitespacesAndNewlines) + "\n"),
            "passphrase": passphrase.isEmpty ? .null : .string(passphrase),
        ])
        dismiss()
    }
}
