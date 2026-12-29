// SPDX-License-Identifier: MIT
import Foundation

/// Every number the native control state machines use (D843: one parameter table for all timings, curves and thresholds).
///
/// REPLACE WITH THE GENERATED TABLE: this file stands in for the shared parameter table of P2-11 (D833), which has not
/// landed. The values are copied from the frozen D26 prototype (`window.TOK26` r9, D845) and the
/// adopted knob addendum (D839, b14-owner-99). When P2-11 lands, the generated table replaces this file; the state
/// machines read only `TEControlParameters`, so nothing else changes. Values marked † are first native tuning values
/// (addendum §1: tuned on a real Mac, not measured yet).
public struct TEControlParameters: Equatable, Sendable {
  /// The frozen D26 values.
  public static let d26 = TEControlParameters()

  public var press = Press()
  public var knob = Knob()
  public var lever = Lever()

  public init() {}

  /// Keys, plates and the knob cap: press, release, cancel (D26 §7.1, merged spec 三·2 and 四).
  public struct Press: Equatable, Sendable {
    /// The pressed look lasts at least this long, counted from press-down (not from reaching the bottom). TOK26 press.minHoldFromDown
    public var minHoldFromDownMs: Double = 80
    /// A commit-on-release control is cancelled once the pointer is this far outside its target (D26 §7.1: 滑出 2 px 也算取消).
    public var slideOutPt: Double = 2
    /// Plates and Quota Gauge tiles also cancel after this much travel from the press point. TOK26 commit.slopPx
    public var commitSlopPt: Double = 6
    /// Press-down and rebound durations per key family (ms). TOK26 press.{grey,dark,light,model,knob}
    public var travel: [TEPressKind: TEPressTravel] = [
      .grey: TEPressTravel(downMs: 52, upMs: 108),
      .dark: TEPressTravel(downMs: 58, upMs: 126),
      .light: TEPressTravel(downMs: 60, upMs: 120),
      .model: TEPressTravel(downMs: 64, upMs: 134),
      .knob: TEPressTravel(downMs: 72, upMs: 146),
    ]
    public init() {}
  }

  /// The tier knob (addendum b14-owner-99 §1–2, D26 §7.1 旋钮 / 按住比较). Angles: 12 o'clock is 0°, clockwise positive.
  public struct Knob: Equatable, Sendable {
    /// One level per 60° of rim rotation; L…MAX sit at −120°, −60°, 0°, 60°, 120°.
    public var degreesPerLevel: Double = 60
    /// Leave the selected level's centre by this share of a level to change (33.6° rim, 14.56 pt cap-centre drag) †.
    public var changeAt: Double = 0.56
    /// The way back over the same boundary: retreat to this share (26.4°, 11.44 pt); 1 − changeAt, so 7.2° of hysteresis.
    public var backAt: Double = 0.44
    /// Cap-centre vertical drag: one level per this many pt (up raises). TOK26 knob.stepPx
    public var capPtPerLevel: Double = 26
    /// A press this far or more from the centre (up to rimOuterRadiusPt) drags around the rim; nearer is a cap-centre drag †.
    public var rimInnerRadiusPt: Double = 12
    /// The knob's hit radius (hole 36 pt).
    public var rimOuterRadiusPt: Double = 36
    /// A press becomes a drag once the pointer has been this far from the press point †. TOK26 knob.dragPx
    public var dragStartPt: Double = 4
    /// Rim drag: inside this radius (or a step passing it) the angle freezes … †
    public var centreFreezeRadiusPt: Double = 6
    /// … and resumes from the pointer's new angle once it is this far out again †.
    public var centreResumeRadiusPt: Double = 10
    /// Pushing on past a hard stop by this much (rim degrees; cap drag 6.24 pt) counts as hitting it †.
    public var endStopPushDegrees: Double = 14.4
    /// The white line gives this much outward and comes back over endStopMs (one end-stop bounce) †. TOK26 knob.stopDeg / stop
    public var endStopKickDegrees: Double = 3
    public var endStopMs: Double = 130
    /// Release snaps the line onto the selected level in settleMs, or at once when within settleSnapDegrees †. TOK26 knob.pointer
    public var settleMs: Double = 116
    public var settleSnapDegrees: Double = 1
    /// Holding still this long on a preview shows the current level (A/B) †. TOK26 knob.abHold
    public var abHoldMs: Double = 260
    /// Continuous scroll (trackpad, smooth wheel): first level after 36 pt, then every 112 pt, at least 155 ms apart; noise
    /// under 2 pt ignored; 150 ms idle resets †. TOK26 knob.wheelFirst / wheelNext / wheelGap / wheelIdle
    public var scrollFirstPt: Double = 36
    public var scrollNextPt: Double = 112
    public var scrollGapMs: Double = 155
    public var scrollIdleMs: Double = 150
    public var scrollNoisePt: Double = 2
    /// Keyboard auto-repeat steps at most every 125 ms (8 levels a second). TOK26 knob.kbdMin
    public var keyRepeatMinMs: Double = 125
    /// Haptics inside this window merge into one (a multi-level jump, a detent next to an end stop). TOK26 knob.hapticMin
    public var hapticMergeMs: Double = 80
    /// Resting on the current level keeps the comparison this long, then the preview ends (prototype setView).
    public var previewKeepOnCurrentMs: Double = 4000
    /// Settle easing cubic-bezier(.2,.84,.3,1) (addendum §1.5: monotonic, no second swing).
    public var settleCurve = TECubicBezier(0.2, 0.84, 0.3, 1)
    /// End-stop bounce easing. TOK26 curve.stop
    public var endStopCurve = TECubicBezier(0.22, 0.7, 0.32, 1)
    public init() {}

    public var minAngle: Double { -2 * degreesPerLevel }
    public var maxAngle: Double { 2 * degreesPerLevel }
    public func angle(of level: TEEffortLevel) -> Double {
      if case .unmarked(_, _, let angle) = level { return angle }
      return Double(level.rawValue - 2) * degreesPerLevel
    }
    /// Cap-centre drag: degrees per pt of vertical travel.
    public var degreesPerCapPt: Double { degreesPerLevel / capPtPerLevel }
  }

  /// The time-range lever (D26 §7.1 时间拨杆; TOK26 slider).
  public struct Lever: Equatable, Sendable {
    public var positions: Int = 3
    /// Dragging: the lever's level changes once the handle is more than this share of a detent from it …
    public var changeAt: Double = 0.55
    /// … so the way back changes below this share (1 − changeAt).
    public var backAt: Double = 0.45
    /// A press becomes a drag after this much horizontal travel.
    public var dragStartPt: Double = 3
    /// Settle time: under shortBelow detents to go 96 ms, one detent 148 ms, two detents 182 ms.
    public var shortMs: Double = 96
    public var adjacentMs: Double = 148
    public var twoMs: Double = 182
    public var shortBelow: Double = 0.6
    /// The last part of the settle seats at most this many pt (no visible overshoot).
    public var seatPt: Double = 0.35
    /// Detent pitch in pt (top row A: 68).
    public var pitchPt: Double = 80
    public init() {}
  }
}

public enum TEPressKind: String, CaseIterable, Sendable {
  case grey, dark, light, model, knob
}

public struct TEPressTravel: Equatable, Sendable {
  public var downMs: Double
  public var upMs: Double
  public init(downMs: Double, upMs: Double) {
    self.downMs = downMs
    self.upMs = upMs
  }
}
