#if canImport(UIKit)
import Citadel
import MoshCore
import Network
import NIOCore
import NIOSSH
import Observation
import SwiftTerm
import UIKit

/// One interactive shell: a SwiftTerm view wired to an SSH pseudo terminal.
@Observable
@MainActor
public final class TerminalSession: NSObject, TerminalViewDelegate {
    public enum State: Equatable {
        case connecting, connected, closed
        case failed(String)
    }

    public private(set) var state: State = .connecting
    public private(set) var title = ""
    public private(set) var error: Error?
    public private(set) var tmuxName: String?
    @ObservationIgnored public let view = TerminalView(frame: .zero)
    @ObservationIgnored private var connection: SSHConnection?
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var inputSink: AsyncStream<[UInt8]>.Continuation?
    @ObservationIgnored private var writer: TTYStdinWriter?
    @ObservationIgnored private var mosh: MoshClientSession?
    @ObservationIgnored private var moshInput: AsyncStream<Mosh.Input>.Continuation?
    public var isMosh: Bool { mosh != nil }

    public override init() {
        super.init()
        view.terminalDelegate = self
        view.getTerminal().setCursorStyle(.steadyBlock)
    }

    /// Connects with `connect` (which checks and stores host keys) and runs the shell until it ends.
    public func start(container: Container? = nil, tmux: Tmux.Request? = nil,
                      moshHost: String? = nil, onAttached: @escaping @MainActor (String) -> Void = { _ in },
                      _ connect: @escaping @MainActor () async throws -> SSHConnection) {
        guard task == nil || state != .connecting else { return }
        task?.cancel()
        error = nil
        title = ""
        state = .connecting
        // A reconnect must never replace a lost session with a fresh prompt.
        let request = tmuxName.map(Tmux.Request.resume) ?? tmux
        task = Task {
            var receivedEOF = false
            var name = request?.name
            do {
                let connection = try await connect()
                guard !Task.isCancelled else { await connection.close(); return }
                self.connection = connection
                if let moshHost {
                    try await runMosh(connection, host: moshHost)
                    state = .closed
                    return
                }
                if container == nil, request == .automatic {
                    name = await automaticSession(on: connection)
                    try Task.checkCancellation()
                }
                // Cancelling the previous pump ends its stream. Each shell needs a fresh input queue.
                let (input, sink) = AsyncStream.makeStream(of: [UInt8].self)
                let terminal = view.getTerminal()
                let pty = SSHChannelRequestEvent.PseudoTerminalRequest(
                    wantReply: true, term: "xterm-256color",
                    terminalCharacterWidth: terminal.cols, terminalRowHeight: terminal.rows,
                    terminalPixelWidth: 0, terminalPixelHeight: 0, terminalModes: SSHTerminalModes([:])
                )
                try await connection.client.withPTY(pty) { inbound, outbound in
                    self.writer = outbound
                    var ready = container == nil && name == nil
                    var preamble = Data()
                    if let container {
                        try await outbound.write(ByteBuffer(string: try Docker.shellCommand(container)))
                    } else if let name {
                        let command = try Tmux.command(name, resume: request == .resume(name), automatic: request == .automatic)
                        try await outbound.write(ByteBuffer(string: command))
                    } else {
                        self.inputSink = sink
                        self.state = .connected
                    }
                    let timeout: Task<Void, Error>? = ready ? nil :
                        Task {
                            try await Task.sleep(for: .seconds(15))
                            if self.state == .connecting { await connection.close() }
                        }
                    defer { timeout?.cancel() }
                    let pump = Task {
                        for await bytes in input { try? await outbound.write(ByteBuffer(bytes: bytes)) }
                    }
                    defer { pump.cancel() }
                    for try await chunk in inbound {
                        try Task.checkCancellation()
                        switch chunk {
                        case .stdout(let buffer), .stderr(let buffer):
                            if ready {
                                self.view.feed(byteArray: ArraySlice(buffer.readableBytesView))
                            } else {
                                // Never forward keystrokes to a host prompt when Docker fails to start.
                                preamble.append(contentsOf: buffer.readableBytesView)
                                if name != nil, preamble.range(of: Tmux.missingSession) != nil { throw Tmux.missing }
                                if let marker = preamble.range(of: name == nil ? Docker.shellReady : Tmux.ready) {
                                    ready = true
                                    timeout?.cancel()
                                    self.inputSink = sink
                                    self.tmuxName = name
                                    self.state = .connected
                                    if let name { onAttached(name) }
                                    self.view.feed(byteArray: ArraySlice(preamble[marker.upperBound...]))
                                    preamble = Data()
                                } else if preamble.count > 65_536 { throw DockerFailure.shellUnavailable }
                            }
                        }
                    }
                    guard ready else { throw DockerFailure.shellUnavailable }
                    receivedEOF = true
                }
                state = .closed
            } catch ChannelError.alreadyClosed where receivedEOF {
                // Citadel closes the PTY after the server has already ended the shell.
                state = .closed
            } catch is CancellationError {
                state = .closed
            } catch {
                // Citadel may report alreadyClosed before the failed docker exec returns.
                let failure: Error
                if let tmuxError = error as? Tmux { failure = tmuxError }
                else if connection != nil && state == .connecting && name != nil { failure = Tmux.unavailable }
                else if connection != nil && state == .connecting && container != nil { failure = DockerFailure.shellUnavailable }
                else { failure = error }
                self.error = failure
                state = .failed(String(describing: failure))
            }
            inputSink?.finish()
            inputSink = nil
            writer = nil
            let finished = connection
            connection = nil
            await finished?.close()
        }
    }

    private func automaticSession(on connection: SSHConnection) async -> String? {
        // Some servers only allow a PTY. Never type a probe into an unknown interactive prompt.
        let timeout = Task {
            try await Task.sleep(for: .seconds(8))
            await connection.close()
        }
        defer { timeout.cancel() }
        do {
            let output = try await SSH.run(connection.client, Tmux.probe, maxBytes: 1024)
            return Tmux.automaticName(probeOutput: output)
        } catch {
            // The UI flags the plain SSH fallback before the first command.
            return nil
        }
    }

    private func runMosh(_ connection: SSHConnection, host: String) async throws {
        let client = try await Mosh.launch(on: connection, host: host)
        await connection.close()
        self.connection = nil
        try Task.checkCancellation()
        mosh = client
        let (input, sink) = AsyncStream.makeStream(of: Mosh.Input.self)
        let monitor = NWPathMonitor()
        defer { monitor.cancel(); sink.finish(); moshInput = nil; mosh = nil }
        do {
            try await client.start()
            let stream = await client.hostOpStream()
            let terminal = view.getTerminal()
            try await client.enqueue(.resize(cols: Int32(terminal.cols), rows: Int32(terminal.rows)))
            let timeout = Task {
                try await Task.sleep(for: .seconds(15))
                if state == .connecting { await client.stop() }
            }
            monitor.pathUpdateHandler = { path in sink.yield(.path(available: path.status == .satisfied)) }
            monitor.start(queue: .main)
            var sendFailed = false
            let pump = Task {
                do { try await Mosh.send(input, to: client) }
                catch { sendFailed = true; await client.stop() }
            }
            defer { timeout.cancel(); pump.cancel() }
            for await op in stream {
                try Task.checkCancellation()
                if state == .connecting {
                    timeout.cancel()
                    moshInput = sink
                    state = .connected
                }
                if case .hostBytes(let bytes) = op { view.feed(byteArray: ArraySlice(bytes)) }
            }
            try Task.checkCancellation()
            guard state == .connected, !sendFailed, await client.failure == nil else { throw MoshFailure.unreachable }
        } catch {
            await client.stop()
            if Task.isCancelled { throw CancellationError() }
            throw MoshFailure.unreachable
        }
    }

    public func tmuxNames() async throws -> [String] {
        guard let connection, state == .connected else { throw Tmux.unavailable }
        let output = try await SSH.run(connection.client, "command -v tmux >/dev/null || exit 1; tmux list-sessions -F '#{session_name}' 2>/dev/null || :", maxBytes: 32_768)
        return output.split(separator: "\n").map(String.init).filter(Tmux.valid)
    }

    /// Shows a problem found before connecting, e.g. a missing key.
    public func fail(_ error: Error) {
        task?.cancel()
        self.error = error
        state = .failed(String(describing: error))
    }

    public func stop() {
        task?.cancel()
        if let mosh { Task { await mosh.stop() } }
        let connection = self.connection
        Task { await connection?.close() }
    }

    /// Types text into the shell, e.g. a snippet. Nothing is run until the person presses return.
    public func type(_ text: String) {
        write(Array(text.utf8))
    }

    private func write(_ bytes: [UInt8]) {
        if let moshInput { moshInput.yield(.send(.keystrokes(Data(bytes)))) }
        else { inputSink?.yield(bytes) }
    }

    // MARK: TerminalViewDelegate

    public nonisolated func send(source: TerminalView, data: ArraySlice<UInt8>) {
        let bytes = Array(data)
        MainActor.assumeIsolated { write(bytes) }
    }

    public nonisolated func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {
        MainActor.assumeIsolated {
            if let moshInput {
                moshInput.yield(.send(.resize(cols: Int32(newCols), rows: Int32(newRows))))
                return
            }
            guard let writer else { return }
            Task { try? await writer.changeSize(cols: newCols, rows: newRows, pixelWidth: 0, pixelHeight: 0) }
        }
    }

    public nonisolated func setTerminalTitle(source: TerminalView, title: String) {
        MainActor.assumeIsolated { self.title = title }
    }

    public nonisolated func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
    public nonisolated func scrolled(source: TerminalView, position: Double) {}
    public nonisolated func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}

    public nonisolated func requestOpenLink(source: TerminalView, link: String, params: [String: String]) {
        guard let url = URL(string: link), ["http", "https"].contains(url.scheme) else { return }
        MainActor.assumeIsolated { UIApplication.shared.open(url) }
    }

    public nonisolated func clipboardCopy(source: TerminalView, content: Data) {
        guard let text = String(data: content, encoding: .utf8) else { return }
        MainActor.assumeIsolated { UIPasteboard.general.string = text }
    }
}
#endif
