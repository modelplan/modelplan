// SPDX-License-Identifier: MIT
import Foundation
import XCTest
@testable import ModelPlanSettings

/// D534: the prefilled public issue carries only the Copy diagnostics fields, redacted and size-capped.
final class FeedbackIssueTests: XCTestCase {
    private func about() -> SettingsAbout {
        var about = SettingsAbout(appVersion: "1.2.3", cliVersion: "0.5.61", cliState: .ready)
        about.macOSVersion = "15.1"
        about.enabledReaders = [SettingsReaderID.allCases.first!]
        return about
    }
    private func query(_ url: URL) -> [String: String] {
        var out: [String: String] = [:]
        for item in URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? [] { out[item.name] = item.value ?? "" }
        return out
    }
    func testURLTargetsTheBetaFormWithTheDiagnosticFields() {
        let url = SettingsFeedbackIssue.url(about: about(), language: .english)
        XCTAssertTrue(url.absoluteString.hasPrefix("https://github.com/modelplan/modelplan/issues/new?"))
        let q = query(url)
        XCTAssertEqual(q["template"], "beta-feedback.yml")
        XCTAssertEqual(q["app"], "1.2.3"); XCTAssertEqual(q["cli"], "0.5.61"); XCTAssertEqual(q["macos"], "15.1")
        XCTAssertTrue(q["diagnostics"]?.contains("app=1.2.3") == true)
        XCTAssertTrue(q["what-happened"]?.contains("Export diagnostics") == true, "the zip hint is shown, nothing is attached")
        XCTAssertEqual(q["title"], "[Beta] Feedback")
    }
    func testChineseAndUnexpectedQuitWording() {
        let q = query(SettingsFeedbackIssue.url(about: about(), language: .chinese, afterUnexpectedQuit: true))
        XCTAssertEqual(q["title"], "[Beta] 意外退出")
        XCTAssertTrue(q["what-happened"]?.hasPrefix("上次 ModelPlan 意外退出。") == true)
    }
    func testPathsAddressesAndFreeTextAreRedacted() {
        XCTAssertEqual(SettingsFeedbackIssue.safe("/Users/someone/project"), "[redacted]")
        XCTAssertEqual(SettingsFeedbackIssue.safe("someone@example.com"), "[redacted]")
        XCTAssertEqual(SettingsFeedbackIssue.safe("codex,claude"), "codex,claude")
        XCTAssertEqual(SettingsFeedbackIssue.safe("a<b>\"c\n"), "abc")
        let fields = SettingsFeedbackIssue.fields("app=1.2.3\nsecret=/Users/x\nreaders=/Users/x/.codex\nerrors=")
        XCTAssertEqual(fields.map(\.key), ["app", "readers", "errors"])
        XCTAssertEqual(fields.first { $0.key == "readers" }?.value, "[redacted]")
    }
    func testLinkNeverExceedsTheCapAndKeepsTheFormTemplate() {
        let tiny = SettingsFeedbackIssue.url(about: about(), language: .english, maxBytes: 200)
        XCTAssertLessThanOrEqual(tiny.absoluteString.utf8.count, 200)
        XCTAssertEqual(query(tiny)["template"], "beta-feedback.yml")
        let normal = SettingsFeedbackIssue.url(about: about(), language: .english)
        XCTAssertLessThanOrEqual(normal.absoluteString.utf8.count, SettingsFeedbackIssue.maxURLBytes)
    }
    func testFeedbackRowIsSendFeedback() throws {
        let rows = try SettingsCatalogue.rows(preferences: .init(), context: SettingsPageContext())
        let row = try XCTUnwrap(rows.first { $0.key == .feedback })
        XCTAssertEqual(row.title.english, "Send feedback"); XCTAssertEqual(row.title.chinese, "发送反馈")
    }
}
