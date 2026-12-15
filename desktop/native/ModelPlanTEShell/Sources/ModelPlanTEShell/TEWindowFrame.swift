// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit
import Metal
import ModelPlanShellInterface

/// Shared body and navigation for a native TE window. Hosts provide their own pane content.
@MainActor public final class TEWindowFrame: NSView {
  public enum Finish: String, CaseIterable, Sendable { case silver, black }
  public enum KeyStyle: Sendable { case light, grey, primary }

  public let bodyView = NSView()
  public private(set) var selectedSection: String?
  public var onSelectSection: ((String) -> Void)?
  public let finish: Finish
  let surface: TELayout.Surface
  private let renderer: TEShellRenderer
  private let template: TEShellScene
  private let plate = NSImageView()
  private let windowTitle = NSTextField(labelWithString: "")
  private let navigation: [TELayout.Part]
  private(set) var navigationKeys: [NSButton] = []
  private(set) var materialRenderCount = 0
  private(set) var materialError: Error?
  private var cachedPlate: PlateKey?
  private struct PlateKey: Equatable {
    let width, height, scale: Double
    let selection: String?
  }

  public override var isFlipped: Bool { true }

  public init(surface: TELayout.Surface, finish: Finish, device: MTLDevice? = MTLCreateSystemDefaultDevice(),
              navigationTitles: [String: String] = [:]) throws {
    self.surface = surface
    self.finish = finish
    renderer = try TEShellRenderer(device: device)
    template = try TEShellScene.bundled(finish.rawValue)
    navigation = surface.parts.filter { $0.kind == .key && $0.section == "navigation" }
      .sorted { ($0.focusIndex ?? Int.max) < ($1.focusIndex ?? Int.max) }
    selectedSection = navigation.first?.id
    super.init(frame: NSRect(x: 0, y: 0, width: surface.width, height: surface.height))
    wantsLayer = true
    layer?.masksToBounds = true
    plate.imageScaling = .scaleAxesIndependently
    plate.setAccessibilityElement(false)
    addSubview(plate)
    addSubview(bodyView)
    windowTitle.alignment = .center
    windowTitle.font = .systemFont(ofSize: 13, weight: .semibold)
    windowTitle.textColor = finish == .silver ? NSColor(srgbRed: 65/255, green: 66/255, blue: 68/255, alpha: 1)
                                               : NSColor(srgbRed: 220/255, green: 220/255, blue: 216/255, alpha: 1)
    windowTitle.setAccessibilityElement(false) // The window itself exposes the title.
    addSubview(windowTitle)
    for part in navigation {
      let button = NSButton(title: navigationTitles[part.id] ?? part.id, target: self, action: #selector(selectKey(_:)))
      button.identifier = NSUserInterfaceItemIdentifier(part.id)
      button.setAccessibilityIdentifier(part.id)
      button.isBordered = false
      button.alignment = .left
      button.font = .systemFont(ofSize: 12, weight: .medium)
      button.contentTintColor = windowTitle.textColor
      if let last = navigationKeys.last { last.nextKeyView = button }
      navigationKeys.append(button)
      addSubview(button)
    }
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  public func makeWindow(title: String, above widgetLevel: NSWindow.Level? = nil) -> NSWindow {
    let window = TEFrameWindow(contentRect: bounds, styleMask: [.titled, .closable, .miniaturizable, .fullSizeContentView],
                               backing: .buffered, defer: false)
    install(in: window, title: title)
    if let widgetLevel { window.level = NSWindow.Level(rawValue: widgetLevel.rawValue + 1) }
    return window
  }

  public func install(in window: NSWindow, title: String) {
    window.contentView = self
    window.styleMask = [.titled, .closable, .miniaturizable, .fullSizeContentView]
    window.titlebarAppearsTransparent = true
    window.titleVisibility = .hidden
    window.backgroundColor = .clear
    window.isOpaque = false
    window.isReleasedWhenClosed = false
    window.standardWindowButton(.zoomButton)?.isEnabled = false
    window.contentMinSize = NSSize(width: surface.width, height: surface.height)
    window.setContentSize(window.contentMinSize)
    window.initialFirstResponder = navigationKeys.first
    setTitle(title, in: window)
  }

  public func setTitle(_ title: String, in window: NSWindow) {
    window.title = title
    windowTitle.stringValue = title
  }

  public func setDefaultKey(_ button: NSButton?) {
    window?.defaultButtonCell?.keyEquivalent = ""
    window?.defaultButtonCell = button?.cell as? NSButtonCell
    button?.keyEquivalent = "\r"
  }

  public func setBodyHeight(_ height: CGFloat, reduceMotion: Bool) {
    guard let window, height.isFinite, height >= 0 else { return }
    let header = surface.parts.first { $0.id == "titlebar" }?.rect.h ?? 0
    let wholeHeight = max(CGFloat(surface.height), height + CGFloat(header))
    guard abs(bounds.height - wholeHeight) > 0.5 else { return }
    let content = NSRect(x: 0, y: 0, width: surface.width, height: wholeHeight)
    let size = window.frameRect(forContentRect: content).size
    let frame = NSRect(x: window.frame.minX, y: window.frame.maxY - size.height, width: size.width, height: size.height)
    window.setFrame(frame, display: true, animate: window.isVisible && !reduceMotion)
  }

  public func selectSection(_ id: String) {
    guard selectedSection != id, navigation.contains(where: { $0.id == id }) else { return }
    selectedSection = id
    needsLayout = true
  }

  @objc private func selectKey(_ sender: NSButton) {
    guard let id = sender.identifier?.rawValue else { return }
    selectSection(id)
    onSelectSection?(id)
  }

  public override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    needsLayout = true
  }

  public override func layout() {
    super.layout()
    let top = surface.parts.first { $0.id == "titlebar" }?.rect.h ?? 0
    windowTitle.frame = NSRect(x: 88, y: (top - 16) / 2, width: max(0, bounds.width - 176), height: 16)
    let navWidth = navigation.compactMap { $0.rect.x + $0.rect.w }.max().map { $0 + 16 } ?? 0
    bodyView.frame = NSRect(x: navWidth, y: top, width: max(0, bounds.width - navWidth), height: max(0, bounds.height - top))
    for (key, part) in zip(navigationKeys, navigation) {
      let r = part.rect
      key.frame = NSRect(x: r.x + 24, y: r.y + 1, width: r.w - 24, height: r.h - 2)
      key.setAccessibilityValue(part.id == selectedSection ? 1 : 0)
    }
    let key = PlateKey(width: bounds.width, height: bounds.height, scale: Double(window?.backingScaleFactor ?? 2),
                       selection: selectedSection)
    if key != cachedPlate, key.width > 0, key.height > 0 {
      cachedPlate = key
      do {
        try renderPlate(key)
        materialError = nil
      } catch {
        materialError = error
      }
    }
  }

  private func renderPlate(_ key: PlateKey) throws {
    let pad = 64.0
    let size = [key.width, key.height]
    let canvas = size.map { $0 + 2 * pad }
    var uniforms = template.uniforms
    uniforms["uCanvas"] = canvas
    uniforms["uOrigin"] = [pad, pad]
    uniforms["uDevice"] = size
    uniforms["uPlateR"] = [12]
    uniforms["uPlateRR"] = [12]
    uniforms["uKnob"] = [-1000, -1000, 0, 0]
    uniforms["uThumb"] = [0, 0, 0, 0]
    let keys = navigation.prefix(TEShellUniforms.partSlots)
    let screens = surface.parts.filter { $0.kind == .lcd }.prefix(TEShellUniforms.partSlots - keys.count)
    func box(_ part: TELayout.Part, apron: Double) -> [Double] {
      let r = part.rect
      return [r.x - apron, r.y - apron, r.w + apron * 2, r.h + apron * 2]
    }
    let height = template.uniforms["uBP"]?[1] ?? 16
    // The window prototype uses a shallow seam and a subdued selected face.
    let face: Double = finish == .silver ? 3 : 2
    let selectedFace = 15
    if var colors = uniforms["uCol"], colors.count >= 48 {
      let start = Int(face) * 3
      let scale = finish == .silver ? 0.94 : 0.80
      colors.replaceSubrange(selectedFace * 3..<selectedFace * 3 + 3, with: colors[start..<start + 3].map { $0 * scale })
      uniforms["uCol"] = colors
    }
    uniforms["uNB"] = [Double(keys.count)]
    uniforms["uB"] = keys.flatMap { box($0, apron: 0) }
    uniforms["uBP"] = keys.flatMap { [4, height, $0.id == key.selection ? Double(selectedFace) : face, 0] }
    uniforms["uNW"] = [Double(keys.count + screens.count)]
    uniforms["uW"] = keys.flatMap { box($0, apron: 0.5) } + screens.flatMap { box($0, apron: 0) }
    uniforms["uWP"] = Array(repeating: [4.5, 3, 12, 0], count: keys.count).flatMap { $0 }
      + Array(repeating: [9.0, 3, 7, 4], count: screens.count).flatMap { $0 }
    let scene = TEShellScene(theme: template.theme, source: template.source, browser: template.browser, size: size,
                             pixels: canvas.map { Int(($0 * key.scale).rounded()) }, dpr: key.scale,
                             uniforms: uniforms, params: template.params)
    let selectionLamps = surface.parts.filter {
      $0.kind == .lamp && key.selection != nil && $0.parent == key.selection
    }
    let animator = TEShellAnimator(clock: TEManualClock())
    animator.reduceMotion = true
    animator.setLamps(Dictionary(uniqueKeysWithValues: selectionLamps.map { ($0.id, .orange) }))
    let bitmap = try renderer.render(scene, frame: animator.nextFrame() ?? .rest, layout: surface)
    plate.image = NSImage(data: try bitmap.pngData())
    plate.frame = NSRect(x: -pad, y: -pad, width: canvas[0], height: canvas[1])
    materialRenderCount += 1
  }

  public static func makeKey(_ title: String, style: KeyStyle, finish: Finish) -> NSButton {
    let button = NSButton(title: title, target: nil, action: nil)
    let paint: Finish = style == .primary ? .silver : finish
    let index = style == .primary ? (finish == .silver ? 1 : 3) : (style == .light ? 3 : 2)
    if let colors = try? TEShellScene.bundled(paint.rawValue).uniforms["uCol"], colors.count >= index * 3 + 3 {
      let c = index * 3
      let tint = NSColor(srgbRed: colors[c], green: colors[c+1], blue: colors[c+2], alpha: 1)
      button.isBordered = false
      button.wantsLayer = true
      button.layer?.cornerRadius = 4
      button.layer?.backgroundColor = tint.cgColor
      button.contentTintColor = colors[c+1] > 0.5 ? .black : .white
    }
    if style == .primary { button.keyEquivalent = "\r" }
    return button
  }
}

private final class TEFrameWindow: NSWindow {
  override func cancelOperation(_ sender: Any?) { performClose(sender) }
}

/// Native controls own keyboard input. The shared lever machine keeps their detent selection consistent.
@MainActor public final class TEWindowRocker: NSView {
  private let segments: NSSegmentedControl
  private let machine: TELeverMachine
  public var onSelection: ((Int) -> Void)?
  public var selectedSegment: Int { segments.selectedSegment }

  public init(labels: [String], selected: Int) {
    var params = TEControlParameters.d26.lever
    params.positions = max(1, labels.count)
    machine = TELeverMachine(selected: selected, params: params, clock: TESystemClock())
    segments = NSSegmentedControl(labels: labels, trackingMode: .selectOne, target: nil, action: nil)
    super.init(frame: .zero)
    segments.target = self
    segments.action = #selector(selectNativeSegment)
    segments.selectedSegment = machine.selected
    segments.translatesAutoresizingMaskIntoConstraints = false
    addSubview(segments)
    NSLayoutConstraint.activate([
      segments.leadingAnchor.constraint(equalTo: leadingAnchor), segments.trailingAnchor.constraint(equalTo: trailingAnchor),
      segments.topAnchor.constraint(equalTo: topAnchor), segments.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
  }

  @available(*, unavailable) required init(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  public func selectDetent(_ index: Int) {
    machine.setSelected(index)
    segments.selectedSegment = machine.selected
  }

  @objc private func selectNativeSegment() {
    selectDetent(segments.selectedSegment)
    onSelection?(selectedSegment)
  }
}
#endif
