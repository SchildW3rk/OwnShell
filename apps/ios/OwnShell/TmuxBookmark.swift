import Foundation
import OwnShellKit
import OwnShellSSH

struct TmuxBookmark: Codable, Hashable {
    let host: String
    let revision: Int64
    let name: String
    let saved: Date

    func matches(_ item: TeamProtocol.Item) -> Bool {
        item.kind == "host" && !item.filesOnly && item.key == host && revision == item.updatedAt && Tmux.valid(name)
    }

    static func all(in items: [TeamProtocol.Item]) throws -> [Self] {
        let hosts = Dictionary(grouping: items.filter { $0.kind == "host" }, by: \.key)
        return try [true, false].flatMap { personal in
            try record(personal).load()?.sessions.filter { entry in
                hosts[entry.host]?.contains { $0.isPersonal == personal && entry.matches($0) } == true
            } ?? []
        }.sorted { $0.saved > $1.saved }
    }

    static func remember(_ name: String, on item: TeamProtocol.Item) throws {
        let entry = Self(host: item.key, revision: item.updatedAt, name: name, saved: Date())
        guard entry.matches(item) else { throw Tmux.unavailable }
        let store = record(item.isPersonal)
        var list = try store.load() ?? List()
        list.sessions.removeAll { $0.host == item.key && ($0.revision != item.updatedAt || $0.name == name) }
        list.sessions.append(entry)
        try store.save(list)
    }

    static func forget(on item: TeamProtocol.Item, name: String? = nil) throws {
        let store = record(item.isPersonal)
        guard var list = try store.load() else { return }
        list.sessions.removeAll { $0.host == item.key && (name == nil || $0.name == name) }
        try store.save(list.sessions.isEmpty ? nil : list)
    }

    private static func record(_ personal: Bool) -> LocalRecord<List> {
        LocalRecord("lastTmux", service: personal ? PersonalItems.service : Store.service)
    }

    // Read the single bookmark written by earlier builds without rewriting it on launch.
    private struct List: Codable {
        var sessions: [TmuxBookmark] = []

        init() {}

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            if fields.contains(.sessions) {
                sessions = try fields.decode([TmuxBookmark].self, forKey: .sessions)
            } else {
                sessions = [try TmuxBookmark(from: decoder)]
            }
        }
    }
}
