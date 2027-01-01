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
    keyViews = nil
  }

  /// A full-width block such as the About identity or a diagnostics display.
  public init(id: String, title: String = "", content: NSView, keyViews: (() -> [NSView])? = nil) {
    self.id = id
    self.title = title
    self.content = content
    self.keyViews = keyViews
    compact = false
    accessory = nil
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
  private var lineYs: [CGFloat] = []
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
          let focus = (control as? TEWindowRocker)?.focusView ?? control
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
  public func update(row id: String, enabled: Bool, note: String? = nil) {
    var changed = false
    for g in groups.indices {
      for r in groups[g].rows.indices where groups[g].rows[r].id == id {
        if groups[g].rows[r].enabled != enabled { groups[g].rows[r].enabled = enabled; changed = true }
        if let note, groups[g].rows[r].note != note { groups[g].rows[r].note = note; changed = true }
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
    field.setAccessibilityElement(false) // The control carries the accessible name.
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
    lineYs = []
    let left = CGFloat(P.padLeft)
    let width = max(0, bounds.width - P.padLeft - P.padRight)
    var y: CGFloat = 0
    for (groupIndex, group) in groups.enumerated() {
      if !group.title.isEmpty {
        let first = groupIndex == 0
        if first {
          y += P.groupFirstPadTop
        } else {
          y += P.groupMarginTop
          lineYs.append(y)
          y += 1 + P.groupPadTop
        }
        let title = attributed(group.title, size: P.groupSize, weight: P.groupWeight, lineHeight: P.groupHeight,
                               color: palette.ink2)
        let key = group.accessory?.intrinsicContentSize ?? .zero
        let line = max(P.groupHeight, key.height)
        let titleWidth = width - (key.width > 0 ? key.width + P.rowGap : 0)
        _ = makeLabel(title, frame: NSRect(x: left, y: y + (line - P.groupHeight) / 2, width: titleWidth, height: P.groupHeight))
        if let accessory = group.accessory {
          place(accessory, in: NSRect(x: left + width - key.width, y: y + (line - key.height) / 2,
                                      width: key.width, height: key.height))
        }
        y += line + P.groupPadBottom
      }
      if let block = group.content {
        // A hosted block's height depends on the column's width, so it takes the width before it is asked.
        block.setFrameSize(NSSize(width: width, height: block.frame.height))
        block.layoutSubtreeIfNeeded()
        let height = block.intrinsicContentSize.height
        block.frame = NSRect(x: left, y: y, width: width, height: height)
        y += height
      }
      for row in group.rows {
        y += layout(row, left: left, width: width, top: y, compact: group.compact)
      }
    }
    let height = ceil(y + P.padBottom)
    if abs(height - contentHeight) > 0.5 {
      contentHeight = height
      onContentHeightChange?(height)
    }
    setNeedsDisplay(bounds)
  }

  /// Place the control by its alignment rect, allowing for the system bezel.
  private func place(_ control: NSView, in box: NSRect) {
    control.frame = control.frame(forAlignmentRect: box)
  }

  /// Places one row and returns its height.
  private func layout(_ row: TESettingsRow, left: CGFloat, width: CGFloat, top: CGFloat, compact: Bool) -> CGFloat {
    let sizes: [NSSize] = row.controls.map { $0.intrinsicContentSize }
    let controlsWidth = sizes.map(\.width).reduce(0, +) + P.controlGap * CGFloat(max(0, sizes.count - 1))
    let controlsHeight = sizes.map(\.height).max() ?? 0
    let indent = row.indented ? P.indent : 0
    let labelWidth = max(40, width - indent - (controlsWidth > 0 ? controlsWidth + P.rowGap : 0))
    let name = attributed(row.title, size: P.nameSize, weight: WindowDesign.Typography.controlWeight,
                          lineHeight: P.nameHeight, color: (row.enabled || row.noteStyle == .checking) ? palette.ink : palette.ink3)
    let note = attributed(row.note, size: P.noteSize, weight: WindowDesign.Typography.controlWeight,
                          lineHeight: P.noteHeight, color: palette.ink2)
    let nameHeight = height(of: name, width: labelWidth)
    let noteHeight = height(of: note, width: labelWidth)
    let textHeight = nameHeight + (noteHeight > 0 ? P.noteTop + noteHeight : 0)
    let rowHeight = max(compact ? WindowDesign.Details.linkRow : P.rowMinHeight, P.rowPadY * 2 + max(textHeight, controlsHeight))
    let textTop = top + (rowHeight - textHeight) / 2
    _ = makeLabel(name, frame: NSRect(x: left + indent, y: textTop, width: labelWidth, height: nameHeight))
    if noteHeight > 0 {
      let y = textTop + nameHeight + P.noteTop
      let lift = row.noteStyle == .path ? WindowDesign.Key.textLift : 0
      _ = makeLabel(note, frame: NSRect(x: left + indent, y: y - lift, width: labelWidth, height: noteHeight))
    }
    var x = left + width - controlsWidth
    for (control, size) in zip(row.controls, sizes) {
      place(control, in: NSRect(x: x, y: top + (rowHeight - size.height) / 2, width: size.width, height: size.height))
      x += size.width + P.controlGap
      let enabled = row.enabled || row.alwaysEnabled.contains { $0 === control }
      if !enabled || !row.hostEnabled.contains(where: { $0 === control }) { (control as? NSControl)?.isEnabled = enabled }
      (control as? TEWindowRocker)?.isEnabled = enabled
      if control is TEWindowReadout { control.alphaValue = row.enabled ? 1 : P.disabledControlOpacity }
    }
    guard let line = row.commandLine else { return rowHeight }
    let message = attributed(line.notice, size: P.noteSize, weight: WindowDesign.Typography.controlWeight,
                             lineHeight: P.noteHeight, color: palette.ink2)
    let size = line.command.size(fittingWidth: width)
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
    let left = CGFloat(P.padLeft)
    let width = max(0, bounds.width - P.padLeft - P.padRight)
    for y in lineYs {
      NSColor.separatorColor.setFill()
      NSRect(x: left, y: y, width: width, height: 1).fill()
    }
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
  public func relinkKeyViews() { linkKeyViews(after: entryView, before: exitView) }
}
#endif
