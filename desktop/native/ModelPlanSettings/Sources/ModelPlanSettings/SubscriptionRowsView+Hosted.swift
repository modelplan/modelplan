// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanWire

/// #3151: a subscription in the new window's column. First line: the maker's mark, the name or alias (pressed to edit),
/// the plan, the reading columns, the switch and the grip. A problem keeps its
/// line with the fix. The actions, identifiers and saved edits are those of the grid rows.
extension SubscriptionRowsView {
    static let hostedMark: CGFloat = 20
    static let hostedGap: CGFloat = 3
    static let hostedPadding: CGFloat = 7
    /// The name's left edge: the chevron, the mark and a gap after each. Everything under a name starts here.
    static let hostedTextInset: CGFloat = 2 * (hostedMark + hostedGap)

    func styleAsLink(_ button: NSButton) {
        if let look = configuration.look, let button = button as? SettingsDressableButton {
            button.dress = .init(look: look, face: .link)
            button.setContentHuggingPriority(.required, for: .horizontal)
            button.setContentCompressionResistancePriority(.required, for: .horizontal)
        } else {
            SettingsGrid.styleAsLink(button)
        }
    }

    private func disclosure(_ row: SubscriptionRow) -> NSButton {
        let open = configuration.expandedDetails.contains(row.id)
        let toggle = button(.init("", ""), id: "subscriptions.details." + row.id, enabled: true) {
            [handlers = configuration.handlers] in handlers.toggleDetails(row.id)
        }
        toggle.setAccessibilityLabel(text(open ? .init("Hide details", "收起详情") : .init("Details", "详情")) + " " + text(row.name))
        toggle.dress = nil
        toggle.isBordered = false
        toggle.image = NSImage(systemSymbolName: open ? "chevron.down" : "chevron.right", accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: 13, weight: .semibold))
        toggle.imagePosition = .imageOnly
        toggle.contentTintColor = .secondaryLabelColor
        // Keep the hit area independent of the symbol's width.
        toggle.translatesAutoresizingMaskIntoConstraints = false
        toggle.widthAnchor.constraint(equalToConstant: Self.hostedMark).isActive = true
        return toggle
    }

    private func managementButton(_ action: String, row: SubscriptionRow) -> NSButton? {
        guard configuration.management[row.id]?.actions.contains(action) == true else { return nil }
        let titles: [String: SettingsText] = [
            "allow": .init("Local sign-in", "本机登录"), "key": .init("API key…", "API 密钥…"),
            "remove": .init("Remove…", "移除…"), "dismiss": .init("Hide", "隐藏"), "restore": .init("Restore", "恢复"),
            "paths": .init("Reading paths", "读取路径"), "revoke": .init("Stop reading…", "停止读取…"),
            "history": .init("Allow local history…", "授权本机用量记录…"),
            "key-consent": .init(catalogue: { WireCatalogue.sentence("settings.allowKey", locale: $0)! }),
            "store-consent": .init("Use saved key…", "使用已保存的密钥…"),
            "store-decline": .init("Decline", "拒绝"), "confirm": .init("Confirm", "确认"), "cancel": .init("Cancel", "取消"),
            "permissions": .init("Full Disk Access", "完全磁盘访问权限"), "update": .init("Check for Updates", "检查更新"),
            "retry": .init("Retry", "重试")
        ]
        guard let title = titles[action] else { return nil }
        return button(title, id: "subscriptions." + action + "." + row.id, enabled: true) { [weak self] in
            guard let self, let window = self.window else { return }
            if action == "paths" { self.configuration.paths() }
            else { self.configuration.manage(row.id, action, window) }
        }
    }

    private func managementDetails(_ row: SubscriptionRow, look: any SettingsHostedLook, shown: [String],
                                   retryShown: Bool) -> NSView {
        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 6
        stack.setAccessibilityIdentifier("subscriptions.management." + row.id)
        guard let item = configuration.management[row.id] else { return stack }
        func note(_ words: String) {
            let label = SettingsHostedLabel(wrappingLabelWithString: words)
            look.dress(label, .note)
            wrappingLabels.append(label)
            stack.addArrangedSubview(label)
            label.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        }
        for detail in item.details { note(detail) }
        if row.tool == SettingsConnectionTool.antigravity.rawValue {
            note(text(.init("OPTIONAL SOURCES", "可选读取项")))
            note(text(.init("Antigravity local usage history", "Antigravity 本机用量记录")))
        }
        if item.pending { note(text(.init("Confirm this change to reading permissions?", "确认这次读取权限变更？"))) }
        // The management key opens the host's sheet for saved keys. The row's fix opens the inline editor.
        // Retry stays here until the row has drawn it, whichever action leads the closed row.
        for action in item.actions where action == "retry" ? !retryShown : !shown.contains(action) {
            if let control = managementButton(action, row: row) { stack.addArrangedSubview(control) }
        }
        return stack
    }

    /// The reason line with its fix, the details, the key entry and a notice: what the grid rows put under the name.
    private func hostedBelow(_ row: SubscriptionRow, look: any SettingsHostedLook, fix: ConnectionButton?) -> [NSView] {
        var views: [NSView] = []
        let capability = row.position == nil ? nil : row.capability
        let (keyEntry, removalNote) = configuration.keyEntry(row)
        let item = configuration.management[row.id]
        let open = configuration.expandedDetails.contains(row.id)
        // #4291: a closed row does not show the key field of its saved key, so the field cannot stand in for the button.
        let entry = item?.needsInspection != true && (open || row.section != .added || row.isPending) ? keyEntry : nil
        let offered = keyFieldStandsIn(for: row, entry: entry) ? nil : fix
        // The app is closed, not a failed read. Keep management actions in the details.
        let firstReading = row.isPending && row.showsStatus && row.fix?.isInformational == true
        let primary = firstReading ? nil : item?.actions.first { ["permissions", "update", "retry", "restore"].contains($0) }
        // An API account awaiting a key has a neutral status, but its Add key button still needs a line.
        let showStatus = row.needsAttention || row.isNeverRead || firstReading
            || (row.section == .notInstalled && offered != nil)
        // Only added subscriptions have a visibility switch. Dismissing a tool alone need not pause reading.
        let hidden = row.position != nil && !row.visible
        var line = hidden ? SettingsText.hiddenReadingPaused : capability?.line ?? (showStatus ? row.status : nil)
        // When the field replaces the action button, keep the recovery step beside the cause.
        if !hidden, row.causeCode == "key_removal_unfinished", offered == nil, let cause = line {
            let step = ReaderKeyStatus.removalStep
            line = .init(cause.english + " · " + step.english, cause.chinese + " · " + step.chinese)
        }
        let reason = item?.needsInspection == true ? item?.notice.map { SettingsText($0, $0) }
            : line.map { hidden ? $0 : statusLine($0, for: row) }
        // A paused row offers the step that clears its last cause. A transient failure only needs Retry.
        var causeFix: ConnectionButton?
        if row.isNeverRead, item?.needsInspection != true, item?.pending != true, item?.actions.contains("restore") != true,
           let caused = row.withCauseFix, !keyFieldStandsIn(for: caused, entry: entry) {
            causeFix = fixButton(caused, prefix: "subscriptions.", id: "causeFix.")
        }
        var detailRepair: NSButton?
        var retryShown = false
        if let lineText = reason {
            let status = SettingsHostedLabel(wrappingLabelWithString: text(lineText))
            look.dress(status, !hidden && capability?.hasProblem == true ? .name : .note)
            status.font = look.font(.note)
            if row.needsAttention && !hidden { status.textColor = look.color(.name) }
            status.setAccessibilityIdentifier("subscriptions.status." + row.id)
            let repair: NSButton?
            if item?.needsInspection == true {
                repair = button(.init("Check current permissions", "检查当前权限"),
                                id: "subscriptions.inspect." + row.id, enabled: configuration.canInspect,
                                action: configuration.inspect)
            } else if item?.pending == true {
                repair = nil
            } else if row.withCapabilityFix.fix?.target == .addKey, let offered, primary != "restore" {
                repair = offered
            } else if let primary, primary != "retry" {
                repair = managementButton(primary, row: row)
                if hidden, primary == "restore", let repair { styleAsLink(repair) }
            } else if let causeFix {
                repair = causeFix
                detailRepair = offered
            } else if let offered {
                repair = offered
                if primary == "retry", row.withCapabilityFix.fix?.target != .retry {
                    detailRepair = managementButton("retry", row: row)
                }
            } else if primary == "retry", row.withCapabilityFix.fix?.target == .retry, entry == nil {
                repair = managementButton("retry", row: row)
            } else {
                repair = nil
            }
            // The row's own fix can be Retry under another title, such as "Try again".
            retryShown = [repair, open ? detailRepair : nil].compactMap { $0 }.contains {
                $0.accessibilityIdentifier() == "subscriptions.retry." + row.id
                    || ($0 === offered && row.withCapabilityFix.fix?.target == .retry)
            }
            views.append(SubscriptionStatusLine(reason: status, links: repair.map { [$0] } ?? [], alignTrailing: true))
        }
        if open {
            // What stands on the closed row is not offered a second time.
            var shown = [reason == nil ? nil : primary].compactMap { $0 }
            if reason != nil, offered != nil, row.withCapabilityFix.fix?.target == .allowKey { shown.append("key-consent") }
            if let detailRepair {
                styleAsLink(detailRepair)
                views.append(detailRepair)
            }
            if let capability, capability.hasProblem {
                views.append(detailsBlock(row, capability: capability, prefix: "subscriptions."))
            }
            if item != nil {
                views.append(managementDetails(row, look: look, shown: shown, retryShown: retryShown))
            }
            if row.isNeverRead && item?.needsInspection != true {
                let off = button(.init("Switch off", "关掉"), id: "subscriptions.switchOff." + row.id,
                                 enabled: configuration.canMutate && configuration.mayRead(row.tool)) {
                    [handlers = configuration.handlers] in handlers.stopReading(row.tool)
                }
                views.append(off)
            }
            if item?.needsInspection != true, item?.pending != true, entry == nil,
               offered != nil, row.fix?.alternateKey == true || row.causeFix?.alternateKey == true {
                let key = button(RowFixEntry.alternateKeyAction, id: "subscriptions.fix.key." + row.id, enabled: configuration.canMutate) {
                    [handlers = configuration.handlers] in handlers.addKey(row)
                }
                views.append(key)
            }
        }
        if let entry { views.append(entry) }
        if let removalNote { views.append(removalNote) }
        let answer = item?.notice.map { SettingsText($0, $0) } ?? configuration.notices[row.id]
        if let notice = answer, item?.needsInspection != true {
            let field = SettingsHostedLabel(wrappingLabelWithString: text(notice))
            look.dress(field, .note); field.textColor = look.color(.name)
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
            let plan = SettingsHostedLabel(wrappingLabelWithString: row.plan)
            look.dress(plan, .note)
            wrappingLabels.append(plan)
            plan.setContentCompressionResistancePriority(.init(200), for: .horizontal)
            plan.setAccessibilityIdentifier("subscriptions.plan." + row.id)
            titles.append(plan)
        }
        let title = NSStackView(views: titles)
        title.orientation = .vertical; title.alignment = .leading; title.spacing = 1
        name.widthAnchor.constraint(lessThanOrEqualTo: title.widthAnchor).isActive = true
        if let plan = titles.dropFirst().first {
            plan.widthAnchor.constraint(lessThanOrEqualTo: title.widthAnchor).isActive = true
        }
        title.setContentHuggingPriority(.init(1), for: .horizontal)
        title.setContentCompressionResistancePriority(.init(200), for: .horizontal)
        // Give the title all the space left by the fixed columns, including the last gap.
        let top = NSStackView(views: [disclosure(row), mark, title] + controls)
        top.orientation = .horizontal; top.alignment = .centerY; top.distribution = .fill; top.spacing = Self.hostedGap
        top.heightAnchor.constraint(greaterThanOrEqualToConstant: 30).isActive = true
        let line = SubscriptionDropRow(frame: .zero)
        line.rowID = row.id
        line.orientation = .vertical; line.alignment = .leading; line.spacing = 2
        line.edgeInsets = .init(top: Self.hostedPadding, left: 0, bottom: Self.hostedPadding, right: 0)
        line.addArrangedSubview(top)
        // #3274: Auto Layout places a button's alignment rect; a system button's frame reaches past it, so the last one
        // would stick out of the row. The drawn keys have no such margin.
        let overhang = look.keepsSystemControls ? controls.last?.alignmentRectInsets.right ?? 0 : 0
        top.widthAnchor.constraint(equalTo: line.widthAnchor, constant: -overhang).isActive = true
        if !below.isEmpty {
            let column = NSStackView(views: below); column.orientation = .vertical; column.alignment = .leading; column.spacing = 2
            column.translatesAutoresizingMaskIntoConstraints = false
            let inset = Self.hostedTextInset
            column.edgeInsets = .init(top: 0, left: inset, bottom: 0, right: 0)
            line.addArrangedSubview(column)
            column.widthAnchor.constraint(equalTo: line.widthAnchor).isActive = true
            for view in below {
                // Auto Layout constrains the alignment rect. A text field extends
                // past that rect on both sides, including the right edge of the row.
                let trailing = view.alignmentRectInsets.right
                view.widthAnchor.constraint(equalTo: column.widthAnchor, constant: -inset - trailing).isActive = true
                view.setContentCompressionResistancePriority(.required, for: .vertical)
            }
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
        let name = NSTextField(wrappingLabelWithString: value)
        look.dress(name, .name)
        wrappingLabels.append(name)
        name.toolTip = value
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
                label.toolTip = text(row.name) + "\n" + Self.lockedAliasTip(language)
                label.setAccessibilityHelp(Self.lockedAliasTip(language))
            }
            name = label
        }
        // #3001: with no verified account the switch is the tool's reading: on while it may be read, and off refuses it.
        let readingSwitch = pending || locked != nil
        let reads = readingSwitch && configuration.mayRead(row.tool)
        let visibility = SubscriptionVisibilitySwitch {
            [handlers = configuration.handlers] in
            if readingSwitch { handlers.stopReading(row.tool) } else { handlers.setVisible(row.id, !row.visible) }
        }
        visibility.setAccessibilityIdentifier("subscriptions.visible." + row.id)
        visibility.isEnabled = configuration.management[row.id]?.needsInspection != true && (readingSwitch ? reads && configuration.canMutate : editable)
        visibility.state = (readingSwitch ? reads : row.visible) ? .on : .off
        if !editable, let locked { visibility.toolTip = text(locked); visibility.setAccessibilityHelp(text(locked)) }
        visibility.setAccessibilityLabel(language == .english ? "Show \(row.name.english) in the Quota Bar and Deck" : "在额度条和完整面板显示 \(row.name.chinese)")
        if editable {
            visibility.toolTip = language == .english
                ? "Show in the Quota Bar and Deck; switching off pauses quota reading"
                : "在额度条和完整面板显示；关掉后停止读取额度"
        }
        if reads {
            visibility.setAccessibilityLabel(language == .english ? "Read \(row.name.english)" : "读取 \(row.name.chinese)")
            visibility.toolTip = language == .english ? "Switch off to stop reading this tool" : "关掉后不再读取这个工具"
            visibility.setAccessibilityHelp(visibility.toolTip)
        }
        let movable = Self.movableOrder(configuration.model) { configuration.lockedReason($0) != nil }
        let index = movable.firstIndex(of: row.id)
        let handle = SubscriptionDragHandle()
        handle.rowID = row.id; handle.isDragEnabled = editable
        handle.contentTintColor = look.color(.note)
        handle.setAccessibilityIdentifier("subscriptions.drag." + row.id)
        handle.setAccessibilityLabel(language == .english ? "Drag to reorder \(row.name.english)" : "拖动以调整 \(row.name.chinese) 的顺序")
        if !editable { handle.alphaValue = 0.35 }
        let below = hostedBelow(row, look: look, fix: fixButton(row, prefix: "subscriptions."))
        let cells = row.capability == nil
            ? ReaderCapability.allCases.map { SettingsGrid.spacer(capabilityWidth($0)) }
            : capabilityCells(row)
        let controls = cells + [SettingsGrid.cell(visibility, width: 40), SettingsGrid.cell(handle, width: SettingsGrid.handle)]
        let line = hostedShell(row, look: look, name: name, controls: controls, below: below)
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
        guard let index else { return }
        let actions = [-1, 1].compactMap { delta -> NSAccessibilityCustomAction? in
            guard movable.indices.contains(index + delta) else { return nil }
            let title = delta < 0 ? text(.init("Move up", "上移")) : text(.init("Move down", "下移"))
            return NSAccessibilityCustomAction(name: title) { [weak line] in
                guard let line, line.window?.isVisible == true, let move = line.onKeyMove else { return false }
                move(delta)
                return true
            }
        }
        visibility.setAccessibilityCustomActions(actions)
    }

    func hostedDetectedRow(_ row: SubscriptionRow, look: any SettingsHostedLook) {
        let item = configuration.management[row.id]
        let add = button(.init("Add", "添加"), id: "subscriptions.add." + row.id,
                         enabled: configuration.canMutate && row.canAdd && item?.needsInspection != true && item?.pending != true &&
                            (item == nil || item?.addAction != nil),
                         help: item?.pending == true
                            ? .init("Confirm or cancel the question below.", "请先在下面确认或取消。")
                            : .init("Fix the problem shown first, then add it.", "请先解决上面提到的问题，再添加。")) {
            [handlers = configuration.handlers] in handlers.add(row.tool)
        }
        add.setAccessibilityLabel(language == .english ? "Add \(row.name.english)" : "添加 \(row.name.chinese)")
        let below = hostedBelow(row, look: look, fix: fixButton(row, prefix: "subscriptions."))
        _ = hostedShell(row, look: look, name: hostedLabel(row, text(row.name), look: look),
                        controls: item?.removed == true && item?.addAction != "add-history" ? [] : [add], below: below)
    }

    func hostedNotInstalledRow(_ row: SubscriptionRow, look: any SettingsHostedLook) {
        _ = hostedShell(row, look: look, name: hostedLabel(row, text(row.name), look: look), controls: [],
                        below: hostedBelow(row, look: look, fix: fixButton(row, prefix: "subscriptions.")))
    }
}

@MainActor private final class SubscriptionVisibilitySwitch: NSSwitch {
    private let change: () -> Void
    init(change: @escaping () -> Void) {
        self.change = change
        super.init(frame: .zero)
        target = self
        action = #selector(pressed)
        controlSize = .regular
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    @objc private func pressed() {
        guard isEnabled, !isHiddenOrHasHiddenAncestor, window?.isVisible == true else { return }
        change()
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
        well = SettingsFieldWell(field, look: look, width: nil)
        super.init(frame: .zero)
        orientation = .horizontal; spacing = 0
        key.dress = .init(look: look, face: .name)
        key.target = self; key.action = #selector(open)
        key.setAccessibilityIdentifier("subscriptions.name." + row.id)
        key.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        addArrangedSubview(key)
        addArrangedSubview(well)
        key.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor).isActive = true
        well.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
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

    override func setFrameSize(_ newSize: NSSize) {
        let changed = abs(bounds.width - newSize.width) > 0.5
        super.setFrameSize(newSize)
        if changed { key.invalidateIntrinsicContentSize() }
    }

    /// The alias where one is saved, else the subscription's name.
    private func title() {
        let shown = field.committedAlias.isEmpty ? name : field.committedAlias
        guard key.title != shown else { return }
        key.title = shown
        key.toolTip = shown + "\n" + SettingsWords.text("Click to edit the alias", "点按编辑别名", language)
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
