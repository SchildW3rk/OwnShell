import OwnShellKit
import OwnShellSSH
import Security
import SwiftUI
import UniformTypeIdentifiers

/// The person's own hosts and keys on this phone, not shared with any team. They use the same
/// fields as team items, so terminal, files and Docker work on both. Kept in the Keychain, only
/// on this device and only while it is unlocked.
enum PersonalItems {
    static let prefix = "local-"
    static let service = "com.ownshell.ios.personal"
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

    static func save(_ items: [TeamProtocol.Item]) throws {
        let list = JSONValue.array(items.map { .object(["kind": .string($0.kind), "id": .string($0.id), "updatedAt": .int($0.updatedAt), "fields": $0.fields]) })
        try LocalRecord<JSONValue>(account, service: service).save(list)
    }

    static func clear() {
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service] as CFDictionary)
    }
}

extension TeamProtocol.Item {
    var isPersonal: Bool { id.hasPrefix(PersonalItems.prefix) }
    var isDeviceKey: Bool { kind == "key" && !field("device_key").isEmpty }
}

/// Add or change one of the person's own hosts.
struct HostForm: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let existing: TeamProtocol.Item?
    var imported: HostAddress?
    @State private var addingKey = false
    @State private var filled = false
    @State private var label = ""
    @State private var hostname = ""
    @State private var port = "22"
    @State private var username = ""
    @State private var useKey = false
    @State private var password = ""
    @State private var keyID = ""
    @State private var jumpID = ""
    @State private var storageError = false

    private var keys: [TeamProtocol.Item] { model.items.filter { $0.kind == "key" } }
    private var jumpHosts: [TeamProtocol.Item] { model.items.filter { $0.kind == "host" && $0.id != existing?.id } }
    private var valid: Bool {
        !hostname.trimmingCharacters(in: .whitespaces).isEmpty && !username.trimmingCharacters(in: .whitespaces).isEmpty
            && (Int(port).map { (1...65535).contains($0) } ?? false) && (!useKey || !keyID.isEmpty)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("detail.connection") {
                    LabeledContent("field.label") {
                        TextField("field.label", text: $label, prompt: Text(verbatim: "–")).accessibilityIdentifier("hostLabel")
                    }
                    LabeledContent("field.hostname") {
                        TextField("field.hostname", text: $hostname, prompt: Text(verbatim: "–")).accessibilityIdentifier("hostHostname")
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                    LabeledContent("field.port") {
                        TextField("field.port", text: $port, prompt: Text(verbatim: "–")).accessibilityIdentifier("hostPort").keyboardType(.numberPad)
                    }
                    LabeledContent("field.username") {
                        TextField("field.username", text: $username, prompt: Text(verbatim: "–")).accessibilityIdentifier("hostUsername")
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                }
                .multilineTextAlignment(.trailing)
                .listRowBackground(Shell.panel)
                Section("form.auth") {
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
                        Button("main.addKey", systemImage: "plus") { addingKey = true }
                    } else {
                        SecureField("field.password", text: $password).accessibilityIdentifier("hostPassword")
                    }
                }
                .listRowBackground(Shell.panel)
                Section {
                    Picker("form.jumpHost", selection: $jumpID) {
                        Text("form.none").tag("")
                        ForEach(jumpHosts) { Text($0.title).tag($0.id) }
                    }
                    .accessibilityIdentifier("hostJump")
                } footer: {
                    Text("form.jumpHostHint")
                }
                .listRowBackground(Shell.panel)
            }
            .shellForm()
            .navigationTitle(existing == nil ? "form.newHost" : "form.editHost")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("common.cancel", systemImage: "xmark") { dismiss() }.labelStyle(.iconOnly) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("form.save", systemImage: "checkmark") { save() }
                        .labelStyle(.iconOnly).buttonStyle(.borderedProminent).tint(Shell.orange)
                        .disabled(!valid).accessibilityIdentifier("hostSave")
                }
            }
            .onAppear(perform: fill)
            .sheet(isPresented: $addingKey) { KeyForm(existing: nil) }
            .alert("record.error", isPresented: $storageError) { Button("common.cancel", role: .cancel) {} }
        }
    }

    private func fill() {
        guard !filled else { return }
        filled = true
        if let imported {
            hostname = imported.host
            port = String(imported.port)
            username = imported.user
        }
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
            "connection_type": .string(existing?.filesOnly == true ? "sftp_only" : "ssh"),
            "jump_host_id": jumpID.isEmpty ? .null : .string(jumpID),
        ]
        if useKey { fields["key_id"] = .string(keyID) } else { fields["password"] = .string(password) }
        do {
            try model.savePersonal(kind: "host", id: existing?.id, fields: fields)
            dismiss()
        } catch { storageError = true }
    }
}

/// Add or change one of the person's own private keys (pasted or from a file).
struct KeyForm: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let existing: TeamProtocol.Item?
    @State private var label = ""
    @State private var filled = false
    @State private var privateKey = ""
    @State private var passphrase = ""
    @State private var importing = false
    @State private var problem: LocalizedStringResource?
    @State private var deviceKey = false
    @State private var created: String?
    @FocusState private var editingLabel: Bool

    private var valid: Bool {
        guard !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        return deviceKey ? DeviceSSHKey.available : privateKey.contains("PRIVATE KEY")
    }
    /// A pasted .pub line: the most common mix-up, worth naming.
    private var isPublicKey: Bool { ["ssh-", "ecdsa-", "sk-"].contains { privateKey.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix($0) } }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("field.label", text: $label).accessibilityIdentifier("keyLabel")
                        .focused($editingLabel)
                        .disabled(created != nil)
                    if existing == nil, created == nil {
                        Picker("enclave.method", selection: $deviceKey) {
                            Text("enclave.import").tag(false)
                            Text(verbatim: "Secure Enclave").tag(true)
                        }.pickerStyle(.segmented).accessibilityIdentifier("keyMethod")
                            .onChange(of: deviceKey) { _, _ in editingLabel = false; problem = nil }
                    }
                }
                .listRowBackground(Shell.panel)
                if deviceKey {
                    Section {
                        Label("enclave.heading", systemImage: "lock.shield").font(.headline).foregroundStyle(Shell.accent)
                        if let created {
                            FieldRow(label: "field.publicKey", value: created, secret: false, mono: true)
                            Text("enclave.install").font(.footnote).foregroundStyle(Shell.muted)
                        } else {
                            Text("enclave.info").foregroundStyle(Shell.muted)
                            if !DeviceSSHKey.available {
                                Text("enclave.unavailable").font(.footnote).foregroundStyle(Shell.warning)
                            }
                            Button("enclave.create", systemImage: "key") { generate() }
                                .buttonStyle(ShellAction()).disabled(!valid).accessibilityIdentifier("generateKey")
                        }
                    }.listRowBackground(Shell.panel)
                } else {
                    importFields
                }
                if let problem { Section { Text(problem).foregroundStyle(Shell.danger) }.listRowBackground(Shell.panel) }
            }
            .shellForm()
            .navigationTitle(existing == nil ? "form.newKey" : "form.editKey")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(created == nil ? "common.cancel" : "quick.close", systemImage: "xmark") { dismiss() }.labelStyle(.iconOnly)
                }
                if !deviceKey {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("form.save", systemImage: "checkmark") { save() }
                            .labelStyle(.iconOnly).buttonStyle(.borderedProminent).tint(Shell.orange)
                            .disabled(!valid).accessibilityIdentifier("keySave")
                    }
                }
            }
            .onAppear {
                guard !filled, let item = existing else { return }
                filled = true
                label = item.field("label")
                privateKey = item.field("private_key")
                passphrase = item.field("passphrase")
            }
        }
    }

    @ViewBuilder private var importFields: some View {
        Section {
            TextEditor(text: $privateKey)
                .scrollContentBackground(.hidden)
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
                Text("form.publicKeyPasted").foregroundStyle(Shell.danger)
            } else {
                Text("form.keyFormats")
            }
        }
        .listRowBackground(Shell.panel)
        Section {
            SecureField("field.passphrase", text: $passphrase).accessibilityIdentifier("keyPassphrase")
        }
        .listRowBackground(Shell.panel)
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
    }

    private func save() {
        guard existing?.isDeviceKey != true else { return }
        do {
            try model.savePersonal(kind: "key", id: existing?.id, fields: [
                "label": .string(label.trimmingCharacters(in: .whitespaces)),
                "private_key": .string(privateKey.trimmingCharacters(in: .whitespacesAndNewlines) + "\n"),
                "passphrase": passphrase.isEmpty ? .null : .string(passphrase),
            ])
            dismiss()
        } catch { problem = "record.error" }
    }

    private func generate() {
        guard existing == nil, created == nil, valid, !model.locked else { return }
        let key: DeviceSSHKey
        do { key = try DeviceSSHKey() }
        catch { problem = "enclave.failed"; return }
        do {
            try model.savePersonal(kind: "key", id: nil, fields: [
                "label": .string(label.trimmingCharacters(in: .whitespacesAndNewlines)),
                "type": .string("Secure Enclave · P-256"),
                "public_key": .string(key.publicKey),
                "device_key": .string(key.handle.base64EncodedString())
            ])
            problem = nil
            created = key.publicKey
        } catch { problem = "record.error" }
    }
}
