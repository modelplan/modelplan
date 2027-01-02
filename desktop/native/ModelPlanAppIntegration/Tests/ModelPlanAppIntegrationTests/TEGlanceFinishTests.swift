// SPDX-License-Identifier: MIT
import AppKit
import Metal
import XCTest
import ModelPlanCockpitWeb
import ModelPlanSettings
import ModelPlanTEShell
@testable import ModelPlanAppIntegration

/// Glance's finish follows the TE appearance setting by the same rule as the widget and the Deck (day silver, night
/// black, system follows macOS), and an open Glance takes a change at once (P2 Glance finish).
@MainActor final class TEGlanceFinishTests: XCTestCase {
    func testBothFinishesUseTheDeckHullAndMatchingFunctionKeyPits() throws {
        guard MTLCreateSystemDefaultDevice() != nil else { throw XCTSkip("No Metal device") }
        let size = TEGlanceGeometry.size
        let bounds = CGRect(origin: .zero, size: size)
        let body = TEGlanceBodyView(frame: bounds)
        let empty = TECompactPlate()
        for finish in [TEGlanceFinish.silver, .black] {
            body.finish = finish
            let context = try XCTUnwrap(CGContext(data: nil, width: Int(size.width), height: Int(size.height),
                bitsPerComponent: 8, bytesPerRow: 0, space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            NSGraphicsContext.saveGraphicsState()
            defer { NSGraphicsContext.restoreGraphicsState() }
            NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
            TECompactPlate.withFinishedPictures { body.draw(bounds) }
            let actual = NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
            // The fifth point below a key is y=49, the shaded lip just above the glass
            // at y=50. Keep that lip in both images so only the key cast differs.
            let unshaded = try XCTUnwrap(TECompactPlate.withFinishedPictures {
                empty.image(.glance, size: size, radius: TEGlanceGeometry.cornerRadius,
                            dark: finish == .black, scale: 1, keys: [], glass: TEGlanceFace.glass)
            })
            let reference = NSBitmapImageRep(cgImage: try XCTUnwrap(unshaded.cgImage(forProposedRect: nil, context: nil, hints: nil)))
            func red(_ image: NSBitmapImageRep, _ x: Int, _ y: Int) throws -> CGFloat {
                try XCTUnwrap(image.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)).redComponent
            }
            let keys = TEGlanceGeometry.keys
            let away = Int(keys[0].minX) / 2
            for (x, y) in [(away, 0), (0, 75), (away, Int(keys[0].midY))] {
                XCTAssertEqual(try red(actual, x, y), try red(reference, x, y), accuracy: 2.0 / 255, "\(finish)")
            }
            // The caps end at the keys' own edges. The slot is the first point outside them; a key is low, so its shadow
            // still shows two points under it and its cast is gone at the screen lip five points under it.
            func points(_ key: CGRect) -> [(Int, Int)] {
                [(Int(key.minX) + 40, Int(key.maxY)),
                 (Int(key.maxX), Int(key.midY)),
                 (Int(key.minX) + 40, Int(key.maxY) + 1)]
            }
            let minimumShades: [CGFloat] = [0.5, 0.5, 0.08]
            for ((alert, expand), minimumShade) in zip(zip(points(keys[0]), points(keys[1])), minimumShades) {
                func relativeShade(_ sample: (Int, Int)) throws -> CGFloat {
                    let (x, y) = sample
                    return 1 - (try red(actual, x, y) / red(reference, x, y))
                }
                let alertShade = try relativeShade(alert)
                let expandShade = try relativeShade(expand)
                XCTAssertGreaterThan(alertShade, minimumShade, "\(finish), \(alert)")
                XCTAssertGreaterThan(expandShade, minimumShade, "\(finish), \(expand)")
                XCTAssertEqual(alertShade, expandShade, accuracy: 0.06, "\(finish)")
            }
            for key in keys {
                let x = Int(key.minX) + 40, shaded = Int(key.maxY) + 2, clear = Int(key.maxY) + 5
                XCTAssertLessThan(try red(actual, x, shaded), try 0.95 * red(reference, x, shaded), "\(finish), \(x)")
                XCTAssertEqual(try red(actual, x, clear), try red(reference, x, clear), accuracy: 2.0 / 255, "\(finish), \(x)")
            }
            // The cap itself is drawn here.
            let (x, y) = (Int(keys[0].minX) + 40, Int(keys[0].midY))
            XCTAssertLessThan(try red(actual, x, y), 0.6 * (finish == .silver ? try red(reference, x, y) : 1), "\(finish) cap")
        }
    }

    /// #2082: the plate without the Deck material casts the key shadows itself, and since #2981 it draws the key faces too,
    /// in the approved key colour.
    func testTheFallbackPlateCastsTheFunctionKeyShadows() throws {
        let size = TEGlanceGeometry.size
        let bounds = CGRect(origin: .zero, size: size)
        let body = TEGlanceBodyView(frame: bounds)
        body.usesMaterial = false
        func bitmap(_ draw: (CGContext) -> Void) throws -> NSBitmapImageRep {
            let context = try XCTUnwrap(CGContext(data: nil, width: Int(size.width), height: Int(size.height),
                bitsPerComponent: 8, bytesPerRow: 0, space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            NSGraphicsContext.saveGraphicsState()
            defer { NSGraphicsContext.restoreGraphicsState() }
            NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
            draw(context)
            return NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
        }
        func red(_ image: NSBitmapImageRep, _ x: Int, _ y: Int) throws -> CGFloat {
            try XCTUnwrap(image.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)).redComponent
        }
        for finish in [TEGlanceFinish.silver, .black] {
            body.finish = finish
            let actual = try bitmap { _ in body.draw(bounds) }
            let hull = try bitmap { TEGlancePlate.draw(in: $0, size: size, finish: finish) }
            // Without Metal use the midpoint of the approved grey key.
            let colors = try TEShellScene.bundled(finish == .black ? "black" : "silver").uniforms
            let top = try XCTUnwrap(colors["uGreyTop"]), bottom = try XCTUnwrap(colors["uGreyBottom"])
            let face = try bitmap {
                let rgb = zip(top, bottom).map { CGFloat(($0 + $1) / 510) }
                $0.setFillColor(CGColor(srgbRed: rgb[0], green: rgb[1], blue: rgb[2], alpha: 1))
                $0.fill(bounds)
            }
            // A key's maxY is the first row under it.
            for key in TEGlanceGeometry.keys {
                let x = Int(key.midX), under = Int(key.maxY), row = Int(key.midY), above = Int(key.minY) - 8
                let shade = 1 - (try red(actual, x, under) / red(hull, x, under))
                XCTAssertGreaterThan(shade, 0.08, "\(finish), under the key at x \(x)")
                XCTAssertEqual(try red(actual, x, row), try red(face, x, row), accuracy: 2.0 / 255, "\(finish), the plate draws the key face")
                XCTAssertEqual(try red(actual, x, above), try red(hull, x, above), accuracy: 2.0 / 255, "\(finish), nothing above the key")
            }
            let away = Int(TEGlanceGeometry.keys[0].minX) / 2, row = Int(TEGlanceGeometry.keys[0].maxY)
            XCTAssertEqual(try red(actual, away, row), try red(hull, away, row), accuracy: 2.0 / 255, "\(finish), away from the keys")
        }
    }

    private func preferences(_ appearance: SettingsTheme, skin: SettingsSkin = .teSystem) -> SettingsPreferences {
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
        for skin in [SettingsSkin.teBlack, .teSilver, .teSystem] {
            XCTAssertEqual(TEAppearanceRule.glanceFinish(preferences(.day, skin: skin), systemIsDark: true), .silver,
                           "the Deck ignores the settings skin \(skin); so does Glance")
            XCTAssertEqual(TEAppearanceRule.glanceFinish(preferences(.night, skin: skin), systemIsDark: false), .black)
        }
    }
    /// The widget's rule is this one: its `isDark` answers day, night and system the same way for both macOS looks.
    func testTheDeckWidgetAndGlanceShareOneRule() {
        for appearance in SettingsTheme.allCases {
            for systemDark in [false, true] {
                let finish = TEAppearanceRule.glanceFinish(preferences(appearance), systemIsDark: systemDark)
                XCTAssertEqual(finish == .black, TEAppearanceRule.isDark(appearance, systemIsDark: systemDark), "\(appearance) \(systemDark)")
                let deckTheme = TEAppearanceRule.deckSkin(appearance).teTheme(systemIsDark: systemDark)
                XCTAssertEqual(deckTheme, finish == .black ? .night : .day, "Deck: \(appearance) \(systemDark)")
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
        tearDownOnMain { glance.closeAtOnce() }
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

    @MainActor private final class FinishContent: TEGlanceContent {
        var view: NSView?
        var onViewChanged: (() -> Void)?
        var takesEscape = false
        var route: ((TEEntry) -> Void)?
        var enabled = true
        var finishChanges = 0
        func willShow(offersDeck: Bool, ready: @escaping @MainActor () -> Void) { ready() }
        func didHide() {}
        func finishDidChange() { finishChanges += 1 }
    }
    /// An open Glance tells its content each time it reads the finish again (a setting, or macOS switching), and a hidden one
    /// tells nothing (the content reads the plate when it is shown).
    func testAnOpenGlanceTellsItsPageWhenTheFinishIsReadAgain() throws {
        let setting = Setting()
        setting.preferences = preferences(.system)
        let glance = openGlance(setting)
        let content = FinishContent()
        glance.content = content
        glance.refreshFinish()
        XCTAssertEqual(content.finishChanges, 1, "a settings change")
        setting.systemDark = true
        try XCTUnwrap(systemChanged)()
        XCTAssertEqual(content.finishChanges, 2, "macOS switched while open")
        glance.handOffToDeck()
        glance.refreshFinish()
        XCTAssertEqual(content.finishChanges, 2, "a hidden Glance is not redrawn")
    }
}
