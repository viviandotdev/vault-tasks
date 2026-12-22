import SwiftUI

/// Beam's Task Properties form. Makes a note as the Mac app does.
struct NewTaskView: View {
    @Environment(VaultStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    var parentID: String?
    var onCreated: (TaskNote) -> Void

    @State private var title = ""
    @State private var text = ""
    @State private var parent: String?
    @State private var folder: String?
    @State private var status = "to-do"
    @State private var priority = ""
    @State private var scheduled: String
    @State private var due = ""
    @State private var picking: DateField?
    @State private var pickParent = false
    @State private var busy = false
    @FocusState private var titleFocused: Bool

    init(parentID: String? = nil, scheduled: String = Dates.localDate(), onCreated: @escaping (TaskNote) -> Void = { _ in }) {
        self.parentID = parentID
        self.onCreated = onCreated
        _parent = State(initialValue: parentID)
        _scheduled = State(initialValue: scheduled)
    }

    var body: some View {
        let parentNote = parent.flatMap { store.note($0) }
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    Card {
                        TextField("Title", text: $title, axis: .vertical).font(.headline).focused($titleFocused).padding(16)
                        Divider().padding(.leading, 16)
                        TextField("Description", text: $text, axis: .vertical).lineLimit(3...8).padding(16)
                    }
                    Card {
                        Button { pickParent = true } label: {
                            CardRow(icon: "square.stack.3d.up", label: "Project", chevron: true) {
                                Text(parentNote?.name ?? "None")
                            }
                        }
                        .buttonStyle(.plain)
                        if parentNote == nil && store.folders.count > 1 {
                            RowDivider()
                            Menu {
                                ForEach(store.folders, id: \.self) { f in
                                    Button(f) { folder = f }
                                }
                            } label: {
                                CardRow(icon: "folder", label: "Folder") {
                                    HStack(spacing: 6) {
                                        Text(currentFolder.map { areaName($0.components(separatedBy: "/").first ?? $0) } ?? "None")
                                        Image(systemName: "chevron.up.chevron.down").font(.caption2)
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    Card {
                        Button { picking = .due } label: {
                            CardRow(icon: "flag", label: "Due", chevron: true) { Text(due.isEmpty ? "None" : Dates.relative(due)) }
                        }
                        .buttonStyle(.plain)
                        RowDivider()
                        Button { picking = .scheduled } label: {
                            CardRow(icon: "calendar", label: "Scheduled", chevron: true) { Text(scheduled.isEmpty ? "None" : Dates.relative(scheduled)) }
                        }
                        .buttonStyle(.plain)
                        RowDivider()
                        Picker(selection: $status) {
                            ForEach(store.statuses) { Text($0.label).tag($0.value) }
                        } label: {
                            Label("Status", systemImage: "circle.dashed")
                        }
                        .pickerStyle(.menu)
                        .padding(.horizontal, 16).frame(minHeight: 48)
                        RowDivider()
                        Picker(selection: $priority) {
                            ForEach(store.priorities) { Text($0.label).tag($0.value) }
                        } label: {
                            Label("Priority", systemImage: "chart.bar")
                        }
                        .pickerStyle(.menu)
                        .padding(.horizontal, 16).frame(minHeight: 48)
                    }
                    if let f = currentFolder {
                        Text("Saves to \(f)").font(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4)
                    }
                }
                .padding(16)
            }
            .background(Color(.systemGroupedBackground))
            .navigationTitle("Task Properties")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if busy { ProgressView() } else {
                        Button { Task { await create() } } label: { Image(systemName: "checkmark") }
                            .disabled(title.trimmingCharacters(in: .whitespaces).isEmpty || currentFolder == nil)
                    }
                }
            }
            .sheet(item: $picking) { field in
                DatePickSheet(title: field.title, value: field == .due ? due : scheduled) { v in
                    if field == .due { due = v } else { scheduled = v }
                }
                .presentationDetents([.medium, .large])
            }
            .sheet(isPresented: $pickParent) {
                ParentPicker(selected: $parent)
            }
            .onAppear {
                if priority.isEmpty { priority = store.defaultPriority }
                titleFocused = true
            }
        }
    }

    private var currentFolder: String? {
        let parentNote = parent.flatMap { store.note($0) }
        if parentNote == nil, let folder { return folder }
        return TaskFilter.defaultFolder(store, parent: parentNote)
    }

    private func create() async {
        guard let folder = currentFolder else { return }
        busy = true
        defer { busy = false }
        let note = await store.create(
            title: title.trimmingCharacters(in: .whitespacesAndNewlines),
            parent: parent.flatMap { store.note($0) },
            folder: folder, status: status, priority: priority, scheduled: scheduled, due: due
        )
        guard let note else { return }
        if !text.isEmpty { store.setBody(note, text + "\n") }
        dismiss()
        onCreated(store.note(note.id) ?? note)
    }
}

/// Beam's Select Project sheet: search, None, then projects and features.
struct ParentPicker: View {
    @Environment(VaultStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Binding var selected: String?
    @State private var query = ""

    var body: some View {
        NavigationStack {
            List {
                Button { selected = nil; dismiss() } label: {
                    HStack {
                        Circle().strokeBorder(style: StrokeStyle(lineWidth: 1.4, dash: [3, 3])).frame(width: 26, height: 26).foregroundStyle(.secondary)
                        Text("None")
                        Spacer()
                        if selected == nil { Image(systemName: "checkmark") }
                    }
                }
                ForEach(matches) { n in
                    Button { selected = n.id; dismiss() } label: {
                        HStack(spacing: 12) {
                            if n.isProject { ProjectBadge(name: n.name, size: 26) } else {
                                Image(systemName: "square.stack").frame(width: 26)
                            }
                            VStack(alignment: .leading, spacing: 2) {
                                Text(n.name).lineLimit(1)
                                Text(n.isProject ? "Project · \(areaName(n.area))" : "Feature · \(store.rootProject(of: n)?.name ?? areaName(n.area))")
                                    .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                            }
                            Spacer()
                            if selected == n.id { Image(systemName: "checkmark") }
                        }
                    }
                }
            }
            .foregroundStyle(.primary)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always))
            .navigationTitle("Select Project")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button { dismiss() } label: { Image(systemName: "xmark") } }
            }
        }
    }

    private var matches: [TaskNote] {
        let q = query.trimmingCharacters(in: .whitespaces)
        let all = store.parents.filter { store.isActive($0) || $0.status.isEmpty || $0.id == selected || !q.isEmpty }
        return q.isEmpty ? all : all.filter { $0.name.localizedCaseInsensitiveContains(q) }
    }
}
