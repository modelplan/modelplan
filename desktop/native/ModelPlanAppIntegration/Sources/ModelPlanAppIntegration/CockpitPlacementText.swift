// SPDX-License-Identifier: MIT
import Foundation

/// D635: the words of the standard Window menu and of the menu bar icon menu's cockpit placement items.
enum CockpitPlacementText {
    static func windowMenu(_ english: Bool) -> String { english ? "Window" : "窗口" }
    static func minimize(_ english: Bool) -> String { english ? "Minimize" : "最小化" }
    static func zoom(_ english: Bool) -> String { english ? "Zoom" : "缩放" }
    static func fill(_ english: Bool) -> String { english ? "Fill" : "填充" }
    static func bringAllToFront(_ english: Bool) -> String { english ? "Bring All to Front" : "全部置于前面" }
    static func bringBack(_ english: Bool) -> String { english ? "Bring Full Panel Back" : "找回完整面板" }
    static func center(_ english: Bool) -> String { english ? "Center" : "居中" }
    static func moveTo(_ english: Bool, _ display: String) -> String { english ? "Move to \(display)" : "移到 \(display)" }
}
