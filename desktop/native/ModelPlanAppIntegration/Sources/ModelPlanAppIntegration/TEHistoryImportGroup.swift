// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell

/// #3151: the local usage history import as a normal group of the Data & Privacy page: the days menu, start, cancel and
/// remove, the progress and the status line. The import itself is the former window's model; only its buttons send anything.
@MainActor final class TEHistoryImportGroup: NSObject {
    private let model: HistoryImportModel
    private let finish: TEWindowFrame.Finish
    private let page: TESettingsPage
    private var observer: UUID?
    private var days: NSPopUpButton?
    private var start: NSButton?
    private var cancel: NSButton?
    private var remove: NSButton?
    private var progress: TEImportProgress?
    private var language: SettingsLanguage = .fallback
    /// Which controls the run row holds changed, so the page has to build its rows again.
    var onStructureChange: (() -> Void)?

    init(model: HistoryImportModel, finish: TEWindowFrame.Finish, page: TESettingsPage) {
        self.model = model
        self.finish = finish
        self.page = page
        super.init()
        observer = model.observe { [weak self] in self?.modelChanged() }
    }

    deinit {
        MainActor.assumeIsolated { if let observer { model.removeObserver(observer) } }
    }

    /// The page is on screen: ask for the state once, as the former window does.
    func shown() {
        if model.status == nil { Task { [model] in await model.refreshIfNeeded() } }
    }

    private var structure: String { String(model.isRunning) }
    private var builtStructure = ""

    private func modelChanged() {
        if structure != builtStructure { onStructureChange?() }
        update()
    }

    func group(language: SettingsLanguage) -> TESettingsGroup {
        self.language = language
        builtStructure = structure
        let popup = TEWindowFrame.makePopup(HistoryImportModel.dayChoices.map { HistoryImportText.dayChoice($0).value(language) },
                                            selected: HistoryImportModel.dayChoices.firstIndex(of: model.days) ?? 1, finish: finish)
        popup.target = self
        popup.action = #selector(daysChanged)
        popup.setAccessibilityIdentifier("settings.historyImport.days")
        popup.setAccessibilityLabel(HistoryImportText.daysLabel.value(language))
        days = popup
        func key(_ title: SettingsText, _ id: String, _ action: Selector) -> NSButton {
            let key = TEWindowFrame.makeKey(title.value(language), style: .grey, finish: finish)
            key.target = self
            key.action = action
            key.setAccessibilityIdentifier("settings.historyImport." + id)
            return key
        }
        var controls: [NSView] = []
        if model.isRunning {
            let bar = TEImportProgress(finish: finish)
            bar.setAccessibilityLabel(HistoryImportText.title.value(language))
            progress = bar
            cancel = key(HistoryImportText.cancelButton, "cancel", #selector(cancelImport))
            start = nil
            controls = [bar, cancel!]
        } else {
            progress = nil
            cancel = nil
            start = key(HistoryImportText.importButton, "start", #selector(startImport))
            controls = [start!]
        }
        let removeKey = key(HistoryImportText.removeButton, "remove", #selector(removeImported))
        remove = removeKey
        controls.append(removeKey)
        var run = TESettingsRow(id: "historyImportRun", title: "", note: HistoryImportText.line(model).value(language), controls: controls)
        run.hostEnabled = [start, cancel, removeKey].compactMap { $0 }
        var choice = TESettingsRow(id: "historyImport", title: HistoryImportText.daysLabel.value(language),
                                   note: HistoryImportText.subtitle.value(language), controls: [popup])
        choice.hostEnabled = [popup]
        return .init(id: "historyImport", title: language == .english ? HistoryImportText.title.english.uppercased()
                        : HistoryImportText.title.chinese,
                     rows: [choice, run])
    }

    /// Call after the page took the group.
    func update() {
        page.update(row: "historyImportRun", enabled: true, note: HistoryImportText.line(model).value(language))
        days?.isEnabled = !model.isRunning
        start?.isEnabled = model.canStart
        cancel?.isEnabled = model.isRunning
        remove?.isEnabled = model.canRemove
        progress?.fraction = model.fraction
    }

    @objc private func daysChanged() {
        guard let index = days?.indexOfSelectedItem, HistoryImportModel.dayChoices.indices.contains(index) else { return }
        model.days = HistoryImportModel.dayChoices[index]
    }
    @objc private func startImport() { Task { [model] in await model.start() } }
    @objc private func cancelImport() { Task { [model] in await model.cancel() } }
    @objc private func removeImported() { Task { [model] in await model.remove() } }
}

/// The import's progress: a sunk bar that fills, or the system's progress bar. Without a count yet it stays empty.
@MainActor final class TEImportProgress: NSView {
    private let finish: TEWindowFrame.Finish
    private var systemBar: NSProgressIndicator?
    var fraction: Double? {
        didSet {
            setAccessibilityValue(fraction.map { $0 as NSNumber })
            systemBar?.doubleValue = fraction ?? 0
            needsDisplay = true
        }
    }
    init(finish: TEWindowFrame.Finish) {
        self.finish = finish
        super.init(frame: .zero)
        setAccessibilityElement(true)
        setAccessibilityRole(.progressIndicator)
        if !TEWindowLook.isDrawn {
            let bar = NSProgressIndicator()
            bar.style = .bar
            bar.isIndeterminate = false
            bar.minValue = 0
            bar.maxValue = 1
            bar.controlSize = .small
            bar.autoresizingMask = [.width, .height]
            bar.setAccessibilityElement(false) // This view carries the value.
            addSubview(bar)
            systemBar = bar
        }
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
    override var intrinsicContentSize: NSSize { NSSize(width: 72, height: 8) }
    override func draw(_ dirtyRect: NSRect) {
        guard systemBar == nil else { return }
        TEWindowFrame.drawHostedField(in: bounds, finish: finish)
        guard let fraction else { return }
        TEWindowFrame.hostedColor(.name, finish: finish).setFill()
        let inner = bounds.insetBy(dx: 2, dy: 2)
        NSRect(x: inner.minX, y: inner.minY, width: inner.width * min(1, max(0, fraction)), height: inner.height).fill()
    }
}
