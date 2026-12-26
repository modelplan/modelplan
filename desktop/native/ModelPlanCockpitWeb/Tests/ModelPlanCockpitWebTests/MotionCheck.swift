// SPDX-License-Identifier: MIT
import Foundation

/// #3376: a test that polls a running motion cannot see it while the main thread is held. A hold as long as the motion
/// leaves only the frames before and after it, which looks like a jump. So every sample carries its time, and a try with
/// no sample in between counts as a jump only when no gap between two samples was as long as the motion; otherwise the
/// same motion is measured again, at most `maximumTries` times. Only a try with a sample in between passes.
/// ModelPlanAppIntegration's tests hold the same file.
struct MotionCheck {
  enum Verdict: Equatable { case moved, jumped, held }
  static let maximumTries = 3
  let motion: Duration
  private(set) var verdicts: [Verdict] = []
  private var gaps: [[Duration]] = []

  init(motion seconds: TimeInterval) { motion = .seconds(seconds) }
  /// True until a try decides: before the first one, and after a held one while tries are left.
  var needsATry: Bool { verdicts.isEmpty || (verdicts.last == .held && verdicts.count < Self.maximumTries) }
  /// The next try is a repeat: the caller puts the motion's start state back first.
  var isRepeat: Bool { !verdicts.isEmpty }
  var passed: Bool { verdicts.last == .moved }

  /// One try: whether a sample lay in between, and the times of all its samples, in order.
  mutating func record(between: Bool, at times: [ContinuousClock.Instant]) {
    let measured = zip(times, times.dropFirst()).map { $0.duration(to: $1) }
    gaps.append(measured)
    verdicts.append(between ? .moved : measured.allSatisfy({ $0 < motion }) ? .jumped : .held)
  }

  /// For the failure message: every try's verdict, its longest gap and all the gaps between its samples.
  var report: String {
    func milliseconds(_ duration: Duration) -> Int { Int((duration / Duration.milliseconds(1)).rounded()) }
    let tries = zip(verdicts, gaps).enumerated().map { index, seen in
      "try \(index + 1) \(seen.0), longest gap \(milliseconds(seen.1.max() ?? .zero)) ms, gaps \(seen.1.map(milliseconds))"
    }
    return "motion of \(milliseconds(motion)) ms; " + tries.joined(separator: "; ")
  }
}
