import Citadel
import Foundation
import NIOCore
import NIOPosix
import NIOSSH

/// One loopback listener owns one SSH connection. Each TCP client gets its own SSH channel.
public final class LocalTunnel {
    public enum Failure: Error { case invalidAddress }
    private let listener: Channel
    private let cleanup: Task<Void, Error>
    public let port: Int

    private init(_ listener: Channel, _ connection: SSHConnection, port: Int) {
        self.listener = listener
        self.port = port
        cleanup = Task {
            do { try await listener.closeFuture.get() }
            catch { await connection.close(); throw error }
            await connection.close()
        }
    }

    public static func open(_ connection: SSHConnection, localPort: Int, host: String, port: Int) async throws -> LocalTunnel {
        let client = connection.client
        guard (0...65535).contains(localPort), (1...65535).contains(port),
              !host.isEmpty, host.utf8.count <= 253,
              host.utf8.allSatisfy({ (33...126).contains($0) && ![47, 64, 92].contains($0) })
        else { throw Failure.invalidAddress }
        let bound = NIOLoopBound(sending: client, eventLoop: client.eventLoop)
        let listener = try await ServerBootstrap(group: client.eventLoop)
            // Reconnect on the same port while a previous browser connection is in TIME_WAIT.
            .serverChannelOption(.socketOption(.so_reuseaddr), value: 1)
            .childChannelOption(ChannelOptions.autoRead, value: false)
            .childChannelOption(ChannelOptions.allowRemoteHalfClosure, value: true)
            .childChannelInitializer { local in
                let ssh = bound.value
                return local.eventLoop.makeFutureWithTaskSending {
                    guard let peer = local.remoteAddress else { throw ChannelError.ioOnClosedChannel }
                    let target = SSHChannelType.DirectTCPIP(targetHost: host, targetPort: port, originatorAddress: peer)
                    let remote = try await ssh.createDirectTCPIPChannel(using: target) { remote in
                        remote.setOption(ChannelOptions.autoRead, value: false).flatMap {
                            remote.pipeline.addHandler(Relay(to: local))
                        }
                    }
                    do {
                        try await local.pipeline.addHandler(Relay(to: remote)).get()
                        guard remote.isActive else { throw ChannelError.ioOnClosedChannel }
                    } catch { remote.close(promise: nil); throw error }
                }
            }
            .bind(host: "127.0.0.1", port: localPort).get()
        client.onDisconnect { [weak listener] in listener?.close(promise: nil) }
        guard client.isConnected, let assigned = listener.localAddress?.port else {
            listener.close(promise: nil)
            throw ChannelError.ioOnClosedChannel
        }
        return LocalTunnel(listener, connection, port: assigned)
    }

    deinit { stop() }

    public func stop() {
        listener.close(promise: nil)
    }

    public func waitForClose() async throws {
        try await cleanup.value
    }
}

private final class Relay: ChannelInboundHandler, Sendable {
    typealias InboundIn = ByteBuffer
    let peer: Channel

    init(to peer: Channel) { self.peer = peer }

    func channelActive(context: ChannelHandlerContext) {
        guard peer.isActive else { return }
        context.read()
        peer.read()
    }

    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        peer.write(unwrapInboundIn(data), promise: nil)
    }

    // Only resume reads once the other channel has room again.
    func channelReadComplete(context: ChannelHandlerContext) {
        peer.flush()
        if peer.isWritable { context.read() }
    }

    func channelWritabilityChanged(context: ChannelHandlerContext) {
        if context.channel.isWritable { peer.read() }
    }

    func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
        if case ChannelEvent.inputClosed = event { peer.close(mode: .output, promise: nil) }
    }

    func channelInactive(context: ChannelHandlerContext) { peer.close(promise: nil) }
    func errorCaught(context: ChannelHandlerContext, error: Error) { context.close(promise: nil) }
}
