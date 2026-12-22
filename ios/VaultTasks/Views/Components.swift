import SwiftUI

extension Font {
    /// Beam's large page titles use a serif face.
    static let pageTitle = Font.system(size: 34, weight: .regular, design: .serif)
}

/// Status circle: dashed for backlog, empty for to do, half for in progress, check for done.
struct StatusIcon: View {
    var status: String
    var option: Option?
    var size: CGFloat = 22

    var body: some View {
        let color = option?.color ?? .secondary
        ZStack {
            switch status {
            case "backlog":
                Circle().strokeBorder(color, style: StrokeStyle(lineWidth: 1.6, dash: [2.5, 2.5]))
            case "in-progress":
                Circle().strokeBorder(color, lineWidth: 1.6)
                HalfCircle().fill(color).padding(size * 0.2)
            case "":
                Circle().strokeBorder(Color.secondary.opacity(0.5), lineWidth: 1.4)
            default:
                if option?.isCompleted == true || status == "done" {
                    Circle().fill(color)
                    Image(systemName: "checkmark").font(.system(size: size * 0.5, weight: .bold)).foregroundStyle(.white)
                } else {
                    Circle().strokeBorder(color, lineWidth: 1.6)
                }
            }
        }
        .frame(width: size, height: size)
    }
}

private struct HalfCircle: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        let c = CGPoint(x: rect.midX, y: rect.midY)
        p.move(to: c)
        p.addArc(center: c, radius: rect.width / 2, startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: false)
        p.closeSubpath()
        return p
    }
}

/// Three bars, filled up to the priority's weight.
struct PriorityIcon: View {
    var option: Option?
    var size: CGFloat = 14

    var body: some View {
        let weight = option?.weight ?? 0
        let color = option?.color ?? .secondary
        HStack(alignment: .bottom, spacing: size * 0.12) {
            ForEach(1...3, id: \.self) { i in
                RoundedRectangle(cornerRadius: 1)
                    .fill(i <= weight ? color : Color.secondary.opacity(0.3))
                    .frame(width: size * 0.22, height: size * (0.4 + 0.3 * Double(i - 1)))
            }
        }
        .frame(width: size, height: size, alignment: .bottom)
    }
}

/// The round code badge of a project: "ADM" in a colored circle.
struct ProjectBadge: View {
    var name: String
    var size: CGFloat = 36

    var body: some View {
        let code = splitProject(name).code
        Circle()
            .fill(projectColor(name).gradient)
            .overlay {
                if code.isEmpty {
                    Image(systemName: "asterisk").font(.system(size: size * 0.4, weight: .bold)).foregroundStyle(.white)
                } else {
                    Text(code).font(.system(size: size * (code.count > 3 ? 0.24 : 0.3), weight: .bold, design: .rounded)).foregroundStyle(.white)
                }
            }
            .frame(width: size, height: size)
    }
}

private let palette: [Color] = [.blue, .purple, .teal, .pink, .orange, .green, .yellow, .red]

/// A stable color for a project name, as on the Mac.
func projectColor(_ name: String) -> Color {
    var hash = 0
    for ch in name.unicodeScalars { hash = (hash &* 31 &+ Int(ch.value)) % 2_147_483_647 }
    return palette[abs(hash) % palette.count]
}

/// A white rounded card, as in Beam's grouped forms.
struct Card<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        VStack(spacing: 0) { content }
            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
}

/// One row inside a Card: icon, label, value, chevron.
struct CardRow<Value: View>: View {
    var icon: String
    var label: String
    var chevron = false
    @ViewBuilder var value: Value

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon).frame(width: 22).foregroundStyle(.primary)
            Text(label)
            Spacer(minLength: 12)
            value.foregroundStyle(.secondary).lineLimit(1)
            if chevron { Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary) }
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 48)
        .contentShape(Rectangle())
    }
}

struct RowDivider: View {
    var body: some View { Divider().padding(.leading, 50) }
}

/// The round toolbar button of Beam (back, menu, close).
struct CircleButton: View {
    var icon: String
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: icon).font(.system(size: 16, weight: .semibold))
                .frame(width: 40, height: 40)
                .background(Color(.secondarySystemGroupedBackground), in: Circle())
                .overlay(Circle().strokeBorder(Color.primary.opacity(0.08)))
        }
        .buttonStyle(.plain)
    }
}

/// Short due/scheduled chip for a task row.
struct DateChip: View {
    var icon: String
    var value: String
    var body: some View {
        let diff = Dates.daysFromToday(value) ?? 1
        Label(Dates.relative(value), systemImage: icon)
            .font(.caption)
            .foregroundStyle(diff < 0 ? .red : diff == 0 ? .orange : .secondary)
            .labelStyle(.titleAndIcon)
    }
}
