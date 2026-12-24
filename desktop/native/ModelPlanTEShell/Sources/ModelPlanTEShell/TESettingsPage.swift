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
  /// Controls that stay usable while the row is not: the key that leads to what would make it usable.
  public var alwaysEnabled: [NSView]

  public init(id: String, title: String, note: String = "", controls: [NSView] = [], enabled: Bool = true,
              indented: Bool = false, alwaysEnabled: [NSView] = []) {
    self.id = id
    self.title = title
    self.note = note
    self.controls = controls
    self.enabled = enabled
    self.indented = indented
    self.alwaysEnabled = alwaysEnabled
  }
}

public struct TESettingsGroup {
  public var id: String
  public var title: String
  public var rows: [TESettingsRow]

  public init(id: String, title: String, rows: [TESettingsRow]) {
    self.id = id
    self.title = title
    self.rows = rows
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
      for row in group.rows {
        for control in row.controls {
          addSubview(control)
          controlViews.append(control)
          let focus = (control as? TEWindowRocker)?.focusView ?? control
          if focus.acceptsFirstResponder || focus is NSControl { controls.append(focus) }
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

  func invalidateRowSizes() {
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

  private func attributed(_ text: String, size: Double, weight: Double, lineHeight: Double, color: NSColor,
                          tracking: Double = 0) -> NSAttributedString {
    let label = TEWindowDrawing.text(text, size: size, weight: weight, color: color, tracking: tracking)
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
    let field = TEWindowLabel(labelWithString: "")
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
      let first = groupIndex == 0
      if first {
        y += P.groupFirstPadTop
      } else {
        y += P.groupMarginTop
        lineYs.append(y)
        y += 1 + P.groupPadTop
      }
      let title = attributed(group.title, size: P.groupSize, weight: P.groupWeight, lineHeight: P.groupHeight,
                             color: palette.ink2, tracking: P.groupTracking)
      _ = makeLabel(title, frame: NSRect(x: left, y: y, width: width, height: P.groupHeight))
      y += P.groupHeight + P.groupPadBottom
      for row in group.rows {
        y += layout(row, left: left, width: width, top: y)
      }
    }
    let height = ceil(y + P.padBottom)
    if abs(height - contentHeight) > 0.5 {
      contentHeight = height
      onContentHeightChange?(height)
    }
    setNeedsDisplay(bounds)
  }

  /// Places one row and returns its height.
  private func layout(_ row: TESettingsRow, left: CGFloat, width: CGFloat, top: CGFloat) -> CGFloat {
    let sizes: [NSSize] = row.controls.map { $0.intrinsicContentSize }
    let controlsWidth = sizes.map(\.width).reduce(0, +) + P.controlGap * CGFloat(max(0, sizes.count - 1))
    let controlsHeight = sizes.map(\.height).max() ?? 0
    let indent = row.indented ? P.indent : 0
    let labelWidth = max(40, width - indent - (controlsWidth > 0 ? controlsWidth + P.rowGap : 0))
    let name = attributed(row.title, size: P.nameSize, weight: WindowDesign.Typography.controlWeight,
                          lineHeight: P.nameHeight, color: row.enabled ? palette.ink : palette.ink3)
    let note = attributed(row.note, size: P.noteSize, weight: WindowDesign.Typography.controlWeight,
                          lineHeight: P.noteHeight, color: palette.ink2)
    let nameHeight = height(of: name, width: labelWidth)
    let noteHeight = height(of: note, width: labelWidth)
    let textHeight = nameHeight + (noteHeight > 0 ? P.noteTop + noteHeight : 0)
    let rowHeight = max(P.rowMinHeight, P.rowPadY * 2 + max(textHeight, controlsHeight))
    let textTop = top + (rowHeight - textHeight) / 2
    _ = makeLabel(name, frame: NSRect(x: left + indent, y: textTop, width: labelWidth, height: nameHeight))
    if noteHeight > 0 {
      _ = makeLabel(note, frame: NSRect(x: left + indent, y: textTop + nameHeight + P.noteTop, width: labelWidth, height: noteHeight))
    }
    var x = left + width - controlsWidth
    for (control, size) in zip(row.controls, sizes) {
      control.frame = NSRect(x: x, y: top + (rowHeight - size.height) / 2, width: size.width, height: size.height)
      x += size.width + P.controlGap
      let enabled = row.enabled || row.alwaysEnabled.contains { $0 === control }
      (control as? NSControl)?.isEnabled = enabled
      (control as? TEWindowRocker)?.isEnabled = enabled
      if control is TEWindowReadout { control.alphaValue = row.enabled ? 1 : P.disabledControlOpacity }
    }
    return rowHeight
  }

  public override func draw(_ dirtyRect: NSRect) {
    let left = CGFloat(P.padLeft)
    let width = max(0, bounds.width - P.padLeft - P.padRight)
    for y in lineYs {
      palette.groupLine.setFill()
      NSRect(x: left, y: y, width: width, height: 1).fill()
      palette.groupLight.setFill()
      NSRect(x: left, y: y + 1, width: width, height: 1).fill()
    }
  }

  /// Links the controls into one key view loop that starts after `entry` and ends before `exit`.
  public func linkKeyViews(after entry: NSView?, before exit: NSView?) {
    entryView = entry
    exitView = exit
    var previous = entry
    for control in controls {
      previous?.nextKeyView = control
      previous = control
    }
    previous?.nextKeyView = exit
  }
}
#endif
