// SPDX-License-Identifier: MIT
import Foundation
#if canImport(ModelPlanDock)
import ModelPlanDock
#endif

#if SYSTEM_WIDGET_CHECKS
@main enum WidgetChecks {
    static func main() throws { try runSystemWidgetChecks() }
}
#endif

func runSystemWidgetChecks() throws {
    let now = Date(timeIntervalSince1970: 60_000)
    let reset = now.addingTimeInterval(600)
    let expiry = now.addingTimeInterval(300)
    func row(_ name: String, _ state: SystemWidgetState, read: Date = now) -> SystemWidgetRow {
        SystemWidgetRow(name: name, remaining: 4, reset: reset, readAt: read, state: state)
    }
    let ordinary = row("A & B", .fresh(staleAt: expiry))
    let risk = row("B", .risk(staleAt: expiry))
    let used = row("C", .usedUp(staleAt: reset))
    let rows = [ordinary, risk, used]
    precondition(risk.state.caption(english: true) == "runs out early")
    precondition(SystemWidgetState.stale.caption(english: false) == "旧")
    let entries = SystemWidgetTimeline.entries(rows, now: now)
    precondition(entries.map(\.date) == [now, expiry, reset])
    precondition(entries[0].rows == [used, risk, ordinary])
    precondition(entries[1].rows.map(\.name) == ["C", "A & B", "B"])
    precondition(entries[2].rows.allSatisfy { $0.state == .stale && $0.reset == nil && $0.remaining == 4 })
    precondition(SystemWidgetTimeline.entries([], now: now).count == 1)

    let url = SystemWidgetLink.url(for: ordinary)!
    precondition(SystemWidgetLink.index(for: url, rows: entries[0].rows) == 2)
    precondition(SystemWidgetLink.index(for: url, rows: [risk]) == nil)
    precondition(SystemWidgetLink.index(for: url, rows: [ordinary, ordinary]) == nil)
    precondition(!SystemWidgetLink.isValid(URL(string: "modelplan-widget://deck?name=B&name=C")!))

    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    let first = try SystemWidgetStore.publish(rows, to: file)
    let same = try SystemWidgetStore.publish(rows, to: file)
    precondition(first && !same)
    let objects = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [[String: Any]]
    for object in objects {
        precondition(Set(object.keys) == ["name", "remaining", "reset", "readAt", "state"])
        let state = object["state"] as! [String: [String: Any]]
        precondition(state.count == 1 && Set(state.values.first!.keys) == ["staleAt"])
    }
    let tick = try SystemWidgetStore.publish([row(ordinary.name, ordinary.state, read: now.addingTimeInterval(1)), risk, used], to: file, now: now)
    let later = row(ordinary.name, .fresh(staleAt: expiry.addingTimeInterval(1)))
    let extended = try SystemWidgetStore.publish([later, risk, used], to: file, now: now)
    let unchanged = try SystemWidgetStore.publish([later, risk, used], to: file, now: now)
    let shifted = SystemWidgetRow(name: later.name, remaining: 4, reset: reset.addingTimeInterval(1),
                                  readAt: now, state: later.state)
    let moved = try SystemWidgetStore.publish([shifted, risk, used], to: file, now: now)
    let changed = try SystemWidgetStore.publish([ordinary], to: file, now: now)
    precondition(!tick && extended && !unchanged && moved && changed)
    print("PASS system widget snapshot, timeline and links")
}
