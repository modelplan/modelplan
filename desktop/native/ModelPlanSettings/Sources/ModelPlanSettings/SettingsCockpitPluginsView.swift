// SPDX-License-Identifier: MIT
import AppKit

/// Settings › Plugins (CKP-PLG-54, D293, D371, D376): one row per plugin on the same column grid as "My subscriptions"
/// (icon, name and one sentence, an empty alias cell, a switch, a grip, up, down). Under each row a small indented line
/// holds the plugin's options (for example the sampling interval as one segmented control) and the "Pin to cockpit
/// page 1" switch (at most two; off by default); the resource plugin has its sampling note under that line. Turning a
/// plugin off here is the same edit as "Turn Off <plugin>…" on the widget ring, its card and the cockpit key
/// (`CockpitPluginCloser`). D376: shown on its own Plugins pane, right after Subscriptions, and for matching searches.
@MainActor public final class SettingsCockpitPluginsView: NSView {
    public let model: CockpitPluginSettingsModel
    private var language: SettingsLanguage
    private let heading = NSTextField(labelWithString: "")
    private let note = NSTextField(wrappingLabelWithString: "")
    private let list = NSStackView()
    private var busy = false
    /// #3151: the new window's fonts and faces; nil keeps the former window's look.
    public var look: (any SettingsHostedLook)? { didSet { if look !== oldValue { headingLine(); rebuild() } } }
    private var groupLine: SettingsGroupLineView?
    private weak var stack: NSStackView?
    /// Wrapping labels of the current rows; they take their column's width so long sentences wrap.
    private var wrapping: [NSTextField] = []
    public init(model: CockpitPluginSettingsModel, language: SettingsLanguage) {
        self.model = model; self.language = language
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        setAccessibilityIdentifier("settings.cockpitPlugins"); isHidden = true
        heading.font = .systemFont(ofSize: 13, weight: .semibold)
        heading.setAccessibilityIdentifier("settings.section.plugins")
        note.font = .systemFont(ofSize: 12); note.textColor = .secondaryLabelColor
        note.setAccessibilityIdentifier("settings.cockpitPlugins.note")
        list.orientation = .vertical; list.alignment = .leading; list.spacing = 0
        let stack = NSStackView(views: [heading, note, list])
        stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 8
        self.stack = stack
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: leadingAnchor), stack.trailingAnchor.constraint(equalTo: trailingAnchor),
            stack.topAnchor.constraint(equalTo: topAnchor, constant: 18), stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8),
            note.widthAnchor.constraint(equalTo: stack.widthAnchor), list.widthAnchor.constraint(equalTo: stack.widthAnchor),
        ])
        rebuild()
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

    /// The pane that shows the section (WP-16 moved it from Cockpit to Subscriptions; D376 gave it its own pane).
    public static let paneID = "plugins"
    /// Words a search names the section by (D376).
    static let searchWords = ["plugin", "插件", "resource", "资源", "cockpit", "完整面板"]
    /// D376 / D324: the resource plugin's cadence note under its options line.
    static func samplingNote(_ pluginID: String) -> SettingsText? {
        pluginID == "resources"
            ? .init("Quota Bar ring only: every 10 s. Neither shown: every 60 s.", "只显示额度条上的资源环时每 10 秒；两处都不显示时每 60 秒。")
            : nil
    }
    /// The pasteboard type of a plugin row's grip: plugin rows reorder among themselves only.
    static let dragType = NSPasteboard.PasteboardType("ai.modelplan.settings.plugin-row")
    /// Re-labels and shows the section on the Plugins pane, or for a search that names it. On the pane the window's
    /// pane title ("插件") heads it; the section's own small heading is shown only among search results.
    public func apply(language: SettingsLanguage, paneID: String, query: String) {
        self.language = language
        isHidden = query.isEmpty ? paneID != Self.paneID
            : !Self.searchWords.contains(where: { query.localizedCaseInsensitiveContains($0) })
        heading.isHidden = query.isEmpty
        rebuild()
    }
    /// Under another page's rows (the new Settings window) the section is always shown, with its own heading.
    public func applyEmbedded(language: SettingsLanguage) {
        self.language = language
        isHidden = false
        heading.isHidden = false
        rebuild()
    }
    /// In the new window the section begins with the group line, like the page's own groups.
    private func headingLine() {
        groupLine?.removeFromSuperview(); groupLine = nil
        guard let look, let stack else { return }
        let line = SettingsGroupLineView(look: look)
        stack.insertArrangedSubview(line, at: 0)
        line.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        stack.setCustomSpacing(12, after: line)
        groupLine = line
    }
    private func text(_ en: String, _ zh: String) -> String { SettingsWords.text(en, zh, language) }
    public override func layout() {
        super.layout()
        for label in wrapping {
            let width = label.bounds.width
            if width > 0, abs(label.preferredMaxLayoutWidth - width) > 0.5 { label.preferredMaxLayoutWidth = width; label.invalidateIntrinsicContentSize() }
        }
    }

    /// One row per listed plugin, in the saved order. Owner 11-21: a framework test plugin (the placeholder) is never
    /// listed. Owner D124: an unpinned plugin takes a free column after the subscriptions, so with few subscriptions it
    /// shows on page 1 without a pin; the note says so (B4). D376: the note is one line; the pin limit lives in the pin
    /// switch's disabled tooltip.
    /// Counts rebuilds, for the G3-161 checks (an unchanged catalogue and state must not rebuild the section).
    private(set) var rebuildCountForChecks = 0
    func rebuild() {
        rebuildCountForChecks += 1
        heading.stringValue = text("Plugins", "插件")
        note.stringValue = text("Plugin columns come after your subscriptions.", "插件列显示在订阅后面")
        if let look {
            look.dress(note, .note)
            heading.attributedStringValue = NSAttributedString(string: text("Plugins", "插件").uppercased(), attributes: [
                .font: look.font(.heading), .foregroundColor: look.color(.heading), .kern: 0.8,
            ])
        }
        for view in list.arrangedSubviews { list.removeArrangedSubview(view); view.removeFromSuperview() }
        wrapping = []
        let prefs = model.preferences.materialized(model.catalogue)
        let listed = CockpitPluginCatalogue.listed(model.catalogue)
        let known = prefs.entries.filter { entry in listed.contains(where: { $0.id == entry.id }) }
        let order = known.map(\.id)
        for (index, entry) in known.enumerated() {
            guard let plugin = listed.first(where: { $0.id == entry.id }) else { continue }
            let view = row(plugin, entry: entry, first: index == 0, last: index == known.count - 1, prefs: prefs, order: order)
            list.addArrangedSubview(view); view.widthAnchor.constraint(equalTo: list.widthAnchor).isActive = true
            if look == nil, index < known.count - 1 {
                let line = SettingsGrid.divider(); list.addArrangedSubview(line); line.widthAnchor.constraint(equalTo: list.widthAnchor).isActive = true
            }
        }
    }
    /// The window's look where it draws controls of its own.
    private var drawnLook: (any SettingsHostedLook)? { look?.keepsSystemControls == true ? nil : look }
    /// An arrow in a 26 pt column: a picture, so no bordered text button is clipped.
    private func arrow(_ symbol: String, id: String, label: String, action: Selector, pluginID: String, enabled: Bool) -> NSButton {
        let b = SettingsDressableButton(frame: .zero)
        b.title = ""; b.target = self; b.action = action
        b.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
        b.imagePosition = .imageOnly; b.bezelStyle = .smallSquare; b.controlSize = .small
        b.isEnabled = enabled && !busy
        b.setAccessibilityIdentifier(id); b.setAccessibilityLabel(label); b.identifier = .init(pluginID)
        b.translatesAutoresizingMaskIntoConstraints = false
        if let look {
            b.title = symbol == "arrow.up" ? "↑" : "↓"; b.image = nil
            b.dress = .init(look: look, face: .arrow)
        } else {
            b.widthAnchor.constraint(equalToConstant: SettingsGrid.step).isActive = true
        }
        return b
    }
    private func label(_ value: String, size: CGFloat = 12, secondary: Bool = true) -> NSTextField {
        let field = NSTextField(labelWithString: value)
        field.font = .systemFont(ofSize: size); field.textColor = secondary ? .secondaryLabelColor : .labelColor
        return field
    }
    private func row(_ plugin: CockpitPluginDefinition, entry: CockpitPluginEntry, first: Bool, last: Bool,
                     prefs: CockpitPluginPreferences, order: [String]) -> NSView {
        let base = "settings.cockpitPlugins.\(plugin.id)"
        let icon = NSImageView()
        icon.image = NSImage(systemSymbolName: plugin.symbol, accessibilityDescription: nil)
        icon.contentTintColor = .labelColor; icon.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 14, weight: .regular)
        icon.setAccessibilityIdentifier(base + ".icon")
        icon.widthAnchor.constraint(equalToConstant: 16).isActive = true; icon.heightAnchor.constraint(equalToConstant: 16).isActive = true
        let on = PlainSwitchButton(frame: .zero)
        on.target = self; on.action = #selector(toggleEnabled(_:))
        on.state = entry.enabled ? .on : .off; on.identifier = .init(plugin.id); on.isEnabled = !busy
        on.setAccessibilityIdentifier(base + ".enabled"); on.setAccessibilityLabel(plugin.title.value(language))
        on.translatesAutoresizingMaskIntoConstraints = false
        if let look { on.dress = .init(look: look, face: .toggle(language)) }
        else { on.widthAnchor.constraint(equalToConstant: SettingsGrid.toggle).isActive = true }
        let pin = PlainSwitchButton(frame: .zero)
        pin.title = text("Pin to Deck page 1", "固定到完整面板第 1 页")
        pin.target = self; pin.action = #selector(togglePinned(_:))
        pin.state = entry.pinned ? .on : .off; pin.identifier = .init(plugin.id)
        pin.isEnabled = !busy && (entry.pinned || prefs.canPin(plugin.id, model.catalogue))
        pin.setAccessibilityIdentifier(base + ".pinned"); pin.setAccessibilityLabel(pin.title)
        pin.translatesAutoresizingMaskIntoConstraints = false
        if let look { pin.dress = .init(look: look, face: .toggle(language)) }
        else { pin.widthAnchor.constraint(equalToConstant: SettingsGrid.toggle).isActive = true }
        if !entry.pinned, entry.enabled, !prefs.canPin(plugin.id, model.catalogue) {
            pin.toolTip = text("Two plugins are already pinned.", "已经固定了两个插件。")
        }
        let up = arrow("arrow.up", id: base + ".up", label: text("Move earlier", "前移"), action: #selector(movePluginEarlier(_:)), pluginID: plugin.id, enabled: !first)
        let down = arrow("arrow.down", id: base + ".down", label: text("Move later", "后移"), action: #selector(movePluginLater(_:)), pluginID: plugin.id, enabled: !last)
        let handle = SubscriptionDragHandle()
        handle.dragType = Self.dragType; handle.rowID = plugin.id; handle.isDragEnabled = !busy
        handle.setAccessibilityIdentifier(base + ".drag")
        handle.setAccessibilityLabel(text("Drag to reorder \(plugin.title.english)", "拖动以调整 \(plugin.title.chinese) 的顺序"))
        // Name and one sentence, in the grid's name column.
        let name = label(plugin.title.value(language), size: 14, secondary: false)
        name.font = .systemFont(ofSize: 14, weight: .semibold)
        name.setAccessibilityIdentifier(base + ".name")
        let summary = NSTextField(wrappingLabelWithString: plugin.summary.value(language))
        summary.font = .systemFont(ofSize: SettingsGrid.statusFont); summary.textColor = .secondaryLabelColor
        summary.setAccessibilityIdentifier(base + ".summary")
        summary.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        wrapping.append(summary)
        let column = NSStackView(views: [name, summary]); column.orientation = .vertical; column.alignment = .leading; column.spacing = 2
        column.setContentHuggingPriority(.init(1), for: .horizontal)
        column.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        summary.widthAnchor.constraint(equalTo: column.widthAnchor).isActive = true
        let main = SubscriptionDropRow(frame: .zero)
        main.dragType = Self.dragType; main.rowID = plugin.id
        // The new window's column has no alias cell and a narrower mark.
        let markWidth = look == nil ? SettingsGrid.mark : SubscriptionRowsView.hostedMark
        let aliasCell = look == nil ? [SettingsGrid.spacer(SettingsGrid.alias)] : []
        if let look {
            look.dress(name, .name); look.dress(summary, .note)
            icon.contentTintColor = look.color(.name); handle.contentTintColor = look.color(.note)
        }
        let cells: [NSView] = [SettingsGrid.cell(icon, width: markWidth), column] + aliasCell + [on, handle, up, down]
        for view in cells { main.addArrangedSubview(view) }
        main.orientation = .horizontal; main.alignment = .centerY; main.distribution = .fill; main.spacing = SettingsGrid.gap
        main.heightAnchor.constraint(greaterThanOrEqualToConstant: SettingsGrid.rowHeight).isActive = true
        if !busy {
            main.onDrop = { [weak self] source, target in
                guard let self, let from = order.firstIndex(of: source), let to = order.firstIndex(of: target), from != to else { return }
                self.moveBy(source, to - from)
            }
        }
        // The small indented line under the row: the plugin's options on the left, "Pin to cockpit page 1" on the right
        // in the switch column.
        var subViews: [NSView] = [SettingsGrid.spacer(markWidth + SettingsGrid.gap)]
        // The per-plugin settings slot: one stepper per declared setting, or one segmented control when the
        // setting lists its choices (the resource plugin's 2 / 5 / 10 s, D324).
        for spec in plugin.settings {
            let value = prefs.value(plugin.id, spec.key, model.catalogue) ?? spec.defaultValue
            let title = label(spec.title.value(language))
            if !spec.choices.isEmpty {
                let control = CockpitPluginChoices(pluginID: plugin.id, key: spec.key, choices: spec.choices)
                control.segmentCount = spec.choices.count; control.trackingMode = .selectOne
                for (i, choice) in spec.choices.enumerated() {
                    control.setLabel(text("\(choice) s", "\(choice) 秒"), forSegment: i)
                    control.setWidth(drawnLook.map { ($0.switchSize([text("\(choice) s", "\(choice) 秒")]).width - 4) } ?? 0, forSegment: i)
                }
                control.selectedSegment = spec.choices.firstIndex(of: value) ?? -1
                control.controlSize = .small
                control.isEnabled = !busy && entry.enabled
                control.target = self; control.action = #selector(chooseSetting(_:))
                control.setAccessibilityIdentifier(base + "." + spec.key)
                control.setAccessibilityLabel(spec.title.value(language))
                control.look = drawnLook
                if let look { look.dress(title, .note) }
                subViews += [title, control]
                continue
            }
            let shown = label(text("\(value) s", "\(value) 秒"), secondary: false)
            shown.setAccessibilityIdentifier(base + "." + spec.key + ".value")
            let stepper = CockpitPluginStepper(pluginID: plugin.id, key: spec.key)
            stepper.minValue = Double(spec.minimum); stepper.maxValue = Double(spec.maximum); stepper.increment = 1
            stepper.integerValue = value; stepper.valueWraps = false; stepper.isEnabled = !busy && entry.enabled
            stepper.target = self; stepper.action = #selector(changeSetting(_:))
            stepper.setAccessibilityIdentifier(base + "." + spec.key)
            stepper.setAccessibilityLabel(spec.title.value(language))
            if let look { look.dress(title, .note); look.dress(shown, .name) }
            subViews += [title, shown, stepper]
        }
        let flexible = NSView(); flexible.translatesAutoresizingMaskIntoConstraints = false
        flexible.setContentHuggingPriority(.init(1), for: .horizontal)
        flexible.setContentCompressionResistancePriority(.init(1), for: .horizontal)
        let pinTitle = label(pin.title)
        if let look { look.dress(pinTitle, .note) }
        var pinLine: [NSView] = []
        if look == nil { subViews += [flexible, pinTitle, pin, SettingsGrid.spacer(SettingsGrid.orderColumns)] }
        else {
            // Options and the pin switch do not fit one line of the window's column.
            subViews.append(flexible)
            let gap = NSView(); gap.translatesAutoresizingMaskIntoConstraints = false
            gap.setContentHuggingPriority(.init(1), for: .horizontal)
            let line = NSStackView(views: [SettingsGrid.spacer(markWidth + SettingsGrid.gap), pinTitle, gap, pin])
            line.orientation = .horizontal; line.alignment = .centerY; line.distribution = .fill; line.spacing = 0
            line.setCustomSpacing(SettingsGrid.gap, after: pinTitle)
            pinLine = [line]
        }
        let sub = NSStackView(views: subViews)
        sub.orientation = .horizontal; sub.alignment = .centerY; sub.distribution = .fill; sub.spacing = SettingsGrid.gap
        sub.setAccessibilityIdentifier(base + ".options")
        var lines: [NSView] = [main, sub] + pinLine
        // D376: the resource plugin's cadence, directly under the options line at the same 38 pt indent; dimmed with
        // the control while the plugin is off.
        if let note = Self.samplingNote(plugin.id) {
            let hint = NSTextField(wrappingLabelWithString: note.value(language))
            hint.font = .systemFont(ofSize: 11)
            hint.textColor = entry.enabled ? .secondaryLabelColor : .tertiaryLabelColor
            hint.setAccessibilityIdentifier(base + ".samplingNote")
            hint.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            wrapping.append(hint)
            if let look { hint.font = look.font(.note); hint.textColor = look.color(entry.enabled ? .note : .muted) }
            let line = NSStackView(views: [SettingsGrid.spacer(markWidth + SettingsGrid.gap), hint])
            line.orientation = .horizontal; line.alignment = .centerY; line.spacing = 0; line.distribution = .fill
            line.setAccessibilityIdentifier(base + ".samplingLine")
            lines.append(line)
        }
        let rowColumn = NSStackView(views: lines)
        rowColumn.orientation = .vertical; rowColumn.alignment = .leading; rowColumn.spacing = 2
        rowColumn.edgeInsets = .init(top: 0, left: 0, bottom: 8, right: 0)
        for line in lines { line.widthAnchor.constraint(equalTo: rowColumn.widthAnchor).isActive = true }
        rowColumn.setAccessibilityIdentifier(base)
        return rowColumn
    }
    /// A grip drop moves the plugin by the distance among the listed plugins, one visible step at a time.
    private func moveBy(_ id: String, _ delta: Int) {
        guard !busy, delta != 0 else { return }
        busy = true; rebuild()
        Task { @MainActor in
            let step = delta < 0 ? -1 : 1
            for _ in 0..<abs(delta) {
                if !(await model.perform(.move(id, step))) { break }
            }
            busy = false; rebuild()
        }
    }
    private func run(_ edit: CockpitPluginEdit) {
        guard !busy else { return }
        busy = true; rebuild()
        Task { @MainActor in
            await model.perform(edit)
            busy = false; rebuild()
        }
    }
    @objc private func toggleEnabled(_ sender: NSButton) {
        guard let id = sender.identifier?.rawValue else { return }
        run(.setEnabled(id, sender.state == .on))
    }
    @objc private func togglePinned(_ sender: NSButton) {
        guard let id = sender.identifier?.rawValue else { return }
        run(.setPinned(id, sender.state == .on))
    }
    @objc private func movePluginEarlier(_ sender: NSButton) { if let id = sender.identifier?.rawValue { run(.move(id, -1)) } }
    @objc private func movePluginLater(_ sender: NSButton) { if let id = sender.identifier?.rawValue { run(.move(id, 1)) } }
    @objc private func changeSetting(_ sender: CockpitPluginStepper) { run(.setSetting(sender.pluginID, sender.key, sender.integerValue)) }
    @objc private func chooseSetting(_ sender: CockpitPluginChoices) {
        guard sender.choices.indices.contains(sender.selectedSegment) else { return }
        run(.setSetting(sender.pluginID, sender.key, sender.choices[sender.selectedSegment]))
    }
}

@MainActor final class CockpitPluginChoices: NSSegmentedControl {
    let pluginID: String
    let key: String
    let choices: [Int]
    /// The window's two-to-four position switch in place of the system's segments.
    var look: (any SettingsHostedLook)? { didSet { if look != nil { focusRingType = .none; invalidateIntrinsicContentSize() } } }
    private var labels: [String] { (0..<segmentCount).map { label(forSegment: $0) ?? "" } }
    override var isFlipped: Bool { look == nil ? super.isFlipped : false }
    override var intrinsicContentSize: NSSize { look?.switchSize(labels) ?? super.intrinsicContentSize }
    override var alignmentRectInsets: NSEdgeInsets {
        look == nil ? super.alignmentRectInsets : NSEdgeInsets(top: 0, left: 0, bottom: 0, right: 0)
    }
    override var canBecomeKeyView: Bool { look == nil ? super.canBecomeKeyView : isEnabled && !isHiddenOrHasHiddenAncestor }
    override func becomeFirstResponder() -> Bool { needsDisplay = true; return super.becomeFirstResponder() }
    override func resignFirstResponder() -> Bool { needsDisplay = true; return super.resignFirstResponder() }
    override func draw(_ dirtyRect: NSRect) {
        guard let look else { return super.draw(dirtyRect) }
        look.drawSwitch(labels, selected: selectedSegment, in: bounds, enabled: isEnabled, focused: window?.firstResponder === self)
    }
    init(pluginID: String, key: String, choices: [Int]) {
        self.pluginID = pluginID; self.key = key; self.choices = choices
        super.init(frame: .zero)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
}

@MainActor final class CockpitPluginStepper: NSStepper {
    let pluginID: String
    let key: String
    init(pluginID: String, key: String) {
        self.pluginID = pluginID; self.key = key
        super.init(frame: .zero)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
}
