import OwnShellKit
import OwnShellSSH
import SwiftUI

extension DatabaseCLI.Failure {
    var message: LocalizedStringResource {
        switch self {
        case .invalidInput: "db.invalid"
        case .invalidLogin: "db.invalidLogin"
        case .invalidOutput: "db.output"
        case .missingContainerLogin: "db.noContainerLogin"
        case .missingClient: "db.missing"
        case .containerUnavailable: "db.containerError"
        case .connection: "db.login"
        }
    }
}

struct DatabaseScreen: View {
    private enum Choice: String, Identifiable {
        case container, database, table
        var id: String { rawValue }
    }

    @Environment(AppModel.self) private var model
    @State private var key: String
    @State private var draft = DatabaseCLI()
    @State private var docker = false
    @State private var choice: Choice?
    @State private var rows: [String]?
    @State private var failure: Error?
    @State private var task: Task<Void, Never>?
    @State private var target: ContainerLogin.Target?
    @State private var login = ContainerLogin()
    @State private var saved: ContainerLogin?
    private enum TestLogin { case manual, container }
    @State private var testing: TestLogin?
    @State private var tested = false
    @State private var editingLogin = false
    @State private var forgetting = false
    @State private var storageError = false

    init(hostKey: String = "") { _key = State(initialValue: hostKey) }

    private var hosts: [TeamProtocol.Item] { model.items.filter { $0.kind == "host" && !$0.filesOnly } }
    private var host: TeamProtocol.Item? { hosts.first { $0.key == key } }
    private var collection: LocalizedStringResource { draft.engine == .mongo ? "db.collection" : "db.table" }
    private var ready: Bool { host != nil && (!docker || draft.container != nil) }

    var body: some View {
        Group {
            if hosts.isEmpty {
                ContentUnavailableView("db.noHost", systemImage: "server.rack")
            } else if let host, let failure, failure is HostKeyProblem {
                ConnectionErrorView(error: failure, item: host) { self.failure = nil }
            } else {
                ScrollViewReader { reader in
                    Form {
                        source
                        if docker && ready { credentials }
                        if ready { selection }
                        if let failure {
                            Text((failure as? DatabaseCLI.Failure)?.message ?? "db.failed")
                                .foregroundStyle(Shell.warning).listRowBackground(Shell.panel).id("dbResult")
                        } else if let rows {
                            results(rows)
                        }
                    }
                    .disabled(task != nil).textInputAutocapitalization(.never).autocorrectionDisabled().shellForm()
                    .onChange(of: task != nil) { _, running in
                        if !running && (failure != nil || rows != nil) {
                            withAnimation { reader.scrollTo("dbResult", anchor: .top) }
                        }
                    }
                }
            }
        }
        .shellPage().navigationTitle("tools.database")
        .onAppear { if key.isEmpty { key = hosts.first?.key ?? "" } }
        .onDisappear { task?.cancel() }
        .onChange(of: host) { task?.cancel(); draft = DatabaseCLI(); clearSource(); choice = nil }
        .onChange(of: login) { tested = false; clearSelection() }
        .alert("record.error", isPresented: $storageError) { Button("common.cancel", role: .cancel) {} }
        .sheet(isPresented: $forgetting) {
            ActionSheetView(title: "db.forget", icon: "key", confirm: "db.forget", destructive: true,
                            height: 315, perform: { save(nil) }) {
                Text(verbatim: draft.container?.name ?? "")
                Text("db.forgetHint")
            }
        }
        .toolbar { if task != nil { Button("common.cancel") { task?.cancel() } } }
        .sheet(item: $choice) { option in
            if let host { picker(option, host: host) }
        }
    }

    private var source: some View {
        Section {
            Picker("field.hostname", selection: $key) {
                if host == nil { Text("db.chooseHost").tag(key) }
                ForEach(hosts, id: \.key) { host in Text(verbatim: host.title + " · " + host.address).tag(host.key) }
            }
            Picker("db.source", selection: $docker) {
                Text("db.onHost").tag(false)
                Text("detail.docker").tag(true)
            }.pickerStyle(.segmented).onChange(of: docker) {
                draft.container = nil; clearSource()
            }
            if docker {
                choose("db.container", value: draft.container?.name, icon: "shippingbox", option: .container)
                    .disabled(host == nil).accessibilityIdentifier("dbContainer")
            }
            Picker("db.engine", selection: $draft.engine) {
                ForEach(DatabaseCLI.Engine.allCases, id: \.self) { Text(verbatim: $0.rawValue).tag($0) }
            }.onChange(of: draft.engine) { clearSource() }
            if !docker {
                TextField("db.username", text: $draft.username).accessibilityIdentifier("dbUsername")
                    .onChange(of: draft.username) { clearSelection() }
            }
        } footer: {
            if !docker { Text("db.hostHint") }
        }.listRowBackground(Shell.panel)
    }

    private var credentials: some View {
        Section {
            if draft.useContainerLogin {
                Label("db.usingContainer", systemImage: "checkmark.circle")
                    .foregroundStyle(Shell.success).accessibilityIdentifier("dbContainerActive")
                Button("db.changeLogin") {
                    draft.useContainerLogin = false
                    clearSelection()
                }.foregroundStyle(Shell.accent)
            } else {
                if saved == nil || editingLogin {
                    Button { run(0, test: .container) } label: {
                        if testing == .container { ProgressView() }
                        else { Label("db.useContainer", systemImage: "shippingbox") }
                    }.buttonStyle(ShellAction(primary: !editingLogin)).accessibilityIdentifier("dbUseContainer")
                    Text("db.dockerHint").font(.footnote).foregroundStyle(Shell.muted)
                }
                manualLogin
            }
        } header: {
            Label("db.credentials", systemImage: "key")
        } footer: {
            if !draft.useContainerLogin && editingLogin && !tested && saved != login { Text("db.privacy") }
        }.listRowBackground(Shell.panel)
    }

    @ViewBuilder private var manualLogin: some View {
        if let saved {
            Button { editingLogin.toggle() } label: {
                HStack {
                    Image(systemName: "lock.fill").foregroundStyle(Shell.accent).frame(width: 24)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(LocalizedStringKey(login == saved ? "db.saved" : "db.unsaved")).font(.caption).foregroundStyle(Shell.muted)
                        if !login.username.isEmpty { Text(verbatim: login.username).font(.body.monospaced()).lineLimit(1) }
                    }
                    Spacer()
                    Image(systemName: editingLogin ? "chevron.up" : "chevron.down")
                        .font(.caption).foregroundStyle(Shell.muted)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("dbEdit")
            if editingLogin { loginFields }
        } else {
            DisclosureGroup("db.manualLogin", isExpanded: $editingLogin) {
                loginFields
                Text("db.clientDefaults").font(.footnote).foregroundStyle(Shell.muted)
            }
        }
    }

    @ViewBuilder private var loginFields: some View {
        TextField("db.username", text: $login.username).accessibilityIdentifier("dbUsername")
        SecureField("field.password", text: $login.password).accessibilityIdentifier("dbPassword")
        if draft.engine == .mongo {
            LabeledContent("db.authSource") {
                TextField("db.authSource", text: $login.authSource)
                    .multilineTextAlignment(.trailing).accessibilityIdentifier("dbAuthSource")
            }
        }
        Button { run(0, test: .manual) } label: {
            if testing == .manual { ProgressView() }
            else { Label("db.test", systemImage: "bolt.horizontal") }
        }.buttonStyle(ShellAction(primary: !tested)).accessibilityIdentifier("dbTest")
        if tested {
            Label("db.connected", systemImage: "checkmark.circle")
                .font(.subheadline).foregroundStyle(Shell.success).accessibilityIdentifier("dbConnected")
            if saved != login && !login.username.isEmpty {
                Button("db.save", systemImage: "key", action: { save(login) })
                    .buttonStyle(ShellAction()).accessibilityIdentifier("dbSave")
            }
        }
        if saved != nil {
            Button("db.forget", role: .destructive) { forgetting = true }
                .foregroundStyle(Shell.danger).accessibilityIdentifier("dbForget")
        }
    }

    private var selection: some View {
        Section {
            choose("db.pickDatabase", value: draft.database, icon: "cylinder", option: .database)
                .accessibilityIdentifier("dbChoose")
            if !draft.database.isEmpty {
                choose(draft.engine == .mongo ? "db.pickCollection" : "db.pickTable", value: draft.table,
                       icon: "tablecells", option: .table).accessibilityIdentifier("dbChooseTable")
            }
            DisclosureGroup("db.manual") {
                TextField("db.name", text: $draft.database).accessibilityIdentifier("dbName")
                if !draft.database.isEmpty {
                    TextField(String(localized: collection), text: $draft.table).accessibilityIdentifier("dbTable")
                }
            }
            if !draft.table.isEmpty {
                if let host {
                    NavigationLink {
                        let source = QuerySource(host: host, database: draft, login: login, target: target)
                        if draft.engine == .mongo {
                            MongoBuilder(source: source, existingRows: rows ?? [])
                        } else {
                            SQLBuilder(source: source)
                        }
                    } label: {
                        Label("mq.title", systemImage: "slider.horizontal.3")
                    }.accessibilityIdentifier("dbBuilder")
                }
                HStack {
                    TextField("db.field", text: $draft.field)
                    Text(verbatim: "=").foregroundStyle(Shell.muted)
                    TextField("db.value", text: $draft.value)
                }.onChange(of: draft.field) { resetRows() }.onChange(of: draft.value) { resetRows() }
            }
            DisclosureGroup("db.query") {
                if let text = try? draft.query() {
                    Text(verbatim: text).font(.footnote.monospaced()).textSelection(.enabled)
                } else { Text("db.invalid") }
            }
            if !draft.table.isEmpty {
                Button { run(0) } label: {
                    if task != nil && testing == nil { ProgressView() }
                    else { Label("db.read", systemImage: "play.fill") }
                }.buttonStyle(ShellAction()).accessibilityIdentifier("dbRun")
            }
        }
        .listRowBackground(Shell.panel)
        .onChange(of: draft.database) { draft.table = ""; resetRows() }
        .onChange(of: draft.table) { draft.field = ""; draft.value = ""; resetRows() }
    }

    private func choose(_ title: LocalizedStringResource, value: String?, icon: String, option: Choice) -> some View {
        Button { choice = option } label: {
            HStack {
                Image(systemName: icon).foregroundStyle(Shell.accent).frame(width: 24)
                if let value, !value.isEmpty {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(title).font(.caption).foregroundStyle(Shell.muted)
                        Text(verbatim: value).font(.body.monospaced()).lineLimit(2).truncationMode(.middle)
                    }
                } else {
                    Text(title)
                }
                Spacer()
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(Shell.muted)
            }.frame(minHeight: 36).contentShape(Rectangle())
        }
    }

    @ViewBuilder private func picker(_ option: Choice, host: TeamProtocol.Item) -> some View {
        if option == .container {
            ServerPicker(host: host, title: "db.container", icon: "shippingbox", load: { connection in
                try await Docker.containers(connection.client).filter(\.running).sorted { ($0.databaseEngine != nil) && ($1.databaseEngine == nil) }
            }, name: { $0.name }, detail: { $0.image }) { container in
                draft.container = container
                if let engine = container.databaseEngine { draft.engine = engine }
                clearSource()
            }
        } else {
            ServerPicker(host: host, title: option == .database ? "db.name" : collection,
                         icon: option == .database ? "cylinder" : "tablecells", load: { connection in
                var query = draft
                query.table = ""; query.field = ""; query.value = ""; query.page = 0
                if option == .database { query.database = "" }
                return try await login.read(query, target: target, on: connection)
            }, name: { $0 }) { name in
                if option == .database { draft.database = name } else { draft.table = name }
            }
        }
    }

    private func results(_ rows: [String]) -> some View {
        Section {
            HStack {
                Button("db.previous") { run(draft.page - 1) }.disabled(draft.page == 0)
                Spacer()
                Text(verbatim: String(draft.page + 1)).font(.caption.monospacedDigit())
                Spacer()
                Button("db.next") { run(draft.page + 1) }.disabled(rows.count <= 50)
            }.buttonStyle(.borderless).id("dbResult")
            if rows.isEmpty { Text("db.empty").foregroundStyle(Shell.muted) }
            ForEach(rows.prefix(50).indices, id: \.self) { i in
                DatabaseResultRow(text: rows[i], engine: draft.engine, index: i, offset: draft.page * 50)
            }
        }.listRowBackground(Shell.panel)
    }

    private func resetRows() { draft.page = 0; rows = nil; failure = nil }
    private func clearSelection() { draft.database = ""; draft.table = ""; draft.field = ""; draft.value = ""; resetRows() }
    private func clearSource() {
        draft.useContainerLogin = false
        draft.username = ""
        clearSelection()
        tested = false
        editingLogin = false
        forgetting = false
        login = ContainerLogin()
        saved = nil
        target = nil
        guard let host, let destination = ContainerLogin.Target(host: host, query: draft) else { return }
        target = destination
        do {
            saved = try ContainerLogin.record(host).load()?.first { $0.target == destination }?.login
            if let saved { login = saved }
        } catch { storageError = true }
    }

    private func save(_ value: ContainerLogin?) {
        guard !model.locked, let host, let target, target == ContainerLogin.Target(host: host, query: draft) else { return }
        do {
            try ContainerLogin.save(value, for: target, on: host)
            saved = value
            editingLogin = false
            if value == nil { login = ContainerLogin(); tested = false; clearSelection() }
        } catch { storageError = true }
    }

    private func run(_ page: Int, test: TestLogin? = nil) {
        guard let host, ready, task == nil, !model.locked else { return }
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        var query = draft
        query.page = page
        if let test {
            query.useContainerLogin = test == .container
            query.database = ""; query.table = ""; query.field = ""; query.value = ""
            testing = test; tested = false
        }
        failure = nil
        task = Task { [login, target] in
            defer { task = nil; testing = nil }
            do {
                _ = try query.query()
                let result = try await HostConnection.withConnection(to: host, items: model.items) { connection in
                    try await login.read(query, target: target, on: connection)
                }
                guard !Task.isCancelled, self.host == host else { return }
                if test == .container {
                    clearSelection()
                    draft.useContainerLogin = true
                    editingLogin = false
                    return
                }
                if test == .manual { tested = true; return }
                rows = result
                draft.page = page
            } catch { if !Task.isCancelled { failure = error } }
        }
    }
}

private extension Container {
    var databaseEngine: DatabaseCLI.Engine? {
        let image = image.lowercased()
        if image.contains("postgres") || image.contains("postgis") || image.contains("pgvector") || image.contains("timescale") { return .postgres }
        if image.contains("mysql") || image.contains("mariadb") || image.contains("percona") { return .mysql }
        if image.contains("mongo") { return .mongo }
        return nil
    }
}
