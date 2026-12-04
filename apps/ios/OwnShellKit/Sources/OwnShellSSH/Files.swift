import Citadel
import Foundation
import NIOCore

public struct RemoteEntry: Identifiable, Hashable, Sendable {
    public let name: String
    public let path: String
    public let isDirectory: Bool
    public let size: UInt64?
    public let modified: Date?
    public var id: String { path }
}

/// A text file as loaded, so a save can tell whether someone changed it in the meantime.
public struct RemoteText: Sendable {
    public let path: String
    public var text: String
    public let size: UInt64?
    public let modified: Date?
}

public enum FilesFailure: Error, Equatable {
    case tooLarge, notText
    /// The file changed on the server since it was opened.
    case changedOnServer
}

/// Browse, read and write files over SFTP on an open connection.
public final class RemoteFiles: @unchecked Sendable {
    public static let maxTextBytes: UInt64 = 2_000_000
    public let connection: SSHConnection
    private let sftp: SFTPClient

    private init(connection: SSHConnection, sftp: SFTPClient) {
        self.connection = connection
        self.sftp = sftp
    }

    public static func open(_ connection: SSHConnection) async throws -> RemoteFiles {
        RemoteFiles(connection: connection, sftp: try await connection.client.openSFTP())
    }

    public func close() async {
        try? await sftp.close()
        try? await connection.client.close()
    }

    public func home() async throws -> String {
        try await sftp.getRealPath(atPath: ".")
    }

    /// Folders first, then files, by name; "." and ".." left out. Links to folders count as folders.
    public func list(_ path: String) async throws -> [RemoteEntry] {
        var entries: [RemoteEntry] = []
        for name in try await sftp.listDirectory(atPath: path) {
            for component in name.components where component.filename != "." && component.filename != ".." {
                let full = Self.join(path, component.filename)
                var attributes = component.attributes
                if let mode = attributes.permissions, mode & 0o170000 == 0o120000 {
                    attributes = (try? await sftp.getAttributes(at: full)) ?? attributes
                }
                entries.append(RemoteEntry(
                    name: component.filename, path: full,
                    isDirectory: (attributes.permissions ?? 0) & 0o170000 == 0o040000,
                    size: attributes.size, modified: attributes.accessModificationTime?.modificationTime
                ))
            }
        }
        return entries.sorted { a, b in
            a.isDirectory != b.isDirectory ? a.isDirectory : a.name.localizedStandardCompare(b.name) == .orderedAscending
        }
    }

    public func readText(_ path: String) async throws -> RemoteText {
        let attributes = try await sftp.getAttributes(at: path)
        if let size = attributes.size, size > Self.maxTextBytes { throw FilesFailure.tooLarge }
        let buffer = try await sftp.withFile(filePath: path, flags: .read) { try await $0.readAll() }
        let bytes = Data(buffer.readableBytesView)
        guard bytes.count <= Self.maxTextBytes else { throw FilesFailure.tooLarge }
        guard !bytes.contains(0), let text = String(data: bytes, encoding: .utf8) else { throw FilesFailure.notText }
        return RemoteText(path: path, text: text, size: attributes.size, modified: attributes.accessModificationTime?.modificationTime)
    }

    /// Saves the text. Refuses when the file changed on the server since `original` was read,
    /// unless `force` (then the other change is overwritten).
    public func writeText(_ text: String, over original: RemoteText, force: Bool = false) async throws -> RemoteText {
        if !force {
            let now = try await sftp.getAttributes(at: original.path)
            if now.size != original.size || now.accessModificationTime?.modificationTime != original.modified { throw FilesFailure.changedOnServer }
        }
        try await sftp.withFile(filePath: original.path, flags: [.write, .truncate]) { file in
            try await file.write(ByteBuffer(bytes: Array(text.utf8)))
        }
        let saved = try await sftp.getAttributes(at: original.path)
        return RemoteText(path: original.path, text: text, size: saved.size, modified: saved.accessModificationTime?.modificationTime)
    }

    static func join(_ folder: String, _ name: String) -> String {
        folder.hasSuffix("/") ? folder + name : folder + "/" + name
    }

    public static func parent(_ path: String) -> String {
        let trimmed = path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
        guard let slash = trimmed.lastIndex(of: "/") else { return "/" }
        return slash == trimmed.startIndex ? "/" : String(trimmed[..<slash])
    }
}
