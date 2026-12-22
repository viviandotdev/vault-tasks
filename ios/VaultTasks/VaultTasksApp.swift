import SwiftUI

@main
struct VaultTasksApp: App {
    @State private var store = VaultStore()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            Group {
                if store.root == nil {
                    OnboardingView()
                } else {
                    HomeView()
                }
            }
            .environment(store)
            .task { await store.load() }
            .onChange(of: phase) { _, now in
                // Notes change in Obsidian and on the Mac: read the vault again on return.
                if now == .active { Task { await store.load() } }
            }
            .alert("VaultTasks", isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(store.error ?? "")
            }
        }
    }
}

/// First screen: pick the Obsidian vault folder in Files.
struct OnboardingView: View {
    @Environment(VaultStore.self) private var store
    @State private var picking = false

    var body: some View {
        VStack(spacing: 24) {
            Spacer()
            Image(systemName: "checklist").font(.system(size: 56, weight: .light))
            Text("VaultTasks").font(.pageTitle)
            Text("VaultTasks reads your TaskNotes directly from your Obsidian vault. Choose the vault folder in Files, for example iCloud Drive › Obsidian › Vault.")
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 32)
            Spacer()
            Button {
                picking = true
            } label: {
                Text("Choose vault folder").font(.headline).frame(maxWidth: .infinity).padding(.vertical, 16)
                    .background(Color.primary, in: Capsule())
                    .foregroundStyle(Color(.systemBackground))
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 24)
        }
        .background(Color(.systemGroupedBackground))
        .fileImporter(isPresented: $picking, allowedContentTypes: [.folder]) { result in
            if case .success(let url) = result { store.choose(folder: url) }
        }
    }
}
