// SPDX-License-Identifier: MIT
// #4196: the Glance of a date-only reset announcement on its own day, drawn without a window. Staged by the
// 4196-te-glance-date-reset scenario so it can share the Deck's Swift build.
import CryptoKit
import Foundation
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture4196GlanceDateReset() throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            for locale in ["en-US", "zh-CN"] {
                let name = "glance-date-reset-today-\(finish)-\(locale)"
                let png = try TEGlanceFaceTests.capturePNG("glance_date_reset_today", chinese: locale == "zh-CN", dark: dark)
                let file = name + ".png"
                try png.write(to: capture.output.appendingPathComponent(file), options: .atomic)
                images.append(["scenarioID": name, "headSHA": capture.headSHA, "locale": locale,
                    "teFinish": finish, "displayScale": 2, "runAttempt": capture.attempt,
                    "sha256": [file: SHA256.hash(data: png).map { String(format: "%02x", $0) }.joined()]])
            }
        }
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "glance-date-reset", "captures": images
        ])
    }
}
