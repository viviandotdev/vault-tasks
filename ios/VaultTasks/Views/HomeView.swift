import SwiftUI

enum ListKind: String, Hashable, CaseIterable {
    case all, today, scheduled, anytime, inProgress

    var title: String {
        switch self {
        case .all: "All"
        case .today: "Today"
        case .scheduled: "Scheduled"
        case .anytime: "Anytime"
        case .inProgress: "In progress"
        }
    }

    var icon: String {
        switch self {
        case .all: "tray"
        case .today: "calendar"
        case .scheduled: "calendar.badge.clock"
        case .anytime: "infinity"
        case .inProgress: "circle.lefthalf.filled"
        }
    }
}

enum Route: Hashable {
    case list(ListKind)
    case projects
    case project(String)
    case search
}

struct HomeView: View {
    @Environment(VaultStore.self) private var store
    @State private var path = NavigationPath()
    @State private var newTask = false
    @State private var settings = false
    @State private var openTask: String?

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text("Tasks").font(.subheadline.weight(.semibold)).foregroundStyle(.secondary).padding(.top, 8)
                    LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                        ForEach([ListKind.all, .today, .scheduled, .anytime], id: \.self) { kind in
                            NavigationLink(value: Route.list(kind)) { tile(kind) }.buttonStyle(.plain)
                        }
                    }
                    NavigationLink(value: Route.list(.inProgress)) {
                        HStack {
                            StatusIcon(status: "in-progress", option: store.statusOption("in-progress"), size: 18)
                            Text("In progress")
                            Spacer()
                            Text("\(TaskFilter.tasks(.inProgress, store).count)").foregroundStyle(.secondary)
                        }
                        .padding(14)
                        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .buttonStyle(.plain)

                    NavigationLink(value: Route.projects) {
                        HStack(spacing: 4) {
                            Text("Projects").font(.subheadline.weight(.semibold))
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                        }
                        .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .padding(.top, 14)

                    // Ongoing projects, grouped by space: Develop, Writing, Life.
                    let ongoing = store.ongoingProjects
                    ForEach(sortAreas(Array(Set(ongoing.map(\.project.area)))), id: \.self) { space in
                        VStack(alignment: .leading, spacing: 0) {
                            Text(space).font(.footnote.weight(.semibold)).foregroundStyle(.secondary).padding(.top, 6)
                            ForEach(ongoing.filter { $0.project.area == space }, id: \.project.id) { item in
                                NavigationLink(value: Route.project(item.project.id)) {
                                    ProjectRow(project: item.project, count: item.count)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    if store.ongoingProjects.isEmpty && !store.loading {
                        Text(store.tasks.isEmpty ? "No task notes found in “\(store.vaultName)”." : "No ongoing projects.")
                            .foregroundStyle(.secondary).font(.subheadline)
                    }
                    if store.downloading > 0 {
                        Label("Downloading \(store.downloading) notes from iCloud…", systemImage: "icloud.and.arrow.down")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 90)
            }
            .refreshable { await store.load() }
            .background(Color(.systemGroupedBackground))
            .navigationTitle("Home")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { settings = true } label: { Image(systemName: "person.crop.circle").font(.title2) }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if store.loading { ProgressView() }
                }
            }
            .safeAreaInset(edge: .bottom) {
                HStack(spacing: 12) {
                    NavigationLink(value: Route.search) {
                        HStack {
                            Image(systemName: "magnifyingglass")
                            Text("Search")
                            Spacer()
                        }
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 16)
                        .frame(height: 48)
                        .background(.regularMaterial, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    Button { newTask = true } label: {
                        Image(systemName: "plus").font(.title3.weight(.medium))
                            .frame(width: 48, height: 48)
                            .background(.regularMaterial, in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("New task")
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 4)
            }
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .list(let kind): TaskListView(kind: kind)
                case .projects: ProjectsView()
                case .project(let id): ProjectDetailView(id: id)
                case .search: SearchView()
                }
            }
        }
        .sheet(isPresented: $newTask) {
            NewTaskView(onCreated: { openTask = $0.id })
        }
        .sheet(isPresented: $settings) { SettingsView() }
        .sheet(item: $openTask) { TaskDetailView(id: $0) }
    }

    private func tile(_ kind: ListKind) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack {
                Image(systemName: kind.icon)
                Spacer()
                Text("\(TaskFilter.tasks(kind, store).count)").foregroundStyle(.secondary)
            }
            Text(kind.title).font(.body.weight(.medium))
        }
        .padding(14)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

extension String: @retroactive Identifiable {
    public var id: String { self }
}

struct ProjectRow: View {
    @Environment(VaultStore.self) private var store
    var project: TaskNote
    var count: Int

    var body: some View {
        HStack(spacing: 14) {
            ProjectBadge(name: project.name, size: 40)
            VStack(alignment: .leading, spacing: 3) {
                Text(project.name).lineLimit(1)
                HStack(spacing: 4) {
                    StatusIcon(status: "to-do", option: nil, size: 11)
                    Text("\(count)")
                }
                .font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
        }
        .padding(.vertical, 8)
        .contentShape(Rectangle())
    }
}

struct SettingsView: View {
    @Environment(VaultStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var picking = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Vault") {
                    LabeledContent("Folder", value: store.vaultName)
                    LabeledContent("TaskNotes folders", value: "\(store.folders.count)")
                    LabeledContent("Notes", value: "\(store.tasks.count)")
                    if let at = store.loadedAt {
                        LabeledContent("Read", value: at.formatted(date: .omitted, time: .shortened))
                    }
                    Button("Read the vault again") { Task { await store.load() } }
                    Button("Choose another folder") { picking = true }
                }
                Section("TaskNotes folders") {
                    ForEach(store.folders, id: \.self) { Text($0).font(.footnote) }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .fileImporter(isPresented: $picking, allowedContentTypes: [.folder]) { result in
                if case .success(let url) = result { store.choose(folder: url) }
            }
        }
    }
}
