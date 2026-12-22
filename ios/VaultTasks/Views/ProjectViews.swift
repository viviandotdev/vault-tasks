import SwiftUI

enum ProjectGrouping: String, CaseIterable, Identifiable {
    case space = "Space", status = "Status"
    var id: String { rawValue }
}

/// Every project note, grouped by its space (Develop, Writing, Life) or by status.
/// Names show in full, with the [CODE] prefix.
struct ProjectsView: View {
    @Environment(VaultStore.self) private var store
    @State private var collapsed: Set<String> = []
    @State private var area = ""
    @AppStorage("projectGrouping") private var grouping: ProjectGrouping = .space

    var body: some View {
        let areas = sortAreas(Array(Set(store.projectNotes.map(\.area))))
        let projects = store.projectNotes.filter { area.isEmpty || $0.area == area }
        let counts = Dictionary(uniqueKeysWithValues: store.ongoingProjects.map { ($0.project.id, $0.count) })
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                Text("Projects").font(.pageTitle).padding(.horizontal, 16).padding(.bottom, 8)
                ForEach(groups(projects)) { group in
                    GroupHeader(group: group, collapsed: collapsed.contains(group.id)) {
                        if collapsed.contains(group.id) { collapsed.remove(group.id) } else { collapsed.insert(group.id) }
                    }
                    if !collapsed.contains(group.id) {
                        ForEach(group.tasks) { p in
                            NavigationLink(value: Route.project(p.id)) {
                                ProjectRow(project: p, count: counts[p.id] ?? 0)
                            }
                            .buttonStyle(.plain)
                            .padding(.horizontal, 16)
                        }
                    }
                }
            }
            .padding(.bottom, 30)
        }
        .refreshable { await store.load() }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Picker(selection: $grouping) {
                        ForEach(ProjectGrouping.allCases) { Text($0.rawValue).tag($0) }
                    } label: {
                        Label("Group By", systemImage: "rectangle.split.1x2")
                        Text(grouping.rawValue)
                    }
                    .pickerStyle(.menu)
                    Picker("Space", selection: $area) {
                        Text("All spaces").tag("")
                        ForEach(areas, id: \.self) { Text(areaName($0)).tag($0) }
                    }
                } label: {
                    Image(systemName: "line.3.horizontal.decrease")
                }
            }
        }
    }

    private func groups(_ projects: [TaskNote]) -> [TaskGroup] {
        let sorted = projects.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
        if grouping == .space {
            return sortAreas(Array(Set(sorted.map(\.area)))).map { a in
                TaskGroup(id: "space:" + a, title: a, space: true, tasks: sorted.filter { $0.area == a })
            }
        }
        var out = store.statuses.compactMap { s -> TaskGroup? in
            let items = sorted.filter { $0.status == s.value }
            return items.isEmpty ? nil : TaskGroup(id: s.value, title: s.label, status: s.value, tasks: items)
        }
        // In progress first, as on the Mac.
        out.sort { ($0.id == "in-progress" ? 0 : 1) < ($1.id == "in-progress" ? 0 : 1) }
        let known = Set(store.statuses.map(\.value))
        let other = sorted.filter { !known.contains($0.status) }
        if !other.isEmpty { out.append(TaskGroup(id: "(other)", title: "No status", status: "", tasks: other)) }
        return out
    }
}

/// A project page: badge, full name, status and priority, progress, and its tasks by feature.
struct ProjectDetailView: View {
    @Environment(VaultStore.self) private var store
    @Environment(\.openURL) private var openURL
    var id: String
    @State private var openTask: String?
    @State private var newTask = false
    @State private var showCompleted = false
    @State private var datePick: DateField?

    var body: some View {
        if let p = store.note(id) {
            page(p)
        } else {
            ContentUnavailableView("Project not found", systemImage: "questionmark.circle")
        }
    }

    private func page(_ p: TaskNote) -> some View {
        let all = store.tasks.filter { $0.isWork && store.rootProject(of: $0)?.id == p.id }
        let done = all.filter { store.isCompleted($0) }.count
        let visible = all.filter { showCompleted || !store.isCompleted($0) }
        let groups = Grouping.groups(visible, by: .feature, sort: .due, store: store)
            .map { g in g.badge?.id == p.id ? TaskGroup(id: g.id, title: "Project tasks", badge: nil, tasks: g.tasks) : g }
        return ScrollView {
            VStack(spacing: 14) {
                VStack(spacing: 8) {
                    ProjectBadge(name: p.name, size: 64)
                    Text(p.name).font(.title2.weight(.semibold)).multilineTextAlignment(.center)
                    if let summary = summary(p) {
                        Text(summary).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center).lineLimit(3)
                    }
                }
                .padding(.top, 8)

                HStack(spacing: 10) {
                    Button { datePick = .due } label: {
                        chip(icon: "calendar", text: p.due.isEmpty ? "None" : Dates.relative(p.due))
                    }
                    .buttonStyle(.plain)
                    Menu {
                        ForEach(store.statuses) { s in
                            Button { store.set(p, "status", .string(s.value)) } label: {
                                if s.value == p.status { Label(s.label, systemImage: "checkmark") } else { Text(s.label) }
                            }
                        }
                    } label: {
                        chip(view: AnyView(StatusIcon(status: p.status, option: store.statusOption(p.status), size: 16)),
                             text: store.statusOption(p.status)?.label ?? "None")
                    }
                    .buttonStyle(.plain)
                    Menu {
                        ForEach(store.priorities) { o in
                            Button { store.set(p, "priority", .string(o.value)) } label: {
                                if o.value == p.priority { Label(o.label, systemImage: "checkmark") } else { Text(o.label) }
                            }
                        }
                    } label: {
                        chip(view: AnyView(PriorityIcon(option: store.priorityOption(p.priority), size: 16)),
                             text: store.priorityOption(p.priority)?.label ?? "None")
                    }
                    .buttonStyle(.plain)
                }

                Text("Tasks").font(.subheadline.weight(.semibold)).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                Card {
                    HStack(spacing: 12) {
                        Text("Progress")
                        ProgressView(value: all.isEmpty ? 0 : Double(done), total: Double(max(all.count, 1)))
                            .tint(.green)
                        Text("\(done)/\(all.count)").foregroundStyle(.secondary).monospacedDigit()
                    }
                    .padding(16)
                }
                Card {
                    if visible.isEmpty {
                        Text("No open tasks.").foregroundStyle(.secondary).padding(20)
                    }
                    ForEach(groups) { g in
                        if groups.count > 1 || g.badge != nil {
                            HStack(spacing: 6) {
                                if let f = g.badge {
                                    StatusIcon(status: f.status, option: store.statusOption(f.status), size: 13)
                                }
                                Text(g.title).font(.subheadline.weight(.semibold))
                                Text("\(g.tasks.count)").font(.caption).foregroundStyle(.tertiary)
                                Spacer()
                            }
                            .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 2)
                            .contentShape(Rectangle())
                            .onTapGesture { if let f = g.badge { openTask = f.id } }
                        }
                        ForEach(g.tasks) { t in
                            TaskRow(task: t, showProject: false) { openTask = t.id }
                        }
                    }
                }
                Toggle("Show completed", isOn: $showCompleted).padding(.horizontal, 4)
                if let url = store.obsidianURL(p) {
                    Button { openURL(url) } label: {
                        Label("Open in Obsidian", systemImage: "arrow.up.forward.square").frame(maxWidth: .infinity).padding(.vertical, 12)
                    }
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.roundedRectangle(radius: 14))
                }
            }
            .padding(16)
            .padding(.bottom, 70)
        }
        .refreshable { await store.load() }
        .background(Color(.systemGroupedBackground))
        .navigationBarTitleDisplayMode(.inline)
        .overlay(alignment: .bottomTrailing) {
            Button { newTask = true } label: {
                Image(systemName: "plus").font(.title2.weight(.medium)).foregroundStyle(Color(.systemBackground))
                    .frame(width: 56, height: 56).background(Color.primary, in: Circle())
            }
            .padding(20)
            .accessibilityLabel("New task in this project")
        }
        .sheet(item: $openTask) { TaskDetailView(id: $0) }
        .sheet(isPresented: $newTask) { NewTaskView(parentID: p.id, onCreated: { openTask = $0.id }) }
        .sheet(item: $datePick) { field in
            DatePickSheet(title: field.title, value: p.due) { v in store.set(p, "due", v.isEmpty ? nil : .string(v)) }
                .presentationDetents([.medium, .large])
        }
    }

    /// The first plain paragraph of the project note.
    private func summary(_ p: TaskNote) -> String? {
        p.body.components(separatedBy: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty && !$0.hasPrefix("#") && !$0.hasPrefix("```") && !$0.hasPrefix("!") && !$0.hasPrefix("-") && !$0.hasPrefix(">") }
    }

    private func chip(icon: String? = nil, view: AnyView? = nil, text: String) -> some View {
        VStack(spacing: 6) {
            if let view { view } else if let icon { Image(systemName: icon) }
            Text(text).font(.subheadline).lineLimit(1)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 12)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
}

/// Search titles, issues and projects of work notes.
struct SearchView: View {
    @Environment(VaultStore.self) private var store
    @State private var query = ""
    @State private var completed = false
    @State private var openTask: String?

    var body: some View {
        let q = query.trimmingCharacters(in: .whitespaces)
        let results = q.isEmpty ? [] : store.tasks.filter { t in
            guard t.isWork, store.isCompleted(t) == completed else { return false }
            return t.title.localizedCaseInsensitiveContains(q) || t.issue.localizedCaseInsensitiveContains(q)
                || t.projects.contains { $0.localizedCaseInsensitiveContains(q) }
        }
        .sorted { $0.title.localizedCompare($1.title) == .orderedAscending }
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                Picker("", selection: $completed) {
                    Text("Open").tag(false)
                    Text("Completed").tag(true)
                }
                .pickerStyle(.segmented)
                .padding(16)
                if !q.isEmpty && results.isEmpty {
                    Text("No results for “\(q)”").foregroundStyle(.secondary).frame(maxWidth: .infinity).padding(40)
                }
                ForEach(results) { t in TaskRow(task: t) { openTask = t.id } }
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Tasks, issues and projects")
        .navigationTitle("Search")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $openTask) { TaskDetailView(id: $0) }
    }
}
