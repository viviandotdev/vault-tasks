import SwiftUI

/// Task details, as on the Mac: title (the filename), status, priority, due and scheduled can change.
/// Issue, created, projects, contexts, tags and file are shown. The note text can change too.
struct TaskDetailView: View {
    @Environment(VaultStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    @State private var id: String
    @State private var title = ""
    @State private var text = ""
    @State private var dirty = false
    @State private var saveTask: Task<Void, Never>?
    @State private var datePick: DateField?
    @State private var openProject: String?
    @State private var renaming = false
    @State private var confirmDelete = false
    @State private var deleted = false
    @FocusState private var titleFocused: Bool

    init(id: String) { _id = State(initialValue: id) }

    var body: some View {
        NavigationStack {
            Group {
                if let t = store.note(id) {
                    content(t)
                } else {
                    ContentUnavailableView("Task not found", systemImage: "questionmark.circle", description: Text("The note moved or was deleted. Pull down on the list to read the vault again."))
                }
            }
            .background(Color(.systemGroupedBackground))
            .navigationTitle("Task Details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { close() } label: { Image(systemName: "xmark") }.accessibilityLabel("Close")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if let t = store.note(id) { moreMenu(t) }
                }
            }
            .navigationDestination(item: $openProject) { ProjectDetailView(id: $0) }
        }
        .onAppear(perform: syncFromStore)
        .onChange(of: store.note(id)?.body) { _, _ in if !dirty { syncFromStore() } }
        .onDisappear { if !deleted { flush() } }
        .confirmationDialog(deleteTitle, isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { Task { await delete() } }
        } message: {
            Text("The note moves to the vault's .trash folder. You can restore it from there in Obsidian.")
        }
        .sheet(item: $datePick) { field in
            if let t = store.note(id) {
                DatePickSheet(title: field.title, value: field == .due ? t.due : t.scheduled) { value in
                    store.set(t, field.key, value.isEmpty ? nil : .string(value))
                }
                .presentationDetents([.medium, .large])
            }
        }
    }

    private func content(_ t: TaskNote) -> some View {
        ScrollView {
            VStack(spacing: 14) {
                Card {
                    TextField("Title", text: $title, axis: .vertical)
                        .font(.headline)
                        .focused($titleFocused)
                        .submitLabel(.done)
                        .onSubmit { titleFocused = false }
                        .onChange(of: titleFocused) { _, focused in if !focused { commitTitle() } }
                        .padding(16)
                    Divider().padding(.leading, 16)
                    ZStack(alignment: .topLeading) {
                        if text.isEmpty {
                            Text("Description").foregroundStyle(.tertiary).padding(.horizontal, 16).padding(.vertical, 12)
                        }
                        TextEditor(text: $text)
                            .scrollContentBackground(.hidden)
                            .frame(minHeight: 110)
                            .padding(.horizontal, 11)
                            .padding(.vertical, 4)
                            .onChange(of: text) { _, _ in queueSave() }
                    }
                }

                let projects = t.projects
                if !projects.isEmpty || !t.issue.isEmpty {
                    Card {
                        if !t.issue.isEmpty {
                            CardRow(icon: "number", label: "Issue") { Text(t.issue).monospaced() }
                        }
                        ForEach(Array(projects.enumerated()), id: \.offset) { i, name in
                            if i > 0 || !t.issue.isEmpty { RowDivider() }
                            let note = store.note(named: name)
                            Button { if let note { openProject = note.id } } label: {
                                CardRow(icon: note?.isFeature == true ? "square.stack" : "square.stack.3d.up", label: i == 0 ? "Project" : "", chevron: note != nil) {
                                    HStack(spacing: 6) {
                                        Circle().fill(projectColor(name)).frame(width: 8, height: 8)
                                        Text(name)
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                            .disabled(note == nil)
                        }
                    }
                }

                Card {
                    Button { datePick = .due } label: {
                        CardRow(icon: "flag", label: "Due", chevron: true) { dateText(t.due) }
                    }
                    .buttonStyle(.plain)
                    RowDivider()
                    Button { datePick = .scheduled } label: {
                        CardRow(icon: "calendar", label: "Scheduled", chevron: true) { dateText(t.scheduled) }
                    }
                    .buttonStyle(.plain)
                    RowDivider()
                    Menu {
                        ForEach(store.statuses) { s in
                            Button { store.set(t, "status", .string(s.value)) } label: {
                                if s.value == t.status { Label(s.label, systemImage: "checkmark") } else { Text(s.label) }
                            }
                        }
                    } label: {
                        CardRow(icon: "circle.dashed", label: "Status") {
                            HStack(spacing: 6) {
                                StatusIcon(status: t.status, option: store.statusOption(t.status), size: 16)
                                Text(store.statusOption(t.status)?.label ?? (t.status.isEmpty ? "None" : t.status))
                                Image(systemName: "chevron.up.chevron.down").font(.caption2)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    RowDivider()
                    Menu {
                        ForEach(store.priorities) { p in
                            Button { store.set(t, "priority", .string(p.value)) } label: {
                                if p.value == t.priority { Label(p.label, systemImage: "checkmark") } else { Text(p.label) }
                            }
                        }
                    } label: {
                        CardRow(icon: "chart.bar", label: "Priority") {
                            HStack(spacing: 6) {
                                PriorityIcon(option: store.priorityOption(t.priority))
                                Text(store.priorityOption(t.priority)?.label ?? (t.priority.isEmpty ? "None" : t.priority))
                                Image(systemName: "chevron.up.chevron.down").font(.caption2)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                }

                Card {
                    if !t.created.isEmpty {
                        CardRow(icon: "clock", label: "Created") { Text(t.created) }
                        RowDivider()
                    }
                    if !t.contexts.isEmpty {
                        CardRow(icon: "at", label: "Contexts") { Text(t.contexts.joined(separator: ", ")) }
                        RowDivider()
                    }
                    if !t.tags.isEmpty {
                        CardRow(icon: "tag", label: "Tags") { Text(t.tags.joined(separator: ", ")) }
                        RowDivider()
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        Label("File", systemImage: "doc").labelStyle(FileLabelStyle())
                        Text(t.rel).font(.footnote).foregroundStyle(.secondary).textSelection(.enabled)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                }

                if let url = store.obsidianURL(t) {
                    Button { openURL(url) } label: {
                        Label("Open in Obsidian", systemImage: "arrow.up.forward.square")
                            .frame(maxWidth: .infinity).padding(.vertical, 14)
                            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(16)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    @ViewBuilder private func dateText(_ v: String) -> some View {
        if v.isEmpty {
            Text("None")
        } else {
            let diff = Dates.daysFromToday(v) ?? 1
            Text(Dates.relative(v) + (Dates.relative(v) == v ? "" : " · \(v)"))
                .foregroundStyle(diff < 0 ? Color.red : Color.secondary)
        }
    }

    private func moreMenu(_ t: TaskNote) -> some View {
        Menu {
            if let url = store.obsidianURL(t) {
                Button { openURL(url) } label: { Label("Open in Obsidian", systemImage: "arrow.up.forward.square") }
            }
            if !t.issue.isEmpty {
                Button { UIPasteboard.general.string = t.issue } label: { Label("Copy issue", systemImage: "doc.on.doc") }
            }
            Button { UIPasteboard.general.string = t.title } label: { Label("Copy title", systemImage: "textformat") }
            Divider()
            Button(role: .destructive) { confirmDelete = true } label: { Label("Delete", systemImage: "trash") }
        } label: {
            Image(systemName: "ellipsis")
        }
    }

    private func syncFromStore() {
        guard let t = store.note(id) else { return }
        title = t.title
        text = t.body
        dirty = false
    }

    private func queueSave() {
        guard let t = store.note(id), text != t.body else { return }
        dirty = true
        saveTask?.cancel()
        saveTask = Task {
            try? await Task.sleep(for: .milliseconds(800))
            guard !Task.isCancelled else { return }
            flush()
        }
    }

    private func flush() {
        saveTask?.cancel()
        guard dirty, let t = store.note(id) else { return }
        dirty = false
        if text != t.body { store.setBody(t, text) }
    }

    /// Rename once: Return and losing focus both end the edit.
    private func commitTitle() {
        guard !renaming, let t = store.note(id) else { return }
        let next = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !next.isEmpty, next != t.title else { title = t.title; return }
        flush()
        renaming = true
        Task {
            if let renamed = await store.rename(t, to: next) {
                id = renamed.id
                syncFromStore()
            } else {
                title = t.title
            }
            renaming = false
        }
    }

    private var deleteTitle: String { "Delete “\(store.note(id)?.title ?? "task")”?" }

    private func delete() async {
        flush()
        guard let t = store.note(id) else { return }
        deleted = true
        if await store.trash(t) { dismiss() } else { deleted = false }
    }

    private func close() {
        flush()
        if titleFocused { commitTitle() }
        dismiss()
    }
}

private struct FileLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 12) {
            configuration.icon.frame(width: 22)
            configuration.title
        }
    }
}

enum DateField: String, Identifiable {
    case due, scheduled
    var id: String { rawValue }
    var key: String { rawValue }
    var title: String { self == .due ? "Due Date" : "Scheduled Date" }
}

/// Beam's Select Date sheet: quick choices, a custom calendar, and None.
struct DatePickSheet: View {
    @Environment(\.dismiss) private var dismiss
    var title: String
    var value: String
    var onPick: (String) -> Void
    @State private var custom = false
    @State private var date = Date()

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    Card {
                        ForEach(Array(choices.enumerated()), id: \.offset) { i, c in
                            if i > 0 { RowDivider() }
                            Button { pick(Dates.localDate(c.date)) } label: {
                                CardRow(icon: c.icon, label: c.label) {
                                    HStack(spacing: 6) {
                                        Text(c.date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day()))
                                        if Dates.localDate(c.date) == value { Image(systemName: "checkmark").foregroundStyle(.primary) }
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                        }
                        RowDivider()
                        Button { withAnimation { custom.toggle() } } label: {
                            CardRow(icon: "calendar.badge.plus", label: "Custom") {
                                Image(systemName: custom ? "chevron.down" : "chevron.right").font(.footnote.weight(.semibold))
                            }
                        }
                        .buttonStyle(.plain)
                        if custom {
                            DatePicker("Date", selection: $date, displayedComponents: .date)
                                .datePickerStyle(.graphical)
                                .padding(.horizontal, 12)
                            Button("Set \(date.formatted(.dateTime.month(.abbreviated).day().year()))") { pick(Dates.localDate(date)) }
                                .font(.headline)
                                .padding(.bottom, 14)
                        }
                    }
                    if !value.isEmpty {
                        Card {
                            Button { pick("") } label: {
                                CardRow(icon: "xmark.circle", label: "None") { Text(value) }
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(.red)
                        }
                    }
                }
                .padding(16)
            }
            .background(Color(.systemGroupedBackground))
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                }
            }
            .onAppear { if let d = Dates.day(value) { date = d } }
        }
    }

    private var choices: [(label: String, icon: String, date: Date)] {
        let cal = Calendar.current
        let now = Date()
        let endOfMonth = cal.date(byAdding: DateComponents(month: 1, day: -1), to: cal.dateInterval(of: .month, for: now)!.start)!
        return [
            ("Today", "calendar", now),
            ("Tomorrow", "sunrise", cal.date(byAdding: .day, value: 1, to: now)!),
            ("In 1 week", "calendar.badge.clock", cal.date(byAdding: .day, value: 7, to: now)!),
            ("End of month", "calendar.badge.exclamationmark", endOfMonth),
        ]
    }

    private func pick(_ v: String) {
        onPick(v)
        dismiss()
    }
}
