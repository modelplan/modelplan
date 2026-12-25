// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanDock
import ModelPlanSettings

@MainActor public protocol EngineRowsConsoleSurface: AnyObject {
    func show()
    func render()
    func hide()
    func applySettings(_ value: SettingsApplication)
    /// True from the moment an open is requested until the surface has closed.
    var isShowing: Bool { get }
    /// A user close: keeps the surface's transition and saved state, unlike `hide()`.
    func requestClose()
    /// Called when `isShowing` may have changed without a call from the owner, such as the page's own close.
    var onShowingChanged: (() -> Void)? { get set }
    /// D88: an open from the menu bar icon grows the cockpit out of the icon; every other entry fades.
    func show(fromStatusItem: Bool)
    /// D88: the open cockpit was detached from the menu bar icon (its pressed highlight is then off).
    var isDetached: Bool { get }
    /// P2-50: Put back applies (detached, or grown from Glance).
    var isAwayFromMark: Bool { get }
    /// b9-owner-81: the open cockpit is in front of the user (key window of the active app). Default true keeps close-on-click.
    var isInFront: Bool { get }
    /// D88: the detach / put-back key on screen for the one-time hints; nil while not settled.
    var attachmentHintAnchor: CockpitAttachmentHintAnchor? { get }
    /// D641: the first-run tour's cockpit targets on screen; refreshed on request, empty when not shown.
    var tourAnchorFrames: [String: CGRect] { get }
    func refreshTourAnchors()
    /// The menu bar menu's "Attach to menu bar": the same switch as the detach / put-back key (true = attached).
    func setAttached(_ attached: Bool)
    /// D635: Center and Move to <display> (that display's frame; nil = where the cockpit is), attached or detached.
    func centerCockpit(onDisplay displayFrame: CGRect?)
    /// D635: Bring Cockpit Back.
    func bringCockpitBack()
    /// D635: true when `window` is the cockpit's own window.
    func ownsWindow(_ window: NSWindow?) -> Bool
    /// D695: the user can see the Deck (on screen, on the active Space, not minimised, not fully covered, app not hidden);
    /// the TE entry router sends a press to Glance when they cannot.
    var isVisibleToUser: Bool { get }
    /// macrevb-1742-1: the Deck is closing (a close started and was not undone); an entry then re-opens it, it never
    /// counts as still opening.
    var isClosing: Bool { get }
    /// D695: the Deck window's frame while shown, so an entry knows which display it is on.
    var deckFrame: CGRect? { get }
    /// P2-50, #2624: the next open or `goHome` comes from Glance (its frame in screen coordinates): expanded, a Deck with no
    /// remembered place there grows in Glance's place; pulled down and let go, it stands where it was let go and remembers
    /// that. Nil forgets it. Consumed by the open that follows.
    func growFromGlance(_ glance: CockpitDeckPlacement.Entry?)
    /// #2624: another window lies over a part of the Deck; a press then brings it to the front instead of closing it.
    var isOverlapped: Bool { get }
    /// #2624: the open Deck comes to its place on the app's target display.
    func goHome()
}
public extension EngineRowsConsoleSurface {
    func show(fromStatusItem: Bool) { show() }
    var isDetached: Bool { false }
    var isAwayFromMark: Bool { isDetached }
    var isInFront: Bool { true }
    func setAttached(_ attached: Bool) {}
    func centerCockpit(onDisplay displayFrame: CGRect?) {}
    func bringCockpitBack() {}
    func ownsWindow(_ window: NSWindow?) -> Bool { false }
    var isVisibleToUser: Bool { isShowing && isInFront }
    var isClosing: Bool { false }
    var deckFrame: CGRect? { nil }
    func growFromGlance(_ glance: CockpitDeckPlacement.Entry?) {}
    var isOverlapped: Bool { false }
    func goHome() {}
    var attachmentHintAnchor: CockpitAttachmentHintAnchor? { nil }
    var tourAnchorFrames: [String: CGRect] { [:] }
    func refreshTourAnchors() {}
    func applySettings(_ value: SettingsApplication) {}
    var isShowing: Bool { false }
    func requestClose() { hide() }
    var onShowingChanged: (() -> Void)? { get { nil } set {} }
}
/// Read-only native Dock-reading status; no private cockpit or producer is constructed.
@MainActor final class EngineRowsConsole: NSWindowController, EngineRowsConsoleSurface {
    private let composition: EngineDockMenuComposition
    private let content = NSStackView()
    init(composition: EngineDockMenuComposition) {
        self.composition = composition
        let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 420, height: 300), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.title = EngineRowsText.readingsTitle.value(composition.latestSettings?.effective.language ?? .fallback); window.isReleasedWhenClosed = false
        super.init(window: window)
        content.orientation = .vertical; content.alignment = .leading; content.spacing = 10
        content.edgeInsets = .init(top: 16, left: 16, bottom: 16, right: 16)
        window.contentView = content
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    func show() { render(); showWindow(nil); window?.makeKeyAndOrderFront(nil); NSApplication.shared.activate() }
    func render() {
        let language = composition.latestSettings?.effective.language ?? .fallback
        window?.title = EngineRowsText.readingsTitle.value(language)
        for view in content.arrangedSubviews { content.removeArrangedSubview(view); view.removeFromSuperview() }
        let value = composition.presentedContent
        if value.snapshot.inputs.isEmpty { content.addArrangedSubview(NSTextField(wrappingLabelWithString: value.emptyText ?? EngineRowsText.waiting.value(language))) }
        for input in value.snapshot.inputs {
            let number = (try? DockInstrumentProjection.evaluate(input, now: Date()))?.readout ?? "--"
            let reason = value.snapshot.presentationRows[input.id]
            content.addArrangedSubview(NSTextField(wrappingLabelWithString: [input.name, number, reason?.reason, reason?.nextStep].compactMap { $0 }.joined(separator: " · ")))
        }
    }
    func applySettings(_ value: SettingsApplication) { render() }
    func hide() { window?.orderOut(nil) }
}
