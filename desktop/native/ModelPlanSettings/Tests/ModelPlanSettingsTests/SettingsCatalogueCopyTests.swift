// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

final class SettingsCatalogueCopyTests: XCTestCase {
    func testGlossaryTermsAreUsedByTheSettingsCatalogue() throws {
        let rows = try SettingsCatalogue.rows(preferences: .init(), context: .init())
        func row(_ key: SettingKey) throws -> SettingsRow { try XCTUnwrap(rows.first { $0.key == key }) }
        XCTAssertEqual(try row(.percentagePin).subtitle.chinese, "每个订阅可选：剩得最少的、5 小时额度或每周额度。")
        XCTAssertEqual(try row(.detectedReaders).subtitle.english, "Read-only local reader status.")
        XCTAssertEqual(try row(.detectedReaders).subtitle.chinese, "本地读取器的只读状态。")
        XCTAssertEqual(try row(.menuDisplay).subtitle.chinese, "自动：平时只显示图标，额度偏低时才显示数字；也可选仅图标、剩得最少的百分比，或并排显示两个时段。")
        XCTAssertEqual(try row(.openShortcut).title.chinese, "打开完整面板快捷键")
        XCTAssertEqual(try row(.opening).title.chinese, "打开完整面板方式")
        XCTAssertEqual(try row(.resetHints).subtitle.chinese, "让一次性提示和导览再出现一次。")
        XCTAssertEqual(try row(.reset).subtitle.chinese, "读取到重置时通知。")
        XCTAssertEqual(try row(.expiring).title.english, "Resets expiring")
        XCTAssertEqual(try row(.expiring).title.chinese, "额外重置即将过期")
        XCTAssertEqual(try row(.expiring).subtitle.chinese, "已过期的重置不再重新显示。")
        XCTAssertFalse(try row(.source).subtitle.chinese.contains("采集器"))
        XCTAssertFalse(try row(.diagnostics).subtitle.chinese.contains("读取器ID"))
    }
    /// G3-28: "收起/collapse" names only the edge-strip state; "隐藏/hide" never names it.
    func testCollapseAndTurnOffWordingStaysApart() throws {
        let rows = try SettingsCatalogue.rows(preferences: .init(), context: .init())
        func row(_ key: SettingKey) throws -> SettingsRow { try XCTUnwrap(rows.first { $0.key == key }) }
        XCTAssertEqual(try row(.autoHide).title.chinese, "鼠标离开后自动收起")
        XCTAssertEqual(try row(.autoHide).title.english, "Auto-collapse when the pointer leaves")
        XCTAssertEqual(try row(.showDock).title.chinese, "显示额度条")
        for key in [SettingKey.autoHide, .sliverAlert] {
            let text = try row(key)
            XCTAssertFalse(text.title.chinese.contains("隐藏") || text.subtitle.chinese.contains("隐藏"), "\(key)")
            XCTAssertFalse(text.title.english.lowercased().contains("hide") || text.subtitle.english.lowercased().contains("hide"), "\(key)")
        }
        XCTAssertTrue(try row(.showDock).subtitle.chinese.contains("菜单栏图标"))
    }
    /// D56: the SET-9-05 widget shortcut slot is the Find Quota Gauges shortcut.
    func testD56WidgetShortcutRowNamesFindQuotaWidget() throws {
        let rows = try SettingsCatalogue.rows(preferences: .init(), context: .init())
        let row = try XCTUnwrap(rows.first { $0.key == .dockShortcut })
        XCTAssertEqual(row.title.english, "Find Quota Bar shortcut")
        XCTAssertEqual(row.title.chinese, "找到额度条快捷键")
        XCTAssertFalse(row.title.chinese.contains("隐藏"))
    }
    /// A verified command-line tool is not yet allowed to read usage, and both languages say so.
    func testReadyCommandLineToolSaysThatUsagePermissionIsSeparate() {
        let about = SettingsAbout(cliVersion: "1.2.3", cliState: .ready)
        XCTAssertEqual(about.cliStatus.english, "CLI component verified (1.2.3). Usage permission is separate.")
        XCTAssertEqual(about.cliStatus.chinese, "命令行工具正常（1.2.3）；读取用量要另外授权")
    }
    func testQuotaWindowChoicesUseGlossaryLabelsInBothLanguages() {
        XCTAssertEqual(SettingsWords.option("5h", key: .percentagePin, language: .english), "5h")
        XCTAssertEqual(SettingsWords.option("5h", key: .percentagePin, language: .chinese), "5小时")
        XCTAssertEqual(SettingsWords.option("tightest", key: .menuDisplay, language: .chinese), "剩得最少的百分比")
        XCTAssertEqual(SettingsDiagramWords.quotaWindow(.auto, language: .english), "Auto")
        XCTAssertEqual(SettingsDiagramWords.quotaWindow(.fiveHour, language: .english), "5h")
        XCTAssertEqual(SettingsDiagramWords.quotaWindow(.week, language: .english), "Weekly")
        XCTAssertEqual(SettingsDiagramWords.quotaWindow(.auto, language: .chinese), "自动")
        XCTAssertEqual(SettingsDiagramWords.quotaWindow(.fiveHour, language: .chinese), "5小时")
        XCTAssertEqual(SettingsDiagramWords.quotaWindow(.week, language: .chinese), "每周")
    }
    @MainActor func testShortcutAccessibilityUsesCockpitGlossaryName() {
        let control = SettingsShortcutControl(key: .openShortcut, chord: .init("O", modifiers: [.command, .shift]))
        control.configure(chord: .init("O", modifiers: [.command, .shift]), language: .chinese)
        XCTAssertEqual(control.accessibilityLabel(), "打开完整面板快捷键")
    }

}
