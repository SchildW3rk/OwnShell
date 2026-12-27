import OwnShellKit
import OwnShellSSH
import SwiftUI

struct APIClientView: View {
    @Environment(AppModel.self) private var model
    @State private var key: String
    @State private var choosing = false
    @State private var hostError: Error?
    @State private var address = ""
    @State private var method = "GET"
    @State private var headers = ""
    @State private var bodyText = ""
    @State private var output = ""
    @State private var responseHeaders = ""
    @State private var status: Int?
    @State private var elapsed = ""
    @State private var confirming = false
    @State private var problem: LocalizedStringResource?
    @State private var task: Task<Void, Never>?

    init(hostKey: String = "") { _key = State(initialValue: hostKey) }

    private var hosts: [TeamProtocol.Item] { model.items.filter { $0.kind == "host" && !$0.filesOnly } }
    private var host: TeamProtocol.Item? { hosts.first { $0.key == key } }

    var body: some View {
        Group {
            if let hostError, let host {
                ConnectionErrorView(error: hostError, item: host) { self.hostError = nil }
            } else {
                form
            }
        }
        .shellPage().navigationTitle("tools.api")
        .onDisappear { task?.cancel() }
        .onChange(of: host) {
            task?.cancel()
            confirming = false
            choosing = false
            hostError = nil
            address = ""; headers = ""; bodyText = ""
            status = nil; problem = nil
        }
        .sheet(isPresented: $choosing) {
            if let host {
                ServicePicker(host: host, localOnly: true) { service in
                    let urlHost = service.host == "::1" ? "[::1]" : service.host
                    let new = "http://\(urlHost):\(service.port)/"
                    if address != new { headers = ""; bodyText = "" }
                    address = new
                    problem = nil
                    status = nil
                }
            }
        }
        .sheet(isPresented: $confirming) {
            ActionSheetView(title: "api.confirm", icon: "paperplane", confirm: "api.send", destructive: method == "DELETE", perform: send) {
                if let host { Label(host.title + " · " + host.subtitle, systemImage: "lock.shield") }
                Text(verbatim: method + " " + address).font(.footnote.monospaced()).textSelection(.enabled)
            }
        }
    }

    private var route: some View {
        Section {
            Picker("api.route", selection: $key) {
                Text("api.direct").tag("")
                if !key.isEmpty && host == nil { Text("db.chooseHost").tag(key) }
                ForEach(hosts, id: \.key) { host in Text(verbatim: "SSH · " + host.title).tag(host.key) }
            }.accessibilityIdentifier("apiRoute")
            if let host {
                Label(host.subtitle, systemImage: "lock.shield").font(.footnote.monospaced()).foregroundStyle(Shell.muted)
                Button("services.choose", systemImage: "square.stack.3d.up") { choosing = true }
                    .accessibilityIdentifier("chooseService")
            }
        } footer: {
            if !key.isEmpty { Text("api.sshHint") }
        }.disabled(task != nil).listRowBackground(Shell.panel)
    }

    private var form: some View {
        Form {
            route
            Section {
                Group {
                    Picker("api.method", selection: $method) {
                        ForEach(["GET","HEAD","POST","PUT","PATCH","DELETE"], id: \.self) { Text(verbatim: $0) }
                    }
                    TextField(key.isEmpty ? "api.address" : "api.localAddress", text: $address, axis: .vertical)
                        .keyboardType(.URL).font(.callout.monospaced()).accessibilityIdentifier("apiURL")
                    DisclosureGroup("api.headers") {
                        TextField("api.headerHint", text: $headers, axis: .vertical)
                            .lineLimit(3...10).font(.footnote.monospaced()).privacySensitive()
                    }
                    if !["GET","HEAD"].contains(method) {
                        FileTextEditor(path: "body.json", text: $bodyText)
                            .frame(minHeight: 140).accessibilityLabel("api.body")
                    }
                }.disabled(task != nil)
                if task == nil {
                    Button("api.send", systemImage: "paperplane.fill") {
                        if ["GET","HEAD"].contains(method) { send() } else { confirming = true }
                    }.buttonStyle(ShellAction()).accessibilityIdentifier("sendAPI").disabled(!key.isEmpty && host == nil)
                } else {
                    Button("common.cancel") { task?.cancel() }.buttonStyle(ShellAction(primary: false))
                }
            } footer: { if key.isEmpty { Text("api.hint") } }
            .listRowBackground(Shell.panel)
            if let problem { Text(problem).foregroundStyle(Shell.warning).listRowBackground(Shell.panel) }
            if let status {
                Section {
                    HStack {
                        Text(verbatim: "HTTP \(status)").foregroundStyle((200...299).contains(status) ? Shell.success : Shell.warning)
                        Spacer()
                        Text(verbatim: elapsed).foregroundStyle(Shell.muted)
                    }.font(.callout.monospaced().bold())
                    DisclosureGroup("api.headers") { Text(verbatim: responseHeaders).textSelection(.enabled).font(.footnote.monospaced()) }
                    if !output.isEmpty { Text(verbatim: output).textSelection(.enabled).font(.footnote.monospaced()) }
                } header: { Text("api.response") }
                .listRowBackground(Shell.panel)
            }
        }
        .textInputAutocapitalization(.never).autocorrectionDisabled().shellForm()
        .onChange(of: address) { problem = nil; status = nil }
        .onChange(of: method) { problem = nil; status = nil }
    }

    private func send() {
        guard task == nil, !model.locked, key.isEmpty || host != nil else { return }
        let selected = host
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        status = nil
        problem = nil
        task = Task {
            defer { task = nil }
            do {
                let url = try selected == nil ? HTTPClient.endpoint(address) : HTTPClient.localEndpoint(address)
                var request = URLRequest(url: url)
                request.httpMethod = method
                if !["GET","HEAD"].contains(method), !bodyText.isEmpty {
                    request.httpBody = Data(bodyText.utf8)
                    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                }
                for line in headers.split(whereSeparator: \.isNewline) {
                    let parts = line.split(separator: ":", maxSplits: 1)
                    guard parts.count == 2, parts[0].wholeMatch(of: #/[a-zA-Z0-9_-]+/#) != nil,
                          !["host","content-length","connection","transfer-encoding"].contains(parts[0].lowercased()),
                          !parts[1].contains("\0") else { throw HTTPClient.Failure.invalid }
                    request.setValue(parts[1].trimmingCharacters(in: .whitespaces), forHTTPHeaderField: String(parts[0]))
                }
                let start = ContinuousClock.now
                let (data, response): (Data, HTTPURLResponse)
                if let selected {
                    (data, response) = try await HostConnection.withConnection(to: selected, items: model.items) { connection in
                        try await HTTPClient.send(request, over: connection)
                    }
                } else {
                    (data, response) = try await HTTPClient.send(request)
                }
                try Task.checkCancellation()
                elapsed = (ContinuousClock.now - start).formatted(.units(allowed: [.milliseconds], width: .narrow))
                status = response.statusCode
                responseHeaders = response.allHeaderFields.map { "\($0.key): \($0.value)" }.sorted().joined(separator: "\n")
                if let object = try? JSONSerialization.jsonObject(with: data),
                   let pretty = try? JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys]) {
                    output = String(decoding: pretty, as: UTF8.self)
                } else {
                    output = String(data: data, encoding: .utf8) ?? ByteCountFormatter.string(fromByteCount: Int64(data.count), countStyle: .file)
                }
            } catch is CancellationError { return }
            catch let error as HostKeyProblem { if !Task.isCancelled { hostError = error } }
            catch HTTPClient.Failure.invalid { problem = selected == nil ? "api.invalid" : "api.localInvalid" }
            catch HTTPClient.Failure.tooLarge { problem = "api.tooLarge" }
            catch { if !Task.isCancelled { problem = selected == nil ? "api.failed" : "api.sshFailed" } }
        }
    }
}
