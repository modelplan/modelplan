// SPDX-License-Identifier: MIT
import AppKit

/// The fonts, colours and control faces of the window that hosts the former window's views (#3151). The new Settings
/// window supplies one; without it the views keep the system's look. It draws only: actions, identifiers and saved data
/// are the same either way.
@MainActor public protocol SettingsHostedLook: AnyObject {
    func font(_ role: SettingsHostedText) -> NSFont
    func color(_ role: SettingsHostedText) -> NSColor
    /// `narrow` is a key that carries one arrow.
    func keySize(_ title: String, narrow: Bool) -> NSSize
    func drawKey(_ title: String, in bounds: NSRect, pressed: Bool, enabled: Bool, focused: Bool)
    func switchSize(_ labels: [String]) -> NSSize
    func drawSwitch(_ labels: [String], selected: Int, in bounds: NSRect, enabled: Bool, focused: Bool)
    func popupSize(_ title: String) -> NSSize
    func drawPopup(_ title: String, in bounds: NSRect, pressed: Bool, enabled: Bool, focused: Bool)
    func drawField(in bounds: NSRect)
    /// The line between two groups; `bounds` is two points high.
    func drawGroupLine(in bounds: NSRect)
    /// #3274: the window uses macOS's own controls (a build from source). The views keep the window's layout, fonts
    /// and colours and leave their buttons, menus, switches and fields as AppKit draws them.
    var keepsSystemControls: Bool { get }
}

extension SettingsHostedLook {
    public var keepsSystemControls: Bool { false }
}

public enum SettingsHostedText: Sendable { case name, note, muted, heading }

/// A text line that a hosting window prints as it prints its own rows: without font smoothing, which makes the same face
/// and ink look heavier than on the window's other pages. Without a hosting look it draws as any label does.
final class SettingsHostedLabel: NSTextField {
    var printsLikeWindow = false { didSet { needsDisplay = true } }
    override func draw(_ dirtyRect: NSRect) {
        guard printsLikeWindow, let context = NSGraphicsContext.current?.cgContext else { return super.draw(dirtyRect) }
        context.saveGState()
        context.setShouldSmoothFonts(false)
        super.draw(dirtyRect)
        context.restoreGState()
    }
}

/// One button's face in a hosted look.
@MainActor struct SettingsButtonDress {
    enum Face {
        case key
        /// A key with one arrow.
        case arrow
        /// Underlined words inside a line of text (a fix action).
        case link
        /// The window's two-position switch; its position is the button's state.
        case toggle(SettingsLanguage)
        /// The menu control of an NSPopUpButton.
        case popup
        /// A name that is pressed to edit it.
        case name
    }
    let look: any SettingsHostedLook
    let face: Face

    static func switchLabels(_ language: SettingsLanguage) -> [String] {
        [SettingsWords.text("Off", "关", language), SettingsWords.text("On", "开", language)]
    }

    private func words(_ button: NSButton, _ role: SettingsHostedText, underline: Bool) -> NSAttributedString {
        var attributes: [NSAttributedString.Key: Any] = [.font: look.font(role), .foregroundColor: look.color(button.isEnabled ? role : .muted)]
        if underline { attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue }
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = .byTruncatingTail
        attributes[.paragraphStyle] = style
        return NSAttributedString(string: button.title, attributes: attributes)
    }

    func size(of button: NSButton) -> NSSize {
        switch face {
        case .key: return look.keySize(button.title, narrow: false)
        case .arrow: return look.keySize(button.title, narrow: true)
        case .toggle(let language): return look.switchSize(Self.switchLabels(language))
        case .popup: return look.popupSize((button as? NSPopUpButton)?.titleOfSelectedItem ?? "")
        case .link, .name:
            let size = words(button, linkRole, underline: false).size()
            return NSSize(width: ceil(size.width) + 2, height: ceil(size.height) + 2)
        }
    }

    private var linkRole: SettingsHostedText { if case .name = face { .name } else { .note } }

    func draw(_ button: NSButton) {
        let focused = button.window?.firstResponder === button
        let pressed = button.cell?.isHighlighted == true
        switch face {
        case .key, .arrow:
            look.drawKey(button.title, in: button.bounds, pressed: pressed, enabled: button.isEnabled, focused: focused)
        case .toggle(let language):
            look.drawSwitch(Self.switchLabels(language), selected: button.state == .on ? 1 : 0, in: button.bounds,
                            enabled: button.isEnabled, focused: focused)
        case .popup:
            look.drawPopup((button as? NSPopUpButton)?.titleOfSelectedItem ?? "", in: button.bounds, pressed: pressed,
                           enabled: button.isEnabled, focused: focused)
        case .link, .name:
            let isLink = if case .link = face { true } else { false }
            // #3404: a link's words start at the top of the button, as a label's do, so the two share a baseline.
            words(button, linkRole, underline: isLink).draw(with: button.bounds.insetBy(dx: 1, dy: isLink ? 0 : 1),
                                                            options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], context: nil)
            if focused {
                look.color(.name).setStroke()
                let ring = NSBezierPath(roundedRect: button.bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 3, yRadius: 3)
                ring.lineWidth = 1
                ring.stroke()
            }
        }
    }
}

/// A button that takes a hosted look's face. Without one it is a plain system button.
@MainActor class SettingsDressableButton: NSButton {
    var dress: SettingsButtonDress? {
        didSet {
            guard let asked = dress else { return }
            if asked.look.keepsSystemControls {
                dress = nil
                return takeSystemFace(asked)
            }
            isBordered = false
            focusRingType = .none
            invalidateIntrinsicContentSize()
            needsDisplay = true
        }
    }
    /// The system look's words that are pressed keep their font and colour when the title changes: a plain title
    /// would replace the coloured one with the grey of a borderless button.
    private var systemWords: [NSAttributedString.Key: Any]?
    private var isPaintingWords = false
    override var title: String { didSet { paintSystemWords() } }
    private func paintSystemWords() {
        guard let systemWords, !isPaintingWords else { return }
        isPaintingWords = true
        defer { isPaintingWords = false }
        attributedTitle = NSAttributedString(string: title, attributes: systemWords)
    }
    /// A switch is then the system's checkbox, not the painted track.
    private(set) var isSystemCheckbox = false
    /// A key is already a system button; words that are pressed lose the bezel as links do.
    private func takeSystemFace(_ asked: SettingsButtonDress) {
        switch asked.face {
        case .link, .name:
            let isLink = if case .link = asked.face { true } else { false }
            isBordered = false
            let line = NSMutableParagraphStyle()
            line.lineBreakMode = .byWordWrapping
            cell?.wraps = true
            systemWords = [.font: asked.look.font(isLink ? .note : .name), .paragraphStyle: line,
                           .foregroundColor: isLink ? NSColor.linkColor : NSColor.labelColor]
            paintSystemWords()
        case .key, .arrow:
            bezelStyle = .rounded
            controlSize = .regular
        case .toggle:
            setButtonType(.switch)
            imagePosition = .imageOnly // The row names the switch; the spoken name stays on the button.
            isSystemCheckbox = true
        case .popup:
            break
        }
        invalidateIntrinsicContentSize()
    }
    override var isFlipped: Bool { dress == nil ? super.isFlipped : false }
    override var intrinsicContentSize: NSSize {
        let size = dress?.size(of: self) ?? super.intrinsicContentSize
        guard systemWords != nil, let cell, bounds.width > 0, size.width > bounds.width else { return size }
        let box = NSRect(x: 0, y: 0, width: bounds.width, height: 10_000)
        return NSSize(width: size.width, height: max(size.height, ceil(cell.cellSize(forBounds: box).height)))
    }
    override var alignmentRectInsets: NSEdgeInsets {
        dress == nil ? super.alignmentRectInsets : NSEdgeInsets(top: 0, left: 0, bottom: 0, right: 0)
    }
    /// The baseline of a drawn link's words; AppKit's own answer describes a title this face does not draw.
    override var firstBaselineOffsetFromTop: CGFloat {
        guard let dress, case .link = dress.face else { return super.firstBaselineOffsetFromTop }
        return NSLayoutManager().defaultBaselineOffset(for: dress.look.font(.note))
    }
    override var acceptsFirstResponder: Bool { dress == nil ? super.acceptsFirstResponder : isEnabled }
    override var canBecomeKeyView: Bool { dress == nil ? super.canBecomeKeyView : isEnabled && !isHiddenOrHasHiddenAncestor }
    override var wantsDefaultClipping: Bool { dress == nil }
    override func becomeFirstResponder() -> Bool { needsDisplay = true; return super.becomeFirstResponder() }
    override func resignFirstResponder() -> Bool { needsDisplay = true; return super.resignFirstResponder() }
    override func draw(_ dirtyRect: NSRect) {
        guard let dress else { return super.draw(dirtyRect) }
        dress.draw(self)
    }
}

/// The menu button of a hosted view; AppKit keeps the menu, the keyboard and Accessibility.
@MainActor final class SettingsDressablePopup: NSPopUpButton {
    var dress: SettingsButtonDress? {
        didSet {
            guard let asked = dress else { return }
            if asked.look.keepsSystemControls { dress = nil; return }
            isBordered = false; focusRingType = .none; invalidateIntrinsicContentSize()
        }
    }
    override var isFlipped: Bool { dress == nil ? super.isFlipped : false }
    override var intrinsicContentSize: NSSize { dress?.size(of: self) ?? super.intrinsicContentSize }
    override var alignmentRectInsets: NSEdgeInsets {
        dress == nil ? super.alignmentRectInsets : NSEdgeInsets(top: 0, left: 0, bottom: 0, right: 0)
    }
    override var canBecomeKeyView: Bool { dress == nil ? super.canBecomeKeyView : isEnabled && !isHiddenOrHasHiddenAncestor }
    override func becomeFirstResponder() -> Bool { needsDisplay = true; return super.becomeFirstResponder() }
    override func resignFirstResponder() -> Bool { needsDisplay = true; return super.resignFirstResponder() }
    override func selectItem(at index: Int) { super.selectItem(at: index); if dress != nil { invalidateIntrinsicContentSize() } }
    override func draw(_ dirtyRect: NSRect) {
        guard let dress else { return super.draw(dirtyRect) }
        dress.draw(self)
    }
}

/// A sunk field around one borderless text field.
@MainActor final class SettingsFieldWell: NSView {
    private let look: any SettingsHostedLook
    init(_ field: NSTextField, look: any SettingsHostedLook, width: CGFloat?) {
        self.look = look
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        // The system's field draws its own bezel and focus ring and fills the well.
        let inset: CGFloat = look.keepsSystemControls ? 0 : 6
        if !look.keepsSystemControls {
            field.isBezeled = false; field.isBordered = false; field.drawsBackground = false; field.focusRingType = .none
        }
        field.font = look.font(.name); field.textColor = look.color(.name)
        field.translatesAutoresizingMaskIntoConstraints = false
        addSubview(field)
        NSLayoutConstraint.activate([
            field.leadingAnchor.constraint(equalTo: leadingAnchor, constant: inset),
            field.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -inset),
            field.centerYAnchor.constraint(equalTo: centerYAnchor),
            heightAnchor.constraint(equalToConstant: 24),
        ])
        if let width { widthAnchor.constraint(equalToConstant: width).isActive = true }
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    override func draw(_ dirtyRect: NSRect) { if !look.keepsSystemControls { look.drawField(in: bounds) } }
}

/// The group line of the window, inside a hosted view.
@MainActor final class SettingsGroupLineView: NSView {
    private let look: any SettingsHostedLook
    init(look: any SettingsHostedLook) {
        self.look = look
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        heightAnchor.constraint(equalToConstant: 2).isActive = true
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    override func draw(_ dirtyRect: NSRect) { look.drawGroupLine(in: bounds) }
}

extension SettingsHostedLook {
    /// Gives a label the window's font and colour.
    func dress(_ field: NSTextField, _ role: SettingsHostedText) {
        field.font = font(role)
        field.textColor = color(role)
        (field as? SettingsHostedLabel)?.printsLikeWindow = true
    }

    /// Match the detail column's headings and seven-point gap.
    func addHeading(_ label: NSTextField, to stack: NSStackView) {
        if let last = stack.arrangedSubviews.last { stack.setCustomSpacing(12, after: last) }
        label.attributedStringValue = NSAttributedString(string: label.stringValue.uppercased(), attributes: [
            .font: font(.heading), .foregroundColor: color(.heading), .kern: 0.8,
        ])
        stack.addArrangedSubview(label)
        stack.setCustomSpacing(7, after: label)
        label.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
    }
}
