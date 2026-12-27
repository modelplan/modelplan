// SPDX-License-Identifier: MIT
import AppKit

/// #3151: a subscription in the new window's column. First line: the maker's mark, the name or alias (pressed to edit),
/// the plan, then the switch, the grip and the two arrows. A reading switch has its caption under it, before the states.
/// A problem keeps its line with the fix. The actions, identifiers and saved edits are those of the grid rows.
extension SubscriptionRowsView {
    static let hostedMark: CGFloat = 20
    private static let hostedGap: CGFloat = 8

    /// "Quota synced", "额度已同步": the states of the parts the tool provides. A part it does not provide is left out.
    static func stateWords(_ capability: CapabilityStatus, _ language: SettingsLanguage) -> [(words: String, needsAction: Bool)] {
        capability.cells.filter { $0.mark != .none }.map { cell in
            let title = cell.capability.title.value(language), word = cell.word.value(language)
            let words: String
            if language == .english {
                words = title + " " + word.prefix(1).lowercased() + word.dropFirst()
            } else {
                words = title + (word.first?.isASCII == true ? " " : "") + word
            }
            // Off is the user's own choice and needs nothing.
            return (words, cell.isProblem && cell.word.english != "Off")
        }
    }

    /// Words only; a state that needs an action carries the one mark.
    private func stateLine(_ row: SubscriptionRow, look: any SettingsHostedLook) -> NSView? {
        guard let capability = row.capability else { return nil }
        let parts = Self.stateWords(capability, language)
        guard !parts.isEmpty else { return nil }
        let line = NSMutableAttributedString()
        let plain: [NSAttributedString.Key: Any] = [.font: look.font(.note), .foregroundColor: look.color(.note)]
        for (index, part) in parts.enumerated() {
            if index > 0 { line.append(NSAttributedString(string: " · ", attributes: plain)) }
            if part.needsAction {
                // In the text's ink: Settings has no red or amber (D516).
                line.append(NSAttributedString(string: "● ", attributes: [.font: look.font(.note), .foregroundColor: look.color(.name)]))
            }
            line.append(NSAttributedString(string: part.words, attributes: plain))
        }
        let field = SettingsHostedLabel(wrappingLabelWithString: "")
        field.printsLikeWindow = true
        field.attributedStringValue = line
        field.setAccessibilityIdentifier("subscriptions.states." + row.id)
        field.setAccessibilityLabel(parts.map(\.words).joined(separator: ", "))
        field.toolTip = capability.cells.compactMap { $0.detail.map(text) }.joined(separator: "\n").nilWhenEmpty
        wrappingLabels.append(field)
        return field
    }

    func styleAsLink(_ button: NSButton) {
        if let look = configuration.look, let button = button as? SettingsDressableButton {
            button.dress = .init(look: look, face: .link)
            button.setContentHuggingPriority(.required, for: .horizontal)
            button.setContentCompressionResistancePriority(.required, for: .horizontal)
        } else {
            SettingsGrid.styleAsLink(button)
        }
    }

    /// The reason line with its fix, the details, the key entry and a notice: what the grid rows put under the name.
    private func hostedBelow(_ row: SubscriptionRow, look: any SettingsHostedLook, fix: ConnectionButton?, first: NSView?) -> [NSView] {
        var views: [NSView] = first.map { [$0] } ?? []
        let capability = row.position == nil ? nil : row.capability
        let (entry, removalNote) = configuration.keyEntry(row)
        let offered = keyFieldStandsIn(for: row, entry: entry) ? nil : fix
        if let lineText = capability != nil ? capability?.line : row.status {
            let status = SettingsHostedLabel(wrappingLabelWithString: text(lineText))
            look.dress(status, capability?.hasProblem == true ? .name : .note)
            status.font = look.font(.note)
            if row.needsAttention { status.textColor = UIToken.warn }
            status.setAccessibilityIdentifier("subscriptions.status." + row.id)
            var links: [NSButton] = []
            // #3001: the paused cause's own button comes first, then "Try again" and "Switch off".
            if row.isNeverRead, let caused = row.withCauseFix, !keyFieldStandsIn(for: caused, entry: entry), let own = fixButton(caused, prefix: "subscriptions.", id: "causeFix.") {
                styleAsLink(own); links.append(own)
            }
            if let offered { styleAsLink(offered); links.append(offered) }
            if row.isNeverRead {
                let off = button(.init("Switch off", "关掉"), id: "subscriptions.switchOff." + row.id,
                                 enabled: configuration.canMutate && configuration.mayRead(row.tool)) {
                    [handlers = configuration.handlers] in handlers.stopReading(row.tool)
                }
                styleAsLink(off); links.append(off)
            }
            if offered != nil, row.fix?.alternateKey == true || row.causeFix?.alternateKey == true {
                let key = button(RowFixEntry.alternateKeyAction, id: "subscriptions.fix.key." + row.id, enabled: configuration.canMutate) {
                    [handlers = configuration.handlers] in handlers.addKey(row)
                }
                styleAsLink(key); links.append(key)
            }
            if let capability, capability.hasProblem {
                let open = configuration.expandedDetails.contains(row.id)
                let toggle = button(open ? .init("Hide details ▾", "收起详情 ▾") : .init("Details ▸", "详情 ▸"),
                                    id: "subscriptions.details." + row.id, enabled: true) {
                    [handlers = configuration.handlers] in handlers.toggleDetails(row.id)
                }
                styleAsLink(toggle); links.append(toggle)
            }
            views.append(SubscriptionStatusLine(reason: status, links: links))
        }
        if let capability, capability.hasProblem, configuration.expandedDetails.contains(row.id) {
            views.append(detailsBlock(row, capability: capability, prefix: "subscriptions."))
        }
        if let entry { views.append(entry) }
        if let removalNote { views.append(removalNote) }
        if let notice = configuration.notices[row.id] {
            let field = SettingsHostedLabel(wrappingLabelWithString: text(notice))
            look.dress(field, .note); field.textColor = UIToken.warn
            field.setAccessibilityIdentifier("subscriptions.notice." + row.id)
            wrappingLabels.append(field)
            views.append(field)
        }
        return views
    }

    private func hostedShell(_ row: SubscriptionRow, look: any SettingsHostedLook, name: NSView, controls: [NSView],
                             below: [NSView]) -> SubscriptionDropRow {
        let mark = SettingsGrid.cell(configuration.mark(row.tool), width: Self.hostedMark)
        var titles: [NSView] = [name]
        if !row.plan.isEmpty {
            let plan = SettingsHostedLabel(labelWithString: row.plan)
            look.dress(plan, .note)
            plan.lineBreakMode = .byTruncatingTail
            plan.setContentCompressionResistancePriority(.init(200), for: .horizontal)
            plan.setAccessibilityIdentifier("subscriptions.plan." + row.id)
            titles.append(plan)
        }
        let title = NSStackView(views: titles)
        title.orientation = .horizontal; title.alignment = .firstBaseline; title.spacing = 6
        title.setContentHuggingPriority(.init(1), for: .horizontal)
        title.setContentCompressionResistancePriority(.init(200), for: .horizontal)
        let flexible = NSView(); flexible.translatesAutoresizingMaskIntoConstraints = false
        flexible.setContentHuggingPriority(.init(1), for: .horizontal)
        flexible.setContentCompressionResistancePriority(.init(1), for: .horizontal)
        let top = NSStackView(views: [mark, title, flexible] + controls)
        top.orientation = .horizontal; top.alignment = .centerY; top.distribution = .fill; top.spacing = Self.hostedGap
        top.heightAnchor.constraint(greaterThanOrEqualToConstant: 24).isActive = true
        let line = SubscriptionDropRow(frame: .zero)
        line.rowID = row.id
        line.orientation = .vertical; line.alignment = .leading; line.spacing = 2
        line.edgeInsets = .init(top: 4, left: 0, bottom: 4, right: 0)
        line.addArrangedSubview(top)
        // #3274: Auto Layout places a button's alignment rect; a system button's frame reaches past it, so the last one
        // would stick out of the row. The drawn keys have no such margin.
        let overhang = look.keepsSystemControls ? controls.last?.alignmentRectInsets.right ?? 0 : 0
        top.widthAnchor.constraint(equalTo: line.widthAnchor, constant: -overhang).isActive = true
        if !below.isEmpty {
            let column = NSStackView(views: below); column.orientation = .vertical; column.alignment = .leading; column.spacing = 2
            column.translatesAutoresizingMaskIntoConstraints = false
            let indent = NSView(); indent.translatesAutoresizingMaskIntoConstraints = false
            indent.addSubview(column)
            line.addArrangedSubview(indent)
            NSLayoutConstraint.activate([
                indent.widthAnchor.constraint(equalTo: line.widthAnchor),
                column.leadingAnchor.constraint(equalTo: indent.leadingAnchor, constant: Self.hostedMark + Self.hostedGap),
                column.trailingAnchor.constraint(equalTo: indent.trailingAnchor),
                column.topAnchor.constraint(equalTo: indent.topAnchor),
                column.bottomAnchor.constraint(equalTo: indent.bottomAnchor),
            ])
            for view in below { view.widthAnchor.constraint(equalTo: column.widthAnchor).isActive = true }
        }
        line.setAccessibilityIdentifier("subscriptions.row." + row.id)
        rowViews[row.id] = line
        if configuration.highlightedID == row.id {
            line.wantsLayer = true
            line.layer?.backgroundColor = NSColor.controlAccentColor.withAlphaComponent(0.14).cgColor
            line.layer?.cornerRadius = 6
        }
        fullWidth(line)
        return line
    }

    private func hostedLabel(_ row: SubscriptionRow, _ value: String, look: any SettingsHostedLook) -> NSTextField {
        let name = NSTextField(labelWithString: value)
        look.dress(name, .name)
        name.lineBreakMode = .byTruncatingTail
        name.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        name.setAccessibilityIdentifier("subscriptions.name." + row.id)
        return name
    }

    func hostedAddedRow(_ row: SubscriptionRow, look: any SettingsHostedLook) {
        let pending = row.isPending
        let locked = configuration.lockedReason(row.id)
        let editable = !pending && configuration.canSave && locked == nil
        let name: NSView
        if !pending, locked == nil, let field = configuration.aliasField(row) as? SettingsAliasControl {
            name = SubscriptionNameSlot(row: row, field: field, look: look, language: language,
                                        changed: configuration.keyViewsChanged)
        } else {
            let label = hostedLabel(row, text(row.name), look: look)
            if !pending, locked != nil {
                label.setAccessibilityIdentifier("subscriptions.alias.locked." + row.id)
                label.toolTip = Self.lockedAliasTip(language)
                label.setAccessibilityHelp(Self.lockedAliasTip(language))
            }
            name = label
        }
        // #3001: with no verified account the switch is the tool's reading: on while it may be read, and off refuses it.
        let readingSwitch = pending || locked != nil
        let reads = readingSwitch && configuration.mayRead(row.tool)
        let visibility = ConnectionSwitchButton(title: "", identifier: "subscriptions.visible." + row.id) {
            [handlers = configuration.handlers] in
            if readingSwitch { handlers.stopReading(row.tool) } else { handlers.setVisible(row.id, !row.visible) }
        }
        visibility.becomeSwitch()
        visibility.dress = .init(look: look, face: .toggle(language))
        buttons.append(visibility)
        visibility.isEnabled = readingSwitch ? reads && configuration.canMutate : editable
        visibility.state = (readingSwitch ? reads : row.visible) ? .on : .off
        if !editable, let locked { visibility.toolTip = text(locked); visibility.setAccessibilityHelp(text(locked)) }
        visibility.setAccessibilityLabel(language == .english ? "Show \(row.name.english) in the Quota Bar and Deck" : "在额度条和完整面板显示 \(row.name.chinese)")
        if editable { visibility.toolTip = language == .english ? "Show in the Quota Bar and Deck (display only)" : "在额度条和完整面板显示（仅影响显示）" }
        if readingSwitch { describeReadingSwitch(visibility, row: row, reads: reads) }
        let movable = Self.movableOrder(configuration.model) { configuration.lockedReason($0) != nil }
        let index = movable.firstIndex(of: row.id)
        let up = button(.init("↑", "↑"), id: "subscriptions.up." + row.id, enabled: editable && (index.map { $0 > 0 } ?? false)) {
            [handlers = configuration.handlers] in handlers.move(row.id, -1)
        }
        let down = button(.init("↓", "↓"), id: "subscriptions.down." + row.id, enabled: editable && (index.map { $0 < movable.count - 1 } ?? false)) {
            [handlers = configuration.handlers] in handlers.move(row.id, 1)
        }
        up.setAccessibilityLabel(language == .english ? "Move \(row.name.english) up" : "上移 \(row.name.chinese)")
        down.setAccessibilityLabel(language == .english ? "Move \(row.name.english) down" : "下移 \(row.name.chinese)")
        up.dress = .init(look: look, face: .arrow); down.dress = .init(look: look, face: .arrow)
        let handle = SubscriptionDragHandle()
        handle.rowID = row.id; handle.isDragEnabled = editable
        handle.contentTintColor = look.color(.note)
        handle.setAccessibilityIdentifier("subscriptions.drag." + row.id)
        handle.setAccessibilityLabel(language == .english ? "Drag to reorder \(row.name.english)" : "拖动以调整 \(row.name.chinese) 的顺序")
        if !editable { handle.alphaValue = 0.35 }
        let below = hostedBelow(row, look: look, fix: fixButton(row, prefix: "subscriptions."), first: stateLine(row, look: look))
        let line = hostedShell(row, look: look, name: name, controls: [visibility, handle, up, down], below: below)
        if readingSwitch {
            // Keep the first line's full title width. The switch's trailing edge follows the window's control sizes.
            let caption = NSView()
            let label = readingLabel(for: row, reads: reads)
            label.translatesAutoresizingMaskIntoConstraints = false
            caption.addSubview(label)
            line.insertArrangedSubview(caption, at: 1)
            NSLayoutConstraint.activate([
                caption.widthAnchor.constraint(equalTo: line.widthAnchor),
                label.topAnchor.constraint(equalTo: caption.topAnchor),
                label.bottomAnchor.constraint(equalTo: caption.bottomAnchor),
                label.trailingAnchor.constraint(equalTo: visibility.trailingAnchor),
            ])
        }
        guard editable else { return }
        let move = configuration.handlers.move
        line.onDrop = { source, target in
            guard let delta = Self.moveDelta(source: source, target: target, in: movable) else { return }
            move(source, delta)
        }
        line.onKeyMove = { [handlers = configuration.handlers] delta in
            guard let index, movable.indices.contains(index + delta) else { return }
            handlers.keyboardMoved(row.id); handlers.move(row.id, delta)
        }
    }

    func hostedDetectedRow(_ row: SubscriptionRow, look: any SettingsHostedLook) {
        let add = button(.init("Add", "添加"), id: "subscriptions.add." + row.id, enabled: configuration.canMutate && row.canAdd,
                         help: .init("Fix the problem shown first, then add it.", "请先解决上面提到的问题，再添加。")) {
            [handlers = configuration.handlers] in handlers.add(row.tool)
        }
        add.setAccessibilityLabel(language == .english ? "Add \(row.name.english)" : "添加 \(row.name.chinese)")
        let below = hostedBelow(row, look: look, fix: fixButton(row, prefix: "subscriptions."), first: nil)
        _ = hostedShell(row, look: look, name: hostedLabel(row, text(row.name), look: look), controls: [add], below: below)
    }

    func hostedNotInstalledRow(_ row: SubscriptionRow, look: any SettingsHostedLook) {
        _ = hostedShell(row, look: look, name: hostedLabel(row, text(row.name), look: look), controls: [],
                        below: hostedBelow(row, look: look, fix: fixButton(row, prefix: "subscriptions."), first: nil))
    }
}

/// The name of a subscription, pressed to edit its alias in the same place. No field stands open otherwise; an alias
/// that is being typed or was not saved stays in its field.
@MainActor final class SubscriptionNameSlot: NSStackView {
    let key = SettingsDressableButton(frame: .zero)
    let field: SettingsAliasControl
    private let well: SettingsFieldWell
    private let name: String
    private let language: SettingsLanguage
    private let changed: () -> Void

    init(row: SubscriptionRow, field: SettingsAliasControl, look: any SettingsHostedLook, language: SettingsLanguage,
         changed: @escaping () -> Void) {
        self.field = field
        self.language = language
        self.changed = changed
        name = row.name.value(language)
        field.removeFromSuperview()
        for constraint in field.constraints where constraint.firstAttribute == .width { constraint.isActive = false }
        well = SettingsFieldWell(field, look: look, width: 140)
        super.init(frame: .zero)
        orientation = .horizontal; spacing = 0
        key.dress = .init(look: look, face: .name)
        key.target = self; key.action = #selector(open)
        key.setAccessibilityIdentifier("subscriptions.name." + row.id)
        key.toolTip = SettingsWords.text("Click to edit the alias", "点按编辑别名", language)
        key.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        addArrangedSubview(key)
        addArrangedSubview(well)
        title()
        show(editing: field.editing || field.hasUnsavedDraft)
        field.onEditingEnded = { [weak self] _, byCommand in
            // After AppKit has moved the focus on (Tab), or left it for the name (Return, Escape).
            DispatchQueue.main.async { self?.close(focusName: byCommand) }
        }
        field.onStateChanged = { [weak self] in
            guard let self else { return }
            self.title()
            self.close(focusName: false)
        }
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

    /// The alias where one is saved, else the subscription's name.
    private func title() {
        let shown = field.committedAlias.isEmpty ? name : field.committedAlias
        guard key.title != shown else { return }
        key.title = shown
        key.setAccessibilityLabel(SettingsWords.text("Edit the alias of ", "编辑别名：", language) + shown)
        key.invalidateIntrinsicContentSize()
        key.needsDisplay = true
    }

    private func show(editing: Bool) {
        key.isHidden = editing
        well.isHidden = !editing
    }

    @objc func open() {
        guard field.isEnabled else { return }
        show(editing: true)
        changed()
        window?.makeFirstResponder(field)
    }

    /// Puts the name back once the field is neither edited nor holds an unsaved alias.
    private func close(focusName: Bool) {
        // A field with the cursor in it stays, also when a data refresh configures it before the first keystroke.
        guard !field.editing, field.currentEditor() == nil, !field.hasUnsavedDraft else { return }
        if !well.isHidden {
            show(editing: false)
            changed()
        }
        if focusName { window?.makeFirstResponder(key) }
    }
}

private extension String {
    var nilWhenEmpty: String? { isEmpty ? nil : self }
}
