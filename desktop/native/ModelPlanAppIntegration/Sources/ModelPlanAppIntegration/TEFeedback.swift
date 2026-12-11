// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb

/// D696 / spec 4 (TE motion table): the page's physical moments answered natively. A knob detent gets the system
/// haptic (.alignment, real Mac only) and, when 按键声音 is on, the "嗒" tick; a key press gets only the key sound.
/// Sounds are off by default. Sound samples and haptic strength are tuned on a real Mac (spec 8 item 3, 待真机).
enum TEFeedbackSound: String, Equatable, CaseIterable {
    case tick, key
    /// The macOS system sounds used until the tuned samples land (待真机).
    var systemName: String { self == .tick ? "Tink" : "Pop" }
    /// Quiet: these are mechanical clicks, not alerts.
    static let volume: Float = 0.25
}

struct TEFeedbackPolicy: Equatable {
    var haptics: Bool
    var keySound: Bool
    /// A fast spin sends detents faster than the 140 ms detent motion; at most one answer per kind every 30 ms.
    static let minimumGapMs: UInt64 = 30

    struct Answer: Equatable { var haptic: Bool; var sound: TEFeedbackSound? }
    func answer(_ kind: CockpitFeel) -> Answer {
        switch kind {
        case .detent: return Answer(haptic: haptics, sound: keySound ? .tick : nil)
        case .press: return Answer(haptic: false, sound: keySound ? .key : nil)
        }
    }
}

@MainActor final class TEFeedback {
    /// The TE skin is on and the app is not terminating: every other skin gets nothing.
    var enabled: @MainActor () -> Bool
    var policy: @MainActor () -> TEFeedbackPolicy
    var now: @MainActor () -> UInt64
    var performHaptic: @MainActor () -> Void = {
        NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
    }
    var playSound: @MainActor (TEFeedbackSound) -> Void = { sound in
        guard let value = NSSound(named: sound.systemName)?.copy() as? NSSound else { return }
        value.volume = TEFeedbackSound.volume
        value.play()
    }
    private var last: [CockpitFeel: UInt64] = [:]

    init(enabled: @escaping @MainActor () -> Bool, policy: @escaping @MainActor () -> TEFeedbackPolicy,
         now: @escaping @MainActor () -> UInt64 = { DispatchTime.now().uptimeNanoseconds / 1_000_000 }) {
        self.enabled = enabled; self.policy = policy; self.now = now
    }

    /// Returns what was played (for checks).
    @discardableResult func play(_ kind: CockpitFeel) -> TEFeedbackPolicy.Answer? {
        guard enabled() else { return nil }
        let at = now()
        if let previous = last[kind], at >= previous, at - previous < TEFeedbackPolicy.minimumGapMs { return nil }
        last[kind] = at
        let answer = policy().answer(kind)
        if answer.haptic { performHaptic() }
        if let sound = answer.sound { playSound(sound) }
        return answer
    }
}

/// D696 / spec 4 启动自检: only at app launch. Each surface (the Deck, the widget) plays it at most once per process, and
/// only when its first presentation is within `window` of the launch; never with Reduce Motion (prototype selfTest20),
/// never before onboarding is done, never when 启动自检 is off.
struct TELaunchSelfTest {
    enum Surface: String, CaseIterable { case deck, widget }
    static let windowMs: UInt64 = 10_000
    let launchedAtMs: UInt64
    private(set) var played: Set<Surface> = []
    init(launchedAtMs: UInt64) { self.launchedAtMs = launchedAtMs }

    mutating func shouldPlay(_ surface: Surface, atMs now: UInt64, enabled: Bool, reduceMotion: Bool, onboarded: Bool) -> Bool {
        guard !played.contains(surface) else { return false }
        // The first presentation decides: one that is not a launch presentation spends the chance too.
        played.insert(surface)
        guard enabled, !reduceMotion, onboarded, now >= launchedAtMs, now - launchedAtMs <= Self.windowMs else { return false }
        return true
    }
}
