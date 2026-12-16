// SPDX-License-Identifier: MIT
import Foundation
import QuartzCore

/// W3: the frame-transition choice and the rack's single animation clock.
@MainActor final class CockpitWindowAnimation {
  enum LayoutTransition: Equatable {
    case shutter, deferredTopDrop, relayout, immediate

    static func choose(current: CGRect, destination: CGRect, shutter: Bool, animated: Bool,
                       reduceMotion: Bool, visible: @autoclosure () -> Bool, entering: Bool) -> Self {
      let bottomMoves = abs(current.minY - destination.minY) >= 0.5 || abs(current.minX - destination.minX) >= 0.5
      let canMoveShutter = shutter && !reduceMotion && visible() && !entering && current.width == destination.width
      if canMoveShutter && bottomMoves { return .shutter }
      if canMoveShutter && destination.height < current.height { return .deferredTopDrop }
      return animated ? .relayout : .immediate
    }
  }

  private struct Motion {
    let start: TimeInterval
    let duration: TimeInterval
    let step: @MainActor (CGFloat) -> Void
    let done: @MainActor () -> Void
  }

  private var motion: Motion?
  private var timer: Timer?
  private var clock: TimeInterval = 0
  var isMoving: Bool { motion != nil }

  func beginMotion(at now: TimeInterval, duration: TimeInterval,
                   step: @escaping @MainActor (CGFloat) -> Void, done: @escaping @MainActor () -> Void) {
    motion = Motion(start: now, duration: max(0.001, duration), step: step, done: done)
    step(0)
  }

  func cancelMotion() { motion = nil }

  func enterManualClock(at now: TimeInterval) {
    stopTimer()
    clock = now
  }

  func ensureTimer(manual: Bool, tick: @escaping @MainActor @Sendable () -> Void) {
    guard timer == nil, !manual else { return }
    clock = CACurrentMediaTime()
    let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { _ in MainActor.assumeIsolated { tick() } }
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  func stopTimer() {
    timer?.invalidate()
    timer = nil
  }

  func elapsed(at now: TimeInterval) -> TimeInterval {
    let dt = now - clock
    clock = now
    return dt
  }

  /// A step can synchronously change the current motion. Only its own completion can clear it.
  func stepMotion(at now: TimeInterval) -> Bool {
    guard let current = motion else { return false }
    let t = CGFloat(min(1, (now - current.start) / current.duration))
    current.step(t)
    if t >= 1, motion?.start == current.start {
      motion = nil
      current.done()
    }
    return true
  }
}
