// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanDock
@testable import ModelPlanAppIntegration

/// Issue #2088: the decided widget caption words, the same at S, M and L.
@MainActor final class TEWidgetCaptionTests: XCTestCase {
    func testCaptionsUseTheDecidedWords() {
        let cases: [(TEWidgetCaption.State, DockQuotaPeriod?, String, String)] = [
            (.ready, .week, "周余", "wk"),
            (.ready, .fiveHour, "5时余", "5h"),
            (.ready, .month, "月余", "mo"),
            (.ready, .day, "日余", "day"),
            (.usedUp, .week, "恢复", "back"),
            (.usedUp, .fiveHour, "恢复", "back"),
            (.stale, .week, "旧", "old"),
            (.consent, nil, "待同意", "ask"),
        ]
        for (state, period, chinese, english) in cases {
            XCTAssertEqual(TEWidgetCaption.text(state, period: period, chinese: true), chinese, "\(state) \(String(describing: period))")
            XCTAssertEqual(TEWidgetCaption.text(state, period: period, chinese: false), english, "\(state) \(String(describing: period))")
        }
        XCTAssertNil(TEWidgetCaption.text(.ready, period: .other, chinese: false), "another window keeps its own label")
    }

    func testEveryCaptionFitsItsTileAtElevenPoints() {
        let font = StaticDockPreviewHost.teWidgetFont(TEWidgetFace.captionSize, .medium)
        XCTAssertEqual(TEWidgetFace.captionSize, 11)
        for side in [CGFloat(48), 56, 64] {
            let tile = CGRect(x: 0, y: 0, width: side, height: side)
            let rect = TEWidgetFace.captionRect(in: tile)
            XCTAssertTrue(tile.contains(rect))
            for words in ["周余", "wk", "5时余", "5h", "月余", "mo", "日余", "day", "恢复", "back", "旧", "old", "待同意", "ask"] {
                let kern = TEWidgetFace.captionKern(words, font: font, width: rect.width)
                let width = (words as NSString).size(withAttributes: [.font: font, .kern: kern]).width
                XCTAssertLessThanOrEqual(width, rect.width, "\(words) at \(side)")
                XCTAssertGreaterThan(kern, -1.5, "\(words) at \(side) stays readable")
            }
        }
        // The issue names these two: in full at size S, with their normal spacing.
        let small = TEWidgetFace.captionRect(in: CGRect(x: 0, y: 0, width: 48, height: 48))
        for words in ["5时余", "back"] {
            XCTAssertEqual(TEWidgetFace.captionKern(words, font: font, width: small.width), 0, words)
        }
    }
}
