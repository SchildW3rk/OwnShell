import Citadel
import Foundation
import NIOCore

public struct RemoteEntry: Identifiable, Hashable, Sendable {
    public let name: String
    public let path: String
    public let isDirectory: Bool
    /// A symbolic link (isDirectory then tells what it points to).
    public let isLink: Bool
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
        await connection.close()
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
                let isLink = (attributes.permissions ?? 0) & 0o170000 == 0o120000
                if isLink { attributes = (try? await sftp.getAttributes(at: full)) ?? attributes }
                entries.append(RemoteEntry(
                    name: component.filename, path: full,
                    isDirectory: (attributes.permissions ?? 0) & 0o170000 == 0o040000, isLink: isLink,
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

    public func createFolder(_ path: String) async throws {
        try await sftp.createDirectory(atPath: path)
    }

    /// Creates an empty file; fails when something with that name exists.
    public func createFile(_ path: String) async throws {
        try await sftp.withFile(filePath: path, flags: [.write, .create, .forceCreate]) { _ in }
    }

    /// Deletes a file, or a folder with everything in it. A link is removed, never followed.
    public func delete(_ entry: RemoteEntry) async throws {
        guard entry.isDirectory && !entry.isLink else { return try await sftp.remove(at: entry.path) }
        for child in try await list(entry.path) { try await delete(child) }
        try await sftp.rmdir(at: entry.path)
    }

    /// Copies a local file to `path`, replacing what is there. `progress` gets the bytes sent so far.
    public func upload(_ local: URL, to path: String, progress: @escaping @Sendable (UInt64) -> Void = { _ in }) async throws {
        let handle = try FileHandle(forReadingFrom: local)
        defer { try? handle.close() }
        try await sftp.withFile(filePath: path, flags: [.write, .create, .truncate]) { file in
            var offset: UInt64 = 0
            while let chunk = try handle.read(upToCount: 32_000), !chunk.isEmpty {
                try Task.checkCancellation()
                try await file.write(ByteBuffer(bytes: chunk), at: offset)
                offset += UInt64(chunk.count)
                progress(offset)
            }
        }
    }

    public static func join(_ folder: String, _ name: String) -> String {
        folder.hasSuffix("/") ? folder + name : folder + "/" + name
    }

    public static func parent(_ path: String) -> String {
        let trimmed = path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
        guard let slash = trimmed.lastIndex(of: "/") else { return "/" }
        return slash == trimmed.startIndex ? "/" : String(trimmed[..<slash])
    }
}
