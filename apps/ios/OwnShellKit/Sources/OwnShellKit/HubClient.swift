import CryptoKit
import Foundation

/// HTTPS to the team server, pinned to its self-signed certificate (sha256 of the DER, as in
/// the invite). Any address of the server works: the certificate is pinned, not the address.
public final class HubClient: NSObject, URLSessionDelegate, @unchecked Sendable {
    public enum Failure: Error, Equatable {
        case unreachable, localNetworkDenied, wrongServer, server(String), badResponse
    }

    public let fingerprint: String
    public private(set) var urls: [URL]
    private var session: URLSession!
    private let lock = NSLock()
    private var wrongCertificate = false

    public init(urls: [URL], fingerprint: String) {
        self.urls = urls
        self.fingerprint = fingerprint
        super.init()
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 8
        config.tlsMinimumSupportedProtocolVersion = .TLSv13
        session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }

    public func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                           completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first else {
            return completionHandler(.performDefaultHandling, nil)
        }
        let der = SecCertificateCopyData(leaf) as Data
        if TeamProtocol.sha256(der) == fingerprint {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            lock.withLock { wrongCertificate = true }
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }

    /// Signed request (after joining) or plain one. Tries the addresses in order, starting with
    /// the one that worked last; returns the JSON body.
    public func request(_ method: String, _ path: String, body: JSONValue? = nil, device: String? = nil, keys: TeamProtocol.DeviceKeys? = nil) async throws -> JSONValue {
        let data = try body.map { try JSONEncoder().encode($0) } ?? Data()
        var lastError = Failure.unreachable
        for (index, base) in urls.enumerated() {
            var request = URLRequest(url: base.appendingPathComponent(String(path.dropFirst())))
            request.httpMethod = method
            request.setValue("application/json", forHTTPHeaderField: "content-type")
            request.setValue(String(TeamProtocol.version), forHTTPHeaderField: TeamProtocol.versionHeader)
            if !data.isEmpty { request.httpBody = data }
            if let device, let keys {
                let time = String(Int64(Date().timeIntervalSince1970 * 1000))
                request.setValue(device, forHTTPHeaderField: "x-ownshell-device")
                request.setValue(time, forHTTPHeaderField: "x-ownshell-time")
                request.setValue(keys.signText(TeamProtocol.requestText(method: method, path: path, time: time, body: data)), forHTTPHeaderField: "x-ownshell-sig")
            }
            lock.withLock { wrongCertificate = false }
            do {
                let (responseData, response) = try await session.data(for: request)
                if index > 0 { lock.withLock { urls.insert(urls.remove(at: index), at: 0) } } // remember the working address
                let status = (response as? HTTPURLResponse)?.statusCode ?? 500
                let json = (try? JSONValue.parse(responseData)) ?? .null
                if status >= 400 { throw Failure.server(json["error"]?.string ?? "failed") }
                if json.isNull { throw Failure.badResponse }
                return json
            } catch let error as Failure {
                throw error
            } catch {
                #if DEBUG
                print("HubClient \(method) \(base.host() ?? "?"): \(error)")
                #endif
                if lock.withLock({ wrongCertificate }) { throw Failure.wrongServer }
                // shortcut: iOS names a refused Local Network permission only in the error text; check it in the UI test if Apple adds a code.
                if "\(error)".contains("Local network prohibited") { lastError = .localNetworkDenied }
            }
        }
        throw lastError
    }
}

/// `ownshell-team://host:port?fp=…&alt=vpn-address` as shown in Members (link or QR code).
public struct Invite: Equatable, Sendable {
    public let urls: [URL]
    public let fingerprint: String

    public init?(_ text: String) {
        let raw = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard raw.lowercased().hasPrefix("ownshell-team://"), let parts = URLComponents(string: "https://" + raw.dropFirst("ownshell-team://".count)),
              let host = parts.host, !host.isEmpty, parts.user == nil,
              let fp = parts.queryItems?.first(where: { $0.name == "fp" })?.value, fp.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil
        else { return nil }
        let port = parts.port ?? TeamProtocol.defaultPort
        let alternatives = (parts.queryItems?.first(where: { $0.name == "alt" })?.value ?? "").split(separator: ",").map(String.init)
            .filter { $0.range(of: "^[A-Za-z0-9.-]{1,253}$", options: .regularExpression) != nil && $0 != host }
        urls = ([host] + alternatives.prefix(8)).compactMap { URL(string: "https://\($0):\(port)") }
        fingerprint = fp
    }
}
