import SwiftUI

@MainActor
enum TaskFilter {
    /// Work notes (not projects or features) for one list.
    static func tasks(_ kind: ListKind, _ store: VaultStore, day: Date? = nil, completed: Bool = false) -> [TaskNote] {
        let today = Dates.localDate()
        return store.tasks.filter { t in
            guard t.isWork else { return false }
            let done = store.isCompleted(t)
            if kind == .today {
                // As on the Mac dashboard. Every day: To do and In progress tasks scheduled or due on it.
                // Today also lists every task in progress. Every day also lists the tasks finished on it.
                let d = Dates.localDate(day ?? Date())
                if done { return t.due == d || String(t.str("completedDate").prefix(10)) == d }
                if d == today && t.status == "in-progress" { return true }
                return (t.status == "to-do" || t.status == "in-progress") && (t.scheduled == d || t.due == d)
            }
            if done && !completed { return false }
            let dates = [t.scheduled, t.due].filter { !$0.isEmpty }
            switch kind {
            case .all: return true
            case .inProgress: return t.status == "in-progress"
            case .anytime: return dates.isEmpty
            case .scheduled: return !dates.isEmpty
            case .today: return false // handled above
            }
        }
    }

    /// Default folder for a new task: Develop, Writing, Life, then the others.
    static func defaultFolder(_ store: VaultStore, parent: TaskNote?) -> String? {
        if let parent, let f = store.folders.first(where: { $0.components(separatedBy: "/").first == parent.area }) { return f }
        let rank: (String) -> Int = { f in
            let n = areaName(f.components(separatedBy: "/").first ?? f).lowercased()
            if n.contains("dev") || n.contains("code") { return 0 }
            if n.contains("writ") { return 1 }
            if n.contains("life") { return 2 }
            return 3
        }
        return store.folders.filter { $0.contains("/") }.min { rank($0) < rank($1) } ?? store.folders.first
    }
}

enum GroupBy: String, CaseIterable, Identifiable {
    case project = "Project", feature = "Feature", status = "Status", priority = "Priority", none = "None"
    var id: String { rawValue }
    /// The choices in the Group By menu. Feature is only for project pages.
    static let menuCases: [GroupBy] = [.project, .status, .priority, .none]
}

enum SortBy: String, CaseIterable, Identifiable {
    case due = "Due Date", scheduled = "Scheduled Date", priority = "Priority", created = "Creation Date", title = "Title"
    var id: String { rawValue }
}

struct TaskGroup: Identifiable {
    var id: String
    var title: String
    var badge: TaskNote?
    var status: String?
    /// A space (area) group: its title is the folder name, e.g. "👩‍💻Develop".
    var space = false
    var tasks: [TaskNote]
}

/// Space order, as on the Mac: Develop, Writing, Life, then the others by name.
func sortAreas(_ areas: [String]) -> [String] {
    func rank(_ a: String) -> Int {
        let n = areaName(a).lowercased()
        if n.contains("dev") || n.contains("code") { return 0 }
        if n.contains("writ") { return 1 }
        if n.contains("life") { return 2 }
        return 3
    }
    return areas.sorted { rank($0) != rank($1) ? rank($0) < rank($1) : areaName($0).localizedCompare(areaName($1)) == .orderedAscending }
}

struct TaskListView: View {
    @Environment(VaultStore.self) private var store
    var kind: ListKind

    @AppStorage("groupBy") private var storedGroupBy: GroupBy = .project
    /// A saved Feature choice from older versions groups by project.
    private var groupBy: Binding<GroupBy> {
        Binding(get: { storedGroupBy == .feature ? .project : storedGroupBy }, set: { storedGroupBy = $0 })
    }
    @AppStorage("sortBy") private var sortBy: SortBy = .due
    @AppStorage("showCompleted") private var showCompleted = false
    @State private var statusFilter: Set<String> = []
    @State private var collapsed: Set<String> = []
    @State private var day = Date()
    @State private var openTask: String?
    @State private var newTask = false

    var body: some View {
        let tasks = TaskFilter.tasks(kind, store, day: kind == .today ? day : nil, completed: showCompleted)
            .filter { statusFilter.isEmpty || statusFilter.contains($0.status) }
        let groupBy = self.groupBy.wrappedValue
        let groups = Grouping.groups(tasks, by: groupBy, sort: sortBy, store: store)

        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                Text(kind.title).font(.pageTitle).padding(.horizontal, 16).padding(.bottom, 8)
                if kind == .today { WeekStrip(day: $day).padding(.bottom, 8) }
                if tasks.isEmpty {
                    EmptyState(kind: kind)
                }
                ForEach(groups) { group in
                    if groupBy != .none {
                        GroupHeader(group: group, collapsed: collapsed.contains(group.id)) {
                            if collapsed.contains(group.id) { collapsed.remove(group.id) } else { collapsed.insert(group.id) }
                        }
                    }
                    if !collapsed.contains(group.id) {
                        ForEach(group.tasks) { t in
                            TaskRow(task: t, showProject: groupBy != .project) { openTask = t.id }
                        }
                    }
                }
            }
            .padding(.bottom, 90)
        }
        .refreshable { await store.load() }
        .background(Color(.systemBackground))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                ListOptionsMenu(groupBy: self.groupBy, sortBy: $sortBy, showCompleted: $showCompleted, statusFilter: $statusFilter)
            }
        }
        .safeAreaInset(edge: .bottom) {
            QuickAddBar(placeholder: "What needs to be done?", dayChip: kind == .today ? day : nil) { title in
                await quickAdd(title)
            } onPlus: {
                newTask = true
            }
        }
        .sheet(item: $openTask) { TaskDetailView(id: $0) }
        .sheet(isPresented: $newTask) {
            NewTaskView(scheduled: kind == .today ? Dates.localDate(day) : (kind == .anytime ? "" : Dates.localDate()), onCreated: { openTask = $0.id })
        }
    }

    private func quickAdd(_ title: String) async {
        guard let folder = TaskFilter.defaultFolder(store, parent: nil) else { return }
        _ = await store.create(
            title: title, parent: nil, folder: folder, status: "to-do", priority: store.defaultPriority,
            scheduled: kind == .anytime ? "" : Dates.localDate(kind == .today ? day : Date()), due: ""
        )
    }
}

@MainActor
enum Grouping {
    static func sorted(_ tasks: [TaskNote], by sort: SortBy, store: VaultStore) -> [TaskNote] {
        func weight(_ t: TaskNote) -> Int { store.priorityOption(t.priority)?.weight ?? 0 }
        return tasks.sorted { a, b in
            switch sort {
            case .due, .scheduled:
                let ka = sort == .due ? (a.due.isEmpty ? a.scheduled : a.due) : a.scheduled
                let kb = sort == .due ? (b.due.isEmpty ? b.scheduled : b.due) : b.scheduled
                if ka != kb { return ka.isEmpty ? false : kb.isEmpty ? true : ka < kb }
            case .priority:
                if weight(a) != weight(b) { return weight(a) > weight(b) }
            case .created:
                if a.created != b.created { return a.created > b.created }
            case .title: break
            }
            return a.title.localizedCompare(b.title) == .orderedAscending
        }
    }

    static func groups(_ tasks: [TaskNote], by group: GroupBy, sort: SortBy, store: VaultStore) -> [TaskGroup] {
        let sortedTasks = sorted(tasks, by: sort, store: store)
        switch group {
        case .none:
            return [TaskGroup(id: "all", title: "", tasks: sortedTasks)]
        case .status:
            var out = store.statuses.compactMap { s -> TaskGroup? in
                let items = sortedTasks.filter { $0.status == s.value }
                return items.isEmpty ? nil : TaskGroup(id: s.value, title: s.label, status: s.value, tasks: items)
            }
            let known = Set(store.statuses.map(\.value))
            let other = sortedTasks.filter { !known.contains($0.status) }
            if !other.isEmpty { out.append(TaskGroup(id: "(other)", title: "No status", status: "", tasks: other)) }
            return out
        case .priority:
            var out = store.priorities.compactMap { p -> TaskGroup? in
                let items = sortedTasks.filter { $0.priority == p.value }
                return items.isEmpty ? nil : TaskGroup(id: p.value, title: p.label, tasks: items)
            }
            let known = Set(store.priorities.map(\.value))
            let other = sortedTasks.filter { !known.contains($0.priority) }
            if !other.isEmpty { out.append(TaskGroup(id: "(other)", title: "No priority", tasks: other)) }
            return out
        case .project, .feature:
            var order: [String] = []
            var byKey: [String: (note: TaskNote?, items: [TaskNote])] = [:]
            for t in sortedTasks {
                let note: TaskNote? = group == .project ? store.rootProject(of: t) : (store.feature(of: t) ?? store.rootProject(of: t))
                let key = note?.id ?? ""
                if byKey[key] == nil { order.append(key); byKey[key] = (note, []) }
                byKey[key]!.items.append(t)
            }
            return order
                .sorted { a, b in
                    if a.isEmpty != b.isEmpty { return a.isEmpty }
                    return (byKey[a]!.note?.name ?? "").localizedCompare(byKey[b]!.note?.name ?? "") == .orderedAscending
                }
                .map { key in
                    let entry = byKey[key]!
                    return TaskGroup(id: key.isEmpty ? "(none)" : key, title: entry.note?.name ?? "No Project", badge: entry.note, tasks: entry.items)
                }
        }
    }
}

struct GroupHeader: View {
    @Environment(VaultStore.self) private var store
    var group: TaskGroup
    var collapsed: Bool
    var toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 8) {
                if let badge = group.badge {
                    Circle().fill(projectColor(badge.name)).frame(width: 8, height: 8)
                    Text(group.title).fontWeight(.semibold).foregroundStyle(.primary)
                } else if group.space {
                    Text(group.title).fontWeight(.semibold).foregroundStyle(.primary)
                } else if let status = group.status {
                    StatusIcon(status: status, option: store.statusOption(status), size: 14)
                    Text(group.title).fontWeight(.semibold).foregroundStyle(.primary)
                } else {
                    Text(group.title).foregroundStyle(.secondary)
                }
                Text("\(group.tasks.count)").font(.footnote).foregroundStyle(.tertiary)
                Spacer()
                Image(systemName: "chevron.down").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                    .rotationEffect(.degrees(collapsed ? -90 : 0))
            }
            .lineLimit(1)
            .padding(.horizontal, 16)
            .padding(.top, 18)
            .padding(.bottom, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

struct TaskRow: View {
    @Environment(VaultStore.self) private var store
    var task: TaskNote
    var showProject = true
    var open: () -> Void
    @State private var confirmDelete = false

    var body: some View {
        row
            .contextMenu {
                Button { open() } label: { Label("Open", systemImage: "doc.text") }
                Button(role: .destructive) { confirmDelete = true } label: { Label("Delete", systemImage: "trash") }
            }
            .confirmationDialog("Delete “\(task.title)”?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { Task { _ = await store.trash(task) } }
            } message: {
                Text("The note moves to the vault's .trash folder. You can restore it from there in Obsidian.")
            }
    }

    private var row: some View {
        HStack(alignment: .top, spacing: 12) {
            StatusMenu(task: task) {
                StatusIcon(status: task.status, option: store.statusOption(task.status))
            } primaryAction: {
                toggleDone()
            }
            .padding(.top, 1)
            VStack(alignment: .leading, spacing: 4) {
                Text(task.title)
                    .strikethrough(store.isCompleted(task), color: .secondary)
                    .foregroundStyle(store.isCompleted(task) ? .secondary : .primary)
                    .multilineTextAlignment(.leading)
                let project = showProject ? store.rootProject(of: task) : nil
                if !task.issue.isEmpty || !task.due.isEmpty || !task.scheduled.isEmpty || project != nil || (store.priorityOption(task.priority)?.weight ?? 0) >= 3 {
                    HStack(spacing: 10) {
                        if !task.issue.isEmpty { Text(task.issue).font(.caption.monospaced()).foregroundStyle(.secondary) }
                        if !task.due.isEmpty { DateChip(icon: "flag", value: task.due) }
                        else if !task.scheduled.isEmpty { DateChip(icon: "calendar", value: task.scheduled) }
                        if let p = store.priorityOption(task.priority), p.weight >= 3 { PriorityIcon(option: p, size: 11) }
                        if let project {
                            HStack(spacing: 4) {
                                Circle().fill(projectColor(project.name)).frame(width: 6, height: 6)
                                Text(project.name).lineLimit(1)
                            }
                            .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .contentShape(Rectangle())
        .onTapGesture(perform: open)
    }

    private func toggleDone() {
        let done = store.statuses.first(where: \.isCompleted)?.value ?? "done"
        store.set(task, "status", .string(store.isCompleted(task) ? "to-do" : done))
    }
}

/// A status control: tap runs primaryAction, a long press lists every status.
struct StatusMenu<Label: View>: View {
    @Environment(VaultStore.self) private var store
    var task: TaskNote
    @ViewBuilder var label: Label
    var primaryAction: () -> Void

    var body: some View {
        Menu {
            ForEach(store.statuses) { s in
                Button {
                    store.set(task, "status", .string(s.value))
                } label: {
                    if s.value == task.status { SwiftUI.Label(s.label, systemImage: "checkmark") } else { Text(s.label) }
                }
            }
        } label: {
            label
        } primaryAction: {
            primaryAction()
        }
        .buttonStyle(.plain)
    }
}

struct ListOptionsMenu: View {
    @Environment(VaultStore.self) private var store
    @Binding var groupBy: GroupBy
    @Binding var sortBy: SortBy
    @Binding var showCompleted: Bool
    @Binding var statusFilter: Set<String>

    var body: some View {
        Menu {
            Picker(selection: $groupBy) {
                ForEach(GroupBy.menuCases) { Text($0.rawValue).tag($0) }
            } label: {
                Label("Group By", systemImage: "rectangle.split.1x2")
                Text(groupBy.rawValue)
            }
            .pickerStyle(.menu)
            Picker(selection: $sortBy) {
                ForEach(SortBy.allCases) { Text($0.rawValue).tag($0) }
            } label: {
                Label("Sort By", systemImage: "arrow.up.arrow.down")
                Text(sortBy.rawValue)
            }
            .pickerStyle(.menu)
            Section("Filter") {
                Menu {
                    Button("All statuses") { statusFilter = [] }
                    ForEach(store.statuses) { s in
                        Button {
                            if statusFilter.contains(s.value) { statusFilter.remove(s.value) } else { statusFilter.insert(s.value) }
                        } label: {
                            if statusFilter.contains(s.value) { Label(s.label, systemImage: "checkmark") } else { Text(s.label) }
                        }
                    }
                } label: {
                    Label("Status", systemImage: "circle")
                    Text(statusFilter.isEmpty ? "All" : store.statuses.filter { statusFilter.contains($0.value) }.map(\.label).joined(separator: ", "))
                }
                Toggle(isOn: $showCompleted) { Label("Show completed", systemImage: "checkmark.circle") }
            }
        } label: {
            Image(systemName: "line.3.horizontal").font(.system(size: 16, weight: .semibold))
        }
    }
}

struct QuickAddBar: View {
    var placeholder: String
    var dayChip: Date?
    var onSubmit: (String) async -> Void
    var onPlus: () -> Void
    @State private var text = ""
    @State private var busy = false
    @FocusState private var focused: Bool

    var body: some View {
        HStack(alignment: .bottom, spacing: 12) {
            Button(action: onPlus) {
                Image(systemName: "plus").font(.title3.weight(.medium))
                    .frame(width: 48, height: 48)
                    .background(.regularMaterial, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("New task with properties")
            VStack(alignment: .leading, spacing: 6) {
                if let dayChip, focused || !text.isEmpty {
                    Label(Dates.relative(Dates.localDate(dayChip)), systemImage: "calendar")
                        .font(.caption).padding(.horizontal, 8).padding(.vertical, 4)
                        .background(Color(.tertiarySystemFill), in: Capsule())
                }
                TextField(placeholder, text: $text)
                    .focused($focused)
                    .submitLabel(.done)
                    .onSubmit {
                        let title = text.trimmingCharacters(in: .whitespaces)
                        guard !title.isEmpty, !busy else { return }
                        busy = true
                        Task {
                            await onSubmit(title)
                            text = ""
                            busy = false
                        }
                    }
                    .disabled(busy)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 13)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 4)
    }
}

struct WeekStrip: View {
    @Binding var day: Date
    /// The shown week, in weeks from this week. Swipe left or right to change it.
    @State private var week = 0
    private static let range = -104...104

    private var cal: Calendar { Calendar.current }
    private var thisWeek: Date { cal.dateInterval(of: .weekOfYear, for: Date())?.start ?? Date() }

    /// Weeks from this week to the week of `d`.
    private func offset(of d: Date) -> Int {
        let start = cal.dateInterval(of: .weekOfYear, for: d)?.start ?? d
        return cal.dateComponents([.weekOfYear], from: thisWeek, to: start).weekOfYear ?? 0
    }

    var body: some View {
        TabView(selection: $week) {
            ForEach(Self.range, id: \.self) { w in
                weekRow(w).tag(w)
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .frame(height: 64)
        .onAppear { week = offset(of: day) }
        .onChange(of: day) { _, d in
            let w = offset(of: d)
            if w != week { withAnimation { week = w } }
        }
    }

    private func weekRow(_ w: Int) -> some View {
        let start = cal.date(byAdding: .weekOfYear, value: w, to: thisWeek) ?? thisWeek
        let days = (0..<7).compactMap { cal.date(byAdding: .day, value: $0, to: start) }
        return HStack {
            ForEach(days, id: \.self) { d in
                let selected = cal.isDate(d, inSameDayAs: day)
                Button { day = d } label: {
                    VStack(spacing: 6) {
                        Text(d.formatted(.dateTime.weekday(.narrow))).font(.caption).foregroundStyle(.secondary)
                        Text(d.formatted(.dateTime.day()))
                            .font(.body.weight(selected ? .semibold : .regular))
                            .frame(width: 34, height: 34)
                            .background(selected ? Color.primary : .clear, in: Circle())
                            .foregroundStyle(selected ? Color(.systemBackground) : cal.isDateInToday(d) ? .primary : .secondary)
                    }
                    .frame(maxWidth: .infinity)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 8)
    }
}

struct EmptyState: View {
    var kind: ListKind
    var body: some View {
        VStack(spacing: 6) {
            Text(kind == .today ? "All caught up!" : "No tasks").font(.headline)
            Text(kind == .today ? "You're all set for this day. Add tasks you want to work on." : "Tasks in this list show here.")
                .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(40)
    }
}
