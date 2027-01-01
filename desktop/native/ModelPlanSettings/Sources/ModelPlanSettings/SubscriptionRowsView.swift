// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanWire

/// D87 slice 6/7 and D371 (B5): the Subscriptions rows. Every row sits on one column grid (`SettingsGrid`): mark, name and
/// status line, alias field, display switch, grip, up, down. The status line carries the fix action as a blue word
/// (D202). Then "Detected, not added yet" with an Add button on the right, then a collapsed "Supported, not set up".
/// It draws a `SubscriptionRowModel` and reports presses to the host; it never grants, revokes or saves anything itself.
@MainActor final class SubscriptionRowsView: NSStackView {
    struct Handlers {
        var setVisible: (String, Bool) -> Void = { _, _ in }
        var move: (String, Int) -> Void = { _, _ in }
        /// A move made with ⌥↑ / ⌥↓ on a selected row (the host puts the keyboard focus back on that row afterwards).
        var keyboardMoved: (String) -> Void = { _ in }
        var resetOrder: () -> Void = {}
        var fix: (SubscriptionRow) -> Void = { _ in }
        /// b8-owner-38: the row's second choice, the manual key entry (D90), when its fix offers one.
        var addKey: (SubscriptionRow) -> Void = { _ in }
        var add: (String) -> Void = { _ in }
        /// #3001: stop reading this tool (the host asks first, then refuses its reading permissions).
        var stopReading: (String) -> Void = { _ in }
        var toggleNotInstalled: () -> Void = {}
        /// b8-owner-56: open or close one row's reading details.
        var toggleDetails: (String) -> Void = { _ in }
        /// D533: report a reading problem for this tool (the host opens the feedback channel).
        var reportIssue: (String) -> Void = { _ in }
    }
    struct Configuration {
        var model: SubscriptionRowModel
        var language: SettingsLanguage
        var mark: (String) -> NSView
        var toolName: (String) -> SettingsText
        /// Why a subscription cannot be changed yet (unverified account), nil when it can.
        var lockedReason: (String) -> SettingsText?
        var canMutate: Bool
        var canSave: Bool
        /// A saved order exists, so Reset order is available.
        var canResetOrder: Bool
        /// Whether the app can perform this row's fix action now; false shows the button disabled.
        var fixAvailable: (SubscriptionRow) -> Bool
        var notInstalledExpanded: Bool
        var notices: [String: SettingsText]
        var handlers: Handlers
        /// A row the host wants the user to see (a widget card's reason links here).
        var highlightedID: String?
        var showsDeckColumns = true
        var management: [String: SettingsScopeConsentView.SubscriptionManagement] = [:]
        /// Row, action and window go to the host that owns the row when the button is pressed.
        var manage: @MainActor (String, String, NSWindow) -> Void = { _, _, _ in }
        var availableExpanded = false
        var inspect: () -> Void = {}
        var canInspect = false
        var paths: () -> Void = {}
        /// Rows whose reading details are open (Kiro-style: diagnosis code, Copy diagnostics, Report issue).
        var expandedDetails: Set<String> = []
        /// A row without a key field can still show the removal note.
        var keyEntry: (SubscriptionRow) -> (entry: NSView?, removalNote: NSView?) = { _ in (nil, nil) }
        /// D371: the editable alias field of a verified subscription (the host owns it, so a draft survives a redraw).
        var aliasField: (SubscriptionRow) -> NSView? = { _ in nil }
        /// The new Settings window's look (#3151). With it each row is two lines in the window's column, and the alias
        /// is edited in place of the name.
        var look: (any SettingsHostedLook)? = nil
        /// A name opened or closed its alias field, so the keyboard order changed.
        var keyViewsChanged: () -> Void = {}
        /// #3001: the tool has a reading permission that switching it off would refuse.
        var mayRead: (String) -> Bool = { _ in false }
    }
    /// macrev2-804-4: the added rows that can be reordered, in display order. The host commits a move against the
    /// order of verified subscriptions only, so up, down and drop distances are counted in this same list.
    static func movableOrder(_ model: SubscriptionRowModel, locked: (String) -> Bool) -> [String] {
        model.added.filter { !$0.isPending && !locked($0.id) }.map(\.id)
    }
    /// The distance from `source` to `target` in `order`; nil when either cannot move or they are the same row.
    static func moveDelta(source: String, target: String, in order: [String]) -> Int? {
        guard let from = order.firstIndex(of: source), let to = order.firstIndex(of: target), from != to else { return nil }
        return to - from
    }
    /// D371: what a disabled alias cell says (an unverified account cannot save settings yet).
    static func lockedAliasPlaceholder(_ language: SettingsLanguage) -> String { SettingsWords.text("Verify to edit", "验证后可改", language) }
    static func lockedAliasTip(_ language: SettingsLanguage) -> String {
        SettingsWords.text("Verify the account before saving an alias.", "验证账号后才能保存", language)
    }
    /// The real default (D240): a found tool's local logs are read without a click. A refusal and a consent reset both win.
    static let detectedNote = SettingsText("By default, ModelPlan reads the local usage logs of a tool it finds, even before you add it, unless you turned that off. After a permission reset, it reads no usage until you allow it again.",
                                           "默认情况下，检测到工具后，即使尚未添加，ModelPlan 也会读取它的本机用量记录，除非你已关闭。重置权限后，在你重新允许之前，不会读取任何用量。")
    static func keyboardHint(_ language: SettingsLanguage) -> String {
        SettingsWords.text("Keyboard: select a row, then ⌥↑ / ⌥↓ moves it; the ↑ ↓ buttons work too.",
                           "键盘：选中一行，⌥↑ / ⌥↓ 移动；也可用 ↑ ↓ 按钮。", language)
    }

    var buttons: [ConnectionButton] = []
    var wrappingLabels: [NSTextField] = []
    let configuration: Configuration
    var rowViews: [String: NSView] = [:]

    init(_ configuration: Configuration) {
        self.configuration = configuration
        super.init(frame: .zero)
        orientation = .vertical; alignment = .leading; spacing = 8
        if configuration.look != nil {
            edgeInsets = .init(top: 8, left: 0, bottom: 8, right: 0)
        }
        setAccessibilityIdentifier("subscriptions.rows")
        build()
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

    /// b8-owner-55: scroll a section heading or control into view by its accessibility identifier.
    func scrollToIdentifier(_ id: String) {
        if let view = arrangedSubviews.first(where: { $0.accessibilityIdentifier() == id }) { view.scrollToVisible(view.bounds) }
    }
    /// Scroll the row into view (after the host showed the pane).
    func scrollToRow(_ id: String) {
        guard let view = rowViews[id] else { return }
        let available = view.enclosingScrollView?.contentSize.height ?? view.bounds.height
        let height = min(view.bounds.height, max(1, available - 16))
        let top = view.isFlipped ? view.bounds.minY : view.bounds.maxY - height
        let visible = NSRect(x: 0, y: top, width: view.bounds.width, height: height)
        view.scrollToVisible(visible.insetBy(dx: 0, dy: -8))
    }
    /// Put the keyboard selection back on a row after the host redrew the list (a ⌥↑ / ⌥↓ move rebuilds every row).
    func restoreKeyboardFocus(_ id: String) {
        guard let row = rowViews[id] as? SubscriptionDropRow, row.onKeyMove != nil, let window,
              window.firstResponder === window || window.firstResponder == nil else { return }
        window.makeFirstResponder(row)
    }
    func retire() {
        for button in buttons { button.retire() }
        buttons = []
        for view in arrangedSubviews { removeArrangedSubview(view); view.removeFromSuperview() }
    }
    /// Wrapping labels take the column width so long status lines wrap instead of spilling.
    override func layout() {
        super.layout()
        for label in wrappingLabels {
            let width = label.bounds.width
            if width > 0, abs(label.preferredMaxLayoutWidth - width) > 0.5 { label.preferredMaxLayoutWidth = width; label.invalidateIntrinsicContentSize() }
        }
    }

    var language: SettingsLanguage { configuration.language }
    func text(_ value: SettingsText) -> String { value.value(language) }

    func fullWidth(_ view: NSView) { addArrangedSubview(view); view.widthAnchor.constraint(equalTo: widthAnchor).isActive = true }
    private func heading(_ value: SettingsText, id: String) {
        let field = NSTextField(wrappingLabelWithString: text(value))
        field.font = .systemFont(ofSize: 13, weight: .semibold); field.setAccessibilityIdentifier(id)
        if let look = configuration.look { look.addHeading(field, to: self) } else { fullWidth(field) }
        wrappingLabels.append(field)
    }
    private func note(_ value: SettingsText, id: String) { noteString(text(value), id: id) }
    private func noteString(_ value: String, id: String) {
        let field = SettingsHostedLabel(wrappingLabelWithString: value)
        field.font = .systemFont(ofSize: 12); field.textColor = .secondaryLabelColor; field.setAccessibilityIdentifier(id)
        configuration.look?.dress(field, .note)
        if id == "subscriptions.keyboardHint", let look = configuration.look {
            field.textColor = look.color(.name)
        }
        fullWidth(field); wrappingLabels.append(field)
    }
    func button(_ title: SettingsText, id: String, enabled: Bool, help: SettingsText? = nil,
                        action: @escaping () -> Void) -> ConnectionButton {
        let value = ConnectionButton(title: text(title), identifier: id, invoke: action)
        value.isEnabled = enabled; buttons.append(value)
        if let look = configuration.look { value.dress = .init(look: look, face: .key) }
        if let help, !enabled { value.toolTip = text(help); value.setAccessibilityHelp(text(help)) }
        return value
    }
    private func divider() {
        let line = SettingsGrid.divider()
        if configuration.look != nil, let previous = arrangedSubviews.last {
            setCustomSpacing(0, after: previous)
            let inset = NSStackView(views: [line])
            inset.orientation = .vertical
            inset.alignment = .leading
            inset.edgeInsets = .init(top: 0, left: Self.hostedTextInset, bottom: 0, right: 0)
            line.widthAnchor.constraint(equalTo: inset.widthAnchor, constant: -Self.hostedTextInset).isActive = true
            fullWidth(inset)
            setCustomSpacing(0, after: inset)
        } else {
            fullWidth(line)
        }
    }

    private func build() {
        let model = configuration.model
        let showAvailable = configuration.look == nil || configuration.availableExpanded || configuration.management.isEmpty
        // In the new window "My subscriptions" is the page group's own title.
        if configuration.look == nil { heading(.init("My subscriptions", "我的订阅"), id: "subscriptions.added.heading") }
        let orderNote: SettingsText = configuration.showsDeckColumns
            ? .init("The order sets the Quota Bar rings and the Deck columns. An alias changes only the displayed name.",
                    "顺序同时决定额度条的圈和完整面板的列。别名只改显示名。")
            : .init("The order sets the Quota Bar rings. An alias changes only the displayed name.",
                    "顺序决定额度条的圈。别名只改显示名。")
        note(orderNote, id: "subscriptions.added.note")
        if model.added.contains(where: { $0.capability != nil }) { fullWidth(capabilityHeader()) }
        if model.added.isEmpty {
            let message: SettingsText = showAvailable && !model.detected.isEmpty
                ? .init("Nothing is being read yet. Add a detected tool below.", "目前没有在读取的订阅，可以从下面添加已检测到的工具。")
                : .init("Nothing is being read yet.", "目前没有在读取的订阅。")
            note(message, id: "subscriptions.added.empty")
        }
        for (index, row) in model.added.enumerated() {
            addedRow(row)
            if index < model.added.count - 1 { divider() }
        }
        if model.added.contains(where: { !$0.isPending }) {
            let hint = configuration.look == nil ? Self.keyboardHint(language) :
                text(.init("Keyboard: select a row, then ⌥↑ / ⌥↓ moves it.", "键盘：选中一行，⌥↑ / ⌥↓ 移动。"))
            noteString(hint, id: "subscriptions.keyboardHint")
        }
        if configuration.look != nil || model.added.filter({ !$0.isPending }).count > 1 {
            let reset = button(.init("Restore default order", "恢复默认顺序"), id: "subscriptions.resetOrder",
                               enabled: configuration.canSave && configuration.canResetOrder) { [handlers = configuration.handlers] in handlers.resetOrder() }
            let footer = NSStackView(views: [NSView(), reset])
            footer.orientation = .horizontal
            fullWidth(footer)
        }
        guard showAvailable else { return }
        if !model.detected.isEmpty || (configuration.availableExpanded && model.notInstalled.isEmpty) {
            if let last = arrangedSubviews.last { setCustomSpacing(16, after: last) }
            heading(.init("Detected, not added yet", "已检测到，尚未添加"), id: "subscriptions.detected.heading")
            if model.detected.isEmpty {
                let message: SettingsText = model.added.isEmpty
                    ? .init("No tools found yet.", "目前还没有发现可添加的工具。")
                    : .init("No other tools found yet.", "目前还没有发现其他可添加的工具。")
                note(message, id: "subscriptions.detected.empty")
            } else { note(Self.detectedNote, id: "subscriptions.detected.note") }
            for (index, row) in model.detected.enumerated() {
                detectedRow(row)
                if index < model.detected.count - 1 { divider() }
            }
        }
        if !model.notInstalled.isEmpty {
            if let last = arrangedSubviews.last { setCustomSpacing(16, after: last) }
            let title: SettingsText = configuration.notInstalledExpanded
                ? .init("Hide supported tools and accounts that are not set up", "收起尚未设置的受支持工具和账户")
                : .init("Supported, not set up (\(model.notInstalled.count))", "受支持，尚未设置（\(model.notInstalled.count)）")
            let toggle = button(title, id: "subscriptions.notInstalled.toggle", enabled: true) { [handlers = configuration.handlers] in handlers.toggleNotInstalled() }
            addArrangedSubview(toggle)
            if configuration.notInstalledExpanded {
                for (index, row) in model.notInstalled.enumerated() {
                    notInstalledRow(row)
                    if index < model.notInstalled.count - 1 { divider() }
                }
            }
        }
    }

    /// One row on the grid. `cells` are the columns after the name: alias, switch, grip, up, down (or an Add button).
    /// The name column takes the free width, so every cell lands on the same vertical line in every row.
    private func rowShell(_ row: SubscriptionRow, prefix: String, fix: ConnectionButton?, cells: [NSView]) -> SubscriptionDropRow {
        let mark = SettingsGrid.cell(configuration.mark(row.tool), width: SettingsGrid.mark)
        let name = NSTextField(labelWithString: text(row.name))
        name.font = .systemFont(ofSize: 14, weight: .semibold); name.setAccessibilityIdentifier(prefix + "name." + row.id)
        name.lineBreakMode = .byTruncatingTail
        name.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        var titleViews: [NSView] = [name]
        if !row.plan.isEmpty {
            let plan = NSTextField(labelWithString: row.plan)
            plan.font = .systemFont(ofSize: 11); plan.textColor = .secondaryLabelColor; plan.setAccessibilityIdentifier(prefix + "plan." + row.id)
            plan.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            titleViews.append(plan)
        }
        // The plan sits under the name: beside it, the three reading-part columns left it too little width and it was truncated.
        let title = NSStackView(views: titleViews); title.orientation = .vertical; title.alignment = .leading; title.spacing = 1
        let column = NSStackView(views: [title]); column.orientation = .vertical; column.alignment = .leading; column.spacing = 2
        // #2989: the reason, its details, the key entry and the notice sit under the grid line, not in the name column,
        // which the reading-part columns leave too narrow for a sentence and its links.
        let below = NSStackView(); below.orientation = .vertical; below.alignment = .leading; below.spacing = 2
        // The reason in grey (orange when it needs attention), then the fix as a blue word after it, or under it (#2989).
        // b8-owner-56: an added subscription says nothing when every part reads fine; a tool with a problem gets one line naming
        // the part, the state and the cause, with at most one button. No red or amber in Settings (D516): the line is plain ink.
        let capability = row.position == nil ? nil : row.capability
        let lineText: SettingsText? = capability != nil ? capability?.line : row.status
        let (entry, removalNote) = configuration.keyEntry(row)
        let offered = keyFieldStandsIn(for: row, entry: entry) ? nil : fix
        if row.showsStatus, let lineText {
            let status = NSTextField(wrappingLabelWithString: text(statusLine(lineText, for: row)))
            status.font = .systemFont(ofSize: SettingsGrid.statusFont); status.textColor = row.needsAttention ? UIToken.warn : (capability?.hasProblem == true ? .labelColor : .secondaryLabelColor)
            status.setAccessibilityIdentifier(prefix + "status." + row.id)
            var links: [NSButton] = []
            // #3001: the paused cause's own button comes first, then "Try again" and "Switch off".
            if row.isNeverRead, let caused = row.withCauseFix, !keyFieldStandsIn(for: caused, entry: entry), let own = fixButton(caused, prefix: prefix, id: "causeFix.") {
                SettingsGrid.styleAsLink(own); links.append(own)
            }
            if let offered { SettingsGrid.styleAsLink(offered); links.append(offered) }
            if row.isNeverRead {
                let off = button(.init("Switch off", "关掉"), id: prefix + "switchOff." + row.id,
                                 enabled: configuration.canMutate && configuration.mayRead(row.tool)) { [handlers = configuration.handlers] in handlers.stopReading(row.tool) }
                SettingsGrid.styleAsLink(off); links.append(off)
            }
            if offered != nil, row.fix?.alternateKey == true || row.causeFix?.alternateKey == true {
                // b8-owner-38: the row's own action comes first (ZCode's sign-in permission); the key entry stays a second choice.
                let key = button(RowFixEntry.alternateKeyAction, id: prefix + "fix.key." + row.id, enabled: configuration.canMutate) { [handlers = configuration.handlers] in handlers.addKey(row) }
                SettingsGrid.styleAsLink(key); links.append(key)
            }
            if let capability, capability.hasProblem {
                let open = configuration.expandedDetails.contains(row.id)
                let toggle = button(open ? .init("Hide details ▾", "收起详情 ▾") : .init("Details ▸", "详情 ▸"), id: prefix + "details." + row.id, enabled: true) {
                    [handlers = configuration.handlers] in handlers.toggleDetails(row.id)
                }
                SettingsGrid.styleAsLink(toggle); links.append(toggle)
            }
            let statusLine = SubscriptionStatusLine(reason: status, links: links)
            below.addArrangedSubview(statusLine)
            statusLine.widthAnchor.constraint(equalTo: below.widthAnchor).isActive = true
        }
        if let capability, capability.hasProblem, configuration.expandedDetails.contains(row.id) {
            let details = detailsBlock(row, capability: capability, prefix: prefix)
            below.addArrangedSubview(details); details.widthAnchor.constraint(equalTo: below.widthAnchor).isActive = true
        }
        if let entry { below.addArrangedSubview(entry) }
        if let removalNote {
            below.addArrangedSubview(removalNote)
            removalNote.widthAnchor.constraint(equalTo: below.widthAnchor).isActive = true
        }
        if let notice = configuration.notices[row.id] {
            let field = NSTextField(wrappingLabelWithString: text(notice))
            field.font = .systemFont(ofSize: 11); field.textColor = UIToken.warn; field.setAccessibilityIdentifier(prefix + "notice." + row.id)
            below.addArrangedSubview(field); wrappingLabels.append(field)
            field.widthAnchor.constraint(equalTo: below.widthAnchor).isActive = true
        }
        column.setContentHuggingPriority(.init(1), for: .horizontal)
        column.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let grid = NSStackView(views: [mark, column] + cells)
        grid.orientation = .horizontal; grid.alignment = .centerY; grid.distribution = .fill; grid.spacing = SettingsGrid.gap
        let line = SubscriptionDropRow(frame: .zero)
        line.rowID = row.id
        line.orientation = .vertical; line.alignment = .leading; line.spacing = 2
        line.addArrangedSubview(grid)
        grid.widthAnchor.constraint(equalTo: line.widthAnchor).isActive = true
        line.heightAnchor.constraint(greaterThanOrEqualToConstant: SettingsGrid.rowHeight).isActive = true
        if below.arrangedSubviews.isEmpty {
            grid.heightAnchor.constraint(greaterThanOrEqualToConstant: SettingsGrid.rowHeight).isActive = true
        } else {
            line.edgeInsets = .init(top: 6, left: 0, bottom: 6, right: 0)
            let indent = NSView(); indent.translatesAutoresizingMaskIntoConstraints = false
            below.translatesAutoresizingMaskIntoConstraints = false; indent.addSubview(below)
            line.addArrangedSubview(indent)
            NSLayoutConstraint.activate([
                indent.widthAnchor.constraint(equalTo: line.widthAnchor),
                below.leadingAnchor.constraint(equalTo: indent.leadingAnchor, constant: SettingsGrid.statusLeading),
                below.trailingAnchor.constraint(equalTo: indent.trailingAnchor, constant: -SettingsGrid.statusTrailing),
                below.topAnchor.constraint(equalTo: indent.topAnchor),
                below.bottomAnchor.constraint(equalTo: indent.bottomAnchor),
            ])
        }
        line.setAccessibilityIdentifier(prefix + "row." + row.id)
        rowViews[row.id] = line
        if configuration.highlightedID == row.id {
            line.wantsLayer = true
            line.layer?.backgroundColor = NSColor.controlAccentColor.withAlphaComponent(0.14).cgColor
            line.layer?.cornerRadius = 6
        }
        fullWidth(line)
        return line
    }

    // MARK: reading parts (b8-owner-56)

    func capabilityWidth(_ part: ReaderCapability) -> CGFloat {
        guard configuration.look != nil else { return SettingsGrid.capability }
        // The first column holds "Unavailable", the other two "Not offered", each whole in the row's 11 points; "Needs OK" is
        // shorter than both.
        switch part {
        case .quota: return 75
        case .history: return 71
        case .session: return 70
        }
    }

    private func capabilityHeader() -> NSView {
        let heading = configuration.look == nil ? "" : WireCatalogue.sentence("settings.namePlan", locale: language.rawValue)!
        let flex = NSTextField(labelWithString: heading)
        flex.font = .systemFont(ofSize: 10)
        flex.textColor = .secondaryLabelColor
        flex.translatesAutoresizingMaskIntoConstraints = false
        flex.setContentHuggingPriority(.init(1), for: .horizontal); flex.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        var views: [NSView] = [SettingsGrid.spacer(configuration.look == nil ? SettingsGrid.mark : Self.hostedMark), flex]
        for part in ReaderCapability.allCases {
            let label = SettingsGrid.headerLabel(text(part.title), width: capabilityWidth(part), alignment: .left)
            label.font = .systemFont(ofSize: 10)
            label.setAccessibilityIdentifier("subscriptions.header." + part.rawValue); views.append(label)
        }
        if configuration.look != nil {
            views.append(SettingsGrid.headerLabel(text(.init("Shown", "显示")), width: 40, alignment: .center))
            views.append(SettingsGrid.spacer(SettingsGrid.handle))
        } else {
            views.append(SettingsGrid.spacer(SettingsGrid.trailingColumns - SettingsGrid.gap))
        }
        let header = NSStackView(views: views); header.orientation = .horizontal; header.alignment = .centerY
        header.spacing = configuration.look == nil ? SettingsGrid.gap : Self.hostedGap
        return header
    }

    private static let pausedQuota = CapabilityCell(capability: .quota, mark: .none, word: .init("—", "—"),
                                                    isProblem: false, detail: .hiddenReadingPaused)

    /// The row, expanded details and copied diagnostics share the displayed states.
    private func shownCapability(_ row: SubscriptionRow, _ capability: CapabilityStatus) -> CapabilityStatus {
        guard configuration.look != nil, row.position != nil, !row.visible else { return capability }
        let cells = capability.cells.map { $0.capability == .quota ? Self.pausedQuota : $0 }
        let quotaProblem = capability.cells.contains { $0.capability == .quota && $0.isProblem }
        return CapabilityStatus(cells: cells, line: .hiddenReadingPaused, fix: nil,
                                diagnosis: quotaProblem ? nil : capability.diagnosis)
    }

    /// The three aligned cells of an added row: a dot (filled fine, hollow a problem, half an old reading) and a few words.
    func capabilityCells(_ row: SubscriptionRow) -> [NSView] {
        guard let capability = row.capability else { return [] }
        return shownCapability(row, capability).cells.map { cell in
            let paused = cell == Self.pausedQuota
            let word = NSTextField(wrappingLabelWithString: text(cell.tableWord))
            word.font = .systemFont(ofSize: 11)
            wrappingLabels.append(word)
            word.textColor = cell.isProblem ? .labelColor : .secondaryLabelColor
            word.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            var views: [NSView] = []
            let glyph: String
            switch cell.mark { case .filled: glyph = "●"; case .hollow, .half: glyph = "○"; case .none: glyph = "–" }
            if !paused && !glyph.isEmpty {
                let dot = NSTextField(labelWithString: glyph)
                dot.font = .systemFont(ofSize: 9); dot.textColor = cell.mark == .filled ? UIToken.ok : (cell.isProblem ? .labelColor : .secondaryLabelColor)
                dot.setAccessibilityElement(false); views.append(dot)
            }
            views.append(word)
            let stack = NSStackView(views: views); stack.orientation = .horizontal; stack.alignment = .firstBaseline
            stack.spacing = configuration.look == nil ? 4 : 2
            stack.translatesAutoresizingMaskIntoConstraints = false
            stack.widthAnchor.constraint(equalToConstant: capabilityWidth(cell.capability)).isActive = true
            stack.setAccessibilityIdentifier("subscriptions.cap." + cell.capability.rawValue + "." + row.id)
            stack.setAccessibilityElement(true)
            stack.setAccessibilityRole(.staticText)
            stack.setAccessibilityLabel(paused ? text(.hiddenReadingPaused) : text(cell.capability.title) + ": " + text(cell.tableWord))
            word.setAccessibilityElement(false)
            stack.toolTip = text(cell.detail ?? cell.word)
            if let detail = cell.detail { stack.setAccessibilityHelp(text(detail)) }
            return stack
        }
    }

    /// Expanded details: each part with its state, the diagnosis code, Copy diagnostics and Report issue (D533).
    func detailsBlock(_ row: SubscriptionRow, capability original: CapabilityStatus, prefix: String) -> NSView {
        let capability = shownCapability(row, original)
        let block = NSStackView(); block.orientation = .vertical; block.alignment = .leading; block.spacing = 2
        block.setAccessibilityIdentifier(prefix + "detailsBlock." + row.id)
        for cell in capability.cells {
            let line = SettingsHostedLabel(labelWithString: text(cell.capability.title) + " · " + text(cell.word))
            line.font = .systemFont(ofSize: 11); line.textColor = .secondaryLabelColor; block.addArrangedSubview(line)
            configuration.look?.dress(line, .note)
        }
        if let diagnosis = capability.diagnosis {
            let code = SettingsHostedLabel(labelWithString: SettingsWords.text("Diagnosis: ", "诊断代码：", language) + diagnosis)
            code.font = .monospacedSystemFont(ofSize: 11, weight: .regular); code.textColor = .secondaryLabelColor
            code.isSelectable = true; code.setAccessibilityIdentifier(prefix + "diagnosis." + row.id); block.addArrangedSubview(code)
            if let look = configuration.look { code.textColor = look.color(.note); code.printsLikeWindow = true }
        }
        let diagnostics = SubscriptionCapabilities.diagnosticsText(tool: row.tool, status: capability)
        let copy = button(.init("Copy diagnostics", "复制诊断信息"), id: prefix + "copyDiagnostics." + row.id, enabled: true) {
            NSPasteboard.general.clearContents(); NSPasteboard.general.setString(diagnostics, forType: .string)
        }
        let report = button(.init("Report issue ↗", "报告问题 ↗"), id: prefix + "reportIssue." + row.id, enabled: true) { [handlers = configuration.handlers, tool = row.tool] in
            handlers.reportIssue(tool)
        }
        styleAsLink(copy); styleAsLink(report)
        let actions = NSStackView(views: [copy, report]); actions.orientation = .horizontal; actions.spacing = 12
        block.addArrangedSubview(actions)
        return block
    }

    /// #3404: an API account's open key field is its "Add key"; the link above it would say it a second time.
    func keyFieldStandsIn(for row: SubscriptionRow, entry: NSView?) -> Bool {
        entry != nil && row.withCapabilityFix.fix?.target == .addKey && ReaderKeyProvider(rawValue: row.tool)?.isAPIAccount == true
    }

    /// #4288: when Settings cannot offer the update button, keep the recovery instruction in the row.
    func statusLine(_ line: SettingsText, for row: SubscriptionRow) -> SettingsText {
        guard row.withCapabilityFix.fix?.target == .checkUpdate, !configuration.fixAvailable(row),
              configuration.management[row.id]?.actions.contains("update") != true else { return line }
        let suffix = SettingsText(catalogue: { WireCatalogue.sentence("recovery.manualUpdateSuffix", locale: $0)! })
        return .init(line.english + suffix.english, line.chinese + suffix.chinese)
    }

    func fixButton(_ row: SubscriptionRow, prefix: String, id: String = "fix.") -> ConnectionButton? {
        guard let fix = row.withCapabilityFix.fix, !fix.isInformational else { return nil }
        let available = configuration.fixAvailable(row)
        // An action the app cannot perform is not offered (no dead buttons); the status line still says what to do.
        // Keychain and key entry stay visible while they wait for a moment when the engine can take the change.
        if !available, fix.target != .allowKeychain, fix.target != .addKey { return nil }
        return button(fix.action, id: prefix + id + row.id, enabled: available,
                      help: .init("Not available in this version yet.", "此版本暂不可用。")) { [handlers = configuration.handlers] in handlers.fix(row) }
    }

    /// The alias cell: the host's editable field, or a greyed field that says why it cannot be edited yet.
    private func aliasCell(_ row: SubscriptionRow, locked: Bool) -> NSView {
        if !locked, let field = configuration.aliasField(row) { return field }
        let field = NSTextField(string: "")
        field.placeholderString = Self.lockedAliasPlaceholder(language)
        field.isEnabled = false; field.font = .systemFont(ofSize: 12)
        field.toolTip = Self.lockedAliasTip(language)
        field.setAccessibilityIdentifier("subscriptions.alias.locked." + row.id)
        field.setAccessibilityLabel(SettingsWords.text("Alias: ", "别名：", language) + text(row.name))
        field.setAccessibilityHelp(Self.lockedAliasTip(language))
        field.translatesAutoresizingMaskIntoConstraints = false
        field.widthAnchor.constraint(equalToConstant: SettingsGrid.alias).isActive = true
        return field
    }

    private func addedRow(_ row: SubscriptionRow) {
        if let look = configuration.look { return hostedAddedRow(row, look: look) }
        // Reading by default, no engine row yet (Cursor, Grok Build): the same columns, because there is no subscription to
        // show, hide or order yet. D322: a failed reader with no account yet also offers its one next step in the status line.
        let pending = row.isPending
        let locked = configuration.lockedReason(row.id)
        let editable = !pending && configuration.canSave && locked == nil
        let alias = aliasCell(row, locked: pending || locked != nil)
        // #3001: with no verified account there is nothing to show or hide, so the switch is the tool's reading: on while it
        // may be read, and off refuses its reading permissions (after the same confirmation as anywhere else).
        let readingSwitch = pending || locked != nil
        let reads = readingSwitch && configuration.mayRead(row.tool)
        let visibility = ConnectionSwitchButton(title: "", identifier: "subscriptions.visible." + row.id) { [handlers = configuration.handlers] in
            if readingSwitch { handlers.stopReading(row.tool) } else { handlers.setVisible(row.id, !row.visible) }
        }
        visibility.becomeSwitch(); buttons.append(visibility)
        visibility.isEnabled = readingSwitch ? reads && configuration.canMutate : editable
        visibility.state = (readingSwitch ? reads : row.visible) ? .on : .off
        if !editable, let locked { visibility.toolTip = text(locked); visibility.setAccessibilityHelp(text(locked)) }
        visibility.setAccessibilityLabel(language == .english ? "Show \(row.name.english) in the Quota Bar and Deck" : "在额度条和完整面板显示 \(row.name.chinese)")
        if editable { visibility.toolTip = language == .english ? "Show in the Quota Bar and Deck (display only)" : "在额度条和完整面板显示（仅影响显示）" }
        if reads {
            visibility.setAccessibilityLabel(language == .english ? "Read \(row.name.english)" : "读取 \(row.name.chinese)")
            visibility.toolTip = language == .english ? "Switch off to stop reading this tool" : "关掉后不再读取这个工具"
            visibility.setAccessibilityHelp(visibility.toolTip)
        }
        let movable = Self.movableOrder(configuration.model) { configuration.lockedReason($0) != nil }
        let index = movable.firstIndex(of: row.id)
        let up = button(.init("↑", "↑"), id: "subscriptions.up." + row.id, enabled: editable && (index.map { $0 > 0 } ?? false)) { [handlers = configuration.handlers] in handlers.move(row.id, -1) }
        let down = button(.init("↓", "↓"), id: "subscriptions.down." + row.id, enabled: editable && (index.map { $0 < movable.count - 1 } ?? false)) { [handlers = configuration.handlers] in handlers.move(row.id, 1) }
        up.setAccessibilityLabel(language == .english ? "Move \(row.name.english) up" : "上移 \(row.name.chinese)")
        down.setAccessibilityLabel(language == .english ? "Move \(row.name.english) down" : "下移 \(row.name.chinese)")
        for (step, symbol) in [(up, "arrow.up"), (down, "arrow.down")] {
            // A picture, not a letter: a 26 pt column cannot hold a bordered text button without clipping it.
            step.title = ""; step.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
            step.imagePosition = .imageOnly; step.bezelStyle = .smallSquare; step.controlSize = .regular
            step.translatesAutoresizingMaskIntoConstraints = false
            step.widthAnchor.constraint(equalToConstant: SettingsGrid.step).isActive = true
        }
        let handle = SubscriptionDragHandle()
        handle.rowID = row.id; handle.isDragEnabled = editable
        handle.setAccessibilityIdentifier("subscriptions.drag." + row.id)
        handle.setAccessibilityLabel(language == .english ? "Drag to reorder \(row.name.english)" : "拖动以调整 \(row.name.chinese) 的顺序")
        if !editable { handle.alphaValue = 0.35 }
        visibility.translatesAutoresizingMaskIntoConstraints = false
        visibility.widthAnchor.constraint(equalToConstant: SettingsGrid.toggle).isActive = true
        let line = rowShell(row, prefix: "subscriptions.", fix: fixButton(row, prefix: "subscriptions."),
                            cells: capabilityCells(row) + [alias, visibility, handle, up, down])
        guard editable else { return }
        let move = configuration.handlers.move
        line.onDrop = { source, target in
            guard let delta = Self.moveDelta(source: source, target: target, in: movable) else { return }
            move(source, delta)
        }
        // ⌥↑ / ⌥↓ on the selected row moves it one place, like the buttons.
        line.onKeyMove = { [handlers = configuration.handlers] delta in
            guard let index, movable.indices.contains(index + delta) else { return }
            handlers.keyboardMoved(row.id); handlers.move(row.id, delta)
        }
    }

    private func detectedRow(_ row: SubscriptionRow) {
        if let look = configuration.look { return hostedDetectedRow(row, look: look) }
        let add = button(.init("Add", "添加"), id: "subscriptions.add." + row.id, enabled: configuration.canMutate && row.canAdd,
                         help: .init("Fix the problem shown first, then add it.", "请先解决上面提到的问题，再添加。")) { [handlers = configuration.handlers] in handlers.add(row.tool) }
        add.setAccessibilityLabel(language == .english ? "Add \(row.name.english)" : "添加 \(row.name.chinese)")
        _ = rowShell(row, prefix: "subscriptions.", fix: fixButton(row, prefix: "subscriptions."), cells: [add])
    }

    private func notInstalledRow(_ row: SubscriptionRow) {
        if let look = configuration.look { return hostedNotInstalledRow(row, look: look) }
        _ = rowShell(row, prefix: "subscriptions.", fix: fixButton(row, prefix: "subscriptions."), cells: [])
    }
}

/// The grip on an added row. Dragging it onto another row moves the subscription there (the same shared order as up and down).
@MainActor final class SubscriptionDragHandle: NSImageView, NSDraggingSource {
    static let dragType = NSPasteboard.PasteboardType("ai.modelplan.settings.subscription-row")
    var rowID = ""
    var isDragEnabled = true
    /// A plugin row's grip drags within the plugin list only (its own type), never onto a subscription row.
    var dragType = SubscriptionDragHandle.dragType
    init() {
        super.init(frame: NSRect(x: 0, y: 0, width: SettingsGrid.handle, height: 20))
        image = NSImage(systemSymbolName: "line.3.horizontal", accessibilityDescription: nil)
        contentTintColor = .secondaryLabelColor; imageScaling = .scaleProportionallyDown
        translatesAutoresizingMaskIntoConstraints = false
        widthAnchor.constraint(equalToConstant: SettingsGrid.handle).isActive = true
        heightAnchor.constraint(equalToConstant: 20).isActive = true
        alphaValue = 0.8
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    override func mouseDown(with event: NSEvent) {
        guard isDragEnabled, !rowID.isEmpty else { return }
        let item = NSPasteboardItem(); item.setString(rowID, forType: dragType)
        let dragging = NSDraggingItem(pasteboardWriter: item)
        dragging.setDraggingFrame(bounds, contents: image)
        beginDraggingSession(with: [dragging], event: event, source: self)
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        context == .withinApplication ? .move : []
    }
}

/// One row line. Added rows accept a dropped handle and, once selected, ⌥↑ / ⌥↓; every other row ignores drags.
@MainActor final class SubscriptionDropRow: NSStackView {
    var rowID = ""
    /// The pasteboard type this row accepts (a plugin row uses its own).
    var dragType = SubscriptionDragHandle.dragType
    /// (dragged id, id of the row it was dropped on); set only on rows that can be reordered.
    var onDrop: ((String, String) -> Void)? {
        didSet { if onDrop != nil { registerForDraggedTypes([dragType]) } else { unregisterDraggedTypes() } }
    }
    /// -1 or +1 for ⌥↑ / ⌥↓; set only on rows that can be reordered. Such a row can be selected.
    var onKeyMove: ((Int) -> Void)? { didSet { focusRingType = onKeyMove == nil ? .none : .exterior } }
    override init(frame: NSRect) { super.init(frame: frame) }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    private func dragged(_ info: NSDraggingInfo) -> String? { info.draggingPasteboard.string(forType: dragType) }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard onDrop != nil, let source = dragged(sender), source != rowID else { return [] }
        return .move
    }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { draggingEntered(sender) }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard let onDrop, let source = dragged(sender), source != rowID else { return false }
        onDrop(source, rowID); return true
    }
    override var acceptsFirstResponder: Bool { onKeyMove != nil }
    override func mouseDown(with event: NSEvent) {
        if onKeyMove != nil { window?.makeFirstResponder(self) } else { super.mouseDown(with: event) }
    }
    override func keyDown(with event: NSEvent) {
        guard let onKeyMove, event.modifierFlags.contains(.option) else { super.keyDown(with: event); return }
        switch event.keyCode {
        case 126: onKeyMove(-1)
        case 125: onKeyMove(1)
        default: super.keyDown(with: event)
        }
    }
    override func drawFocusRingMask() { NSBezierPath(roundedRect: bounds, xRadius: 6, yRadius: 6).fill() }
    override var focusRingMaskBounds: NSRect { bounds }
}
