// SPDX-License-Identifier: MIT
import AppKit
import OSLog
import ModelPlanCore
import ModelPlanDock
import ModelPlanSettings
import ModelPlanCommunityHost

@MainActor public protocol CommunityMenuBarPreferencesProviding: AnyObject {
    var currentMenuBarPreferences: SettingsPreferences? { get }
    var menuBarPreferencesChanged: (() -> Void)? { get set }
}
extension StaticDockPreviewHost: CommunityMenuBarPreferencesProviding {}

struct CommunityMenuBarProjector: CommunityMenuBarProviding {
    let preferences: @MainActor () -> SettingsPreferences?
    func make(snapshot: JoinedSnapshot?, diagnostics: StoreDiagnostics, now: Date) -> CommunityMenuBarPresentation {
        guard let preferences = preferences() else { return .emptyReading(chinese: SettingsLanguage.fallback == .chinese) }
        let inputs = CommunityDockSnapshot(snapshot: snapshot, diagnostics: diagnostics, now: now, language: preferences.language).inputs
        let ids = inputs.map(\.id)
        guard Set(ids).count == ids.count, let order = try? preferences.presentedSubscriptionIDs(ids) else { return .emptyReading(chinese: preferences.language == .chinese) }
        let byID = Dictionary(uniqueKeysWithValues: inputs.map { ($0.id, $0) })
        var lowest: (reading: DockInstrumentReading, remaining: Double, used: Bool)?
        for id in order {
            guard let raw = byID[id] else { continue }
            let input = preferences.applying(to: raw)
            // The same adapter and evaluator used by the Dock own all freshness/reset/unknown rules.
            guard let reading = try? DockInstrumentProjection.evaluate(input, now: now),
                  let remaining = reading.remainingPercent else { continue }
            if lowest.map({ remaining < $0.remaining }) ?? true { lowest = (reading, remaining, input.showUsedPercent) }
        }
        guard let lowest else { return .emptyReading(chinese: preferences.language == .chinese) }
        let shown = lowest.used ? 100 - lowest.remaining : lowest.remaining
        let basis = lowest.used
            ? (preferences.language == .english ? "Used" : "已用")
            : (preferences.language == .english ? "Remaining" : "剩余")
        return .init(title: "\(Int(shown.rounded()))%", detail: (lowest.reading.alias ?? lowest.reading.name) + " · " + basis + " " + lowest.reading.readout)
    }
}
@MainActor enum CommunityMenuBarResources {
    static let bundleName = "ModelPlanAppIntegration_ModelPlanAppIntegration.bundle"
    static var buildBundleURL: URL { Bundle.module.bundleURL }
    /// Outcome of the most recent lookup, repeated in the status-item diagnosis line.
    private(set) static var lastLookup = "not attempted"
    private static let logger = Logger(subsystem: "org.modelplan.community", category: "status-item")
    /// Inside an .app (any install path) the resource bundle is resolved from the app's own
    /// resource directory; `Bundle.module` is only used outside an app bundle (tests, swift run).
    static func packagedBundleURL(appURL: URL? = nil, main: Bundle = .main) -> URL? {
        if let appURL { return appURL.appendingPathComponent("Contents/Resources", isDirectory: true).appendingPathComponent(bundleName) }
        guard main.bundleURL.pathExtension == "app" else { return nil }
        let resources = main.resourceURL ?? main.bundleURL.appendingPathComponent("Contents/Resources", isDirectory: true)
        return resources.appendingPathComponent(bundleName)
    }
    /// D57: the menu-bar image. The reserved tray template when the package carries it (official edition);
    /// otherwise a plain system symbol, so a neutral package never shows an empty status item.
    static func statusImage(appURL: URL? = nil) -> NSImage? {
        if let image = templateImage(appURL: appURL) { return image }
        let image = NSImage(systemSymbolName: "gauge.with.dots.needle.33percent", accessibilityDescription: "ModelPlan")
        image?.isTemplate = true
        image?.size = NSSize(width: 16, height: 16)
        return image
    }
    static func teTemplateImage(in directory: URL) -> NSImage? {
        let logical = NSSize(width: 16, height: 16)
        let image = NSImage(size: logical)
        for pixels in [16, 32] {
            let url = directory.appendingPathComponent("menubar-mark-v2-\(pixels).png")
            guard let data = try? Data(contentsOf: url), let rep = NSBitmapImageRep(data: data),
                  rep.pixelsWide == pixels, rep.pixelsHigh == pixels else { return nil }
            rep.size = logical
            image.addRepresentation(rep)
        }
        image.isTemplate = true
        return image
    }
    static let teStatusWidth: CGFloat = 20

    static let teStatusDotSide: CGFloat = 4

    /// The unread dot sits at the lower right of the mark: its left edge at 15 pt, its bottom edge level with the
    /// bottom edge of the 16 pt mark, so it keeps at least 2 pt of air to the mark's ink (never at the nose, where it read as a ball on it).
    /// The item stays 20 pt wide; the dot ends 1 pt inside it. Every value is a half point, so the dot is sharp at 2x.
    static func teStatusDotRect(markRect: CGRect) -> CGRect {
        CGRect(x: markRect.minX + 15, y: markRect.maxY - 4, width: teStatusDotSide, height: teStatusDotSide)
    }

    static func teStatusTemplate(mark: NSImage, barHeight: CGFloat, unread: Bool) -> NSImage {
        let size = NSSize(width: teStatusWidth, height: barHeight)
        let image = NSImage(size: size, flipped: true) { bounds in
            let markSide = min(16, bounds.height)
            let markRect = CGRect(x: 0, y: (bounds.height - markSide) / 2, width: markSide, height: markSide)
            mark.draw(in: markRect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            if unread {
                NSColor.black.setFill()
                NSBezierPath(ovalIn: teStatusDotRect(markRect: markRect)).fill()
            }
            return true
        }
        image.isTemplate = true
        return image
    }

    static func templateImage(appURL: URL? = nil) -> NSImage? {
        let root = packagedBundleURL(appURL: appURL) ?? Bundle.module.bundleURL
        // The packaged bundle is a flat SwiftPM directory with no Info.plist: read the files by path
        // instead of relying on NSBundle layout heuristics, and accept a nested Contents layout too.
        for folder in ["Resources", "Contents/Resources/Resources", "Contents/Resources", ""] {
            let base = folder.isEmpty ? root : root.appendingPathComponent(folder, isDirectory: true)
            guard let data = try? Data(contentsOf: base.appendingPathComponent("tray.png")),
                  let retinaData = try? Data(contentsOf: base.appendingPathComponent("tray@2x.png")) else { continue }
            guard let one = NSBitmapImageRep(data: data), let two = NSBitmapImageRep(data: retinaData),
                  one.pixelsWide == 16, one.pixelsHigh == 16, two.pixelsWide == 32, two.pixelsHigh == 32 else {
                lastLookup = "invalid tray images in \(base.path)"
                logger.error("Status item image invalid: \(base.path, privacy: .public)")
                return nil
            }
            let logicalSize = NSSize(width: 16, height: 16)
            one.size = logicalSize; two.size = logicalSize
            let image = NSImage(size: logicalSize)
            image.addRepresentation(one); image.addRepresentation(two)
            image.isTemplate = true
            lastLookup = "loaded from \(base.path)"
            return image
        }
        let exists = FileManager.default.fileExists(atPath: root.path)
        lastLookup = "missing tray images under \(root.path) (bundle exists: \(exists))"
        logger.error("Status item image NOT FOUND under \(root.path, privacy: .public) bundleExists=\(exists, privacy: .public) mainBundle=\(Bundle.main.bundleURL.path, privacy: .public)")
        return nil
    }
}
