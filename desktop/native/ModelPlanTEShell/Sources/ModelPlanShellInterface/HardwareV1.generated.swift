// SPDX-License-Identifier: MIT
// Generated from schema/te-hardware/v1/hardware.schema.json. Do not edit.

import Foundation

public enum HardwareTier: String, Codable, Equatable, Sendable {
  case l = "L"
  case m = "M"
  case h = "H"
  case xh = "XH"
  case max = "MAX"
  case unmarked = "UNMARKED"
}

public struct HardwareKnobStop: Codable, Equatable, Sendable {
  public let tier: HardwareTier?
  public let label: String?
  public let angle: Double

  public init(
    tier: HardwareTier? = nil,
    label: String? = nil,
    angle: Double
  ) {
    self.tier = tier
    self.label = label
    self.angle = angle
  }
}

public struct HardwareKnobLadder: Codable, Equatable, Sendable {
  public let stops: [HardwareKnobStop]
  public let currentIndex: Int?
  public let previewIndex: Int?

  public init(
    stops: [HardwareKnobStop],
    currentIndex: Int? = nil,
    previewIndex: Int? = nil
  ) {
    self.stops = stops
    self.currentIndex = currentIndex
    self.previewIndex = previewIndex
  }
}

public enum HardwareCancelReason: String, Codable, Equatable, Sendable {
  case pointerCancel
  case lostCapture
  case windowResignedKey
  case formChanged
  case systemSleep
  case controlRemoved
  case controlDisabled
  case escape
  case slidOff
  case travelled
  case releasedOutside
  case disabled
  case objectChanged
  case wrongButton
  case superseded
}

public enum HardwareDragMode: String, Codable, Equatable, Sendable {
  case rim
  case capCentre
}

public enum HardwareDragPhase: String, Codable, Equatable, Sendable {
  case began
  case changed
  case ended
  case cancelled
}

public enum HardwareScrollSource: String, Codable, Equatable, Sendable {
  case wheel
  case trackpad
}

public enum HardwareHoldPhase: String, Codable, Equatable, Sendable {
  case started
  case ended
}

public enum HardwareStepDirection: String, Codable, Equatable, Sendable {
  case increase
  case decrease
}

public enum HardwareSliderPhase: String, Codable, Equatable, Sendable {
  case detentCrossed
  case committed
}

public enum HardwareModifier: String, Codable, Equatable, Sendable {
  case meta
  case shift
  case control
  case alt
}

public enum HardwareFocusDirection: String, Codable, Equatable, Sendable {
  case next
  case prev
}

public enum HardwareLampState: String, Codable, Equatable, Sendable {
  case off
  case white
  case orange
}

public struct HardwareCommit: Codable, Equatable, Sendable {
  public let partId: String
  public let pointerGen: Int

  public init(
    partId: String,
    pointerGen: Int
  ) {
    self.partId = partId
    self.pointerGen = pointerGen
  }
}

public struct HardwareCancel: Codable, Equatable, Sendable {
  public let partId: String
  public let pointerGen: Int
  public let reason: HardwareCancelReason

  public init(
    partId: String,
    pointerGen: Int,
    reason: HardwareCancelReason
  ) {
    self.partId = partId
    self.pointerGen = pointerGen
    self.reason = reason
  }
}

public struct HardwareKnobStep: Codable, Equatable, Sendable {
  public let partId: String
  public let ladderIndex: Int?
  public let tier: HardwareTier

  public init(
    partId: String,
    ladderIndex: Int? = nil,
    tier: HardwareTier
  ) {
    self.partId = partId
    self.ladderIndex = ladderIndex
    self.tier = tier
  }
}

public struct HardwareKnobDrag: Codable, Equatable, Sendable {
  public let partId: String
  public let pointerGen: Int
  public let mode: HardwareDragMode
  public let phase: HardwareDragPhase
  public let ladderIndex: Int?
  public let tier: HardwareTier?

  public init(
    partId: String,
    pointerGen: Int,
    mode: HardwareDragMode,
    phase: HardwareDragPhase,
    ladderIndex: Int? = nil,
    tier: HardwareTier? = nil
  ) {
    self.partId = partId
    self.pointerGen = pointerGen
    self.mode = mode
    self.phase = phase
    self.ladderIndex = ladderIndex
    self.tier = tier
  }
}

public struct HardwareKnobScroll: Codable, Equatable, Sendable {
  public let partId: String
  public let source: HardwareScrollSource
  public let ladderIndex: Int?
  public let tier: HardwareTier

  public init(
    partId: String,
    source: HardwareScrollSource,
    ladderIndex: Int? = nil,
    tier: HardwareTier
  ) {
    self.partId = partId
    self.source = source
    self.ladderIndex = ladderIndex
    self.tier = tier
  }
}

public enum HardwareTapeScrollPhase: String, Codable, Equatable, Sendable {
  case began
  case changed
  case ended
  case momentum
  case wheel
}

public struct HardwareTapeScroll: Codable, Equatable, Sendable {
  public let phase: HardwareTapeScrollPhase
  public let x: Int
  public let y: Int
  public let delta: Int

  public init(
    phase: HardwareTapeScrollPhase,
    x: Int,
    y: Int,
    delta: Int
  ) {
    self.phase = phase
    self.x = x
    self.y = y
    self.delta = delta
  }
}

public struct HardwareKnobHold: Codable, Equatable, Sendable {
  public let partId: String
  public let phase: HardwareHoldPhase

  public init(
    partId: String,
    phase: HardwareHoldPhase
  ) {
    self.partId = partId
    self.phase = phase
  }
}

public struct HardwareKnobPreviewExit: Codable, Equatable, Sendable {
  public let partId: String

  public init(
    partId: String
  ) {
    self.partId = partId
  }
}

public struct HardwareKnobEndStop: Codable, Equatable, Sendable {
  public let partId: String
  public let direction: HardwareStepDirection

  public init(
    partId: String,
    direction: HardwareStepDirection
  ) {
    self.partId = partId
    self.direction = direction
  }
}

public struct HardwareSlider: Codable, Equatable, Sendable {
  public let partId: String
  public let phase: HardwareSliderPhase
  public let position: Int

  public init(
    partId: String,
    phase: HardwareSliderPhase,
    position: Int
  ) {
    self.partId = partId
    self.phase = phase
    self.position = position
  }
}

public struct HardwareKey: Codable, Equatable, Sendable {
  public let key: String
  public let code: String
  public let modifiers: [HardwareModifier]
  public let isRepeat: Bool

  public init(
    key: String,
    code: String,
    modifiers: [HardwareModifier],
    isRepeat: Bool
  ) {
    self.key = key
    self.code = code
    self.modifiers = modifiers
    self.isRepeat = isRepeat
  }
}

public struct HardwareFocusChanged: Codable, Equatable, Sendable {
  public let partId: String?

  public init(
    partId: String? = nil
  ) {
    self.partId = partId
  }
}

public struct HardwareLockedKeyHint: Codable, Equatable, Sendable {
  public let partId: String

  public init(
    partId: String
  ) {
    self.partId = partId
  }
}

public enum HardwareKnobFace: String, Codable, Equatable, Sendable {
  case knob
  case button
}

public enum HardwareLaunchDisplayState: String, Codable, Equatable, Sendable {
  case normal
  case preparing
  case waiting
  case three
  case two
  case one
  case skip
  case back
}

public struct HardwareLaunchDisplay: Codable, Equatable, Sendable {
  public let display: HardwareLaunchDisplayState

  public init(
    display: HardwareLaunchDisplayState
  ) {
    self.display = display
  }
}

public enum HardwareInputEvent: Codable, Equatable, Sendable {
  case commit(HardwareCommit)
  case cancel(HardwareCancel)
  case knobStep(HardwareKnobStep)
  case knobDrag(HardwareKnobDrag)
  case knobScroll(HardwareKnobScroll)
  case tapeScroll(HardwareTapeScroll)
  case knobHold(HardwareKnobHold)
  case knobPreviewExit(HardwareKnobPreviewExit)
  case knobEndStop(HardwareKnobEndStop)
  case slider(HardwareSlider)
  case key(HardwareKey)
  case focusChanged(HardwareFocusChanged)
  case lockedKeyHint(HardwareLockedKeyHint)
  case launchDisplay(HardwareLaunchDisplay)

  private enum CodingKeys: String, CodingKey { case kind }
  private enum Kind: String, Codable { case commit, cancel, knobStep, knobDrag, knobScroll, tapeScroll, knobHold, knobPreviewExit, knobEndStop, slider, key, focusChanged, lockedKeyHint, launchDisplay }

  public init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: CodingKeys.self)
    switch try fields.decode(Kind.self, forKey: .kind) {
    case .commit: self = .commit(try HardwareCommit(from: decoder))
    case .cancel: self = .cancel(try HardwareCancel(from: decoder))
    case .knobStep: self = .knobStep(try HardwareKnobStep(from: decoder))
    case .knobDrag: self = .knobDrag(try HardwareKnobDrag(from: decoder))
    case .knobScroll: self = .knobScroll(try HardwareKnobScroll(from: decoder))
    case .tapeScroll: self = .tapeScroll(try HardwareTapeScroll(from: decoder))
    case .knobHold: self = .knobHold(try HardwareKnobHold(from: decoder))
    case .knobPreviewExit: self = .knobPreviewExit(try HardwareKnobPreviewExit(from: decoder))
    case .knobEndStop: self = .knobEndStop(try HardwareKnobEndStop(from: decoder))
    case .slider: self = .slider(try HardwareSlider(from: decoder))
    case .key: self = .key(try HardwareKey(from: decoder))
    case .focusChanged: self = .focusChanged(try HardwareFocusChanged(from: decoder))
    case .lockedKeyHint: self = .lockedKeyHint(try HardwareLockedKeyHint(from: decoder))
    case .launchDisplay: self = .launchDisplay(try HardwareLaunchDisplay(from: decoder))
    }
  }

  public func encode(to encoder: Encoder) throws {
    var fields = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case let .commit(payload):
      try fields.encode(Kind.commit, forKey: .kind)
      try payload.encode(to: encoder)
    case let .cancel(payload):
      try fields.encode(Kind.cancel, forKey: .kind)
      try payload.encode(to: encoder)
    case let .knobStep(payload):
      try fields.encode(Kind.knobStep, forKey: .kind)
      try payload.encode(to: encoder)
    case let .knobDrag(payload):
      try fields.encode(Kind.knobDrag, forKey: .kind)
      try payload.encode(to: encoder)
    case let .knobScroll(payload):
      try fields.encode(Kind.knobScroll, forKey: .kind)
      try payload.encode(to: encoder)
    case let .tapeScroll(payload):
      try fields.encode(Kind.tapeScroll, forKey: .kind)
      try payload.encode(to: encoder)
    case let .knobHold(payload):
      try fields.encode(Kind.knobHold, forKey: .kind)
      try payload.encode(to: encoder)
    case let .knobPreviewExit(payload):
      try fields.encode(Kind.knobPreviewExit, forKey: .kind)
      try payload.encode(to: encoder)
    case let .knobEndStop(payload):
      try fields.encode(Kind.knobEndStop, forKey: .kind)
      try payload.encode(to: encoder)
    case let .slider(payload):
      try fields.encode(Kind.slider, forKey: .kind)
      try payload.encode(to: encoder)
    case let .key(payload):
      try fields.encode(Kind.key, forKey: .kind)
      try payload.encode(to: encoder)
    case let .focusChanged(payload):
      try fields.encode(Kind.focusChanged, forKey: .kind)
      try payload.encode(to: encoder)
    case let .lockedKeyHint(payload):
      try fields.encode(Kind.lockedKeyHint, forKey: .kind)
      try payload.encode(to: encoder)
    case let .launchDisplay(payload):
      try fields.encode(Kind.launchDisplay, forKey: .kind)
      try payload.encode(to: encoder)
    }
  }
}

public struct HardwareFocusExit: Codable, Equatable, Sendable {
  public let partId: String
  public let direction: HardwareFocusDirection

  public init(
    partId: String,
    direction: HardwareFocusDirection
  ) {
    self.partId = partId
    self.direction = direction
  }
}

public struct HardwareFocusRequest: Codable, Equatable, Sendable {
  public let partId: String

  public init(
    partId: String
  ) {
    self.partId = partId
  }
}

public enum HardwareFocus: Codable, Equatable, Sendable {
  case focusExit(HardwareFocusExit)
  case focusRequest(HardwareFocusRequest)

  private enum CodingKeys: String, CodingKey { case kind }
  private enum Kind: String, Codable { case focusExit, focusRequest }

  public init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: CodingKeys.self)
    switch try fields.decode(Kind.self, forKey: .kind) {
    case .focusExit: self = .focusExit(try HardwareFocusExit(from: decoder))
    case .focusRequest: self = .focusRequest(try HardwareFocusRequest(from: decoder))
    }
  }

  public func encode(to encoder: Encoder) throws {
    var fields = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case let .focusExit(payload):
      try fields.encode(Kind.focusExit, forKey: .kind)
      try payload.encode(to: encoder)
    case let .focusRequest(payload):
      try fields.encode(Kind.focusRequest, forKey: .kind)
      try payload.encode(to: encoder)
    }
  }
}

public struct HardwareLamp: Codable, Equatable, Sendable {
  public let partId: String
  public let state: HardwareLampState
  public let breathing: Bool?

  public init(
    partId: String,
    state: HardwareLampState,
    breathing: Bool? = nil
  ) {
    self.partId = partId
    self.state = state
    self.breathing = breathing
  }
}

public struct HardwareDisabledPart: Codable, Equatable, Sendable {
  public let partId: String
  public let reason: String

  public init(
    partId: String,
    reason: String
  ) {
    self.partId = partId
    self.reason = reason
  }
}

public struct HardwareLegend: Codable, Equatable, Sendable {
  public let partId: String
  public let text: String?
  public let detail: String?
  public let icon: String?
  public let recommended: Bool?
  public let dimmed: Bool?

  public init(
    partId: String,
    text: String? = nil,
    detail: String? = nil,
    icon: String? = nil,
    recommended: Bool? = nil,
    dimmed: Bool? = nil
  ) {
    self.partId = partId
    self.text = text
    self.detail = detail
    self.icon = icon
    self.recommended = recommended
    self.dimmed = dimmed
  }
}

public struct HardwareInput: Codable, Equatable, Sendable {
  public let context: String
  public let viewRevision: Int
  public let event: HardwareInputEvent

  public init(
    context: String,
    viewRevision: Int,
    event: HardwareInputEvent
  ) {
    self.context = context
    self.viewRevision = viewRevision
    self.event = event
  }
}

public struct HardwareTourRect: Codable, Equatable, Sendable {
  public let x: Int
  public let y: Int
  public let width: Int
  public let height: Int

  public init(
    x: Int,
    y: Int,
    width: Int,
    height: Int
  ) {
    self.x = x
    self.y = y
    self.width = width
    self.height = height
  }
}

public struct HardwareTour: Codable, Equatable, Sendable {
  public let step: Int
  public let rect: HardwareTourRect
  public let lockReason: String
  public let lockedParts: [String]

  public init(
    step: Int,
    rect: HardwareTourRect,
    lockReason: String,
    lockedParts: [String]
  ) {
    self.step = step
    self.rect = rect
    self.lockReason = lockReason
    self.lockedParts = lockedParts
  }
}

public struct HardwareInputLock: Codable, Equatable, Sendable {
  public let reason: String
  public let allowedParts: [String]?

  public init(
    reason: String,
    allowedParts: [String]? = nil
  ) {
    self.reason = reason
    self.allowedParts = allowedParts
  }
}

public struct HardwareFrame: Codable, Equatable, Sendable {
  public let context: String
  public let viewRevision: Int
  public let lamps: [HardwareLamp]
  public let disabled: [HardwareDisabledPart]
  public let legends: [HardwareLegend]?
  public let knobLadder: HardwareKnobLadder?
  public let currentTier: HardwareTier?
  public let previewTier: HardwareTier?
  public let recommendedTier: HardwareTier?
  public let fallbackTier: HardwareTier?
  public let knobFace: HardwareKnobFace?
  public let sliderPosition: Int?
  public let sliderPreview: Int?
  public let a11ySummary: String
  public let focus: HardwareFocus?
  public let inputLock: HardwareInputLock?
  public let tour: HardwareTour?

  public init(
    context: String,
    viewRevision: Int,
    lamps: [HardwareLamp],
    disabled: [HardwareDisabledPart],
    legends: [HardwareLegend]? = nil,
    knobLadder: HardwareKnobLadder? = nil,
    currentTier: HardwareTier? = nil,
    previewTier: HardwareTier? = nil,
    recommendedTier: HardwareTier? = nil,
    fallbackTier: HardwareTier? = nil,
    knobFace: HardwareKnobFace? = nil,
    sliderPosition: Int? = nil,
    sliderPreview: Int? = nil,
    a11ySummary: String,
    focus: HardwareFocus? = nil,
    inputLock: HardwareInputLock? = nil,
    tour: HardwareTour? = nil
  ) {
    self.context = context
    self.viewRevision = viewRevision
    self.lamps = lamps
    self.disabled = disabled
    self.legends = legends
    self.knobLadder = knobLadder
    self.currentTier = currentTier
    self.previewTier = previewTier
    self.recommendedTier = recommendedTier
    self.fallbackTier = fallbackTier
    self.knobFace = knobFace
    self.sliderPosition = sliderPosition
    self.sliderPreview = sliderPreview
    self.a11ySummary = a11ySummary
    self.focus = focus
    self.inputLock = inputLock
    self.tour = tour
  }
}
