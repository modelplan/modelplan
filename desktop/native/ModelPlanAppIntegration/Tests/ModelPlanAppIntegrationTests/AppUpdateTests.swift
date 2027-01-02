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

    func testScheduleIsHourlyWithUpToFiveMinutesOfJitter() {
        XCTAssertEqual(AppUpdateSchedule.interval(unit: 0), 3_600)
        XCTAssertEqual(AppUpdateSchedule.interval(unit: 0.5), 3_750)
        XCTAssertEqual(AppUpdateSchedule.interval(unit: 1), 3_900)
        XCTAssertEqual(AppUpdateSchedule.interval(unit: -3), 3_600)
        XCTAssertEqual(AppUpdateSchedule.interval(unit: .nan), 3_600)
        XCTAssertEqual(AppUpdateSchedule.interval(unit: 9), 3_900)
    }

    func testLaunchAndWakeUseTheLastCheckAndTheActualInterval() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func due(_ age: TimeInterval?, automatic: Bool = true, busy: Bool = false) -> Bool {
            AppUpdateSchedule.overdue(lastCheck: age.map { now.addingTimeInterval(-$0) }, now: now,
                                      interval: AppUpdateSchedule.interval(unit: 0.5), automatic: automatic, busy: busy)
        }
        XCTAssertTrue(due(nil))
        XCTAssertFalse(due(3_749))
        XCTAssertTrue(due(3_750))
        XCTAssertTrue(due(86_400))
        XCTAssertFalse(due(86_400, automatic: false))
        XCTAssertFalse(due(86_400, busy: true))
    }

    func testHourlyProbesReplaceAnUnansweredOfferThenRemoveItWhenWithdrawn() throws {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let interval = AppUpdateSchedule.interval(unit: 0)
        var lastCheck: Date?
        var reminder = AppUpdateReminder()
        reminder.automaticChecks = true
        var checks = 0
        func tick(_ age: TimeInterval, _ result: AppUpdateOutcome, busy: Bool = false) -> TimeInterval? {
            let now = start.addingTimeInterval(age)
            return AppUpdateSchedule.poll(lastCheck: lastCheck, now: now, interval: interval,
                                          automatic: reminder.automaticChecks, busy: busy) {
                checks += 1
                lastCheck = now
                if let (state, offer) = result.settingsState { reminder.observe(state, offer: offer) }
            }
        }
        let first = AppUpdateOutcome.found(.init(buildVersion: "41", displayVersion: "1.0.1"))
        let newer = AppUpdateOutcome.found(.init(buildVersion: "42", displayVersion: "1.0.2"))
        XCTAssertEqual(tick(0, first), interval)
        let id = try XCTUnwrap(reminder.unreadID)
        XCTAssertEqual(tick(3_599, newer), 1)
        XCTAssertEqual(reminder.unreadID, id)
        XCTAssertEqual(tick(3_600, newer), interval)
        XCTAssertEqual(reminder.offer?.buildVersion, "42")
        XCTAssertNotEqual(try XCTUnwrap(reminder.unreadID), id)
        XCTAssertEqual(tick(7_200, .noUpdate, busy: true), 60)
        XCTAssertEqual(tick(7_200, .unreachable), interval)
        XCTAssertEqual(reminder.offer?.buildVersion, "42")
        XCTAssertEqual(tick(10_800, .noUpdate), interval)
        XCTAssertNil(reminder.alert(language: .english))
        XCTAssertNil(reminder.unreadID)
        reminder.automaticChecks = false
        XCTAssertNil(tick(14_400, newer))
        XCTAssertEqual(checks, 4)
    }

    func testD831PendingOfferIsKeptForTheSameInstallationAndFeedOnly() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: url) }
        let offer = AppUpdateOffer(buildVersion: "43", displayVersion: "1.1.0")
        let memory = AppUpdateOfferMemory(url: url, installed: "1.0.0/42")
        // A saved offer predating the skip flag still opens as an offer.
        try Data(#"{"installed":"1.0.0/42","channel":"stable","build":"43","version":"1.1.0"}"#.utf8).write(to: url)
        XCTAssertEqual(memory.load(channel: .stable), .available(offer))
        memory.save(.available(offer), channel: .stable)
        XCTAssertEqual(memory.load(channel: .stable), .available(offer))
        XCTAssertNil(memory.load(channel: .beta))
        XCTAssertNil(AppUpdateOfferMemory(url: url, installed: "1.1.0/43").load(channel: .stable), "installed: no longer pending")
        memory.save(.skipped(offer), channel: .stable)
        XCTAssertEqual(memory.load(channel: .stable), .skipped(offer))
        XCTAssertNil(memory.load(channel: .beta))
        XCTAssertNil(AppUpdateOfferMemory(url: url, installed: "1.1.0/43").load(channel: .stable))
        memory.save(.available(.init(buildVersion: "44", displayVersion: "not-a-version")), channel: .stable)
        XCTAssertNil(memory.load(channel: .stable))
        memory.save(nil, channel: .stable)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }

    func testOutcomesMapToTheAboutRowAndDismissalKeepsIt() {
        let offer = AppUpdateOffer(buildVersion: "120", displayVersion: "1.2.0")
        XCTAssertEqual(AppUpdateOutcome.found(offer).settingsState?.0, .available)
        XCTAssertEqual(AppUpdateOutcome.found(offer).settingsState?.1, offer)
        XCTAssertEqual(AppUpdateOutcome.noUpdate.settingsState?.0, .current)
        XCTAssertEqual(AppUpdateOutcome.unreachable.settingsState?.0, .failed)
        XCTAssertEqual(AppUpdateOutcome.skipped(offer).settingsState?.0, .skipped)
        XCTAssertEqual(AppUpdateOutcome.skipped(offer).settingsState?.1, offer)
        var reminder = AppUpdateReminder()
        reminder.observe(.skipped, offer: offer)
        XCTAssertEqual(reminder.observe(.current, offer: nil), .skipped)
        XCTAssertEqual(reminder.skipped, offer)
        XCTAssertEqual(reminder.observe(.current, offer: nil, manual: true), .current)
        XCTAssertNil(reminder.record)
        reminder.observe(.skipped, offer: offer)
        XCTAssertEqual(reminder.observe(.available, offer: offer), .skipped)
        let older = AppUpdateOffer(buildVersion: "99", displayVersion: "1.1.9")
        XCTAssertEqual(reminder.observe(.available, offer: older), .skipped)
        let newer = AppUpdateOffer(buildVersion: "121", displayVersion: "1.2.1")
        XCTAssertEqual(reminder.observe(.available, offer: newer), .available)
        XCTAssertNil(reminder.skipped)
        XCTAssertEqual(reminder.offer, newer)
        reminder.observe(.skipped, offer: offer)
        XCTAssertEqual(reminder.observe(.available, offer: offer, manual: true), .available)
        XCTAssertNil(reminder.skipped)
        XCTAssertNil(AppUpdateOutcome.dismissed.settingsState)
    }

    /// D532 option B: the gear lamp lights for a found update, clears on "no update" (or a skipped version) and a
    /// channel change, and a failed check keeps whatever it showed.
    /// A07: Stable check running, switch to Beta: the Stable answer is not shown for Beta and a Beta check is owed at the end.
    func testChannelSwitchDuringACheckDropsTheOldAnswerAndOwesTheNewCheck() {
        var g = AppUpdateChannelGuard(selected: .stable)
        g.sessionBegan()
        XCTAssertTrue(g.acceptsResult)
        XCTAssertTrue(g.select(.beta), "the channel changed: a Beta check is owed")
        XCTAssertFalse(g.acceptsResult, "the Stable session's answer must not stand for Beta")
        XCTAssertTrue(g.sessionEnded(), "the Beta check is owed when the session ends")
        g.checkIssued()
        g.sessionBegan()
        XCTAssertTrue(g.acceptsResult, "the Beta check's own answer counts")
        XCTAssertFalse(g.sessionEnded(), "paid once the Beta check was issued")
    }

    func testChannelSwitchWhenIdleOwesOneCheck() {
        var g = AppUpdateChannelGuard(selected: .stable)
        XCTAssertTrue(g.select(.beta))
        XCTAssertTrue(g.checkOwed)
        XCTAssertFalse(g.select(.beta), "an unchanged channel asks nothing")
        g.checkIssued()
        XCTAssertFalse(g.checkOwed)
        XCTAssertFalse(g.sessionEnded())
    }

    /// b15: the session ends but the updater is still busy (canCheckForUpdates false, or Sparkle still counts the session):
    /// the owed check must survive until it is actually issued, however many sessions end in between.
    func testOwedCheckSurvivesABusyUpdater() {
        var g = AppUpdateChannelGuard(selected: .beta)
        g.sessionBegan()
        XCTAssertTrue(g.select(.stable))
        XCTAssertTrue(g.sessionEnded(), "owed at the end of the Beta session")
        // The follow-up attempt finds the updater busy, so nothing is issued.
        XCTAssertTrue(g.checkOwed, "a busy updater must not drop the Stable check")
        g.sessionBegan(); XCTAssertTrue(g.sessionEnded(), "still owed after another session ends without our check")
        g.checkIssued()
        XCTAssertFalse(g.checkOwed)
    }

    /// b15: switching back before the owed check runs owes a check of the channel now selected, never the old one.
    func testSwitchingBackKeepsOneOwedCheckForTheSelectedChannel() {
        var g = AppUpdateChannelGuard(selected: .stable)
        g.sessionBegan()
        XCTAssertTrue(g.select(.beta))
        XCTAssertTrue(g.select(.stable))
        XCTAssertTrue(g.acceptsResult, "the running Stable session answers Stable again")
        XCTAssertTrue(g.sessionEnded())
        XCTAssertEqual(g.selected, .stable)
    }

    func testFeedLookupAtLaunchIsNoRunningCheck() {
        var g = AppUpdateChannelGuard(selected: .stable)
        g.validatingFeed = true
        g.sessionBegan()
        g.validatingFeed = false
        XCTAssertNil(g.started, "no session ends after Sparkle validated its configuration")
        g.requestManualCheck()
        XCTAssertNotNil(g.takeOwedCheck(automatic: true, busy: false), "the first check after launch runs")
        g.sessionBegan()
        XCTAssertEqual(g.started, .stable)
    }

    func testManualRequestDuringProbeRunsOnceAfterTheQuietAnswer() {
        var g = AppUpdateChannelGuard(selected: .stable)
        g.sessionBegan()
        g.requestManualCheck()
        XCTAssertNil(g.takeOwedCheck(automatic: true, busy: true))
        XCTAssertFalse(g.isManualCheck)
        XCTAssertTrue(g.acceptsResult)
        XCTAssertTrue(g.sessionEnded())
        XCTAssertNil(g.takeOwedCheck(automatic: true, busy: true), "Sparkle is still winding down")
        XCTAssertEqual(g.takeOwedCheck(automatic: true, busy: false), .manual)
        XCTAssertTrue(g.isManualCheck)
        g.sessionBegan()
        XCTAssertFalse(g.sessionEnded())
        XCTAssertFalse(g.isManualCheck)
        XCTAssertNil(g.takeOwedCheck(automatic: true, busy: false))
    }

    func testTwoPressesDuringProbeReplaceOneOwedQuietCheckWithOneManualCheck() {
        var g = AppUpdateChannelGuard(selected: .stable)
        g.sessionBegan()
        XCTAssertTrue(g.select(.beta))
        for _ in 0..<2 {
            g.requestManualCheck()
            XCTAssertNil(g.takeOwedCheck(automatic: true, busy: true))
        }
        XCTAssertTrue(g.sessionEnded())
        XCTAssertEqual(g.takeOwedCheck(automatic: true, busy: false), .manual)
        XCTAssertNil(g.takeOwedCheck(automatic: true, busy: false))
    }

    func testChannelSwitchDropsPendingManualRequest() {
        var g = AppUpdateChannelGuard(selected: .stable)
        g.sessionBegan()
        g.requestManualCheck()
        XCTAssertTrue(g.select(.beta))
        XCTAssertTrue(g.sessionEnded())
        XCTAssertNil(g.takeOwedCheck(automatic: false, busy: false))
        XCTAssertEqual(g.takeOwedCheck(automatic: true, busy: false), .quiet)
        XCTAssertFalse(g.isManualCheck)
    }

    func testManualRequestWhenIdleRunsImmediatelyWithAutomaticChecksOff() {
        var g = AppUpdateChannelGuard(selected: .stable)
        g.requestManualCheck()
        XCTAssertEqual(g.takeOwedCheck(automatic: false, busy: false), .manual)
        XCTAssertTrue(g.isManualCheck)
        XCTAssertFalse(g.checkOwed)
    }

    /// b15: the busy-updater retry is bounded and short enough to land within a couple of minutes.
    func testOwedCheckRetryIsBounded() {
        let delays = (0..<20).compactMap(AppUpdateOwedCheck.delay(afterAttempt:))
        XCTAssertEqual(delays, AppUpdateOwedCheck.retryDelays)
        XCTAssertFalse(delays.isEmpty)
        XCTAssertLessThanOrEqual(delays.reduce(0, +), 180)
        XCTAssertNil(AppUpdateOwedCheck.delay(afterAttempt: -1))
    }

    func testOfferUsesTheAppLanguageAndSkipClearsTheReminder() {
        var reminder = AppUpdateReminder()
        reminder.automaticChecks = true
        let offer = AppUpdateOffer(buildVersion: "9", displayVersion: "1.0.0-beta.9",
                                   summaries: ["en": "One change", "zh": "一项改动"])
        reminder.observe(.available, offer: offer)
        XCTAssertEqual(reminder.alert(language: .english)?.version, "1.0 Beta 9")
        XCTAssertEqual(reminder.alert(language: .chinese)?.version, "1.0 测试版 9")
        XCTAssertEqual(reminder.alert(language: .chinese)?.summary, "一项改动")
        reminder.observe(.skipped, offer: offer)
        XCTAssertNil(reminder.unreadID)
        XCTAssertNil(reminder.alert(language: .english))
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
