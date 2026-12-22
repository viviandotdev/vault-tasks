import Foundation

/// One frontmatter value. TaskNotes writes scalars and lists only.
enum FMValue: Equatable {
    case string(String)
    case list([String])

    var string: String {
        switch self {
        case .string(let s): return s
        case .list(let l): return l.first ?? ""
        }
    }

    var list: [String] {
        switch self {
        case .string(let s): return s.isEmpty ? [] : [s]
        case .list(let l): return l
        }
    }
}

typealias Frontmatter = [String: FMValue]

enum FM {
    /// Split a note into (head, body). The head is the raw "---" block with its closing line, or "".
    static func split(_ text: String) -> (head: String, body: String) {
        var t = text
        if t.hasPrefix("\u{feff}") { t.removeFirst() }
        guard t.hasPrefix("---\n") || t.hasPrefix("---\r\n") else { return ("", t) }
        let firstLineEnd = t.firstIndex(of: "\n")!
        var idx = t.index(after: firstLineEnd)
        while idx < t.endIndex {
            let lineEnd = t[idx...].firstIndex(of: "\n")
            let line = t[idx..<(lineEnd ?? t.endIndex)]
            let next = lineEnd.map { t.index(after: $0) } ?? t.endIndex
            if line.trimmingCharacters(in: .whitespacesAndNewlines) == "---" && line.hasPrefix("---") {
                return (String(t[..<next]), String(t[next...]))
            }
            idx = next
        }
        return ("", t)
    }

    /// Parse the simple YAML that TaskNotes writes: `key: value`, `key: [a, b]`, and block lists.
    /// Nested maps are skipped.
    static func parse(_ head: String) -> Frontmatter {
        var out: Frontmatter = [:]
        let lines = head.components(separatedBy: "\n").map { $0.hasSuffix("\r") ? String($0.dropLast()) : $0 }
        guard lines.count >= 2 else { return out }
        var currentKey: String?
        var items: [String] = []
        var collecting = false

        func flush() {
            if let k = currentKey, collecting { out[k] = .list(items) }
            currentKey = nil
            items = []
            collecting = false
        }

        for line in lines.dropFirst() {
            if line.trimmingCharacters(in: .whitespaces) == "---" { break }
            if line.isEmpty { continue }
            if line.first == " " || line.first == "\t" || line.hasPrefix("- ") {
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                if trimmed.hasPrefix("- "), currentKey != nil {
                    collecting = true
                    items.append(unquote(String(trimmed.dropFirst(2))))
                } else if trimmed == "-", currentKey != nil {
                    collecting = true
                }
                continue
            }
            flush()
            guard let colon = line.firstIndex(of: ":") else { continue }
            let key = String(line[..<colon]).trimmingCharacters(in: .whitespaces)
            let raw = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
            if raw.isEmpty {
                currentKey = key
                out[key] = .string("")
            } else if raw.hasPrefix("[") && raw.hasSuffix("]") && !raw.hasPrefix("[[") {
                out[key] = .list(flowList(String(raw.dropFirst().dropLast())))
            } else {
                out[key] = .string(unquote(raw))
            }
        }
        flush()
        return out
    }

    private static func flowList(_ s: String) -> [String] {
        var parts: [String] = []
        var cur = ""
        var quote: Character?
        var depth = 0
        for ch in s {
            if let q = quote {
                cur.append(ch)
                if ch == q { quote = nil }
            } else if ch == "\"" || ch == "'" {
                quote = ch
                cur.append(ch)
            } else if ch == "[" {
                depth += 1; cur.append(ch)
            } else if ch == "]" {
                depth -= 1; cur.append(ch)
            } else if ch == "," && depth == 0 {
                parts.append(cur); cur = ""
            } else {
                cur.append(ch)
            }
        }
        if !cur.trimmingCharacters(in: .whitespaces).isEmpty { parts.append(cur) }
        return parts.map { unquote($0.trimmingCharacters(in: .whitespaces)) }.filter { !$0.isEmpty }
    }

    static func unquote(_ s: String) -> String {
        var v = s
        // Drop a trailing comment: "value # note".
        if !(v.hasPrefix("\"") || v.hasPrefix("'")), let r = v.range(of: " #") { v = String(v[..<r.lowerBound]) }
        if v.count >= 2, let f = v.first, let l = v.last, (f == "\"" && l == "\"") || (f == "'" && l == "'") {
            let inner = String(v.dropFirst().dropLast())
            return f == "\"" ? inner.replacingOccurrences(of: "\\\"", with: "\"").replacingOccurrences(of: "\\\\", with: "\\") : inner.replacingOccurrences(of: "''", with: "'")
        }
        return v
    }

    /// Set a property in the head, as the Mac app does: only the changed key's lines change.
    /// A string writes `key: value` ("" writes `key:`), a list writes a block list, nil removes the key.
    static func setProperty(_ head: String, _ key: String, _ value: PropValue?) -> String {
        let newLines: [String]
        switch value {
        case nil: newLines = []
        case .list(let l)?: newLines = ["\(key):"] + l.map { "  - \(yamlScalar($0))" }
        case .string(let s)?: newLines = [s.isEmpty ? "\(key):" : "\(key): \(s)"]
        }
        if head.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return value == nil ? head : "---\n\(newLines.joined(separator: "\n"))\n---\n"
        }
        let nl = head.contains("\r\n") ? "\r\n" : "\n"
        var lines = head.components(separatedBy: nl)
        guard let close = lines.indices.first(where: { $0 > 0 && lines[$0].trimmingTrailing() == "---" }) else { return head }
        let isKey: (String) -> Bool = { line in
            guard line.hasPrefix(key) else { return false }
            let rest = line.dropFirst(key.count).drop(while: { $0 == " " || $0 == "\t" })
            return rest.first == ":"
        }
        if let start = lines.indices.first(where: { $0 > 0 && $0 < close && isKey(lines[$0]) }) {
            var end = start + 1
            while end < close, let f = lines[end].first, f == " " || f == "\t", !lines[end].trimmingCharacters(in: .whitespaces).isEmpty { end += 1 }
            lines.replaceSubrange(start..<end, with: newLines)
        } else if value != nil {
            lines.insert(contentsOf: newLines, at: close)
        }
        return lines.joined(separator: nl)
    }

    static func hasProperty(_ head: String, _ key: String) -> Bool {
        head.components(separatedBy: "\n").contains { line in
            guard line.hasPrefix(key) else { return false }
            return line.dropFirst(key.count).drop(while: { $0 == " " }).first == ":"
        }
    }

    /// Plain YAML text when it is safe, else a JSON-quoted string: task → task, [[X]] → "[[X]]".
    static func yamlScalar(_ v: String) -> String {
        let safe = v.range(of: #"^[\p{L}\p{N}][\p{L}\p{N} _./-]*$"#, options: .regularExpression) != nil
        if safe && v.trimmingCharacters(in: .whitespaces) == v { return v }
        let escaped = v.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        return "\"\(escaped)\""
    }
}

enum PropValue: Equatable {
    case string(String)
    case list([String])
}

extension String {
    func trimmingTrailing() -> String {
        var s = self
        while let l = s.last, l == " " || l == "\t" || l == "\r" { s.removeLast() }
        return s
    }
}

enum Dates {
    static let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    /// Local time with offset, as TaskNotes writes it: 2026-11-25T01:40:33.424-05:00
    static func localIsoNow(_ d: Date = Date()) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd'T'HH:mm:ss.SSSxxx"
        return f.string(from: d)
    }

    static func localDate(_ d: Date = Date()) -> String { dayFormatter.string(from: d) }

    /// "2026-11-25" or "2026-11-25T01:40:33-05:00" → local midnight of that day.
    static func day(_ value: String) -> Date? {
        guard value.count >= 10 else { return nil }
        return dayFormatter.date(from: String(value.prefix(10)))
    }

    static func daysFromToday(_ value: String) -> Int? {
        guard let d = day(value) else { return nil }
        let cal = Calendar.current
        return cal.dateComponents([.day], from: cal.startOfDay(for: Date()), to: cal.startOfDay(for: d)).day
    }

    /// Today, Tomorrow, Yesterday, a weekday in the next week, or "Nov 16".
    static func relative(_ value: String) -> String {
        guard let diff = daysFromToday(value), let d = day(value) else { return value }
        switch diff {
        case 0: return "Today"
        case 1: return "Tomorrow"
        case -1: return "Yesterday"
        case 2..<7: return d.formatted(.dateTime.weekday(.abbreviated))
        default: return d.formatted(.dateTime.month(.abbreviated).day())
        }
    }
}
