// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell

/// One page of the native TE Settings window. Pages read the editor's saved snapshot and commit through it, so what
/// the window shows is always what is saved (changes apply at once; there is no Apply or Save).
@MainActor protocol TESettingsSection: AnyObject {
    var page: TESettingsPage { get }
    /// Re-reads the saved snapshot. Rebuilds the rows only when their structure changed, so focus is kept.
    func refresh()
    /// The window came on screen again with this page in it: what is measured rather than saved is read again.
    func shown()
}

extension TESettingsSection {
    func shown() {}
}

/// Text in the language saved in Settings.
struct TESettingsText {
    let english: Bool
    func callAsFunction(_ chinese: String, _ en: String) -> String { english ? en : chinese }
}
