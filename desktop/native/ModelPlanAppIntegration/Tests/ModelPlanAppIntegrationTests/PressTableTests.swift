// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanCockpitWeb
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

/// #4250. The router chooses the surface and scope. The browser runs the same entries
/// through the shell message to check the page, including when the scope is already lit.
final class PressTableTests: XCTestCase {
    private struct Row: Decodable {
        let id: String
        let from: String
        let press: String
        let to: String
        let back: [String]
    }

    // The unit suite checks these cases against the browser's listed tests and the table.
    private enum Press: String, CaseIterable {
        case P11, P12, P13, P14, P15, P16, P17, P18, P19, P36, P37, P38

        var entries: [TEEntry] {
            switch self {
            case .P11, .P12: return [.widgetTile("a")]
            case .P13: return [.glanceOpenMember("a")]
            case .P14: return [.glanceMore(7)]
            case .P15: return [.noticeDeck(.subscription("a"))]
            case .P16, .P17: return [.menuOpenDeck]
            case .P18: return [.glanceToDeck]
            case .P19: return [.widgetTopKey]
            case .P36: return [.glanceOpenMember("a"), .glanceMore(7), .glanceToDeck]
            case .P37: return [.deckClose]
            case .P38: return [] // The update line has no router entry.
            }
        }
    }

    @MainActor func testEveryNativePressAndItsWayBack() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let data = try Data(contentsOf: root.appendingPathComponent("desktop/tests/shared/states/presses.json"))
        let rows = try JSONDecoder().decode([Row].self, from: data)
        for press in Press.allCases {
            let row = try XCTUnwrap(rows.first { $0.id == press.rawValue }, press.rawValue)
            if press == .P38 {
                try checkGlanceUpdate(row)
                continue
            }
            for entry in press.entries {
                try check(row, entry)
            }
        }
    }

    @MainActor private func checkGlanceUpdate(_ row: Row) throws {
        let offer = TEUpdateAlert(id: UUID(), read: false, version: "1.0 Beta 9", chineseVersion: "1.0 测试版 9")
        for chinese in [false, true] {
            var events: [String] = []
            let content = TEGlanceNativeContent(environment: .init(
                display: { (WireOfflineSurfaces.loading.glance, false) },
                want: { _ in },
                alerts: { _, now, chinese, _ in
                    TEGlanceAlerts(records: [], hidden: [], update: offer, inputs: [], runOuts: [:],
                                   names: [:], now: now, chinese: chinese, canUpdate: true)
                },
                acknowledge: { ids, update in
                    XCTAssertTrue(ids.isEmpty)
                    XCTAssertEqual(update, offer.id)
                    events.append("read")
                },
                chinese: { chinese }, dark: { false }, zaiMarkEnabled: true, now: { Date() },
                addSubscription: { XCTFail(row.id) }, manageSubscriptions: { XCTFail(row.id) },
                viewUpdate: { events.append("update") },
                reviewConsent: { _ in XCTFail(row.id) }))
            content.route = { entry in
                XCTAssertEqual(entry, .glanceDismiss)
                events.append("close")
            }
            content.willShow(offersDeck: false) {}
            defer { content.didHide() }
            content.inputDidChange(enabled: true)
            content.perform(.toggleAlerts)
            let view = try XCTUnwrap(content.view as? TEGlanceFaceView)
            let line = try XCTUnwrap(view.face?.elements.first { $0.target == .alert(offer.id.uuidString) }, row.id)
            let point = CGPoint(x: line.frame.midX, y: line.frame.midY)
            content.down(at: point, primary: true)
            content.up(at: point)
            XCTAssertEqual(line.spoken, chinese ? "ModelPlan｜有新版本 1.0 测试版 9 ›" : "ModelPlan｜update available 1.0 Beta 9 ›")
            XCTAssertEqual(events, ["close", "read", "update"], row.id)
        }
    }

    private func check(_ row: Row, _ entry: TEEntry) throws {
        let label = "\(row.id) \(row.press)"
        let start = TEOpenSurfaces(glance: row.from == "Glance")
        if row.to == "Inert" {
            XCTAssertNil(TESurfaceRule.decide(entry, open: start), label)
            XCTAssertEqual(TESurfaceRule.effects(entry, open: start), [], label)
            return
        }
        if row.press == "Hover card" {
            XCTAssertEqual(TESurfaceRule.decide(.pointAtCell("a"), open: start)?.surface, .card, label)
        }
        let scope: TEDeckScope?
        switch row.to {
        case "Quota subscription": scope = .subscription("a")
        case "Quota All at first omitted": scope = .allFromGlance(7)
        case "Last page": scope = entry == .menuOpenDeck ? nil : .all
        default: return XCTFail("Unknown destination for \(label)")
        }
        let opened = try XCTUnwrap(TESurfaceRule.decide(entry, open: start), label)
        XCTAssertEqual(opened.surface, .deck, label)
        XCTAssertEqual(opened.content, scope, label)
        XCTAssertEqual(opened.place, .deckPlace, label)
        let effect: TEEntryEffect = start.glance ? .expandGlance(scope: scope) : .openDeck(scope: scope)
        XCTAssertEqual(TESurfaceRule.effects(entry, open: start), [effect], label)

        let deck = TEOpenSurfaces(deck: .here(covered: false), content: scope ?? .subscription("b"))
        for way in row.back {
            switch way {
            case "same": XCTAssertEqual(TESurfaceRule.effects(entry, open: deck), [.closeDeck], label)
            case "Close": XCTAssertEqual(TESurfaceRule.effects(.deckClose, open: deck), [.closeDeck], label)
            default: XCTFail("Unknown return for \(label)")
            }
        }
        if start.glance {
            XCTAssertNil(TESurfaceRule.decide(entry, open: deck), label)
        } else if row.back.contains("Close") {
            XCTAssertEqual(TESurfaceRule.effects(entry, open: deck), [.raiseDeck(scope: scope)], label)
        }
    }
}
