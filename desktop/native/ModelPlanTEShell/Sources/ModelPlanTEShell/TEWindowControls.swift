// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit

typealias WindowDesign = TEDesignParams.WindowFrame

@MainActor struct TEWindowPalette {
  let finish: TEWindowFrame.Finish
  private var dark: Bool { finish == .black }
  var appearance: NSAppearance? { NSAppearance(named: dark ? .darkAqua : .aqua) }
  var ink: NSColor { .labelColor }
  var ink2: NSColor { .secondaryLabelColor }
  var ink3: NSColor { .tertiaryLabelColor }
}

@MainActor enum TEWindowDrawing {
  typealias T = WindowDesign.Typography

  static func text(_ title: String, size: CGFloat, weight: Double = T.controlWeight, color: NSColor) -> NSMutableAttributedString {
    let font = NSFont.systemFont(ofSize: size, weight: weight == T.titleWeight ? .semibold : .regular)
    return NSMutableAttributedString(string: title, attributes: [.font: font, .foregroundColor: color])
  }
}

/// AppKit handles input and accessibility. The lever machine keeps the detent selection consistent.
@MainActor public final class TEWindowRocker: NSView {
  private let segments: NSSegmentedControl
  private let machine: TELeverMachine
  private let size: NSSize
  public var onSelection: ((Int) -> Void)?
  public var selectedSegment: Int { segments.selectedSegment }
  /// The view that takes keyboard focus.
  public var focusView: NSView { segments }
  public var isEnabled: Bool {
    get { segments.isEnabled }
    set { segments.isEnabled = newValue }
  }

  public init(labels: [String], selected: Int, finish: TEWindowFrame.Finish = .silver) {
    var params = TEControlParameters.d26.lever
    params.positions = max(1, labels.count)
    machine = TELeverMachine(selected: selected, params: params, clock: TESystemClock())
    let control = NSSegmentedControl(labels: labels, trackingMode: .selectOne, target: nil, action: nil)
    segments = control
    size = control.intrinsicContentSize
    super.init(frame: NSRect(origin: .zero, size: size))
    segments.target = self
    segments.action = #selector(selectNativeSegment)
    segments.selectedSegment = machine.selected
    segments.frame = bounds
    segments.autoresizingMask = [.width, .height]
    addSubview(segments)
  }

  @available(*, unavailable) required init(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
  public override var intrinsicContentSize: NSSize { size }
  public override var fittingSize: NSSize { size }

  public func selectDetent(_ index: Int) {
    machine.setSelected(index)
    segments.selectedSegment = machine.selected
    segments.needsDisplay = true
  }

  @objc private func selectNativeSegment() {
    selectDetent(segments.selectedSegment)
    onSelection?(selectedSegment)
  }
}
#endif
