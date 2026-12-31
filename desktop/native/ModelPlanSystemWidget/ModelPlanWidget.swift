// SPDX-License-Identifier: MIT
import Foundation
import SwiftUI
import WidgetKit

extension SystemWidgetTimeline: TimelineEntry {}

private struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> SystemWidgetTimeline {
        let now = Date()
        return SystemWidgetTimeline(date: now, rows: [
            SystemWidgetRow(name: "ModelPlan", remaining: 42, reset: now.addingTimeInterval(3600),
                            readAt: now, state: .fresh(staleAt: nil))
        ])
    }

    func getSnapshot(in context: Context, completion: @escaping (SystemWidgetTimeline) -> Void) {
        let entry = SystemWidgetTimeline.entries(SystemWidgetStore.read(), now: Date())[0]
        completion(context.isPreview && entry.rows.isEmpty ? placeholder(in: context) : entry)
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SystemWidgetTimeline>) -> Void) {
        let entries = SystemWidgetTimeline.entries(SystemWidgetStore.read(), now: Date())
        completion(Timeline(entries: entries, policy: entries.count > 1 ? .atEnd : .never))
    }
}

private struct Subscriptions: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.locale) private var locale
    let entry: SystemWidgetTimeline

    private var english: Bool { locale.language.languageCode?.identifier != "zh" }

    private func reading(_ row: SystemWidgetRow) -> some View {
        HStack(spacing: 5) {
            if let remaining = row.remaining {
                Text(verbatim: "\(remaining)%").bold().monospacedDigit()
            }
            Text(verbatim: row.state.caption(english: english))
        }
    }

    private func clocks(_ row: SystemWidgetRow) -> some View {
        HStack {
            if let reset = row.reset {
                Image(systemName: "arrow.clockwise").accessibilityLabel(english ? "Reset" : "重置")
                Text(reset, style: .relative)
            }
            if let read = row.readAt {
                Image(systemName: "clock").accessibilityLabel(english ? "Read" : "读取")
                Text(read, style: .time)
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .monospacedDigit()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if entry.rows.isEmpty {
                Text("ModelPlan").bold()
                Text(english ? "No data" : "读不到")
            } else if family == .systemSmall, let row = entry.rows.first {
                Text(verbatim: row.name).font(.headline)
                Spacer()
                reading(row).font(.title3)
                Spacer()
                clocks(row)
            } else {
                ForEach(Array(entry.rows.prefix(family == .systemMedium ? 3 : 7).indices), id: \.self) { index in
                    let row = entry.rows[index]
                    if index > 0 { Divider() }
                    if let url = SystemWidgetLink.url(for: row) {
                        Link(destination: url) {
                            VStack(alignment: .leading, spacing: 1) {
                                HStack {
                                    Text(verbatim: row.name).bold()
                                    Spacer()
                                    reading(row)
                                }
                                clocks(row)
                            }
                            .contentShape(Rectangle())
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
            }
        }
        .font(.callout)
        .lineLimit(family == .systemSmall ? 2 : 1)
        .minimumScaleFactor(0.8)
        .widgetURL(family == .systemSmall ? entry.rows.first.flatMap { SystemWidgetLink.url(for: $0) } : nil)
        .containerBackground(.background, for: .widget)
    }
}

@main
struct ModelPlanWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: SystemWidgetStore.kind, provider: Provider()) { entry in
            Subscriptions(entry: entry)
        }
        .configurationDisplayName("ModelPlan")
        .description("Subscription usage and reset times")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}
