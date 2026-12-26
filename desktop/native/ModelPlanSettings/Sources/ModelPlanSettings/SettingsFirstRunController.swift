// SPDX-License-Identifier: MIT
import AppKit

@MainActor private final class FirstRunDocument: NSView { override var isFlipped: Bool { true } }

/// One-page setup over the app's existing editor. Navigation/help effects go to its one host receiver.
@MainActor public final class SettingsFirstRunController: NSWindowController, NSWindowDelegate {
    public let editor: SettingsEditor
    public let host: FirstRunHost
    private let scopeConsentEntry: ScopeConsentEntry?
    private let scopePresentation: FirstRunConsentPresentation?
    private var scopeObserver: UUID?
    private var scopeUnavailable = false
    public private(set) var errorMessage: String?
    let doneButton = NSButton(), helpButton = NSButton()
    /// FR-9-11: "Learn more ›" under the FR-9-03 line; the host opens Settings › Data & Privacy.
    let learnMoreButton = NSButton()
    public var onLearnMore: (@MainActor () -> Void)?
    /// Owner 11-12: why Done cannot be pressed yet, always in words (the reader is still starting).
    let doneReason = NSTextField(wrappingLabelWithString: "")
    /// E2: the local presence check that lists the tool rows before the reader answers. The app may replace it.
    public var presence: FirstRunPresenceDetector = .live()
    /// Owner 11-12 (answer 1): the window was closed before Done. Nothing was saved; the app keeps its
    /// "setting up" state and brings the page back from the menu bar icon or on the next launch.
    public var onClosedBeforeDone: (@MainActor () -> Void)?
    private var completedByDone = false
    let loginButton = NSButton(checkboxWithTitle: "", target: nil, action: nil)
    private(set) var readerButtons: [OptionalReaderID: NSButton] = [:]
    private let titleLabel = NSTextField(labelWithString: "")
    private let privacy = NSTextField(wrappingLabelWithString: "")
    private let recommendation = NSTextField(wrappingLabelWithString: "")
    private let subscriptions = NSTextField(wrappingLabelWithString: "")
    private let usageDisclosure = NSTextField(wrappingLabelWithString: "")
    private let readerStack = NSStackView()
    private weak var contentStack: NSStackView?
    private lazy var connectionsView = SettingsConnectionsView(editor: editor, firstRun: true)
    private let loginSubtitle = NSTextField(wrappingLabelWithString: "")
    private let status = NSTextField(wrappingLabelWithString: "")
    private var options: OnboardingOptions?
    private var baseRevision: UInt64?
    private var touchedLogin = false, touchedReaders = Set<OptionalReaderID>()
    private var active = false, busy = false, pageValid = false
    private var generation: UInt64 = 0
    private var observer: UUID?
    private var connectionObserver: UUID?
    private var saveTask: Task<Void, Never>?

    public init(editor: SettingsEditor, host: FirstRunHost = .popup, scopeConsentEntry: ScopeConsentEntry? = nil) {
        self.editor = editor; self.host = host; self.scopeConsentEntry = scopeConsentEntry
        self.scopePresentation = scopeConsentEntry.map { FirstRunConsentPresentation(entry: $0) }
        _ = NSApplication.shared
        // G3-25: one 570-point column with even margins. FR-9-11: the window height fits the content (it scrolls
        // only when the screen is shorter than the page).
        let window = NSWindow(contentRect: .init(x: 0, y: 0, width: Self.column + 2 * Self.margin, height: 560),
                              styleMask: [.titled,.closable,.resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false; window.contentMinSize = .init(width: Self.column + 2 * Self.margin, height: 300)
        super.init(window: window); window.delegate = self
        build(window); refreshEnabled()
        scopeConsentEntry?.controller.onLookAgain = { [weak self] in self?.runPresenceCheck() }
    }
    private func runPresenceCheck() { scopeConsentEntry?.controller.setFirstRunPresence(presence.detect()) }
    static let column: CGFloat = 570, margin: CGFloat = 40
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    deinit {
        if let observer {
            let editor = self.editor
            Task { @MainActor in editor.removeChangeObserver(observer) }
        }
        if let connectionObserver {
            let editor = self.editor
            Task { @MainActor in editor.connections.removeObserver(connectionObserver) }
        }
        if let scopeObserver, let controller = scopeConsentEntry?.controller {
            Task { @MainActor in controller.removeObserver(scopeObserver) }
        }
    }
    public func prepare() async {
        active = true; generation &+= 1; let token = generation; errorMessage = nil; completedByDone = false
        runPresenceCheck()
        scopeUnavailable = scopeConsentEntry != nil
        options = nil; baseRevision = nil; touchedLogin = false; touchedReaders = []; pageValid = false
        if observer == nil { observer = editor.observeChanges { [weak self] in self?.refresh() } }
        if connectionObserver == nil { connectionObserver = editor.connections.observe { [weak self] in self?.refreshEnabled() } }
        await editor.reload()
        guard active, generation == token, !Task.isCancelled else { return }
        if let scopeConsentEntry {
            do {
                try scopePresentation?.prepare(language: editor.snapshot?.preferences.language ?? .fallback)
                scopeUnavailable = false; errorMessage = nil
                if scopeObserver == nil { scopeObserver = scopeConsentEntry.controller.observe { [weak self] in self?.refresh() } }
            } catch { scopeUnavailable = true }
        }
        refresh()
        connectionsView.followingKeyView = loginButton
        if scopeConsentEntry != nil { window?.initialFirstResponder = loginButton }
        else if editor.connections.isAvailable { window?.initialFirstResponder = connectionsView.firstControl ?? loginButton }
    }
    public func present() async { await prepare(); showWindow(nil); window?.makeKeyAndOrderFront(nil) }
    public func suspend() {
        active = false; pageValid = false; generation &+= 1
        if let observer { editor.removeChangeObserver(observer); self.observer = nil }
        if let connectionObserver { editor.connections.removeObserver(connectionObserver); self.connectionObserver = nil }
        connectionsView.suspend()
        if let scopeObserver { scopeConsentEntry?.controller.removeObserver(scopeObserver); self.scopeObserver = nil }
        scopePresentation?.suspend(); scopeUnavailable = false
        refreshEnabled()
    }
    public func windowWillClose(_ notification: Notification) {
        let wasActive = active
        suspend()
        if wasActive, !completedByDone { onClosedBeforeDone?() }
    }

    private func build(_ window: NSWindow) {
        let root = NSView(); window.contentView = root
        let scroll = NSScrollView(); scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.hasVerticalScroller = true; root.addSubview(scroll)
        let document = FirstRunDocument(); document.translatesAutoresizingMaskIntoConstraints = false; scroll.documentView = document
        let stack = NSStackView(); stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 20
        stack.translatesAutoresizingMaskIntoConstraints = false; document.addSubview(stack)
        // FR-9-11: the privacy promise is the large type; "Set up ModelPlan" is a small line above it.
        titleLabel.font = .systemFont(ofSize: 13); titleLabel.textColor = .secondaryLabelColor
        privacy.font = .systemFont(ofSize: 26, weight: .semibold)
        recommendation.font = .systemFont(ofSize: 14); recommendation.textColor = .secondaryLabelColor
        subscriptions.font = .systemFont(ofSize: 13)
        usageDisclosure.font = .systemFont(ofSize: 13)
        usageDisclosure.setAccessibilityIdentifier("firstRun.usageDisclosure")
        learnMoreButton.isBordered = false; learnMoreButton.alignment = .left
        learnMoreButton.target = self; learnMoreButton.action = #selector(learnMore)
        learnMoreButton.setAccessibilityIdentifier("firstRun.learnMore")
        titleLabel.setAccessibilityIdentifier("firstRun.title");privacy.setAccessibilityIdentifier("firstRun.privacy")
        recommendation.setAccessibilityIdentifier("firstRun.publicRecommendation")
        subscriptions.setAccessibilityIdentifier("firstRun.subscriptions")
        readerStack.orientation = .vertical; readerStack.alignment = .leading; readerStack.spacing = 10
        for id in OptionalReaderID.allCases {
            let button = NSButton(checkboxWithTitle: "", target: self, action: #selector(readerChanged(_:)))
            button.identifier = .init(id.rawValue); button.setAccessibilityIdentifier("firstRun.reader." + id.rawValue)
            readerButtons[id] = button; readerStack.addArrangedSubview(button)
        }
        loginButton.target = self; loginButton.action = #selector(loginChanged)
        loginButton.setAccessibilityIdentifier("firstRun.login")
        loginSubtitle.font = .systemFont(ofSize: 12); loginSubtitle.textColor = .secondaryLabelColor
        // Wrapping copy wraps at the column width instead of growing past it or clipping a line.
        for field in [privacy, recommendation, subscriptions, usageDisclosure, loginSubtitle, status, doneReason] {
            field.preferredMaxLayoutWidth = Self.column; field.lineBreakMode = .byWordWrapping; field.maximumNumberOfLines = 0
        }
        // The footer shares its row with the buttons, so this line wraps narrower than the column.
        loginSubtitle.preferredMaxLayoutWidth = 300
        let login = NSStackView(views: [loginButton,loginSubtitle]); login.orientation = .vertical; login.alignment = .leading; login.spacing = 5
        status.font = .systemFont(ofSize: 12); status.textColor = UIToken.critText
        status.setAccessibilityIdentifier("firstRun.status")
        doneReason.font = .systemFont(ofSize: 12); doneReason.textColor = .secondaryLabelColor
        doneReason.setAccessibilityIdentifier("firstRun.doneReason"); doneReason.isHidden = true
        doneButton.bezelStyle = .rounded; doneButton.target = self; doneButton.action = #selector(done)
        doneButton.keyEquivalent = "\r"; doneButton.setAccessibilityIdentifier("firstRun.done")
        helpButton.isBordered = false; helpButton.target = self; helpButton.action = #selector(seeWhatsHere)
        helpButton.isHidden = editor.context.v1NormalEntry
        helpButton.setAccessibilityIdentifier("firstRun.help")
        let focusOrder=OptionalReaderID.allCases.compactMap{readerButtons[$0]}+[loginButton,doneButton,helpButton]
        for (a,b) in zip(focusOrder,focusOrder.dropFirst()) {a.nextKeyView=b}
        window.initialFirstResponder=focusOrder.first
        // FR-9-11: the footer is one row: the login choice on the left, "See what's here" and Done on the right.
        let buttons = NSStackView(views: [helpButton,doneButton]); buttons.spacing = 12
        let footer = NSStackView(); footer.orientation = .horizontal; footer.alignment = .centerY
        footer.setViews([login], in: .leading); footer.setViews([buttons], in: .trailing)
        let rule = NSBox(); rule.boxType = .separator
        let firstRunScopes = scopePresentation?.container ?? NSStackView()
        for view in [titleLabel,privacy,usageDisclosure,recommendation,learnMoreButton,subscriptions,firstRunScopes,connectionsView,readerStack,status,doneReason,rule,footer] {
            stack.addArrangedSubview(view)
            view.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        }
        stack.setCustomSpacing(6, after: titleLabel); stack.setCustomSpacing(10, after: privacy); stack.setCustomSpacing(2, after: recommendation)
        stack.setCustomSpacing(28, after: learnMoreButton)
        contentStack = stack
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo: root.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            scroll.topAnchor.constraint(equalTo: root.topAnchor), scroll.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            document.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
            stack.widthAnchor.constraint(equalToConstant: Self.column), stack.centerXAnchor.constraint(equalTo: document.centerXAnchor),
            stack.topAnchor.constraint(equalTo: document.topAnchor, constant: 28), stack.bottomAnchor.constraint(equalTo: document.bottomAnchor, constant: -28),
        ])
    }
    private func refresh() {
        guard active, let snapshot = editor.snapshot else { refreshEnabled(); return }
        let p = snapshot.preferences, language = p.language
        pageValid = false
        do {
            let page = try FirstRunPage(preferences: p, context: editor.context)
            pageValid = true
            let latest = OnboardingOptions(preferences: p)
            if options == nil { options = latest; baseRevision = snapshot.revision }
            if !touchedLogin { options?.openAtLogin = latest.openAtLogin }
            for id in OptionalReaderID.allCases where !touchedReaders.contains(id) { options?.readerConsent[id] = latest.readerConsent[id] }
            if !touchedLogin && touchedReaders.isEmpty { baseRevision = snapshot.revision }
            window?.title = SettingsWords.text("First run", "首次设置", language)
            learnMoreButton.title = FirstRunCopy.learnMore.value(language)
            learnMoreButton.attributedTitle = NSAttributedString(string: learnMoreButton.title, attributes: [.font: NSFont.systemFont(ofSize: 13), .foregroundColor: NSColor.linkColor])
            titleLabel.stringValue = SettingsWords.text("Set up ModelPlan", "设置 ModelPlan", language)
            let usage = scopeConsentEntry?.controller.facts?.firstRunUsage
            privacy.stringValue = usage.map { SettingsText($0.title.en, $0.title.zh).value(language) } ?? page.privacy.value(language)
            usageDisclosure.isHidden = usage == nil
            if let usage {
                let readings = [usage.quota, usage.usage].map { SettingsText($0.en, $0.zh).value(language) }
                usageDisclosure.stringValue = (readings + [page.privacy.value(language)]).joined(separator: "\n")
            }
            recommendation.stringValue = page.publicRecommendation.value(language)
            connectionsView.apply(language: language)
            connectionsView.isHidden = scopeConsentEntry != nil
            scopePresentation?.apply(language: language)
            readerStack.isHidden = scopeConsentEntry != nil || editor.connections.isAvailable
            // G3-45: with the reading choices on the page, they replace this summary, also while the tools load.
            subscriptions.isHidden = editor.connections.isAvailable || scopeConsentEntry != nil
            subscriptions.stringValue = page.subscriptions.isEmpty
                ? SettingsWords.text("No subscriptions detected yet. You can finish now.", "尚未检测到订阅，可以直接完成。", language)
                : SettingsWords.text("Subscriptions detected", "已检测到的订阅", language) + "\n" + page.subscriptions.map { [$0.name.value(language),$0.plan].filter { !$0.isEmpty }.joined(separator: " · ") }.joined(separator: "\n")
            for id in OptionalReaderID.allCases {
                guard let reader = page.readers.first(where: { $0.id.rawValue == id.rawValue }) else { continue }
                readerButtons[id]?.title = reader.title + " — " + SettingsWords.text("Local choice only; not shared authorization", "仅为本地选择，不代表共享授权", language)
                readerButtons[id]?.state = options?.readerConsent[id] == true ? .on : .off
            }
            loginButton.title = LoginSetting.title.value(language)
            loginButton.state = options?.openAtLogin == true ? .on : .off
            loginSubtitle.stringValue = page.loginSubtitle.value(language)
            loginButton.setAccessibilityHelp(loginSubtitle.stringValue)
            doneButton.title = page.done.value(language); helpButton.title = page.seeWhatsHere.value(language)
            helpButton.isHidden = !page.showsExploration
            if scopeUnavailable { errorMessage = SettingsWords.text("Reading permissions are busy. Close and try again.", "读取权限正在处理，请关闭后重试。", language) }
            if errorMessage != nil, let controller = scopeConsentEntry?.controller, !controller.firstRunRefusals.isEmpty {
                let retrying = controller.firstRunRefusals.contains { controller.isFirstRunToolChosen($0.tool) }
                errorMessage = FirstRunCopy.refused(controller.firstRunRefusals, savedOthers: controller.firstRunSavedOthers,
                                                    retrying: retrying).value(language)
            }
            status.stringValue = errorMessage ?? ""; status.isHidden = errorMessage == nil
            switch scopeConsentEntry?.controller.firstRunDoneBlock {
            case .some(.engineStarting), .some(.engineFailed):
                doneReason.stringValue = FirstRunCopy.needEngine.value(language); doneReason.isHidden = false
            default: doneReason.stringValue = ""; doneReason.isHidden = true
            }
            // FR-9-11: the first-run window is dark, whatever the theme setting says.
            if window?.appearance?.name != NSAppearance.Name.darkAqua { window?.appearance = NSAppearance(named: .darkAqua) }
        } catch {
            errorMessage = SettingsWords.text("First run is unavailable. Check the subscription data.", "首次运行页暂不可用，请检查订阅数据。", language)
            status.stringValue = errorMessage!; status.isHidden = false
        }
        refreshEnabled()
        fitWindowToContent()
        // Wrapped copy takes its final width on the next layout pass; fit once more after it.
        DispatchQueue.main.async { [weak self] in self?.fitWindowToContent() }
    }
    /// FR-9-11: the window is as tall as the page, up to the screen; a shorter screen scrolls.
    private func fitWindowToContent() {
        guard let window, let stack = contentStack, let root = window.contentView else { return }
        root.layoutSubtreeIfNeeded(); stack.layoutSubtreeIfNeeded()
        let wanted = stack.fittingSize.height + 56
        let available = (window.screen ?? NSScreen.main)?.visibleFrame.height ?? 900
        let height = max(300, min(wanted, available - 80))
        guard abs(window.contentLayoutRect.height - height) > 1 else { return }
        window.setContentSize(.init(width: window.contentLayoutRect.width, height: height))
    }
    private func refreshEnabled() {
        let scopeIdle: Bool
        if let scopeConsentEntry { if case .idle = scopeConsentEntry.controller.phase { scopeIdle = true } else { scopeIdle = false } }
        else { scopeIdle = true }
        let enabled = active && pageValid && !busy && !editor.isSaving && !editor.connections.isBusy && options != nil && !scopeUnavailable && scopeIdle
        loginButton.isEnabled = enabled
        learnMoreButton.isEnabled = active && onLearnMore != nil
        for button in readerButtons.values { button.isEnabled = enabled && !editor.connections.isAvailable }
        // D61 (3): with readable tools on the page, at least one must be ticked.
        // Owner 11-12 (answer 3): and Done waits for the reader's handshake, because the choices are saved through it.
        let chosen = scopeConsentEntry?.controller.firstRunCanFinish ?? true
        doneButton.isEnabled = enabled && chosen
        helpButton.isEnabled = enabled && chosen && !helpButton.isHidden && editor.context.capabilities.helpMapAvailable && editor.onHostRequest != nil
    }
    @objc private func loginChanged() {
        guard active, !busy, loginButton.isEnabled else { return }
        touchedLogin = true; options?.openAtLogin = loginButton.state == .on
    }
    @objc private func readerChanged(_ sender: NSButton) {
        guard active, !busy, sender.isEnabled, let id = sender.identifier.flatMap({ OptionalReaderID(rawValue: $0.rawValue) }),
              readerButtons[id] === sender else { return }
        touchedReaders.insert(id); options?.readerConsent[id] = sender.state == .on
    }
    @objc private func learnMore() { guard learnMoreButton.isEnabled else { return }; onLearnMore?() }
    @objc private func done() { finish(.done) }
    @objc private func seeWhatsHere() { guard helpButton.isEnabled else { return }; finish(.seeWhatsHere) }
    private func finish(_ action: FirstRunAction) {
        guard active, pageValid, !busy, !editor.isSaving, let options, let revision = baseRevision else { return }
        busy = true; errorMessage = nil; refreshEnabled(); let expectedGeneration = generation
        saveTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.busy = false; self.refresh() }
            // G3-45: Done is the one first-run consent (owner 10-27). The choices go to the engine
            // first; if they cannot be sent the page stays open with them.
            if let entry = self.scopeConsentEntry, !(await entry.controller.commitFirstRunChoices()) {
                guard self.active, self.generation == expectedGeneration else { return }
                self.errorMessage = FirstRunCopy.rejected.value(self.editor.snapshot?.preferences.language ?? .fallback)
                return
            }
            guard self.active, self.generation == expectedGeneration else { return }
            do {
                _ = try await self.editor.completeFirstRun(options: options, action: action, host: self.host, expectedRevision: revision)
                if self.generation == expectedGeneration { self.completedByDone = true; self.suspend(); self.close() }
            } catch {
                guard self.active, self.generation == expectedGeneration else { return }
                self.errorMessage = FirstRunSaveError.message(error, language: self.editor.snapshot?.preferences.language ?? .fallback)
                await self.editor.reload(); self.baseRevision = self.editor.snapshot?.revision
            }
        }
    }
    /// Observation only; a prepared/offscreen controller cannot establish real keyboard or VoiceOver input.
    @_spi(SettingsAcceptance) public func acceptanceCheckpoint() async -> SettingsAcceptanceCheckpoint {
        let before=editor.snapshot?.revision,stored=await editor.store.snapshot()
        var controls:[(String,NSView)]=OptionalReaderID.allCases.enumerated().compactMap{index,id in
            readerButtons[id].map{("firstRun.reader.\(index)",$0 as NSView)}
        }
        controls += [("firstRun.login",loginButton),("firstRun.done",doneButton),("firstRun.help",helpButton)]
        let chain=zip(controls,controls.dropFirst()).allSatisfy{$0.0.1.nextKeyView === $0.1.1}
        let current=editor.snapshot?.revision
        return .init(surface:.firstRun,editorRevision:current,storeRevision:stored.revision,
            consistentRevision:before==current && current==stored.revision,isSaving:editor.isSaving,
            windowVisible:window?.isVisible ?? false,windowKey:window?.isKeyWindow ?? false,
            focus:settingsAcceptanceFocus(window:window,controls:controls),settings:nil,
            firstRun:.init(active:active,pageValid:pageValid,busy:busy,subscriptionCount:editor.context.subscriptions.count,
                readerCount:readerButtons.count,checkedReaders:readerButtons.values.filter{$0.state == .on}.count,
                loginChecked:loginButton.state == .on,doneEnabled:doneButton.isEnabled,helpEnabled:helpButton.isEnabled,
                focusOrder:controls.map{$0.0},keyChainMatches:chain),loginStateFromContext:editor.context.capabilities.login.rawValue)
    }
    func waitForCompletion() async { await saveTask?.value }
}
