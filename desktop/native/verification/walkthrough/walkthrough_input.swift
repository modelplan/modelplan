// SPDX-License-Identifier: MIT
// Synthetic-only helper for the hosted walkthrough (WALKTHROUGH.md). It reads window and
// accessibility state of one subject PID and posts mouse input on a disposable hosted runner.
// It never asks for permission and is not used on the owner's Macs: those keep pointer_drive.
// Build: swiftc -O walkthrough_input.swift -o walkthrough_input
import AppKit
import ApplicationServices
import CoreGraphics
import CoreImage
import Foundation
import ImageIO
import Metal
import ScreenCaptureKit
import UniformTypeIdentifiers

func emit(_ value: Any) {
    let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    FileHandle.standardOutput.write(data + Data([10]))
}
func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(2)
}
func number(_ text: String) -> Double {
    guard let value = Double(text), value.isFinite else { fail("not a number: \(text)") }
    return value
}

// MARK: Host facts

func host() -> [String: Any] {
    let session = (CGSessionCopyCurrentDictionary() as? [String: Any]) ?? [:]
    let screens = NSScreen.screens.map { screen -> [String: Any] in
        ["frame": rect(screen.frame), "visible": rect(screen.visibleFrame), "scale": screen.backingScaleFactor]
    }
    return ["accessibilityTrusted": AXIsProcessTrusted(), "screenCapture": CGPreflightScreenCaptureAccess(),
            "postEvent": CGPreflightPostEventAccess(), "listenEvent": CGPreflightListenEventAccess(),
            "metalDevice": MTLCreateSystemDefaultDevice()?.name ?? "none", "screens": screens,
            "sessionOnConsole": session[kCGSessionOnConsoleKey as String] as? Bool ?? false,
            "sessionUser": session[kCGSessionUserNameKey as String] as? String ?? ""]
}
func rect(_ value: CGRect) -> [Double] {
    [value.minX, value.minY, value.width, value.height].map { Double($0) }
}

// MARK: Windows (global top-left coordinates, the same space as AX frames and CGEvent)

func windows(pid: Int32) -> [[String: Any]] {
    let list = (CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    return list.compactMap { info -> [String: Any]? in
        guard (info[kCGWindowOwnerPID as String] as? Int32) == pid,
              let bounds = info[kCGWindowBounds as String] as? [String: Double] else { return nil }
        return ["id": info[kCGWindowNumber as String] as? Int ?? 0,
                "layer": info[kCGWindowLayer as String] as? Int ?? 0,
                "onScreen": info[kCGWindowIsOnscreen as String] as? Bool ?? false,
                "alpha": info[kCGWindowAlpha as String] as? Double ?? 0,
                "name": info[kCGWindowName as String] as? String ?? "",
                "bounds": [bounds["X"] ?? 0, bounds["Y"] ?? 0, bounds["Width"] ?? 0, bounds["Height"] ?? 0]]
    }
}

/// A single observation for the synthetic focus experiment. A missing app has no activation state.
func focusFacts(pid: Int32) -> [String: Any] {
    var facts: [String: Any] = ["pid": Int(pid), "isActive": NSNull(), "activationPolicy": NSNull(),
                                "frontmost": NSNull()]
    if let app = NSRunningApplication(processIdentifier: pid) {
        facts["isActive"] = app.isActive
        facts["activationPolicy"] = app.activationPolicy.rawValue
    }
    if let front = NSWorkspace.shared.frontmostApplication {
        var application: [String: Any] = ["pid": Int(front.processIdentifier), "name": NSNull(), "bundleId": NSNull()]
        if let name = front.localizedName { application["name"] = name }
        if let identifier = front.bundleIdentifier { application["bundleId"] = identifier }
        facts["frontmost"] = application
    }
    return facts
}

/// Who is in front: the frontmost application, the window that has `pid`'s keyboard focus, and the on-screen
/// windows of every application, front to back.
func front(pid: Int32) -> [String: Any] {
    let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    var out: [String: Any] = ["frontmostPid": Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0),
                              "order": list.map { ["id": $0[kCGWindowNumber as String] as? Int ?? 0,
                                                   "pid": $0[kCGWindowOwnerPID as String] as? Int ?? 0] }]
    if let value = attribute(application(pid), kAXFocusedWindowAttribute), CFGetTypeID(value) == AXUIElementGetTypeID() {
        let window = value as! AXUIElement
        out["focused"] = ["title": text(window, kAXTitleAttribute) ?? "", "frame": frame(window) ?? []] as [String: Any]
    }
    return out
}
/// This process as another application with one ordinary window, until it is killed. `area` counts from the top left.
@MainActor func cover(_ area: CGRect) {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let height = NSScreen.screens.first?.frame.height ?? 0
    let window = NSWindow(contentRect: area, styleMask: [.titled], backing: .buffered, defer: false)
    window.title = "Walkthrough Cover"
    window.setFrame(CGRect(x: area.minX, y: height - area.maxY, width: area.width, height: area.height), display: true)
    window.orderFrontRegardless()
    app.run()
}

// MARK: Accessibility

func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
func frame(_ element: AXUIElement) -> [Double]? {
    guard let position = attribute(element, kAXPositionAttribute), let size = attribute(element, kAXSizeAttribute),
          CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
    var origin = CGPoint.zero, extent = CGSize.zero
    AXValueGetValue(position as! AXValue, .cgPoint, &origin)
    AXValueGetValue(size as! AXValue, .cgSize, &extent)
    return [origin.x, origin.y, extent.width, extent.height].map { Double($0) }
}
func text(_ element: AXUIElement, _ name: String) -> String? {
    guard let value = attribute(element, name) else { return nil }
    if let string = value as? String { return string.isEmpty ? nil : String(string.prefix(160)) }
    if let number = value as? NSNumber { return number.stringValue }
    return nil
}
/// `deadline` is the overall time budget of one tree read: a slow web area (a render loop starving WebContent)
/// makes each AX read wait out the messaging timeout, so the walk stops there and the tree is marked truncated.
struct Walk { var left: Int; let depthLimit: Int; let deadline: Date; var truncated = false }
func describe(_ element: AXUIElement, depth: Int, walk: inout Walk) -> [String: Any]? {
    guard walk.left > 0 else { return nil }
    guard Date() < walk.deadline else { walk.truncated = true; return nil }
    walk.left -= 1
    var node: [String: Any] = [:]
    for (key, name) in [("role", kAXRoleAttribute), ("subrole", kAXSubroleAttribute), ("id", kAXIdentifierAttribute),
                        ("title", kAXTitleAttribute), ("label", kAXDescriptionAttribute), ("value", kAXValueAttribute),
                        ("help", kAXHelpAttribute), ("dom", "AXDOMIdentifier")] {
        if let value = text(element, name) { node[key] = value }
    }
    if let value = frame(element) { node["frame"] = value }
    if node["role"] as? String == "AXWebArea" {
        let selected = (attribute(element, kAXSelectedTextAttribute) as? String)?.isEmpty == false
        var range = CFRange(location: 0, length: 0)
        if let value = attribute(element, kAXSelectedTextRangeAttribute), CFGetTypeID(value) == AXValueGetTypeID() {
            AXValueGetValue(value as! AXValue, .cfRange, &range)
        }
        node["hasSelection"] = selected || range.length > 0
    }
    if depth < walk.depthLimit, let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement], !children.isEmpty {
        node["children"] = children.compactMap { describe($0, depth: depth + 1, walk: &walk) }
    }
    return node
}
/// One slow AX read waits at most this long (the system default is 6 s).
let axMessagingTimeout: Float = 1.5
/// Overall budget of one tree read, in seconds.
let treeBudget: TimeInterval = 20
func application(_ pid: Int32) -> AXUIElement {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, axMessagingTimeout)
    return app
}
func tree(pid: Int32) -> [String: Any] {
    var walk = Walk(left: 6000, depthLimit: 40, deadline: Date().addingTimeInterval(treeBudget))
    let app = application(pid)
    var out: [String: Any] = ["windows": [], "extras": []]
    if let list = attribute(app, kAXWindowsAttribute) as? [AXUIElement] {
        out["windows"] = list.compactMap { describe($0, depth: 0, walk: &walk) }
    }
    if let extras = attribute(app, "AXExtrasMenuBar") {
        out["extras"] = describe(extras as! AXUIElement, depth: 0, walk: &walk) ?? [:]
    }
    if walk.truncated || Date() >= walk.deadline { out["truncated"] = true }
    return out
}
func find(_ element: AXUIElement, attribute name: String, equals wanted: String, depth: Int, left: inout Int) -> AXUIElement? {
    guard left > 0, depth < 40 else { return nil }
    left -= 1
    if text(element, name) == wanted { return element }
    for child in (attribute(element, kAXChildrenAttribute) as? [AXUIElement]) ?? [] {
        if let hit = find(child, attribute: name, equals: wanted, depth: depth + 1, left: &left) { return hit }
    }
    return nil
}
func press(pid: Int32, by key: String, value: String, within scope: String? = nil) -> Bool {
    var left = 6000
    let app = application(pid)
    let name = key == "title" ? kAXTitleAttribute : key == "subrole" ? kAXSubroleAttribute : kAXIdentifierAttribute
    var roots = (attribute(app, kAXWindowsAttribute) as? [AXUIElement]) ?? []
    if let extras = attribute(app, "AXExtrasMenuBar") { roots.append(extras as! AXUIElement) }
    for root in roots {
        // A scope is the identifier of one control inside the window to press in: other windows are not searched.
        if let scope = scope {
            var probe = 6000
            if find(root, attribute: kAXIdentifierAttribute, equals: scope, depth: 0, left: &probe) == nil { continue }
        }
        if let hit = find(root, attribute: name, equals: value, depth: 0, left: &left) {
            return AXUIElementPerformAction(hit, kAXPressAction as CFString) == .success
        }
    }
    return false
}

// MARK: Input

func post(_ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton = .left, clicks: Int64 = 1) {
    guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button) else {
        fail("cannot create event")
    }
    event.setIntegerValueField(.mouseEventClickState, value: clicks)
    event.flags = []
    event.post(tap: .cghidEventTap)
}
func glide(from: CGPoint, to: CGPoint, seconds: Double, type: CGEventType) {
    let steps = max(2, Int(seconds * 60))
    for step in 1...steps {
        let t = Double(step) / Double(steps)
        post(type, CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t))
        usleep(UInt32(seconds / Double(steps) * 1_000_000))
    }
}
func cursor() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }
func key(_ code: CGKeyCode, flags: CGEventFlags = []) {
    func makeEvent(_ key: CGKeyCode, down: Bool, flags: CGEventFlags) -> CGEvent {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down) else {
            fail("cannot create key event")
        }
        event.flags = flags
        return event
    }

    // Build the whole sequence before pressing Command so a creation failure cannot leave it held.
    let letterDown = makeEvent(code, down: true, flags: flags)
    let letterUp = makeEvent(code, down: false, flags: flags)
    var events = [letterDown, letterUp]
    let shortcut = flags.contains(.maskCommand)
    if shortcut {
        let command: CGKeyCode = 55
        let commandDown = makeEvent(command, down: true, flags: .maskCommand)
        let commandUp = makeEvent(command, down: false, flags: [])
        commandDown.type = .flagsChanged
        commandUp.type = .flagsChanged
        events = [commandDown, letterDown, letterUp, commandUp]
    }
    for event in events {
        event.post(tap: .cghidEventTap)
        usleep(40_000)
    }
    guard shortcut else { return }
    let session = CGEventSource.flagsState(.combinedSessionState)
    guard session.isDisjoint(with: [.maskCommand, .maskControl, .maskAlternate, .maskShift]) else {
        fail("modifier still set after shortcut")
    }
}

// MARK: Display

func modes() -> [[String: Any]] {
    let options = [kCGDisplayShowDuplicateLowResolutionModes as String: true] as CFDictionary
    let list = (CGDisplayCopyAllDisplayModes(CGMainDisplayID(), options) as? [CGDisplayMode]) ?? []
    return list.map { ["width": $0.width, "height": $0.height, "pixelWidth": $0.pixelWidth, "pixelHeight": $0.pixelHeight] }
}
/// The largest mode with the requested point size, preferring more pixels (HiDPI) when offered.
func setMode(width: Int, height: Int) -> Bool {
    let options = [kCGDisplayShowDuplicateLowResolutionModes as String: true] as CFDictionary
    let list = (CGDisplayCopyAllDisplayModes(CGMainDisplayID(), options) as? [CGDisplayMode]) ?? []
    guard let mode = list.filter({ $0.width == width && $0.height == height }).max(by: { $0.pixelWidth < $1.pixelWidth }) else { return false }
    var config: CGDisplayConfigRef?
    guard CGBeginDisplayConfiguration(&config) == .success else { return false }
    CGConfigureDisplayWithDisplayMode(config, CGMainDisplayID(), mode, nil)
    return CGCompleteDisplayConfiguration(config, .permanently) == .success
}

// MARK: Pixels

func bitmap(_ path: String) -> (pixels: [UInt8], width: Int, height: Int) {
    guard let image = NSImage(contentsOfFile: path)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { fail("cannot read image") }
    let width = image.width, height = image.height
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    let drawn: Bool = pixels.withUnsafeMutableBytes { bytes in
        guard let context = CGContext(data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return true
    }
    guard drawn else { fail("cannot draw image") }
    return (pixels, width, height)
}
/// Distinct coarse colours and the share of the most common one: a black or uniform render fails.
/// `red` counts strongly red pixels, which only the critical ring paints on the widget.
func stats(path: String) -> [String: Any] {
    let (pixels, width, height) = bitmap(path)
    var counts: [UInt16: Int] = [:]
    var red = 0
    for index in stride(from: 0, to: pixels.count, by: 4) {
        let bucket = UInt16(pixels[index] >> 4) << 8 | UInt16(pixels[index + 1] >> 4) << 4 | UInt16(pixels[index + 2] >> 4)
        counts[bucket, default: 0] += 1
        if pixels[index] > 170, pixels[index + 1] < 90, pixels[index + 2] < 90 { red += 1 }
    }
    // The Deck's right margin is unpainted by controls. Sample the plate at four heights, away from rounded corners.
    let x = min(width - 1, Int(Double(width) * 0.98))
    let plateLuma = [0.2, 0.4, 0.6, 0.8].map { y -> Double in
        let index = (min(height - 1, Int(Double(height) * y)) * width + x) * 4
        return (0..<3).map { Double(pixels[index + $0]) }.reduce(0, +) / 3
    }.reduce(0, +) / 4
    return ["width": width, "height": height, "colours": counts.count, "red": red, "plateLuma": plateLuma,
            "dominantShare": Double(counts.values.max() ?? 0) / Double(max(1, width * height))]
}
/// Share of pixels whose channels differ by more than 24 of 255. Sizes must match.
func difference(_ first: String, _ second: String) -> [String: Any] {
    let a = bitmap(first), b = bitmap(second)
    guard a.width == b.width, a.height == b.height else { fail("image sizes differ") }
    var changed = 0
    for index in stride(from: 0, to: a.pixels.count, by: 4) {
        if (0..<3).contains(where: { abs(Int(a.pixels[index + $0]) - Int(b.pixels[index + $0])) > 24 }) { changed += 1 }
    }
    return ["changedShare": Double(changed) / Double(max(1, a.width * a.height))]
}
/// What the accessibility system itself reports at a screen point, as VoiceOver's mouse tracking asks.
func hit(x: Double, y: Double) -> [String: Any] {
    var element: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(x), Float(y), &element) == .success, let element else { return [:] }
    return ["id": text(element, kAXIdentifierAttribute) ?? "", "label": text(element, kAXDescriptionAttribute) ?? ""]
}

// #4342. Record only the key's rectangle in the walked app's own window.
// Capture at normal speed and stretch the timestamps on playback.
@available(macOS 14.0, *)
private final class KeyRecording: NSObject, SCStreamOutput {
    let queue = DispatchQueue(label: "walkthrough.usage")
    private let context = CIContext()
    private var frames: [(Double, CGImage)] = []
    private var times: [Double] = []
    private var filming = true

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, let buffer = sample.imageBuffer,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]],
              attachments.first?[.status] as? Int == SCFrameStatus.complete.rawValue else { return }
        let time = sample.presentationTimeStamp.seconds
        times.append(time)
        if filming {
            let image = CIImage(cvPixelBuffer: buffer)
            if let frame = context.createCGImage(image, from: image.extent) { frames.append((time, frame)) }
        }
    }

    func finishMovie(_ directory: URL) {
        queue.sync { filming = false }
        let url = directory.appendingPathComponent("usage-press.png") as CFURL
        guard frames.count >= 3, let movie = CGImageDestinationCreateWithURL(
            url, UTType.png.identifier as CFString, frames.count, nil) else { fail("too few Usage frames") }
        CGImageDestinationSetProperties(movie, [kCGImagePropertyPNGDictionary: [kCGImagePropertyAPNGLoopCount: 0]] as CFDictionary)
        for (i, frame) in frames.enumerated() {
            let duration = i + 1 < frames.count ? (frames[i + 1].0 - frame.0) * 8 : 0.6
            CGImageDestinationAddImage(movie, frame.1,
                [kCGImagePropertyPNGDictionary: [kCGImagePropertyAPNGDelayTime: max(0.02, duration)]] as CFDictionary)
        }
        guard CGImageDestinationFinalize(movie),
              let source = CGImageSourceCreateWithURL(url, nil),
              CGImageSourceGetCount(source) == frames.count else { fail("incomplete Usage recording") }
    }

    func timestamps() -> [Double] { queue.sync { times } }
}

// Mach absolute time units, not nanoseconds (XNU fill_task_rusage); the caller converts.
private func cpuTicks(_ pid: pid_t) -> UInt64 {
    var usage = rusage_info_v4()
    let status = withUnsafeMutablePointer(to: &usage) {
        $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) }
    }
    guard status == 0 else { fail("could not measure Deck CPU") }
    return usage.ri_user_time + usage.ri_system_time
}

@available(macOS 14.0, *)
@MainActor private func recordKeyPress(_ args: [String]) async throws {
    let pid = Int32(number(args[1])), id = CGWindowID(number(args[2]))
    let box = CGRect(x: number(args[3]), y: number(args[4]), width: number(args[5]), height: number(args[6]))
    let directory = URL(fileURLWithPath: args[7])
    // A command-line process has no window-server connection yet, and the window filter below aborts without
    // one (CGS_REQUIRE_INIT). Asking Core Graphics for the main display opens it.
    _ = CGMainDisplayID()
    let content = try await SCShareableContent.current
    guard let window = content.windows.first(where: { $0.windowID == id && $0.owningApplication?.processID == pid }),
          window.frame.contains(box), box.width > 0, box.height > 0 else { fail("Usage is outside the Deck") }
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let config = SCStreamConfiguration()
    config.showsCursor = false
    config.sourceRect = box.insetBy(dx: -4, dy: -4).offsetBy(dx: -window.frame.minX, dy: -window.frame.minY)
    config.width = Int((config.sourceRect.width * CGFloat(filter.pointPixelScale)).rounded())
    config.height = Int((config.sourceRect.height * CGFloat(filter.pointPixelScale)).rounded())
    config.minimumFrameInterval = CMTime(value: 1, timescale: 60)
    config.queueDepth = 6
    func picture(_ state: String) async throws {
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        guard let png = CGImageDestinationCreateWithURL(directory.appendingPathComponent("usage-\(state).png") as CFURL,
                                                       UTType.png.identifier as CFString, 1, nil) else { fail("Usage PNG") }
        CGImageDestinationAddImage(png, image, nil)
        guard CGImageDestinationFinalize(png) else { fail("Usage PNG") }
    }
    let point = CGPoint(x: box.midX, y: box.midY)
    glide(from: cursor(), to: point, seconds: 0.25, type: .mouseMoved)
    let recording = KeyRecording()
    let stream = SCStream(filter: filter, configuration: config, delegate: nil)
    try stream.addStreamOutput(recording, type: .screen, sampleHandlerQueue: recording.queue)
    try await stream.startCapture()
    try await Task.sleep(for: .milliseconds(150))
    try await picture("rest")
    post(.leftMouseDown, point)
    do {
        defer { post(.leftMouseUp, point) }
        try await Task.sleep(for: .milliseconds(180))
        try await picture("held")
    }
    try await Task.sleep(for: .milliseconds(200))
    try await picture("released")
    recording.finishMovie(directory)
    var clicks: [[Double]] = []
    func now() -> Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds }
    for _ in 0..<20 {
        let down = now()
        post(.leftMouseDown, point)
        try await Task.sleep(for: .milliseconds(40))
        post(.leftMouseUp, point)
        clicks.append([down, now()])
        try await Task.sleep(for: .milliseconds(160))
    }
    try await stream.stopCapture()
    try await Task.sleep(for: .seconds(1))
    let start = now(), cpu = cpuTicks(pid)
    try await Task.sleep(for: .seconds(5))
    var timebase = mach_timebase_info_data_t()
    mach_timebase_info(&timebase)
    let cpuSeconds = Double(cpuTicks(pid) - cpu) * Double(timebase.numer) / Double(timebase.denom) / 1e9
    emit(["clicks": clicks, "frames": recording.timestamps(), "idleCPUSeconds": cpuSeconds,
          "idleSeconds": now() - start, "playback": 0.125] as [String: Any])
}

let arguments = Array(CommandLine.arguments.dropFirst())
guard let command = arguments.first else { fail("usage: host|modes|setmode|windows|front|cover|tree|press|move|click|rightclick|down|held|up|key|scroll|stats|diff|hit") }
switch (command, arguments.count) {
case ("recordKeyPress", 8):
    guard #available(macOS 14.0, *) else { fail("Usage recording needs macOS 14") }
    Task { @MainActor in
        do { try await recordKeyPress(arguments); exit(0) }
        catch { fail("Usage recording failed: \(error.localizedDescription)") }
    }
    dispatchMain()
case ("host", 1): emit(host())
case ("windows", 2): emit(windows(pid: Int32(number(arguments[1]))))
case ("front", 2): emit(front(pid: Int32(number(arguments[1]))))
case ("focusFacts", 2): emit(focusFacts(pid: Int32(number(arguments[1]))))
case ("cover", 5):
    let area = CGRect(x: number(arguments[1]), y: number(arguments[2]), width: number(arguments[3]), height: number(arguments[4]))
    MainActor.assumeIsolated { cover(area) }
case ("tree", 2): emit(tree(pid: Int32(number(arguments[1]))))
case ("modes", 1): emit(modes())
case ("setmode", 3): emit(["set": setMode(width: Int(number(arguments[1])), height: Int(number(arguments[2])))])
case ("press", 4), ("press", 5):
    emit(["pressed": press(pid: Int32(number(arguments[1])), by: arguments[2], value: arguments[3], within: arguments.count > 4 ? arguments[4] : nil)])
case ("stats", 2): emit(stats(path: arguments[1]))
case ("diff", 3): emit(difference(arguments[1], arguments[2]))
case ("hit", 3): emit(hit(x: number(arguments[1]), y: number(arguments[2])))
case ("key", 2):
    let keys: [String: (CGKeyCode, CGEventFlags)] = [
        "escape": (53, []), "return": (36, []), "space": (49, []),
        "cmd-a": (0, .maskCommand), "cmd-comma": (43, .maskCommand), "cmd-w": (13, .maskCommand),
    ]
    guard let (code, flags) = keys[arguments[1]] else { fail("unknown key") }
    key(code, flags: flags)
    emit(["key": arguments[1]])
case ("scroll", 2):
    // The Deck takes one detent at 40 CSS pixels. A one-line event can fall below that threshold.
    guard let wheel = ["up": Int32(48), "down": Int32(-48)][arguments[1]],
          let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: wheel, wheel2: 0, wheel3: 0) else {
        fail("cannot create scroll event")
    }
    event.location = cursor()
    event.flags = []
    event.post(tap: .cghidEventTap)
    emit(["scroll": arguments[1]])
case ("move", 3), ("move", 4):
    let target = CGPoint(x: number(arguments[1]), y: number(arguments[2]))
    glide(from: cursor(), to: target, seconds: arguments.count == 4 ? number(arguments[3]) : 0.3, type: .mouseMoved)
    emit(["at": [Double(cursor().x), Double(cursor().y)]])
case ("click", 3), ("rightclick", 3):
    let target = CGPoint(x: number(arguments[1]), y: number(arguments[2]))
    let right = command == "rightclick"
    glide(from: cursor(), to: target, seconds: 0.25, type: .mouseMoved)
    usleep(120_000)
    post(right ? .rightMouseDown : .leftMouseDown, target, right ? .right : .left)
    usleep(60_000)
    post(right ? .rightMouseUp : .leftMouseUp, target, right ? .right : .left)
    emit(["clicked": [Double(target.x), Double(target.y)]])
// A held drag is three calls so the runner can photograph the carried state in between.
case ("down", 3):
    let start = CGPoint(x: number(arguments[1]), y: number(arguments[2]))
    glide(from: cursor(), to: start, seconds: 0.25, type: .mouseMoved)
    usleep(150_000)
    post(.leftMouseDown, start)
    usleep(150_000)
    emit(["down": [Double(start.x), Double(start.y)]])
case ("held", 4):
    let end = CGPoint(x: number(arguments[1]), y: number(arguments[2]))
    glide(from: cursor(), to: end, seconds: number(arguments[3]), type: .leftMouseDragged)
    emit(["held": [Double(end.x), Double(end.y)]])
case ("up", 3):
    // The caller names the point: on a busy Mac the cursor still reports an earlier step of the drag.
    let end = CGPoint(x: number(arguments[1]), y: number(arguments[2]))
    post(.leftMouseUp, end)
    emit(["up": [Double(end.x), Double(end.y)]])
default: fail("bad command")
}
