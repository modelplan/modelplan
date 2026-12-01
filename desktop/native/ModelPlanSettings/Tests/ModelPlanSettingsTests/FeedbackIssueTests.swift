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
    func testURLCarriesOnlyTheTemplateAndATitle() {
        let url = SettingsFeedbackIssue.url(language: .english)
        XCTAssertTrue(url.absoluteString.hasPrefix("https://github.com/modelplan/modelplan/issues/new?template=beta-feedback.yml"))
        XCTAssertEqual(Set(query(url).keys), ["template", "title"])
        for secret in ["1.2.3", "0.5.61", "15.1", "codex", "errors", "readers"] {
            XCTAssertFalse(url.absoluteString.contains(secret), "\(secret) must not be in the link")
        }
        XCTAssertEqual(query(SettingsFeedbackIssue.url(language: .chinese, afterUnexpectedQuit: true))["title"], "意外退出")
    }
    func testClipboardTextHoldsTheRedactedDiagnostics() {
        let text = SettingsFeedbackIssue.clipboardText(about: about(), language: .english, afterUnexpectedQuit: true)
        XCTAssertTrue(text.contains("app=1.2.3")); XCTAssertTrue(text.contains("cli=0.5.61")); XCTAssertTrue(text.contains("macOS=15.1"))
        XCTAssertTrue(text.contains("Export diagnostics")); XCTAssertTrue(text.hasPrefix("ModelPlan quit unexpectedly last time."))
        XCTAssertTrue(SettingsFeedbackIssue.clipboardText(about: about(), language: .chinese).hasPrefix("可选："))
    }
    func testChineseCopyHasNoEnglishWords() {
        let zh: [String] = [SettingsFeedbackIssue.attachHint, SettingsFeedbackIssue.copiedNote, SettingsFeedbackIssue.confirmQuestion,
                            SettingsFeedbackIssue.confirmDetail, SettingsFeedbackIssue.openForm, SettingsFeedbackIssue.cancel,
                            SettingsFeedbackIssue.quitNote, SettingsFeedbackIssue.feedbackTitle, SettingsFeedbackIssue.quitTitle].map { $0.chinese }
        for text in zh {
            let stripped = text.replacingOccurrences(of: "ModelPlan", with: "")
            XCTAssertNil(stripped.range(of: "[A-Za-z]{2,}", options: .regularExpression), text)
        }
    }
    func testAboutOffersExportNextToFeedback() {
        let keys = SettingsStructure.task65.panes.first { $0.id == "about" }?.groups.flatMap(\.keys) ?? []
        XCTAssertTrue(keys.contains(.feedback) && keys.contains(.exportDiagnosticsAbout))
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
    func testFeedbackRowIsSendFeedback() throws {
        let rows = try SettingsCatalogue.rows(preferences: .init(), context: SettingsPageContext())
        let row = try XCTUnwrap(rows.first { $0.key == .feedback })
        XCTAssertEqual(row.title.english, "Send feedback"); XCTAssertEqual(row.title.chinese, "发送反馈")
    }
}
