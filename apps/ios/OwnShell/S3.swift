import CryptoKit
import Foundation

struct S3Profile: Codable, Equatable, Sendable {
    var endpoint = "https://s3.eu-central-1.amazonaws.com"
    var region = "eu-central-1"
    var bucket = ""
    var access = ""
    var secret = ""
    var token = ""
    var virtualHost = false
    static let record = LocalRecord<S3Profile>("s3-profile")

    private func encode(_ value: String) -> String {
        var result = ""
        for byte in value.utf8 {
            if (65...90).contains(byte) || (97...122).contains(byte) || (48...57).contains(byte) || [45,46,95,126].contains(byte) {
                result.append(Character(Unicode.Scalar(byte)))
            } else { result += String(format: "%%%02X", byte) }
        }
        return result
    }

    private func hex(_ bytes: some Sequence<UInt8>) -> String {
        bytes.map { String(format: "%02x", $0) }.joined()
    }

    func request(_ key: String, query: [String: String] = [:], upload: Data? = nil, now: Date = Date()) throws -> URLRequest {
        let base = try HTTPClient.endpoint(endpoint)
        guard var parts = URLComponents(url: base, resolvingAgainstBaseURL: false), let host = parts.host,
              (parts.path.isEmpty || parts.path == "/"), parts.query == nil,
              bucket.wholeMatch(of: #/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]/#) != nil, !bucket.contains(".."),
              region.wholeMatch(of: #/[a-zA-Z0-9-]+/#) != nil,
              !access.isEmpty, !secret.isEmpty, !(access + token).contains(where: { $0.isWhitespace || $0.isNewline }),
              !key.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }) else { throw HTTPClient.Failure.invalid }
        if virtualHost { parts.host = bucket + "." + host }
        let path = (virtualHost ? "/" : "/\(bucket)/") + key.components(separatedBy: "/").map(encode).joined(separator: "/")
        let params = query.map { encode($0.key) + "=" + encode($0.value) }.sorted().joined(separator: "&")
        parts.percentEncodedPath = path
        parts.percentEncodedQuery = params.isEmpty ? nil : params
        guard let url = parts.url, let domain = url.host else { throw HTTPClient.Failure.invalid }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.dateFormat = "yyyyMMdd'T'HHmmss'Z'"
        let timestamp = formatter.string(from: now)
        let day = String(timestamp.prefix(8))
        let scope = "\(day)/\(region)/s3/aws4_request"
        let method = upload == nil ? "GET" : "PUT"
        let digest = hex(SHA256.hash(data: upload ?? Data()))
        var headers = ["host": domain.lowercased() + (url.port.map { ":\($0)" } ?? ""),
                       "x-amz-date": timestamp, "x-amz-content-sha256": digest]
        if !token.isEmpty { headers["x-amz-security-token"] = token }
        if upload != nil { headers["if-none-match"] = "*" }
        let names = headers.keys.sorted().joined(separator: ";")
        let canonical = headers.sorted { $0.key < $1.key }.map { $0.key + ":" + $0.value + "\n" }.joined()
        let input = [method, path, params, canonical, names, digest].joined(separator: "\n")
        let message = "AWS4-HMAC-SHA256\n\(timestamp)\n\(scope)\n" + hex(SHA256.hash(data: Data(input.utf8)))
        var signing = SymmetricKey(data: Data(("AWS4" + secret).utf8))
        for part in [day, region, "s3", "aws4_request"] {
            signing = SymmetricKey(data: Data(HMAC<SHA256>.authenticationCode(for: Data(part.utf8), using: signing)))
        }
        let signature = hex(HMAC<SHA256>.authenticationCode(for: Data(message.utf8), using: signing))
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = upload
        for (name, value) in headers where name != "host" { request.setValue(value, forHTTPHeaderField: name) }
        request.setValue("AWS4-HMAC-SHA256 Credential=\(access)/\(scope), SignedHeaders=\(names), Signature=\(signature)", forHTTPHeaderField: "Authorization")
        return request
    }

    func send(_ request: URLRequest, limit: Int = 1_000_000) async throws -> Data {
        let (data, response) = try await HTTPClient.send(request, limit: limit)
        guard (200...299).contains(response.statusCode) else { throw HTTPClient.Failure.rejected(response.statusCode) }
        return data
    }

    func list(_ prefix: String, next: String?) async throws -> S3Listing {
        var query = ["list-type":"2", "delimiter":"/", "prefix":prefix, "encoding-type":"url", "max-keys":"200"]
        query["continuation-token"] = next
        let data = try await send(request("", query: query))
        return try S3Listing.parse(data, prefix: prefix)
    }
}

struct S3Object: Identifiable {
    let key: String
    let size: Int?
    var id: String { key }
    var folder: Bool { size == nil }
}

final class S3Listing: NSObject, XMLParserDelegate {
    private(set) var rows: [S3Object] = []
    private(set) var next: String?
    private var valid = false
    private var inGroup = false
    private var key = ""
    private var value = ""
    private var encoded = false

    static func parse(_ data: Data, prefix: String) throws -> S3Listing {
        let parser = XMLParser(data: data)
        let listing = S3Listing()
        parser.delegate = listing
        parser.shouldResolveExternalEntities = false
        guard parser.parse(), listing.valid else { throw HTTPClient.Failure.invalid }
        // Some S3 implementations return EncodingType after Contents.
        if listing.encoded {
            listing.rows = try listing.rows.map {
                guard let decoded = $0.key.removingPercentEncoding else { throw HTTPClient.Failure.invalid }
                return S3Object(key: decoded, size: $0.size)
            }
        }
        listing.rows.removeAll { $0.key == prefix }
        var keys = Set<String>()
        guard listing.rows.allSatisfy({ $0.key.hasPrefix(prefix) && keys.insert($0.key).inserted }) else { throw HTTPClient.Failure.invalid }
        return listing
    }

    func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?, attributes: [String:String]) {
        value = ""
        if name == "CommonPrefixes" { inGroup = true }
        if name == "Contents" { key = "" }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) { value.append(string) }

    func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
        switch name {
        case "ListBucketResult": valid = true
        case "EncodingType": encoded = value == "url"
        case "CommonPrefixes": inGroup = false
        case "Prefix" where inGroup: rows.append(S3Object(key: value, size: nil))
        case "Key": key = value
        case "Size":
            if !key.isEmpty, let size = Int(value) { rows.append(S3Object(key: key, size: size)) }
        case "NextContinuationToken": next = value
        default: break
        }
    }
}
