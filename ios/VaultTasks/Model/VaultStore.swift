import Foundation
import SwiftUI

struct VaultError: LocalizedError {
    var message: String
    var errorDescription: String? { message }
}

/// Reads and writes task notes in the Obsidian vault folder the user picked.
/// It finds notes the same way as the Mac app: every folder named "…TaskNotes…",
/// plus notes tagged "project" in folders named "…Projects…".
@MainActor
@Observable
final class VaultStore {
    private(set) var root: URL?
    private(set) var tasks: [TaskNote] = []
    private(set) var folders: [String] = []
    private(set) var statuses: [Option] = defaultStatuses
    private(set) var priorities: [Option] = defaultPriorities
    private(set) var defaultPriority = "normal"
    private(set) var loading = false
    private(set) var downloading = 0
    var error: String?
    private(set) var loadedAt: Date?

    private static let bookmarkKey = "vaultBookmark"
    private var downloadRetries = 0

    init() {
        restoreBookmark()
    }

    var vaultName: String { root?.lastPathComponent ?? "" }

    // MARK: Folder access

    private func restoreBookmark() {
        guard let data = UserDefaults.standard.data(forKey: Self.bookmarkKey) else { return }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: data, options: [], relativeTo: nil, bookmarkDataIsStale: &stale) else { return }
        _ = url.startAccessingSecurityScopedResource()
        root = url
        if stale, let fresh = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
            UserDefaults.standard.set(fresh, forKey: Self.bookmarkKey)
        }
    }

    /// Keep access to a folder from the Files picker, and load it.
    func choose(folder url: URL) {
        root?.stopAccessingSecurityScopedResource()
        guard url.startAccessingSecurityScopedResource() else {
            error = "VaultTasks cannot open this folder."
            return
        }
        if let data = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
            UserDefaults.standard.set(data, forKey: Self.bookmarkKey)
        }
        root = url
        tasks = []
        Task { await load() }
    }

    func forget() {
        root?.stopAccessingSecurityScopedResource()
        UserDefaults.standard.removeObject(forKey: Self.bookmarkKey)
        root = nil
        tasks = []
        folders = []
    }

    // MARK: Load

    func load() async {
        guard let root, !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let result = try await Task.detached(priority: .userInitiated) { try VaultReader.read(root: root) }.value
            tasks = result.tasks
            folders = result.folders
            downloading = result.downloading
            applySettings(result.settings)
            error = nil
            loadedAt = Date()
        } catch {
            self.error = error.localizedDescription
        }
        // iCloud downloads notes that are not on the phone yet. Load again when they arrive.
        if downloading > 0 && downloadRetries < 10 {
            downloadRetries += 1
            Task {
                try? await Task.sleep(for: .seconds(3))
                await load()
            }
        } else {
            downloadRetries = 0
        }
    }

    private func applySettings(_ settings: [String: Any]?) {
        func options(_ key: String) -> [Option]? {
            guard let arr = settings?[key] as? [[String: Any]], !arr.isEmpty else { return nil }
            let opts = arr.compactMap { d -> (Option, Int)? in
                guard let v = d["value"] as? String else { return nil }
                let o = Option(
                    value: v,
                    label: d["label"] as? String ?? v,
                    color: Color(hex: d["color"] as? String ?? "#888888"),
                    isCompleted: d["isCompleted"] as? Bool ?? false,
                    weight: d["weight"] as? Int ?? 0
                )
                return (o, d["order"] as? Int ?? 0)
            }
            return opts.map(\.0)
        }
        statuses = options("customStatuses") ?? defaultStatuses
        priorities = (options("customPriorities") ?? defaultPriorities).sorted { $0.weight > $1.weight }
        defaultPriority = settings?["defaultTaskPriority"] as? String ?? "normal"
    }

    /// Load after a write: wait for a running load, then read the vault again.
    func reload() async {
        while loading { try? await Task.sleep(for: .milliseconds(100)) }
        await load()
    }

    // MARK: Lookups

    func note(_ id: String) -> TaskNote? { tasks.first { $0.id == id } }
    func note(named name: String) -> TaskNote? { tasks.first { $0.name == name } }

    func statusOption(_ v: String) -> Option? { statuses.first { $0.value == v } }
    func priorityOption(_ v: String) -> Option? { priorities.first { $0.value == v } }
    func isCompleted(_ t: TaskNote) -> Bool { statusOption(t.status)?.isCompleted ?? (t.status == "done") }
    func isActive(_ t: TaskNote) -> Bool { activeStatuses.contains(t.status) }

    var projectNotes: [TaskNote] { tasks.filter(\.isProject) }

    /// The project note a note belongs to, following each note's first project link.
    func rootProject(of t: TaskNote) -> TaskNote? {
        var seen = Set<String>()
        var name = t.projects.first
        while let n = name, seen.insert(n).inserted {
            guard let note = note(named: n) else { return nil }
            if note.isProject { return note }
            name = note.projects.first
        }
        return nil
    }

    /// The nearest feature above a note, or nil.
    func feature(of t: TaskNote) -> TaskNote? {
        guard let first = t.projects.first, let n = note(named: first), n.isFeature else { return nil }
        return n
    }

    /// The project's id prefix: "project-id", or the "[XYZ]" code of its name.
    func code(of project: TaskNote) -> String {
        let id = project.str("project-id")
        return id.isEmpty ? splitProject(project.name).code : id
    }

    /// Ongoing projects: project notes with To do or In progress work, most work first.
    var ongoingProjects: [(project: TaskNote, count: Int)] {
        var counts: [String: Int] = [:]
        for t in tasks where t.isWork && isActive(t) {
            if let p = rootProject(of: t) { counts[p.id, default: 0] += 1 }
        }
        return projectNotes
            .compactMap { p in counts[p.id].map { (p, $0) } }
            .sorted { $0.1 != $1.1 ? $0.1 > $1.1 : $0.0.name.localizedCompare($1.0.name) == .orderedAscending }
    }

    /// Every note a new task can be filed under: projects and features.
    var parents: [TaskNote] {
        tasks.filter { $0.isProject || $0.isFeature }
            .sorted { a, b in
                let ra = a.status == "in-progress" ? 0 : 1, rb = b.status == "in-progress" ? 0 : 1
                return ra != rb ? ra < rb : a.name.localizedCompare(b.name) == .orderedAscending
            }
    }

    // MARK: Writes

    private func replace(_ old: TaskNote, with new: TaskNote) {
        if let i = tasks.firstIndex(where: { $0.id == old.id }) { tasks[i] = new } else { tasks.append(new) }
    }

    /// Write a note. Refuses when the file changed on disk since the app read it.
    @discardableResult
    func save(_ t: TaskNote, head: String? = nil, body: String? = nil) throws -> TaskNote {
        let current = note(t.id) ?? t
        var next = current
        if let head { next.head = head; next.fm = FM.parse(head) }
        if let body { next.body = body }
        guard next.content != current.content else { return current }
        try VaultReader.checkUnchanged(current)
        try VaultReader.write(next.content, to: next.url)
        next.mtime = VaultReader.mtime(next.url)
        replace(current, with: next)
        return next
    }

    /// Set one property, as the Mac app does: also dateModified. Completing a task sets due to
    /// today (the vault keeps the completion date in due) and removes any completedDate.
    func set(_ t: TaskNote, _ key: String, _ value: PropValue?) {
        let current = note(t.id) ?? t
        let completed: Bool = {
            guard key == "status", case .string(let v)? = value else { return false }
            return statusOption(v)?.isCompleted ?? (v == "done")
        }()
        var head = FM.setProperty(current.head, key, value)
        if FM.hasProperty(head, "dateModified") { head = FM.setProperty(head, "dateModified", .string(Dates.localIsoNow())) }
        if completed { head = FM.setProperty(head, "due", .string(Dates.localDate())) }
        if key == "status" && FM.hasProperty(head, "completedDate") { head = FM.setProperty(head, "completedDate", nil) }
        do { try save(current, head: head) } catch { self.error = error.localizedDescription }
    }

    func setBody(_ t: TaskNote, _ body: String) {
        do { try save(t, body: body) } catch { self.error = error.localizedDescription }
    }

    /// Rename the note (the title is the filename) and update wikilinks in the vault.
    func rename(_ t: TaskNote, to title: String) async -> TaskNote? {
        guard let root else { return nil }
        let name = title.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ".md", with: "", options: [.anchored, .backwards])
        let current = note(t.id) ?? t
        guard !name.isEmpty, name != current.name else { return current }
        if name.contains(where: { "/\\:".contains($0) }) || name == "." || name == ".." {
            error = "The title cannot include / \\ or :."
            return nil
        }
        do {
            try VaultReader.checkUnchanged(current)
            try await Task.detached { try VaultReader.rename(current, to: name, root: root) }.value
        } catch {
            self.error = error.localizedDescription
            return nil
        }
        await reload()
        return tasks.first { $0.url.deletingLastPathComponent() == current.url.deletingLastPathComponent() && $0.name == name }
    }

    /// Make a task note, as the Mac app does. A task under a project gets the next issue number.
    func create(title: String, parent: TaskNote?, folder: String, status: String, priority: String, scheduled: String, due: String) async -> TaskNote? {
        guard let root else { return nil }
        let fileName = String(title.map { "\\/:*?\"<>|#^[]".contains($0) ? "-" : $0 }).trimmingCharacters(in: .whitespaces)
        guard !fileName.isEmpty else { return nil }
        let url = root.appendingPathComponent(folder, isDirectory: true).appendingPathComponent("\(fileName).md")
        let now = Dates.localIsoNow()
        var head = "---\n---\n"
        head = FM.setProperty(head, "status", .string(status))
        head = FM.setProperty(head, "scheduled", .string(scheduled))
        head = FM.setProperty(head, "priority", .string(priority))
        if !due.isEmpty { head = FM.setProperty(head, "due", .string(due)) }
        head = FM.setProperty(head, "dateCreated", .string(now))
        head = FM.setProperty(head, "dateModified", .string(now))
        head = FM.setProperty(head, "tags", .list(["task"]))
        do {
            if let parent {
                head = FM.setProperty(head, "projects", .list(["[[\(parent.name)]]"]))
                let project = parent.isProject ? parent : rootProject(of: parent)
                if let project {
                    let code = code(of: project)
                    if !code.isEmpty {
                        var maxN = 0
                        for t in tasks {
                            if t.issue.hasPrefix("\(code)-"), let n = Int(t.issue.dropFirst(code.count + 1)) { maxN = max(maxN, n) }
                            if t.isProject && self.code(of: t) == code { maxN = max(maxN, Int(t.str("taskCount")) ?? 0) }
                        }
                        let next = maxN + 1
                        head = FM.setProperty(head, "issue", .string("\(code)-\(next)"))
                        try save(project, head: FM.setProperty(project.head, "taskCount", .string(String(next))))
                    }
                }
            }
            if FileManager.default.fileExists(atPath: url.path) { throw VaultError(message: "A note named “\(fileName)” already exists.") }
            try VaultReader.write(head, to: url)
        } catch {
            self.error = error.localizedDescription
            return nil
        }
        await reload()
        return tasks.first { $0.url.standardizedFileURL == url.standardizedFileURL }
    }

    /// Delete a note: move it to the vault's ".trash" folder, where Obsidian keeps deleted notes.
    /// Returns false when the move failed. Refuses when the file changed on disk.
    func trash(_ t: TaskNote) async -> Bool {
        guard let root else { return false }
        let current = note(t.id) ?? t
        do {
            try VaultReader.checkUnchanged(current)
            try await Task.detached { try VaultReader.trash(current, root: root) }.value
        } catch {
            self.error = error.localizedDescription
            return false
        }
        tasks.removeAll { $0.id == current.id }
        await reload()
        return true
    }

    /// obsidian://open?vault=…&file=…
    func obsidianURL(_ t: TaskNote) -> URL? {
        var c = URLComponents()
        c.scheme = "obsidian"
        c.host = "open"
        c.queryItems = [URLQueryItem(name: "vault", value: vaultName), URLQueryItem(name: "file", value: t.rel)]
        return c.url
    }
}

/// File work that runs off the main thread.
enum VaultReader {
    struct Result: Sendable {
        var tasks: [TaskNote]
        var folders: [String]
        var downloading: Int
        nonisolated(unsafe) var settings: [String: Any]?
    }

    static func read(root: URL) throws -> Result {
        let fm = FileManager.default
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: root.path, isDirectory: &isDir), isDir.boolValue else {
            throw VaultError(message: "The vault folder is not available: \(root.path)")
        }
        var downloading = 0
        var taskFolders: [URL] = []
        findFolders(root, "tasknotes", &taskFolders)
        taskFolders.sort { $0.path < $1.path }

        var tasks: [TaskNote] = []
        for folder in taskFolders {
            var files: [URL] = []
            collect(folder, &files, &downloading)
            tasks += files.compactMap { readNote(root: root, folder: folder, url: $0) }
        }
        var projectFolders: [URL] = []
        findFolders(root, "projects", &projectFolders)
        for folder in projectFolders {
            var files: [URL] = []
            collect(folder, &files, &downloading)
            tasks += files.compactMap { readNote(root: root, folder: folder, url: $0) }.filter(\.isProject)
        }

        let settingsURL = root.appendingPathComponent(".obsidian/plugins/tasknotes/data.json")
        let settings = (try? Data(contentsOf: settingsURL)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }

        return Result(tasks: tasks, folders: taskFolders.map { rel(root, $0) }, downloading: downloading, settings: settings)
    }

    private static func children(_ dir: URL) -> [URL] {
        (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.isDirectoryKey], options: [])) ?? []
    }

    private static func isDirectory(_ url: URL) -> Bool {
        (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
    }

    static func findFolders(_ dir: URL, _ needle: String, _ out: inout [URL]) {
        for url in children(dir) where !url.lastPathComponent.hasPrefix(".") && isDirectory(url) {
            if url.lastPathComponent.lowercased().contains(needle) { out.append(url) } else { findFolders(url, needle, &out) }
        }
    }

    /// Markdown files under a folder. iCloud placeholders (".Name.md.icloud") start downloading.
    static func collect(_ dir: URL, _ out: inout [URL], _ downloading: inout Int, exts: Set<String> = ["md", "markdown"]) {
        for url in children(dir) {
            let name = url.lastPathComponent
            if name.hasPrefix(".") {
                if name.hasSuffix(".icloud") {
                    let real = String(name.dropFirst().dropLast(".icloud".count))
                    if exts.contains((real as NSString).pathExtension.lowercased()) {
                        try? FileManager.default.startDownloadingUbiquitousItem(at: url)
                        downloading += 1
                    }
                }
                continue
            }
            if isDirectory(url) { collect(url, &out, &downloading, exts: exts) }
            else if exts.contains(url.pathExtension.lowercased()) { out.append(url) }
        }
    }

    static func rel(_ root: URL, _ url: URL) -> String {
        let r = root.standardizedFileURL.path, p = url.standardizedFileURL.path
        if p.hasPrefix(r + "/") { return String(p.dropFirst(r.count + 1)) }
        return p
    }

    static func mtime(_ url: URL) -> Date {
        var u = url
        u.removeCachedResourceValue(forKey: .contentModificationDateKey)
        return (try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
    }

    static func readText(_ url: URL) -> String? {
        var result: String?
        var err: NSError?
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &err) { u in
            result = try? String(contentsOf: u, encoding: .utf8)
        }
        return result
    }

    static func readNote(root: URL, folder: URL, url: URL) -> TaskNote? {
        guard let text = readText(url) else { return nil }
        let (head, body) = FM.split(text)
        return TaskNote(
            url: url, rel: rel(root, url), folder: rel(root, folder),
            name: url.deletingPathExtension().lastPathComponent,
            fm: FM.parse(head), head: head, body: body, mtime: mtime(url)
        )
    }

    /// True when the file differs from the version the app read. A new mtime alone is not a change
    /// when the text is the same: iCloud and Obsidian touch notes without changing the text.
    static func checkUnchanged(_ t: TaskNote) throws {
        if mtime(t.url) == t.mtime { return }
        if readText(t.url) == t.content { return }
        throw VaultError(message: "“\(t.name)” changed on disk. Pull down to reload, then edit it again.")
    }

    static func write(_ text: String, to url: URL) throws {
        var coordErr: NSError?
        var writeErr: Error?
        NSFileCoordinator().coordinate(writingItemAt: url, options: .forReplacing, error: &coordErr) { u in
            do { try Data(text.utf8).write(to: u, options: .atomic) } catch { writeErr = error }
        }
        if let e = coordErr ?? writeErr { throw VaultError(message: "Cannot save \(url.lastPathComponent): \(e.localizedDescription)") }
    }

    /// Swap a note name inside wikilinks only: [[Old]], [[Old|alias]], and [[folder/Old]].
    static func rewriteLinks(_ text: String, old: String, new: String) -> String {
        guard !old.isEmpty, old != new else { return text }
        return text
            .replacingOccurrences(of: "[[\(old)|", with: "[[\(new)|")
            .replacingOccurrences(of: "[[\(old)]]", with: "[[\(new)]]")
            .replacingOccurrences(of: "/\(old)|", with: "/\(new)|")
            .replacingOccurrences(of: "/\(old)]]", with: "/\(new)]]")
    }

    /// Move a note to "<vault>/.trash". A name already there gets " 1", " 2", … as Obsidian does.
    static func trash(_ t: TaskNote, root: URL) throws {
        let fm = FileManager.default
        let dir = root.appendingPathComponent(".trash", isDirectory: true)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let ext = t.url.pathExtension
        var dest = dir.appendingPathComponent("\(t.name).\(ext)")
        var n = 1
        while fm.fileExists(atPath: dest.path) {
            dest = dir.appendingPathComponent("\(t.name) \(n).\(ext)")
            n += 1
        }
        var coordErr: NSError?
        var moveErr: Error?
        NSFileCoordinator().coordinate(writingItemAt: t.url, options: .forMoving, writingItemAt: dest, options: .forReplacing, error: &coordErr) { src, dst in
            do { try fm.moveItem(at: src, to: dst) } catch { moveErr = error }
        }
        if let e = coordErr ?? moveErr { throw VaultError(message: "Cannot delete \(t.name): \(e.localizedDescription)") }
    }

    static func rename(_ t: TaskNote, to name: String, root: URL) throws {
        let fm = FileManager.default
        let dest = t.url.deletingLastPathComponent().appendingPathComponent("\(name).\(t.url.pathExtension)")
        let sameFile = dest.path.lowercased() == t.url.path.lowercased()
        if fm.fileExists(atPath: dest.path) && !sameFile { throw VaultError(message: "A note named “\(name)” already exists.") }
        var coordErr: NSError?
        var moveErr: Error?
        NSFileCoordinator().coordinate(writingItemAt: t.url, options: .forMoving, writingItemAt: dest, options: .forReplacing, error: &coordErr) { src, dst in
            do {
                if sameFile {
                    let tmp = src.deletingLastPathComponent().appendingPathComponent(".\(name).renaming.md")
                    try fm.moveItem(at: src, to: tmp)
                    try fm.moveItem(at: tmp, to: dst)
                } else {
                    try fm.moveItem(at: src, to: dst)
                }
            } catch { moveErr = error }
        }
        if let e = coordErr ?? moveErr { throw VaultError(message: "Cannot rename \(t.name): \(e.localizedDescription)") }

        var files: [URL] = []
        var ignored = 0
        collect(root, &files, &ignored, exts: ["md", "markdown", "canvas", "base"])
        for file in files {
            guard let text = readText(file) else { continue }
            var next = rewriteLinks(text, old: t.name, new: name)
            if file.standardizedFileURL == dest.standardizedFileURL {
                let (head, body) = FM.split(next)
                if FM.hasProperty(head, "title") {
                    let quoted = "\"" + name.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") + "\""
                    next = FM.setProperty(head, "title", .string(quoted)) + body
                }
            }
            if next != text { try write(next, to: file) }
        }
    }
}
