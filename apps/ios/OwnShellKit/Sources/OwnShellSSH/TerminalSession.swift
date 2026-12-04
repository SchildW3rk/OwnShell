#if canImport(UIKit)
import Citadel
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
    @ObservationIgnored public let view = TerminalView(frame: .zero)
    @ObservationIgnored private var client: SSHClient?
    @ObservationIgnored private var task: Task<Void, Never>?
    // Keystrokes go through one queue so they reach the server in order.
    @ObservationIgnored private let input: AsyncStream<[UInt8]>
    @ObservationIgnored private let inputSink: AsyncStream<[UInt8]>.Continuation
    @ObservationIgnored private var writer: TTYStdinWriter?

    public override init() {
        (input, inputSink) = AsyncStream.makeStream(of: [UInt8].self)
        super.init()
        view.terminalDelegate = self
    }

    /// Connects and runs the shell until it ends. `remember` receives the host key to store
    /// after the first successful login.
    public func start(_ target: SSHTarget, knownHostKey: String?, remember: @escaping @MainActor (String) -> Void) {
        task?.cancel()
        error = nil
        state = .connecting
        task = Task {
            do {
                let connection = try await SSH.connect(target, knownHostKey: knownHostKey)
                client = connection.client
                if knownHostKey == nil { remember(connection.hostKey) }
                state = .connected
                let terminal = view.getTerminal()
                let request = SSHChannelRequestEvent.PseudoTerminalRequest(
                    wantReply: true, term: "xterm-256color",
                    terminalCharacterWidth: terminal.cols, terminalRowHeight: terminal.rows,
                    terminalPixelWidth: 0, terminalPixelHeight: 0, terminalModes: SSHTerminalModes([:])
                )
                try await connection.client.withPTY(request) { inbound, outbound in
                    self.writer = outbound
                    let pump = Task {
                        for await bytes in self.input { try? await outbound.write(ByteBuffer(bytes: bytes)) }
                    }
                    defer { pump.cancel() }
                    for try await chunk in inbound {
                        switch chunk {
                        case .stdout(let buffer), .stderr(let buffer): self.view.feed(byteArray: ArraySlice(buffer.readableBytesView))
                        }
                    }
                }
                state = .closed
            } catch is CancellationError {
                state = .closed
            } catch {
                self.error = error
                state = .failed(String(describing: error))
            }
            writer = nil
            try? await client?.close()
            client = nil
        }
    }

    /// Shows a problem found before connecting, e.g. a missing key.
    public func fail(_ error: Error) {
        task?.cancel()
        self.error = error
        state = .failed(String(describing: error))
    }

    public func stop() {
        task?.cancel()
        let client = self.client
        Task { try? await client?.close() }
    }

    /// Types text into the shell, e.g. a snippet. Nothing is run until the person presses return.
    public func type(_ text: String) {
        inputSink.yield(Array(text.utf8))
    }

    // MARK: TerminalViewDelegate

    public nonisolated func send(source: TerminalView, data: ArraySlice<UInt8>) {
        let bytes = Array(data)
        MainActor.assumeIsolated { inputSink.yield(bytes) }
    }

    public nonisolated func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {
        MainActor.assumeIsolated {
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
