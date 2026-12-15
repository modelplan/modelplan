// SPDX-License-Identifier: MIT
import Foundation

/// The fidelity harness's scenario list (#1798, D815/D843), exported from desktop/tests/cockpit/fidelity/scenarios.mjs
/// to ModelPlanTEShell/fidelity/scenarios.json by tools/export-fidelity-scenarios.mjs (a unit test keeps them equal).
public struct TEFidelityScenarioFile: Decodable, Sendable {
  public var frameTimes: [Double]
  public var scenarios: [TEFidelityScenario]
}

public struct TEFidelityScenario: Decodable, Sendable {
  public var id: String
  public var fixture: String
  public var title: String
  public var steps: [TEFidelityStep]
  public var range: String?
  public var restIsResult: Bool?
}

public struct TEFidelityStep: Decodable, Sendable {
  public var op: String
  public var label: String?
  public var part: String?
  public var ms: Double?
  public var dx: Double?
  public var dy: Double?
  public var steps: Int?
  public var button: String?
  public var at: Double?
  public var frame: Bool?
}

/// The control layer's part of the harness's canonical trace (harness.mjs trace()): which keys show pressed, the knob's
/// compared level ("view"), the time band position ("tape"), plus the parts that acted so far.
public struct TEControlTrace: Codable, Equatable, Sendable {
  /// Every key part of te-proto-diff-parts.json, and "knob" for the orange cap.
  public var pressed: [String: Bool]
  /// The knob's shown level (L … MAX); nil while the knob is locked (no admitted model).
  public var view: String?
  /// The time band is not a control of this layer (D759, its own row): always nil here.
  public var tape: Double?
  /// Parts that activated, in order, since the scenario started.
  public var activations: [String]

  public init(pressed: [String: Bool], view: String?, tape: Double? = nil, activations: [String]) {
    self.pressed = pressed
    self.view = view
    self.tape = tape
    self.activations = activations
  }
}

public struct TEControlScenarioResult: Equatable, Sendable {
  public var id: String
  /// False when the scenario drives something outside the control layer; reason says what.
  public var covered: Bool
  public var reason: String?
  /// Trace labels in scenario order.
  public var labels: [String]
  public var traces: [String: TEControlTrace]
}

/// Replays the fidelity scenarios on the native control state machines with an injected clock: the same steps and time
/// points as the browser harness, so native traces line up with the prototype and web-skin traces (D843). Positions are
/// part-local (the knob's centre, a key's centre); the harness presses parts at their centre, as harness.mjs does.
public final class TEControlScenarioRunner {
  /// The key parts of desktop/cockpit/tools/te-proto-diff-parts.json, in that file's order.
  public static let keyParts = [
    "key-range-today", "key-range-7d", "key-range-30d", "key-close", "key-all", "key-sub-1", "key-sub-2", "key-sub-3",
    "key-sub-4", "key-alert", "key-next", "key-page-quota", "key-page-usage", "key-page-where", "key-page-models",
    "key-model-1", "key-model-2", "key-model-3", "key-model-more",
  ]
  /// Scenario operations that drive the time band, which this layer does not own.
  public static let bandOps: Set<String> = ["tapeDown", "tapeTo"]
  /// The real level of every fixture's selected model (the prototype's GLM-5.4 sits on High, fixtures.mjs).
  public static let fixtureReal: TEEffortLevel = .high

  /// How a key part presses (D26 §7.1): 收起 is a commit on release, every other key changes the view at press-down.
  /// The key family only sets travel times, which the trace does not record (the layout file of P2-12 owns them).
  public static func control(forPart part: String) -> TEPressControl? {
    guard keyParts.contains(part) else { return nil }
    let kind: TEPressKind
    if part.hasPrefix("key-sub-") { kind = .dark } else if part.hasPrefix("key-model-") { kind = .model } else { kind = .grey }
    return TEPressControl(id: part, kind: kind, activation: part == "key-close" ? .onRelease : .onPress)
  }

  /// A key's nominal half size for slide-off checks (no scenario moves on a key; the hosted layer uses the layout file).
  static let keyHalf = TEPoint(24, 18)

  public let params: TEControlParameters

  public init(params: TEControlParameters = .d26) {
    self.params = params
  }

  public func run(_ scenario: TEFidelityScenario) -> TEControlScenarioResult {
    if let op = scenario.steps.first(where: { TEControlScenarioRunner.bandOps.contains($0.op) })?.op {
      return TEControlScenarioResult(id: scenario.id, covered: false,
                                     reason: "drives the time band (\(op)), which is not a P2-16 control", labels: [], traces: [:])
    }
    let clock = TEManualClock()
    let press = TEPressMachine(params: params.press, clock: clock)
    let knob = TEKnobMachine(real: TEControlScenarioRunner.fixtureReal, enabled: scenario.fixture != "pending-consent",
                             params: params, clock: clock)
    var activations: [String] = []
    var held: String?
    var cursor = TEPoint.zero
    var labels: [String] = []
    var traces: [String: TEControlTrace] = [:]
    let pointerId = 1

    func pollAll() {
      press.poll()
      knob.poll()
    }
    func advance(_ ms: Double) {
      let target = clock.nowMs + ms
      while true {
        let due = [press.nextDeadlineMs, knob.nextDeadlineMs].compactMap { $0 }.filter { $0 > clock.nowMs && $0 <= target }
        guard let next = due.min() else { break }
        clock.set(next)
        pollAll()
      }
      clock.set(target)
      pollAll()
    }
    func record(_ events: [TEPressEvent]) {
      for case let .activated(id) in events { activations.append(id) }
    }
    func outside(_ p: TEPoint) -> Double {
      let h = TEControlScenarioRunner.keyHalf
      let ox = Swift.max(0, abs(p.x) - h.x), oy = Swift.max(0, abs(p.y) - h.y)
      return TEPoint(ox, oy).length
    }
    func button(_ s: TEFidelityStep) -> TEPointerButton {
      switch s.button ?? "left" {
      case "left": return .primary
      case "right": return .secondary
      default: return .other
      }
    }
    func down(_ part: String, _ b: TEPointerButton) -> String? {
      cursor = .zero
      if part == "knob" {
        _ = knob.pointerDown(at: cursor, button: b, pointerId: pointerId)
        return "knob"
      }
      if let c = TEControlScenarioRunner.control(forPart: part) {
        record(press.pointerDown(c, button: b, pointerId: pointerId, at: cursor))
        return part
      }
      return nil
    }
    func up(_ b: TEPointerButton) {
      guard let part = held else { return }
      held = nil
      if part == "knob" {
        _ = knob.pointerUp(pointerId: pointerId, insideTarget: cursor.length <= params.knob.rimOuterRadiusPt)
      } else {
        record(press.pointerUp(pointerId: pointerId, button: b, outsideDistance: outside(cursor)))
      }
    }

    for step in scenario.steps {
      switch step.op {
      case "trace":
        let label = step.label ?? "step\(labels.count)"
        var pressed: [String: Bool] = [:]
        for id in TEControlScenarioRunner.keyParts { pressed[id] = press.isPressed(id) }
        pressed["knob"] = knob.capPressed
        labels.append(label)
        traces[label] = TEControlTrace(pressed: pressed, view: knob.enabled ? knob.shown.code : nil, activations: activations)
      case "down":
        held = step.part.flatMap { down($0, button(step)) }
      case "up":
        up(button(step))
      case "click":
        held = step.part.flatMap { down($0, button(step)) }
        up(button(step))
      case "cancel":
        if held == "knob" { _ = knob.cancel(.pointerCancel, pointerId: pointerId) } else { record(press.cancel(.pointerCancel, pointerId: pointerId)) }
        held = nil
      case "moveBy":
        let from = cursor, to = TEPoint(cursor.x + (step.dx ?? 0), cursor.y + (step.dy ?? 0))
        let n = Swift.max(1, step.steps ?? 4)   // Playwright mouse.move steps (harness default 4)
        for i in 1...n {
          let t = Double(i) / Double(n)
          cursor = TEPoint(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t)
          if held == "knob" {
            _ = knob.pointerMove(to: cursor, pointerId: pointerId)
          } else if held != nil {
            record(press.pointerMove(pointerId: pointerId, to: cursor, outsideDistance: outside(cursor)))
          }
          pollAll()
        }
      case "advance":
        advance(step.ms ?? 0)
      default:
        return TEControlScenarioResult(id: scenario.id, covered: false, reason: "unknown operation \(step.op)", labels: [], traces: [:])
      }
      if step.op != "advance" { pollAll() }
    }
    return TEControlScenarioResult(id: scenario.id, covered: true, reason: nil, labels: labels, traces: traces)
  }
}
