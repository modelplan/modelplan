// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// Glance's finish follows the TE appearance setting by the same rule as the widget and the Deck (day silver, night
/// black, system follows macOS), and an open Glance takes a change at once (P2 Glance finish).
@MainActor final class TEGlanceFinishTests: XCTestCase {
    private func preferences(_ appearance: SettingsTheme, skin: SettingsSkin = .graphite) -> SettingsPreferences {
        var value = SettingsPreferences()
        value.te.appearance = appearance
        value.skin = skin
        return value
    }

    func testDayIsSilverAndNightIsBlackOnLightAndDarkMacOS() {
        for systemDark in [false, true] {
            XCTAssertEqual(TEAppearanceRule.glanceFinish(preferences(.day), systemIsDark: systemDark), .silver,
                           "day is silver, dark macOS \(systemDark)")
            XCTAssertEqual(TEAppearanceRule.glanceFinish(preferences(.night), systemIsDark: systemDark), .black,
                           "night is black, dark macOS \(systemDark)")
        }
    }
    func testSystemFollowsMacOS() {
        XCTAssertEqual(TEAppearanceRule.glanceFinish(preferences(.system), systemIsDark: false), .silver)
        XCTAssertEqual(TEAppearanceRule.glanceFinish(preferences(.system), systemIsDark: true), .black)
        XCTAssertEqual(TEAppearanceRule.glanceFinish(nil, systemIsDark: true), .black, "no settings yet follows macOS")
        XCTAssertEqual(TEAppearanceRule.glanceFinish(nil, systemIsDark: false), .silver)
    }
    /// The signed beta.5 fault: dark macOS with the TE appearance on day drew a black Glance beside a silver Deck.
    func testDayOnDarkMacOSIsSilverEvenWithTheSettingsSkinOnBlack() {
        XCTAssertEqual(TEAppearanceRule.glanceFinish(preferences(.day), systemIsDark: true), .silver)
        for skin in [SettingsSkin.teBlack, .teSilver, .teSystem, .graphite, .grey] {
            XCTAssertEqual(TEAppearanceRule.glanceFinish(preferences(.day, skin: skin), systemIsDark: true), .silver,
                           "the Deck ignores the settings skin \(skin); so does Glance")
            XCTAssertEqual(TEAppearanceRule.glanceFinish(preferences(.night, skin: skin), systemIsDark: false), .black)
        }
    }
    /// The widget's rule is this one: its `isDark` answers day, night and system the same way for both macOS looks.
    func testTheWidgetAndGlanceShareOneRule() {
        for appearance in SettingsTheme.allCases {
            for systemDark in [false, true] {
                let finish = TEAppearanceRule.glanceFinish(preferences(appearance), systemIsDark: systemDark)
                XCTAssertEqual(finish == .black, TEAppearanceRule.isDark(appearance, systemIsDark: systemDark), "\(appearance) \(systemDark)")
            }
        }
        XCTAssertTrue(TEAppearanceRule.systemIsDark(NSAppearance(named: .darkAqua)!))
        XCTAssertFalse(TEAppearanceRule.systemIsDark(NSAppearance(named: .aqua)!))
    }

    // MARK: an open Glance

    private final class Setting { var preferences: SettingsPreferences?; var systemDark = false }
    private var systemChanged: (@MainActor () -> Void)?

    private func openGlance(_ setting: Setting) -> TEGlanceWindow {
        var environment = TEGlanceWindow.Environment()
        environment.reduceMotion = { true }
        environment.anchor = { _, _ in CGRect(x: 1200, y: 958, width: 28, height: 24) }
        environment.visibleFrame = { _ in CGRect(x: 0, y: 0, width: 1512, height: 958) }
        environment.finish = { TEAppearanceRule.glanceFinish(setting.preferences, systemIsDark: setting.systemDark) }
        environment.observeSystemAppearance = { [weak self] changed in self?.systemChanged = changed; return NSObject() }
        let glance = TEGlanceWindow(environment: environment)
        glance.show(origin: .mark, offersDeck: false, display: nil)
        return glance
    }

    func testAnOpenGlanceTakesAChangedAppearanceSetting() {
        let setting = Setting()
        setting.preferences = preferences(.day); setting.systemDark = true
        let glance = openGlance(setting)
        XCTAssertEqual(glance.body.finish, .silver, "opens silver: day on dark macOS")
        setting.preferences = preferences(.night)
        glance.refreshFinish()
        XCTAssertEqual(glance.body.finish, .black, "the setting changed while open")
        setting.preferences = preferences(.day)
        glance.refreshFinish()
        XCTAssertEqual(glance.body.finish, .silver)
        glance.handOffToDeck()
    }
    func testAnOpenGlanceOnSystemFollowsMacOSSwitching() throws {
        let setting = Setting()
        setting.preferences = preferences(.system)
        let glance = openGlance(setting)
        XCTAssertEqual(glance.body.finish, .silver)
        let changed = try XCTUnwrap(systemChanged, "an open Glance watches the system appearance")
        setting.systemDark = true
        changed()
        XCTAssertEqual(glance.body.finish, .black, "macOS went dark while open")
        setting.systemDark = false
        changed()
        XCTAssertEqual(glance.body.finish, .silver)
        glance.handOffToDeck()
    }
    func testADayGlanceDoesNotFollowMacOSSwitching() throws {
        let setting = Setting()
        setting.preferences = preferences(.day)
        let glance = openGlance(setting)
        let changed = try XCTUnwrap(systemChanged)
        setting.systemDark = true
        changed()
        XCTAssertEqual(glance.body.finish, .silver, "day stays silver whatever macOS does")
        glance.handOffToDeck()
    }
    func testAHiddenGlanceReadsItsFinishWhenItOpens() {
        let setting = Setting()
        setting.preferences = preferences(.night)
        let glance = openGlance(setting)
        glance.handOffToDeck()
        setting.preferences = preferences(.day)
        glance.refreshFinish()
        XCTAssertEqual(glance.body.finish, .black, "a hidden Glance is not redrawn")
        glance.show(origin: .mark, offersDeck: false, display: nil)
        XCTAssertEqual(glance.body.finish, .silver, "it reads the setting when it opens")
        glance.handOffToDeck()
    }
}
