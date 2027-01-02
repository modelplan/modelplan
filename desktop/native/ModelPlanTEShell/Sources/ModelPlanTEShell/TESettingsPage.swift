// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit

/// One labelled setting: a name, an optional note and the controls on its right (the prototype's `row`).
public struct TESettingsRow {
  public var id: String
  public var title: String
  public var note: String
  public var controls: [NSView]
  public var enabled: Bool
  public var indented: Bool
  /// Controls whose enabled state the host sets itself; the row only disables them with the whole row.
  public var hostEnabled: [NSView] = []
  /// Controls that stay usable while the row is not: the key that leads to what would make it usable.
  public var alwaysEnabled: [NSView]
  public enum NoteStyle { case regular, path, checking }
  public var noteStyle: NoteStyle
  /// A full-width note below the row, with a separately selectable command.
  public var commandLine: (notice: String, command: TEWindowValueText)?

  public init(id: String, title: String, note: String = "", controls: [NSView] = [], enabled: Bool = true,
              indented: Bool = false, alwaysEnabled: [NSView] = [], noteStyle: NoteStyle = .regular) {
    self.id = id
    self.title = title
    self.note = note
    self.controls = controls
    self.enabled = enabled
    self.indented = indented
    self.alwaysEnabled = alwaysEnabled
    self.noteStyle = noteStyle
  }
}

public struct TESettingsGroup {
  public var id: String
  public var title: String
  public var rows: [TESettingsRow]
  let content: NSView?
  /// A hosted block can supply its own heading. The card starts below it.
  let heading: (() -> NSView?)?
  /// The focusable views of a content block that has its own: they join the key loop after the page's rows.
  let keyViews: (() -> [NSView])?
  let compact: Bool
  /// A key on the group's title line, against the right edge. It needs a title.
  let accessory: NSControl?

  public init(id: String, title: String, rows: [TESettingsRow], compact: Bool = false, accessory: NSControl? = nil) {
    self.id = id
    self.title = title
    self.rows = rows
    self.compact = compact
    self.accessory = accessory
    content = nil
    heading = nil
    keyViews = nil
  }

  /// A full-width block such as the About identity or a diagnostics display.
  public init(id: String, title: String = "", content: NSView, accessory: NSControl? = nil,
              heading: (() -> NSView?)? = nil, keyViews: (() -> [NSView])? = nil) {
    self.id = id
    self.title = title
    self.content = content
    self.heading = heading
    self.keyViews = keyViews
    compact = false
    self.accessory = accessory
    rows = []
  }
}

/// The content column of a native TE Settings window. Every number comes from the shared parameter table.
@MainActor public final class TESettingsPage: NSView {
  typealias P = WindowDesign.Page
  public let finish: TEWindowFrame.Finish
  private let palette: TEWindowPalette
  private var groups: [TESettingsGroup] = []
  private var labels: [NSTextField] = []
  private var controlViews: [NSView] = []
  private(set) var separators: [NSRect] = []
  private var cards: [NSRect] = []
  private var groupFrames: [String: NSRect] = [:]
  private var laidOutWidth: CGFloat = 0
  private var dirty = true
  /// The controls in reading order; the window frame links them into its key view loop.
  public private(set) var controls: [NSView] = []
  /// The height the content needs at the current width, including the bottom padding.
  public private(set) var contentHeight: CGFloat = 0
  public var onContentHeightChange: ((CGFloat) -> Void)?

  public override var isFlipped: Bool { true }

  public init(finish: TEWindowFrame.Finish) {
    self.finish = finish
    palette = TEWindowPalette(finish: finish)
    super.init(frame: .zero)
    wantsLayer = true
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  private weak var entryView: NSView?
  private weak var exitView: NSView?

  public func setGroups(_ value: [TESettingsGroup]) {
    for view in labels + controlViews { view.removeFromSuperview() }
    labels = []
    controlViews = []
    controls = []
    groups = value
    for group in groups {
      if let block = group.content {
        addSubview(block)
        controlViews.append(block)
      }
      if let accessory = group.accessory {
        addSubview(accessory)
        controlViews.append(accessory)
        controls.append(accessory)
      }
      for row in group.rows {
        for control in row.controls {
          addSubview(control)
          controlViews.append(control)
          let focus = (control as? TEWindowRocker)?.focusView ?? (control as? SettingsPictures)?.focusView ?? control
          if focus.acceptsFirstResponder || focus is NSControl { controls.append(focus) }
        }
        if let command = row.commandLine?.command {
          addSubview(command)
          controlViews.append(command)
        }
      }
    }
    linkKeyViews(after: entryView, before: exitView)
    dirty = true
    needsLayout = true
  }

  /// Changes the enabled state and note of one row without rebuilding its controls, so keyboard focus stays put.
  public func update(row id: String, enabled: Bool, note: String? = nil, noteStyle: TESettingsRow.NoteStyle? = nil) {
    var changed = false
    for g in groups.indices {
      for r in groups[g].rows.indices where groups[g].rows[r].id == id {
        if groups[g].rows[r].enabled != enabled { groups[g].rows[r].enabled = enabled; changed = true }
        if let note, groups[g].rows[r].note != note { groups[g].rows[r].note = note; changed = true }
        if let noteStyle, groups[g].rows[r].noteStyle != noteStyle {
          groups[g].rows[r].noteStyle = noteStyle
          changed = true
        }
      }
    }
    if changed {
      dirty = true
      needsLayout = true
    }
  }

  /// A control or a content block changed size.
  public func invalidateRowSizes() {
    dirty = true
    needsLayout = true
  }

  private func paragraph(height: Double) -> NSParagraphStyle {
    let style = NSMutableParagraphStyle()
    style.minimumLineHeight = height
    style.maximumLineHeight = height
    style.lineBreakMode = .byWordWrapping
    return style
  }

  private func attributed(_ text: String, size: Double, weight: Double, lineHeight: Double, color: NSColor) -> NSAttributedString {
    let label = TEWindowDrawing.text(text, size: size, weight: weight, color: color)
    label.addAttribute(.paragraphStyle, value: paragraph(height: lineHeight), range: NSRange(location: 0, length: label.length))
    return label
  }

  private func height(of text: NSAttributedString, width: CGFloat) -> CGFloat {
    guard text.length > 0 else { return 0 }
    let box = text.boundingRect(with: NSSize(width: max(1, width), height: .greatestFiniteMagnitude),
                                options: [.usesLineFragmentOrigin, .usesFontLeading])
    return ceil(box.height)
  }

  private func makeLabel(_ text: NSAttributedString, frame: NSRect) -> NSTextField {
    let field = NSTextField(labelWithString: "")
    field.attributedStringValue = text
    field.maximumNumberOfLines = 0
    field.lineBreakMode = .byWordWrapping
    field.cell?.wraps = true
    field.cell?.isScrollable = false
    field.frame = field.frame(forAlignmentRect: frame)
    field.setAccessibilityElement(true)
    addSubview(field)
    labels.append(field)
    return field
  }

  public override func layout() {
    super.layout()
    guard bounds.width > 0, dirty || abs(bounds.width - laidOutWidth) > 0.5 else { return }
    dirty = false
    laidOutWidth = bounds.width
    for label in labels { label.removeFromSuperview() }
    labels = []
    separators = []
    cards = []
    groupFrames = [:]
    let left = CGFloat(P.padLeft)
    let width = max(0, bounds.width - P.padLeft - P.padRight)
    var y: CGFloat = 0
    for (groupIndex, group) in groups.enumerated() {
      let start = y
      let plain = group.id == "identity" || group.id == "credits"
      if groupIndex > 0 { y += group.title.isEmpty ? 16 : P.groupMarginTop }
      else if group.title.isEmpty { y += plain ? 9 : 14 }
      if !group.title.isEmpty {
        if groupIndex == 0 { y += P.groupFirstPadTop }
        let title = attributed(group.title, size: P.groupSize, weight: P.groupWeight, lineHeight: P.groupHeight,
                               color: palette.ink)
        let key = group.accessory?.intrinsicContentSize ?? .zero
        let line = group.accessory == nil ? P.groupHeight : 22
        if groupIndex == 0 && group.accessory != nil { y += 4 }
        let titleWidth = width - (key.width > 0 ? key.width + P.rowGap : 0)
        _ = makeLabel(title, frame: NSRect(x: left, y: y + (line - P.groupHeight) / 2, width: titleWidth, height: P.groupHeight))
        if let accessory = group.accessory {
          place(accessory, in: NSRect(x: left + width - key.width, y: y + (line - key.height) / 2,
                                      width: key.width, height: key.height))
        }
        y += line + P.groupPadBottom
      }
      var cardTop = y
      if let block = group.content {
        // A hosted block's height depends on the column's width, so it takes the width before it is asked.
        block.setFrameSize(NSSize(width: width, height: block.frame.height))
        block.layoutSubtreeIfNeeded()
        let height = block.intrinsicContentSize.height
        block.frame = NSRect(x: left, y: y, width: width, height: height)
        if let heading = group.heading?(), heading.isDescendant(of: block) {
          cardTop = heading.convert(heading.bounds, to: self).maxY + P.groupPadBottom
        }
        y += height
      }
      for (index, row) in group.rows.enumerated() {
        if index > 0 { separators.append(NSRect(x: left, y: y, width: width, height: 1)) }
        y += layout(row, left: left, width: width, top: y)
      }
      if !plain && y > cardTop { cards.append(NSRect(x: left - 10, y: cardTop, width: width + 20, height: y - cardTop)) }
      groupFrames[group.id] = NSRect(x: left, y: start, width: width, height: y - start)
    }
    let height = ceil(y + P.padBottom)
    if abs(height - contentHeight) > 0.5 {
      contentHeight = height
      onContentHeightChange?(height)
    }
    setNeedsDisplay(bounds)
  }

  public func revealGroup(_ id: String) {
    layoutSubtreeIfNeeded()
    if let box = groupFrames[id] { scrollToVisible(box.insetBy(dx: 0, dy: -16)) }
  }

  /// Place the control by its alignment rect, allowing for the system bezel.
  private func place(_ control: NSView, in box: NSRect) {
    control.frame = control.frame(forAlignmentRect: box)
  }

  /// Places one row and returns its height.
  private func layout(_ row: TESettingsRow, left: CGFloat, width: CGFloat, top: CGFloat) -> CGFloat {
    let sizes: [NSSize] = row.controls.map { control in
      if let value = control as? TEWindowValueText { return value.size(fitting: width * 0.6) }
      let size = control.intrinsicContentSize
      return NSSize(width: min(width, size.width), height: size.height)
    }
    let controlsWidth = sizes.map(\.width).reduce(0, +) + P.controlGap * CGFloat(max(0, sizes.count - 1))
    let controlsHeight = sizes.map(\.height).max() ?? 0
    let indent: CGFloat = 0
    let below = controlsWidth > width - 100 || row.id == "teAppearance" || row.id == "historyImportRun"
    let labelWidth = below ? width : width - (controlsWidth > 0 ? controlsWidth + P.rowGap : 0)
    let name = attributed(row.title, size: P.nameSize, weight: WindowDesign.Typography.controlWeight,
                          lineHeight: P.nameHeight, color: (row.enabled || row.noteStyle == .checking) ? palette.ink : palette.ink3)
    let note = attributed(row.note, size: P.noteSize, weight: WindowDesign.Typography.controlWeight,
                          lineHeight: P.noteHeight, color: palette.ink2)
    let nameHeight = height(of: name, width: labelWidth)
    let noteHeight = height(of: note, width: labelWidth)
    let textHeight = nameHeight + (noteHeight > 0 ? P.noteTop + noteHeight : 0)
    let textRoom = row.title.isEmpty && below ? textHeight : max(P.rowMinHeight, P.rowPadY * 2 + textHeight)
    let controlPadding = row.id == "historyImportRun" ? P.rowPadY : 0
    let rowHeight = below ? textRoom + controlsHeight + controlPadding + P.rowPadY : max(textRoom, controlsHeight + 2 * P.rowPadY)
    let textTop = top + ((below ? textRoom : rowHeight) - textHeight) / 2
    if !row.title.isEmpty {
      _ = makeLabel(name, frame: NSRect(x: left + indent, y: textTop, width: labelWidth, height: nameHeight))
    }
    if noteHeight > 0 {
      let y = textTop + nameHeight + P.noteTop
      _ = makeLabel(note, frame: NSRect(x: left + indent, y: y, width: labelWidth, height: noteHeight))
    }
    var x = left + width - controlsWidth
    for (control, size) in zip(row.controls, sizes) {
      let controlTop = below
        ? top + textRoom + controlPadding + (controlsHeight - size.height) / 2
        : top + (rowHeight - size.height) / 2
      place(control, in: NSRect(x: x, y: controlTop, width: size.width, height: size.height))
      x += size.width + P.controlGap
      let enabled = row.enabled || row.alwaysEnabled.contains { $0 === control }
      if !enabled || !row.hostEnabled.contains(where: { $0 === control }) { (control as? NSControl)?.isEnabled = enabled }
      (control as? TEWindowRocker)?.isEnabled = enabled
      if control is TEWindowReadout { control.alphaValue = row.enabled ? 1 : P.disabledControlOpacity }
    }
    guard let line = row.commandLine else { return rowHeight }
    let message = attributed(line.notice, size: P.noteSize, weight: WindowDesign.Typography.controlWeight,
                             lineHeight: P.noteHeight, color: palette.ink2)
    let size = line.command.size(fitting: width)
    let messageWidth = min(ceil(message.size().width), width)
    let fits = messageWidth + P.controlGap + size.width <= width
    let messageHeight = height(of: message, width: messageWidth)
    let lineHeight = fits ? max(messageHeight, size.height) : messageHeight + P.noteTop + size.height
    let y = top + rowHeight - P.rowPadY + P.noteTop
    let label = makeLabel(message, frame: NSRect(x: left, y: y, width: messageWidth, height: messageHeight))
    label.setAccessibilityElement(true)
    let commandX = fits ? left + messageWidth + P.controlGap : left
    place(line.command, in: NSRect(x: commandX, y: y + lineHeight - size.height,
                                   width: size.width, height: size.height))
    return rowHeight + P.noteTop + lineHeight
  }

  public override func draw(_ dirtyRect: NSRect) {
    NSColor.windowBackgroundColor.setFill()
    dirtyRect.fill()
    let pixel = 1 / (window?.backingScaleFactor ?? 2)
    let dark = effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
    for card in cards {
      let path = NSBezierPath(roundedRect: card.insetBy(dx: pixel / 2, dy: pixel / 2), xRadius: 10, yRadius: 10)
      NSColor.controlBackgroundColor.setFill()
      path.fill()
      if dark {
        NSColor.labelColor.withAlphaComponent(0.04).setFill()
        path.fill()
      }
      NSColor.separatorColor.setStroke()
      path.lineWidth = pixel
      path.stroke()
    }
    NSColor.separatorColor.setFill()
    for line in separators {
      NSRect(x: line.minX, y: line.minY, width: line.width, height: pixel).fill()
    }
  }

  public override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    needsDisplay = true
  }

  /// Links the controls into one key view loop that starts after `entry` and ends before `exit`.
  public func linkKeyViews(after entry: NSView?, before exit: NSView?) {
    entryView = entry
    exitView = exit
    var previous = entry
    let blocks = groups.flatMap { $0.keyViews?() ?? [] }
    for control in controls + blocks {
      previous?.nextKeyView = control
      previous = control
    }
    previous?.nextKeyView = exit
  }

  /// Links again between the same neighbours, after a block redrew its controls.
  public func relinkKeyViews() {
    controls = controls.map { ($0.superview as? SettingsPictures)?.focusView ?? $0 }
    linkKeyViews(after: entryView, before: exitView)
  }
}
#endif
