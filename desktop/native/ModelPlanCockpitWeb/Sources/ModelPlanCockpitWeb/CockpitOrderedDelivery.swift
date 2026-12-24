// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanEngineClient

enum CockpitDeliveryResult { case accepted, missing, rejected, failed }

extension DeliveryTrace.DisplayReceipt {
  /// The page call for this display ended. An accepted call leaves the receipt waiting for the rendered acknowledgement.
  func delivered(_ result: CockpitDeliveryResult) {
    switch result {
    case .accepted: break
    case .rejected: abandoned(.rejected)
    case .missing, .failed: abandoned(.failed)
    }
  }
}

/// Serializes one page's outbound calls across invalidations. An old in-flight
/// call must finish before newer work starts; its completion cannot affect the new epoch.
@MainActor final class CockpitOrderedDelivery<Message> {
  typealias Completion = (CockpitDeliveryResult) -> Void
  private struct Job {
    let message: Message, coalesce: String?, isCurrent: () -> Bool, completed: Completion
    let lapsed: ((CockpitDeliveryResult?) -> Void)?
  }
  private let capacity: Int, deliver: (Message, @escaping Completion) -> Void
  private var queued: [Job] = [], active: Job?
  private var generation: UInt64 = 0, serial: UInt64 = 0
  /// G3-116: calls the page completed as accepted, counted whether or not the message was still current then. A
  /// replaced display still proves the page is alive and working through its queue.
  private(set) var acceptedCount: UInt64 = 0
  /// Recovery contract: every call the page completed (accepted, refused, or answered without a bridge) is an answer
  /// from it, current or not, so it proves the page alive. A failed call may mean the process went, so it is not one.
  private let answered: (() -> Void)?
  init(capacity: Int = 32, answered: (() -> Void)? = nil, deliver: @escaping (Message, @escaping Completion) -> Void) {
    self.capacity = capacity; self.answered = answered; self.deliver = deliver
  }
  /// G3-86: `coalesce` names a whole-state message (shell, untriggered appearance; recovery step 3 adds display, tick
  /// and visibility): a newer one replaces a queued older one, at the back, so host sequence order is kept. The active
  /// call is never replaced, so each kind has at most one call in flight and one waiting. A full queue first drops
  /// queued work that is no longer current; only then is the message refused.
  /// `admitted` runs once the message has its slot, before any delivery starts. An admitted message then ends in at
  /// most one of `completed` or `lapsed`: `lapsed(nil)` when it is discarded undelivered (replaced, no longer current or
  /// invalidated), `lapsed(result)` when the page answered a call that was no longer current. A
  /// call the page never answers ends in neither.
  @discardableResult func submit(_ message: Message, coalesce: String? = nil, isCurrent: @escaping () -> Bool,
                                  admitted: (() -> Void)? = nil, lapsed: ((CockpitDeliveryResult?) -> Void)? = nil,
                                  completed: @escaping Completion) -> Bool {
    guard capacity > 0 else { return false }
    if let coalesce { discardQueued { $0.coalesce == coalesce } }
    if !hasRoom { discardQueued { !$0.isCurrent() } }
    guard hasRoom else { return false }
    queued.append(Job(message: message, coalesce: coalesce, isCurrent: isCurrent, completed: completed, lapsed: lapsed))
    admitted?()
    pump(); return true
  }
  private func discardQueued(_ matches: (Job) -> Bool) {
    let discarded = queued.filter(matches)
    guard !discarded.isEmpty else { return }
    queued.removeAll(where: matches)
    for job in discarded { job.lapsed?(nil) }
  }
  private var hasRoom: Bool { queued.count + (active == nil ? 0 : 1) < capacity }
  /// Calls admitted and not yet completed, the active one included.
  var outstanding: Int { queued.count + (active == nil ? 0 : 1) }
  func invalidate() {
    generation &+= 1; discardQueued { _ in true }
  }
  private func pump() {
    guard active == nil else { return }
    while !queued.isEmpty {
      let job = queued.removeFirst()
      guard job.isCurrent() else { job.lapsed?(nil); continue }
      active = job; serial &+= 1
      let epoch = generation, token = serial
      deliver(job.message) { [weak self] result in
        guard let self, self.serial == token, let current = self.active else { return }
        self.active = nil; self.serial &+= 1
        if result == .accepted { self.acceptedCount &+= 1 }
        if result != .failed { self.answered?() }
        if self.generation == epoch && current.isCurrent() { current.completed(result) }
        else { current.lapsed?(result) }
        self.pump()
      }
      return
    }
  }
}
