import SwiftUI

/// One note from a TaskNotes folder, or a project note.
struct TaskNote: Identifiable, Hashable {
    /// Absolute file URL.
    var url: URL
    /// Path relative to the vault root.
    var rel: String
    /// TaskNotes folder (relative to the vault) that holds this note.
    var folder: String
    /// File name without .md.
    var name: String
    var fm: Frontmatter
    /// Raw "---" block, or "".
    var head: String
    var body: String
    var mtime: Date

    var id: String { url.path }
    static func == (a: TaskNote, b: TaskNote) -> Bool { a.url == b.url && a.mtime == b.mtime && a.head == b.head && a.body == b.body }
    func hash(into h: inout Hasher) { h.combine(url) }

    func str(_ key: String) -> String { fm[key]?.string ?? "" }
    func list(_ key: String) -> [String] { fm[key]?.list.filter { !$0.isEmpty } ?? [] }

    var title: String { str("title").isEmpty ? name : str("title") }
    var status: String { list("status").first ?? "" }
    var priority: String { str("priority") }
    var issue: String { str("issue") }
    var due: String { String(str("due").prefix(10)) }
    var scheduled: String { String(str("scheduled").prefix(10)) }
    var created: String { String(str("dateCreated").prefix(10)) }
    var tags: [String] { list("tags").map { $0.hasPrefix("#") ? String($0.dropFirst()) : $0 } }
    var contexts: [String] { list("contexts").map(wikiText) }

    /// Project names, without wiki-link brackets or folder paths.
    var projects: [String] {
        var seen = Set<String>()
        return list("projects").map(wikiText).filter { seen.insert($0).inserted }
    }

    func hasTag(_ t: String) -> Bool { tags.contains(t) }
    var isProject: Bool { hasTag("project") }
    var isFeature: Bool { hasTag("feature") }
    /// Projects and features group tasks; every other note is work.
    var isWork: Bool { !isProject && !isFeature }

    /// The area is the first folder of the path, e.g. "👩‍💻Develop".
    var area: String { rel.components(separatedBy: "/").first ?? "" }

    var content: String { head + body }
}

/// "[[Folder/Note|Alias]]" → "Alias", "[[[MED]-Media Player]]" → "[MED]-Media Player".
func wikiText(_ s: String) -> String {
    guard s.hasPrefix("[["), s.hasSuffix("]]") else { return s }
    let inner = String(s.dropFirst(2).dropLast(2))
    let parts = inner.components(separatedBy: "|")
    if parts.count > 1 { return parts[1] }
    return inner.components(separatedBy: "/").last ?? inner
}

/// "[SCB]- Dub App Screens" → ("SCB", "Dub App Screens").
func splitProject(_ p: String) -> (code: String, name: String) {
    guard p.hasPrefix("["), let close = p.firstIndex(of: "]") else { return ("", p) }
    let code = String(p[p.index(after: p.startIndex)..<close])
    var rest = p[p.index(after: close)...].drop(while: { $0 == " " })
    if rest.first == "-" { rest = rest.dropFirst() }
    let name = rest.trimmingCharacters(in: .whitespaces)
    return (code, name.isEmpty ? p : name)
}

/// "👩‍💻Develop" → "Develop".
func areaName(_ area: String) -> String {
    let trimmed = area.drop(while: { !$0.isLetter && !$0.isNumber })
    return trimmed.isEmpty ? area : String(trimmed).trimmingCharacters(in: .whitespaces)
}

struct Option: Identifiable, Hashable {
    var value: String
    var label: String
    var color: Color
    var isCompleted = false
    var weight = 0
    var id: String { value }
}

extension Color {
    init(hex: String) {
        var s = hex.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("#") { s.removeFirst() }
        if s.count == 3 { s = s.map { "\($0)\($0)" }.joined() }
        let v = UInt64(s, radix: 16) ?? 0x888888
        self.init(red: Double((v >> 16) & 0xff) / 255, green: Double((v >> 8) & 0xff) / 255, blue: Double(v & 0xff) / 255)
    }
}

let defaultStatuses: [Option] = [
    Option(value: "backlog", label: "Backlog", color: Color(hex: "#cccccc")),
    Option(value: "to-do", label: "To do", color: Color(hex: "#808080")),
    Option(value: "in-progress", label: "In progress", color: Color(hex: "#0066cc")),
    Option(value: "done", label: "Done", color: Color(hex: "#00aa00"), isCompleted: true),
]

let defaultPriorities: [Option] = [
    Option(value: "none", label: "None", color: Color(hex: "#cccccc"), weight: 0),
    Option(value: "low", label: "Low", color: Color(hex: "#00aa00"), weight: 1),
    Option(value: "normal", label: "Normal", color: Color(hex: "#ffaa00"), weight: 2),
    Option(value: "high", label: "High", color: Color(hex: "#ff0000"), weight: 3),
]

/// A project is "ongoing" when it has tasks with one of these statuses.
let activeStatuses: Set<String> = ["to-do", "in-progress"]
