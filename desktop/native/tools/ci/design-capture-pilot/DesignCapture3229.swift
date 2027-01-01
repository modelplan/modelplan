// SPDX-License-Identifier: MIT
// #3229: the Deck that counts used shares, then the Glance of the same readings. Staged by the
// 3229-te-deck-counted-used scenario beside DesignCapture2487.swift, whose Deck it uses.
import AppKit
import CryptoKit
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture3229() async throws {
        try await edgeCaptures("quota-counted-used") { capture, suffix, locale, dark in
            var images = try await edgeDeck(capture, area: "quota-counted-used", suffix: suffix, locale: locale, dark: dark)
            #if MODELPLAN_COUNTED_USED_GLANCE
            for size in ["four", "eight"] {
                let name = "quota-counted-used-glance-\(size)-\(suffix)"
                let png = try TEGlanceFaceTests.countedUsedPNG(size, chinese: locale == "zh-CN", dark: dark)
                let file = name + ".png"
                try png.write(to: capture.output.appendingPathComponent(file), options: .atomic)
                images.append([
                    "scenarioID": name, "headSHA": capture.headSHA, "locale": locale,
                    "teFinish": dark ? "black" : "silver", "displayScale": 2, "runAttempt": capture.attempt,
                    "sha256": [file: SHA256.hash(data: png).map { String(format: "%02x", $0) }.joined()]
                ])
            }
            #endif
            return images
        }
    }
}
