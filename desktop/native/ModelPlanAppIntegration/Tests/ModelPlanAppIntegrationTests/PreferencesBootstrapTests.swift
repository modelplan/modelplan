// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// SWIFT-04 (invariant: a launch never ends because the preferences could not be opened without the person seeing why
/// and being able to try again). Transient lock contention is retried quietly; anything else asks Retry or Quit.
@MainActor final class PreferencesBootstrapTests: XCTestCase {
    private struct Other: Error {}

    func testBriefLockContentionIsRetriedWithoutAsking() {
        var calls = 0, waits: [TimeInterval] = [], asked = 0
        let value = PreferencesBootstrap.open(attempts: 5, delay: 0.25, {
            calls += 1
            if calls < 3 { throw FoundationPreferenceError.busy }
            return "store"
        }, wait: { waits.append($0) }, ask: { _ in asked += 1; return .quit })
        XCTAssertEqual(value, "store")
        XCTAssertEqual(calls, 3); XCTAssertEqual(waits, [0.25, 0.25]); XCTAssertEqual(asked, 0)
    }

    func testLastingContentionAsksAndRetryStartsAgain() {
        var calls = 0, asked: [FoundationPreferenceError?] = [], reported = 0
        let value = PreferencesBootstrap.open(attempts: 3, delay: 0, {
            calls += 1
            if calls <= 3 { throw FoundationPreferenceError.busy }
            return 7
        }, wait: { _ in }, report: { _ in reported += 1 }, ask: { error in asked.append(error as? FoundationPreferenceError); return .retry })
        XCTAssertEqual(value, 7)
        XCTAssertEqual(asked, [.busy], "asked once, after the quiet retries ran out")
        XCTAssertEqual(reported, 1); XCTAssertEqual(calls, 4)
    }

    func testStorageFailureAsksAtOnceAndQuitEndsTheLaunch() {
        var calls = 0, waits = 0, asked = 0, reported = 0
        let value: Int? = PreferencesBootstrap.open(attempts: 5, delay: 1, {
            calls += 1; throw Other()
        }, wait: { _ in waits += 1 }, report: { _ in reported += 1 }, ask: { _ in asked += 1; return asked < 2 ? .retry : .quit })
        XCTAssertNil(value)
        XCTAssertEqual(waits, 0, "a storage failure is not waited on")
        XCTAssertEqual(asked, 2); XCTAssertEqual(calls, 2); XCTAssertEqual(reported, 2)
    }

    func testMessagesNameTheCauseAndTheFolderInBothLanguages() {
        let folder = URL(fileURLWithPath: "/Users/x/Library/Application Support/ModelPlan", isDirectory: true)
        for language in [SettingsLanguage.english, .chinese] {
            let busy = PreferencesBootstrap.message(for: FoundationPreferenceError.busy, directory: folder, language: language)
            let other = PreferencesBootstrap.message(for: Other(), directory: folder, language: language)
            for message in [busy, other] {
                XCTAssertFalse(message.title.isEmpty); XCTAssertFalse(message.retry.isEmpty); XCTAssertFalse(message.quit.isEmpty)
            }
            XCTAssertNotEqual(busy.body, other.body, "lock contention and storage failure read differently")
            XCTAssertTrue(other.body.contains(folder.path), "the storage message names the folder to check")
        }
        let english = PreferencesBootstrap.message(for: Other(), directory: folder, language: .english)
        XCTAssertEqual(english.retry, "Retry"); XCTAssertEqual(english.quit, "Quit")
        XCTAssertTrue(english.body.contains("unchanged"))
        let chinese = PreferencesBootstrap.message(for: FoundationPreferenceError.busy, directory: folder, language: .chinese)
        XCTAssertEqual(chinese.retry, "重试"); XCTAssertEqual(chinese.quit, "退出")
    }
}
