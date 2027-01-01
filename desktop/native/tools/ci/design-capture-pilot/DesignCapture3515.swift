// SPDX-License-Identifier: MIT
// The confirmed card uses a synthetic reading in the integration target. The other #3515 scenarios
// run the pull request's opt-in tests in child processes with their own output variables.
import Foundation
import XCTest
#if CAPTURE_CONFIRMED_NOT_SEEN
import AppKit
import ModelPlanDock
import ModelPlanSettings
@testable import ModelPlanAppIntegration
#endif

final class DesignCapture3515: XCTestCase {
#if CAPTURE_CONFIRMED_NOT_SEEN
    @MainActor func testHostedDesignCapture3515ConfirmedNotSeen() async throws {
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        let directory = URL(fileURLWithPath: path, isDirectory: true)
        let finishes: [(String, SettingsTheme)] = [("silver", .day), ("black", .night)]
        let languages: [(String, SettingsLanguage)] = [("en-US", .english), ("zh-CN", .chinese)]
        for (finish, appearance) in finishes {
            for (locale, language) in languages {
                let file = directory.appendingPathComponent("card-confirmed-not-seen-\(finish)-\(locale).png")
                try await captureCard(appearance: appearance, language: language, to: file)
            }
        }
    }

    #if CAPTURE_CONFIRMED_RESET
    @MainActor func testHostedDesignCapture4577ConfirmedReset() async throws {
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        let directory = URL(fileURLWithPath: path, isDirectory: true)
        for (finish, appearance) in [("silver", SettingsTheme.day), ("black", .night)] {
            for (locale, language) in [("en-US", SettingsLanguage.english), ("zh-CN", .chinese)] {
                let suffix = "\(finish)-\(locale).png"
                for (name, scene) in [("timed", "confirmed_reset"), ("untimed", "confirmed_reset_untimed"),
                                      ("earlier-day", "confirmed_reset_earlier_day")] {
                    let png = try TEGlanceFaceTests.capturePNG(scene, chinese: language == .chinese, dark: appearance == .night)
                    try png.write(to: directory.appendingPathComponent("glance-confirmed-\(name)-" + suffix))
                }
                try await captureCard(appearance: appearance, language: language, rose: true,
                                      to: directory.appendingPathComponent("card-confirmed-banked-untimed-" + suffix))
            }
        }
        try run("D3515ResetArrivalCaptureTests/testCaptureTheResetArrivalCard", writingTo: "TEARRIVAL_CARD_OUTPUT", confirmedOnly: true)
        try run("D3515ResetArrivalCaptureTests/testCaptureTheResetArrivalDeck", writingTo: "TEARRIVAL_DECK_OUTPUT", confirmedOnly: true)
    }
    #endif

    @MainActor private func captureCard(appearance: SettingsTheme, language: SettingsLanguage, rose: Bool = false, to file: URL) async throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let confirmed = now.addingTimeInterval(-300)
        let event = EngineResetEvent(id: "credit", rowID: "synthetic", provider: "synthetic", status: "confirmed",
            publishedAt: confirmed, expiresAt: now.addingTimeInterval(3600), planIDs: nil, confirms: "announcement",
            kind: "reset_credit", confirmedAt: confirmed, confirmedAtBasis: "observed")
        let readings = [(count: 1, at: confirmed.addingTimeInterval(-60)), (count: rose ? 2 : 1, at: now)]
        XCTAssertEqual(EngineDockContentProvider.reserveRose(readings, confirmedAt: confirmed), rose)
        let english = language == .english
        let wording = EngineResetEventWording(english: english)
        let notice = DockCardRow(id: "reset-event:credit:confirmed", kind: .notice, label: wording.label(event),
            value: wording.title(event, now: now), detail: wording.detail(event, reading: rose ? .observed : .notSeen, now: now),
            pill: english ? "● Confirmed" : "● 已确认")
        let reserve = DockCardRow(id: "reset-count", kind: .reserve, label: english ? "Reserve" : "储备",
                                  value: "↺\(readings[1].count)")
        let window = DockQuotaWindowInput(id: "week", period: .week, label: "Week", remainingPercent: 34,
            resetsAt: now.addingTimeInterval(100 * 3600), durationSeconds: 604_800)
        var input = DockInstrumentInput(id: event.rowID, name: "Example", windows: [window])
        input.dataState = .fresh
        let row = DockContentRow(input: input, reason: "", nextStep: "", originalObservedAt: now,
                                 plan: "Pro", additionalRows: [notice, reserve])
        let subscription = SettingsSubscription(id: input.id, name: .init(input.name, input.name))
        let content = DockContent(snapshot: .init(inputs: [input], subscriptions: [subscription],
                                                  presentationRows: [input.id: row]))
        let host = StaticDockPreviewHost(currentDate: { now }, createsNativePanels: false,
                                         contentProvider: ResetCardContent(content), usesTEWidget: true)
        defer { host.close() }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        _ = try await store.update { settings in
            settings.language = language
            settings.te.appearance = appearance
        }
        let coordinator = SettingsApplicationCoordinator(store: store) { host.apply($0) }
        await coordinator.reload()
        host.setPresentationAllowed(true)
        host.refreshDockContent()
        try presentSyntheticHostCard(host, id: input.id)
        let prefix = "row." + notice.id
        XCTAssertEqual(dockCardText(prefix + ".label", in: host.card), notice.label)
        XCTAssertEqual(dockCardText(prefix + ".pill", in: host.card), notice.pill)
        XCTAssertEqual(dockCardText(prefix + ".value", in: host.card), notice.value)
        XCTAssertEqual(notice.value, english ? "Confirmation received" : "收到确认")
        if rose {
            XCTAssertFalse(notice.detail.isEmpty)
            XCTAssertEqual(dockCardText(prefix + ".detail", in: host.card), notice.detail)
        } else {
            XCTAssertNil(dockCardText(prefix + ".detail", in: host.card))
        }
        XCTAssertNil(dockCardText(prefix + ".separator", in: host.card))
        try DesignCapture3051.writePNG(DesignCapture3051.cardImage(host.card), to: file)
    }
#endif

    func testHostedDesignCapture3515ResetArrivalCard() throws {
        try run("D3515ResetArrivalCaptureTests/testCaptureTheResetArrivalCard", writingTo: "TEARRIVAL_CARD_OUTPUT")
    }

    func testHostedDesignCapture3515ResetArrivalDeck() throws {
        try run("D3515ResetArrivalCaptureTests/testCaptureTheResetArrivalDeck", writingTo: "TEARRIVAL_DECK_OUTPUT")
    }

    /// The run that started this test already built it, so the same test bundle runs it. The child shares this process's
    /// output, so its first compile or test error reaches the workflow's annotation.
    private func run(_ test: String, writingTo variable: String, confirmedOnly: Bool = false) throws {
        var environment = ProcessInfo.processInfo.environment
        if confirmedOnly { environment["TEARRIVAL_CONFIRMED_ONLY"] = "1" }
        environment[variable] = try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["xcrun", "xctest", "-XCTest", "ModelPlanAppIntegrationTests." + test,
                             Bundle(for: Self.self).bundlePath]
        process.environment = environment
        try process.run()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0, "\(variable): the capture test failed; its error is above")
    }
}

#if CAPTURE_CONFIRMED_NOT_SEEN
@MainActor private final class ResetCardContent: DockContentProvider {
    private let content: DockContent
    init(_ content: DockContent) { self.content = content }
    func makeContent(_ context: DockContentContext) -> DockContent { content }
}
#endif
