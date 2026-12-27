import Foundation
import OwnShellSSH

/// User-entered destinations must never receive another origin's credentials on redirect.
final class HTTPClient: NSObject, URLSessionTaskDelegate {
    enum Failure: Error { case invalid, tooLarge, rejected(Int) }

    static func endpoint(_ address: String) throws -> URL {
        guard let url = URL(string: address), url.scheme?.lowercased() == "https",
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil, url.fragment == nil else {
            throw Failure.invalid
        }
        return url
    }

    static func send(_ request: URLRequest, limit: Int = 1_000_000) async throws -> (Data, HTTPURLResponse) {
        guard let url = request.url else { throw Failure.invalid }
        _ = try endpoint(url.absoluteString)
        return try await perform(request, limit: limit)
    }

    /// The SSH destination is always the selected server's loopback interface.
    static func localEndpoint(_ address: String) throws -> URL {
        guard let url = URL(string: address), url.scheme?.lowercased() == "http",
              let host = url.host?.lowercased(), ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host),
              url.user == nil, url.password == nil, url.fragment == nil,
              (1...65535).contains(url.port ?? 80) else { throw Failure.invalid }
        return url
    }

    static func send(_ request: URLRequest, over connection: SSHConnection) async throws -> (Data, HTTPURLResponse) {
        guard let original = request.url, var parts = URLComponents(url: original, resolvingAgainstBaseURL: false) else {
            throw Failure.invalid
        }
        let target = try localEndpoint(original.absoluteString)
        let host = (target.host == "::1" || target.host == "[::1]") ? "::1" : "127.0.0.1"
        let tunnel = try await LocalTunnel.open(connection, localPort: 0, host: host, port: target.port ?? 80)
        defer { tunnel.stop() }
        try Task.checkCancellation()
        parts.host = "127.0.0.1"
        parts.port = tunnel.port
        guard let local = parts.url, local.host == "127.0.0.1", local.port == tunnel.port else { throw Failure.invalid }
        var forwarded = request
        forwarded.url = local
        return try await perform(forwarded, limit: 1_000_000)
    }

    private static func perform(_ request: URLRequest, limit: Int) async throws -> (Data, HTTPURLResponse) {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = 60
        let session = URLSession(configuration: config, delegate: HTTPClient(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw Failure.invalid }
        if response.expectedContentLength > limit && request.httpMethod != "HEAD" { throw Failure.tooLarge }
        var result = Data()
        for try await byte in bytes {
            guard result.count < limit else { throw Failure.tooLarge }
            result.append(byte)
        }
        return (result, http)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
