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
    func testLinkCarriesExactlyTheShownFields() {
        let draft = SettingsFeedbackIssue.draft(about: about(), language: .english)
        XCTAssertTrue(draft.url.absoluteString.hasPrefix("https://github.com/modelplan/modelplan/issues/new?template=beta-feedback.yml&"))
        let items = URLComponents(url: draft.url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertEqual(items.first?.name, "template")
        XCTAssertEqual(items.dropFirst().map { SettingsFeedbackIssue.Field(name: $0.name, value: $0.value ?? "") }, draft.fields,
                       "the link holds the shown fields and nothing else")
        XCTAssertEqual(query(draft.url)["app"], "1.2.3"); XCTAssertEqual(query(draft.url)["cli"], "0.5.61"); XCTAssertEqual(query(draft.url)["macos"], "15.1")
        XCTAssertTrue(draft.shownText.contains("app: 1.2.3")); XCTAssertTrue(draft.shownText.contains("diagnostics: app=1.2.3"))
        let quit = SettingsFeedbackIssue.draft(about: about(), language: .chinese, afterUnexpectedQuit: true)
        XCTAssertEqual(query(quit.url)["title"], "意外退出")
        XCTAssertTrue(query(quit.url)["what-happened"]?.hasPrefix("ModelPlan 上次意外退出。") == true)
    }
    func testOversizedLinkDropsFieldsFromBothTheLinkAndTheShownText() {
        let draft = SettingsFeedbackIssue.draft(about: about(), language: .english, maxBytes: 200)
        XCTAssertLessThanOrEqual(draft.url.absoluteString.utf8.count, 200)
        let names = (URLComponents(url: draft.url, resolvingAgainstBaseURL: false)?.queryItems ?? []).dropFirst().map(\.name)
        XCTAssertEqual(names, draft.fields.map(\.name)); XCTAssertFalse(names.contains("diagnostics"))
    }
    func testConfirmationUsesOneLanguage() {
        let draft = SettingsFeedbackIssue.draft(about: about(), language: .english)
        let en = SettingsFeedbackIssue.confirmation(draft, language: .english)
        XCTAssertEqual(en.buttons, ["Open Form", "Cancel"]); XCTAssertEqual(en.shownText, draft.shownText)
        XCTAssertNil((en.message + en.detail).range(of: "[一-鿿]", options: .regularExpression))
        let zh = SettingsFeedbackIssue.confirmation(draft, language: .chinese)
        XCTAssertEqual(zh.buttons, ["打开表单", "取消"])
        XCTAssertNil((zh.message + zh.detail + zh.buttons.joined()).range(of: "[A-Za-z]{2,}", options: .regularExpression))
    }
    func testChineseCopyHasNoEnglishWords() {
        let zh: [String] = [SettingsFeedbackIssue.attachHint, SettingsFeedbackIssue.confirmQuestion,
                            SettingsFeedbackIssue.confirmDetail, SettingsFeedbackIssue.openForm, SettingsFeedbackIssue.cancel,
                            SettingsFeedbackIssue.quitNote, SettingsFeedbackIssue.feedbackTitle, SettingsFeedbackIssue.quitTitle].map { $0.chinese }
        for text in zh {
            let stripped = text.replacingOccurrences(of: "ModelPlan", with: "")
            XCTAssertNil(stripped.range(of: "[A-Za-z]{2,}", options: .regularExpression), text)
        }
    }
    func testAboutOffersExportNextToFeedback() {
        let diagnostics = SettingsStructure.te.panes.first { $0.id == "diagnostics" }?.groups.flatMap(\.keys) ?? []
        XCTAssertTrue(diagnostics.contains(.feedback) && diagnostics.contains(.exportDiagnostics))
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
