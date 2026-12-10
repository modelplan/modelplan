// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// D531 plumbing without Sparkle: configuration gate, schedule and outcome mapping.
final class AppUpdateTests: XCTestCase {
    private let key = Data(repeating: 7, count: 32).base64EncodedString()
    private let feed = "https://updates.modelplan.ai/macos/appcast.xml"

    func testConfigurationNeedsAPlainHTTPSFeedAnd32ByteKey() {
        XCTAssertEqual(AppUpdateConfiguration(info: ["SUFeedURL": feed, "SUPublicEDKey": key])?.feedURL.absoluteString, feed)
        XCTAssertNil(AppUpdateConfiguration(info: [:]), "a default build carries no feed (D5)")
        XCTAssertNil(AppUpdateConfiguration(info: ["SUFeedURL": feed]))
        for bad in ["http://updates.modelplan.ai/a.xml", "https://u:p@updates.modelplan.ai/a.xml",
                    "https://updates.modelplan.ai/a.xml?id=1", "https://updates.modelplan.ai/a.xml#x", "not a url"] {
            XCTAssertNil(AppUpdateConfiguration(info: ["SUFeedURL": bad, "SUPublicEDKey": key]), bad)
        }
        XCTAssertNil(AppUpdateConfiguration(info: ["SUFeedURL": feed, "SUPublicEDKey": Data(count: 16).base64EncodedString()]))
    }

    func testConfigurationRefusesProfilingAndSilentInstalls() {
        for forbidden in ["SUEnableSystemProfiling", "SUAutomaticallyUpdate", "SUAllowsAutomaticUpdates"] {
            XCTAssertNil(AppUpdateConfiguration(info: ["SUFeedURL": feed, "SUPublicEDKey": key, forbidden: true]), forbidden)
            XCTAssertNotNil(AppUpdateConfiguration(info: ["SUFeedURL": feed, "SUPublicEDKey": key, forbidden: false]), forbidden)
        }
    }

    func testScheduleIsDailyWithUpToAnHourOfJitter() {
        XCTAssertEqual(AppUpdateSchedule.interval(unit: 0), 86_400)
        XCTAssertEqual(AppUpdateSchedule.interval(unit: 0.5), 88_200)
        XCTAssertEqual(AppUpdateSchedule.interval(unit: 1), 90_000)
        XCTAssertEqual(AppUpdateSchedule.interval(unit: -3), 86_400)
        XCTAssertEqual(AppUpdateSchedule.interval(unit: .nan), 86_400)
        XCTAssertEqual(AppUpdateSchedule.interval(unit: 9), 90_000)
    }

    func testOutcomesMapToTheAboutRowAndDismissalKeepsIt() {
        XCTAssertEqual(AppUpdateOutcome.found(version: "1.2.0").settingsState?.0, .available)
        XCTAssertEqual(AppUpdateOutcome.found(version: "1.2.0").settingsState?.1, "1.2.0")
        XCTAssertEqual(AppUpdateOutcome.noUpdate.settingsState?.0, .current)
        XCTAssertEqual(AppUpdateOutcome.unreachable.settingsState?.0, .failed)
        XCTAssertNil(AppUpdateOutcome.dismissed.settingsState)
    }

    /// D532 option B: the gear lamp lights for a found update, clears on "no update" (or a skipped version) and a
    /// channel change, and a failed check keeps whatever it showed.
    /// A07: Stable check running, switch to Beta: the Stable answer is not shown for Beta and a Beta check is owed at the end.
    func testChannelSwitchDuringACheckDropsTheOldAnswerAndOwesTheNewCheck() {
        var g = AppUpdateChannelGuard(selected: .stable)
        g.sessionBegan()
        XCTAssertTrue(g.acceptsResult)
        XCTAssertFalse(g.select(.beta, sessionInProgress: true), "no second session while one runs")
        XCTAssertFalse(g.acceptsResult, "the Stable session's answer must not stand for Beta")
        XCTAssertTrue(g.sessionEnded(), "the Beta check is owed when the session ends")
        XCTAssertFalse(g.sessionEnded(), "owed once")
        g.sessionBegan()
        XCTAssertTrue(g.acceptsResult, "the Beta check's own answer counts")
    }

    func testChannelSwitchWhenIdleChecksAtOnce() {
        var g = AppUpdateChannelGuard(selected: .stable)
        XCTAssertTrue(g.select(.beta, sessionInProgress: false))
        XCTAssertFalse(g.select(.beta, sessionInProgress: false), "an unchanged channel asks nothing")
        XCTAssertFalse(g.sessionEnded())
    }

    func testUpdateLampFollowsTheUpdater() {
        XCTAssertTrue(AppUpdateLamp.lit(after: .available, wasLit: false))
        XCTAssertFalse(AppUpdateLamp.lit(after: .current, wasLit: true))
        XCTAssertFalse(AppUpdateLamp.lit(after: .notChecked, wasLit: true))
        XCTAssertTrue(AppUpdateLamp.lit(after: .failed, wasLit: true))
        XCTAssertFalse(AppUpdateLamp.lit(after: .failed, wasLit: false))
    }

    /// R1393-7: a scheduled check never opens Sparkle's window, whether the app is focused or not.
    func testScheduledFindNeverShowsAWindow() {
        XCTAssertFalse(AppUpdateSchedule.showsScheduledWindow(immediateFocus: true))
        XCTAssertFalse(AppUpdateSchedule.showsScheduledWindow(immediateFocus: false))
    }

    /// R1393-9: beta copies read appcast-beta.xml, stable copies the configured feed, so a beta never hides the stable offer.
    func testEachChannelReadsItsOwnFeed() {
        let configured = URL(string: feed)!
        XCTAssertEqual(AppUpdateFeed.url(for: .stable, configured: configured), configured)
        XCTAssertEqual(AppUpdateFeed.url(for: .beta, configured: configured).absoluteString,
                       "https://updates.modelplan.ai/macos/appcast-beta.xml")
        // #1393 P1-1: a beta package with no saved choice reads the beta feed.
        XCTAssertEqual(AppUpdateFeed.url(for: UpdateChannel.packaged(info: ["ModelPlanUpdateChannel": "beta"]), configured: configured)
            .lastPathComponent, "appcast-beta.xml")
        let other = URL(string: "https://updates.modelplan.ai/macos/feed.xml")!
        XCTAssertEqual(AppUpdateFeed.url(for: .beta, configured: other), other)
    }

    @MainActor func testDefaultBuildHasNoUpdater() {
        // The test bundle carries no SUFeedURL, and without MODELPLAN_SPARKLE no updater is compiled in.
        XCTAssertNil(AppUpdateServiceFactory.make(bundle: Bundle(for: AppUpdateTests.self)))
    }
}
