// SPDX-License-Identifier: MIT
import Foundation
import QuartzCore

/// A single clock for window moves, stopped as soon as the window settles.
@MainActor final class CockpitWindowAnimation {
  private struct Motion {
    let start: TimeInterval
    let duration: TimeInterval
    let step: @MainActor (CGFloat) -> Void
    let done: @MainActor () -> Void
  }

  private var motion: Motion?
  private var timer: Timer?
  var isMoving: Bool { motion != nil }

  #if MODELPLAN_TEST_ONLY_SPI
  var verificationMotionTiming: (start: TimeInterval, duration: TimeInterval)? {
    motion.map { ($0.start, $0.duration) }
  }
  #endif

  func beginMotion(at now: TimeInterval, duration: TimeInterval,
                   step: @escaping @MainActor (CGFloat) -> Void, done: @escaping @MainActor () -> Void) {
    motion = Motion(start: now, duration: max(0.001, duration), step: step, done: done)
    step(0)
  }

  func cancelMotion() { motion = nil }

  func completeMotion() {
    guard let current = motion else { return }
    motion = nil
    stopTimer()
    current.step(1)
    current.done()
  }

  func ensureTimer(tick: @escaping @MainActor @Sendable () -> Void) {
    guard timer == nil else { return }
    let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { _ in MainActor.assumeIsolated { tick() } }
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  func stopTimer() {
    timer?.invalidate()
    timer = nil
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

@MainActor extension CockpitWindowController {
  func runMotion(_ duration: TimeInterval, step: @escaping @MainActor (CGFloat) -> Void, done: @escaping @MainActor () -> Void) {
    animation.beginMotion(at: CACurrentMediaTime(), duration: duration, step: step, done: done)
    animation.ensureTimer { [weak self] in self?.motionTick() }
  }

  func motionTick() {
    guard animation.stepMotion(at: CACurrentMediaTime()), !animation.isMoving else { return }
    animation.stopTimer()
    moveDeckLight()
  }

  /// A drag or another command ends the previous move before starting its own. A detach ended short of its landing
  /// stands where it stopped, so no later layout takes it on to the landing.
  func finishMotion() {
    guard animation.isMoving else { return }
    if arriving {
      animation.completeMotion()
      return
    }
    let wasReturningHome = returningHome
    stopMotion()
    if wasReturningHome { latch() }
    else if shellSession.detached, let window { stand(at: window.frame) }
    moveDeckLight()
  }

  func stopMotion() {
    if let activeArrival, activeArrival.closing {
      self.activeArrival = nil
      activeArrival.plan.finished?()
    } else if arriving {
      animation.completeMotion()
    }
    animation.cancelMotion()
    animation.stopTimer()
    returningHome = false
  }
}

/// D187: detach downwards, then towards the centre if the space below is too short.
enum CockpitDetachLanding {
  static func frame(home: CGRect, visible: CGRect) -> CGRect {
    let direction: CGFloat = home.midX < visible.midX ? 1 : -1
    let down = home.offsetBy(dx: 0, dy: -56)
    if visible.contains(down) { return down }
    let side = home.offsetBy(dx: direction * 56, dy: 0)
    if visible.contains(side) { return side }
    return CockpitScreenSelection.clamp(home.offsetBy(dx: direction * 41, dy: 0), into: visible)
  }
}
