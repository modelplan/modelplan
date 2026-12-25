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

/// A page that saves settings: a refused save goes to the window's status line.
@MainActor protocol TESettingsSavingSection: TESettingsSection {
    var status: TESettingsStatus { get set }
}

/// The window's one status line (#3151): why the last change was not saved; with nothing to say about that, that a
/// saved change did not reach every view.
@MainActor final class TESettingsStatus {
    var onChange: (() -> Void)?
    private(set) var failure: SettingsText? {
        didSet { if failure != oldValue { onChange?() } }
    }

    func report(_ message: SettingsText?) { failure = message }

    /// Saves one change. A refused one says so until the next change.
    func save(_ change: @MainActor () async throws -> Void) async {
        failure = nil
        do { try await change() } catch { failure = SettingsEditor.saveFailure(error) }
    }

    func text(for editor: SettingsEditor) -> String? {
        let language = editor.snapshot?.preferences.language ?? .fallback
        return failure?.value(language) ?? editor.lastCommitDeliveryFailure?.message(language)
    }
}

/// Text in the language saved in Settings.
struct TESettingsText {
    let english: Bool
    func callAsFunction(_ chinese: String, _ en: String) -> String { english ? en : chinese }
}
