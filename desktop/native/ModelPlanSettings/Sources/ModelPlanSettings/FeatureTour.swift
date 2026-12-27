// SPDX-License-Identifier: MIT
import Foundation

// D641 (feature-tour-1208, option A): a three-step first-run tour. Pure state and text only: the overlay,
// the anchors and the Help map entry live in the app layer and consume this model.

/// Raw values are persisted. The effort sliders keep their original identifier.
public enum TourStep: Int, CaseIterable, Codable, Sendable {
    case launchButton = 1, attachOrFloat, effortSliders = 4
    public var number: Int { Self.allCases.firstIndex(of: self)! + 1 }
    /// The one-time hints a seen step marks as seen, and a skipped step hands back (design 4.3 rule 12).
    public var hintKinds: [FirstUseHintKind] {
        switch self {
        case .launchButton: return [.ignition]
        case .attachOrFloat: return [.detach, .putBack]
        case .effortSliders: return [.trial]
        }
    }
    static func owning(_ kind: FirstUseHintKind) -> TourStep? { allCases.first { $0.hintKinds.contains(kind) } }
}
public enum TourPhase: String, Codable, Sendable { case notStarted, running, done, skipped }

/// The single stored tour state, kept inside the help-hint preferences so one reset clears both.
public struct TourProgress: Codable, Equatable, Sendable {
    public internal(set) var phase: TourPhase
    /// The current step while running; the next step to show when the tour is resumed.
    public internal(set) var step: TourStep
    public internal(set) var completed: Set<TourStep>
    /// How often the cockpit closed under a running tour; the second one ends it (rule 9).
    public internal(set) var interruptions: Int
    public init(phase: TourPhase = .notStarted, step: TourStep = .launchButton, completed: Set<TourStep> = [], interruptions: Int = 0) {
        self.phase = phase; self.step = step; self.completed = completed; self.interruptions = max(0, min(2, interruptions))
    }
    public var isRunning: Bool { phase == .running }
    public var isFinished: Bool { phase == .done || phase == .skipped }

    private enum CodingKeys: CodingKey { case phase, step, completed, interruptions }
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let current = try values.decode(Int.self, forKey: .step)
        var taught = try values.decode(Set<Int>.self, forKey: .completed)
        // Resume the retired third step at the sliders without crediting them as taught.
        taught.remove(3)
        self.init(phase: try values.decode(TourPhase.self, forKey: .phase),
                  step: current == 3 ? .effortSliders : try Self.storedStep(current),
                  completed: Set(try taught.map(Self.storedStep)),
                  interruptions: try values.decode(Int.self, forKey: .interruptions))
    }
    private static func storedStep(_ value: Int) throws -> TourStep {
        guard let step = TourStep(rawValue: value) else {
            throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "Unknown tour step"))
        }
        return step
    }
}

public extension FirstUseHintPreferences {
    /// v1MinimalHints: a tour-owned hint is offered only after the tour ended without teaching its step.
    func tourEnablesHint(_ kind: FirstUseHintKind) -> Bool {
        guard let step = TourStep.owning(kind) else { return false }
        return tour.isFinished && !tour.completed.contains(step)
    }
    mutating func startTour() {
        guard tour.phase == .notStarted else { return }
        tour = .init(phase: .running)
    }
    /// Replay from the Help map: always from step 1; hints already taught stay seen.
    mutating func restartTour() { tour = .init(phase: .running, completed: tour.completed) }
    /// Next / Done / the user doing the step: marks the step's hints seen and moves on.
    mutating func completeTourStep() {
        guard tour.phase == .running else { return }
        let step = tour.step
        tour.completed.insert(step)
        for kind in step.hintKinds { mark(kind) }
        if step.number < TourStep.allCases.count { tour.step = TourStep.allCases[step.number] }
        else { tour.phase = .done }
    }
    /// Skip (invite or running tour) and Esc.
    mutating func skipTour() {
        guard tour.phase == .notStarted || tour.phase == .running else { return }
        tour.phase = .skipped
    }
    /// The cockpit closed or another window took over: stop on this step once, end on the second time.
    mutating func interruptTour() {
        guard tour.phase == .running else { return }
        tour.interruptions += 1
        if tour.interruptions >= 2 { tour.phase = .skipped }
    }
}

/// Conditions under which the invite (A0) may appear, design 4.1.
public struct TourGate: Equatable, Sendable {
    public var cockpitEntryAvailable = false, hasSubscription = false, widgetFirstShown = false
    public var captureReady = false, helpMapVisible = false, dragging = false
    public init() {}
    public func inviteDue(_ preferences: FirstUseHintPreferences) -> Bool {
        preferences.tour.phase == .notStarted && cockpitEntryAvailable && hasSubscription && widgetFirstShown
            && captureReady && !helpMapVisible && !dragging
    }
}

public enum TourEvent: Equatable, Sendable {
    case start, skip, escape, next, openItForMe, cockpitOpened, cockpitClosed, replay
}
public enum TourEffect: Equatable, Sendable { case openCockpit }

public struct TourSession: Equatable, Sendable {
    public init() {}
    @discardableResult
    public mutating func handle(_ event: TourEvent, preferences: inout FirstUseHintPreferences) -> TourEffect? {
        switch event {
        case .start: preferences.startTour()
        case .replay: preferences.restartTour()
        case .skip, .escape: preferences.skipTour()
        case .cockpitClosed: preferences.interruptTour()
        default: break
        }
        guard preferences.tour.isRunning else { return nil }
        let step = preferences.tour.step
        switch (event, step) {
        case (.cockpitOpened, .launchButton): preferences.completeTourStep()
        case (.openItForMe, .launchButton): preferences.completeTourStep(); return .openCockpit
        case (.next, .attachOrFloat), (.next, .effortSliders): preferences.completeTourStep()
        default: break
        }
        return nil
    }
}

public struct TourCircle: Equatable, Sendable {
    public enum Anchor: Equatable, Sendable { case launchButton, menuBarIcon, floatKey, firstEffortSliderCap }
    public let anchor: Anchor
    /// At most one solid circle per step; a second entry point is dashed (rule 1).
    public let dashed: Bool
}
public struct TourContext: Equatable, Sendable {
    /// Step 1: the Quota Gauges are switched off, so the menu bar icon is the pointer.
    public var gaugesOff = false
    /// Step 2: the cockpit is currently floating as a window.
    public var floating = false
    public init() {}
}
public struct TourBubble: Equatable, Sendable {
    public let step: TourStep, count: Int
    public let title: SettingsText, body: SettingsText, footnote: SettingsText?
    public let primary: SettingsText, secondary: SettingsText?
    public let circles: [TourCircle]
    public var skip: SettingsText { TourText.skipTour }
}

public enum TourText {
    public static let inviteTitle = SettingsText("The Quota Bar are here", "额度条在这里")
    public static let inviteBody = SettingsText("Each circle is a subscription; the number is what is left. Take half a minute to meet 3 hidden controls?",
                                                "每个圆圈是一个订阅，数字是剩余额度。花半分钟认识 3 个藏起来的操作？")
    public static let startTour = SettingsText("Start tour ›", "开始导览 ›"), skipInvite = SettingsText("Skip", "跳过")
    public static let skipTour = SettingsText("Skip tour", "跳过导览"), replayTour = SettingsText("Replay tour ›", "重看导览 ›")
    public static let next = SettingsText("Next ›", "下一步 ›"), done = SettingsText("Done", "完成")
    public static let openItForMe = SettingsText("Open it for me ›", "替我打开 ›")
    public static let keyboardRow = SettingsText("⌘1–⌘5 switch page · T switches range · ⌥← ⌥→ flip subscription",
                                                 "⌘1–⌘5 换页 · T 换时间段 · ⌥← ⌥→ 翻订阅")

    public static func bubble(_ step: TourStep, _ c: TourContext = .init()) -> TourBubble {
        let n = TourStep.allCases.count
        switch step {
        case .launchButton:
            return .init(step: step, count: n,
                title: c.gaugesOff ? SettingsText("Click the menu bar icon to open the Deck", "点菜单栏图标打开完整面板")
                                   : SettingsText("The red Launch button opens the Deck", "红色启动键打开完整面板"),
                body: c.gaugesOff ? SettingsText("Try it. Right-click the icon for the menu.", "按一下试试。右键图标是菜单。")
                                  : SettingsText("Try it. The ModelPlan menu bar icon opens it too; right-click the icon for the menu.",
                                                 "按一下试试。菜单栏的 ModelPlan 图标也能打开；右键图标是菜单。"),
                footnote: nil, primary: openItForMe, secondary: nil,
                circles: c.gaugesOff ? [.init(anchor: .menuBarIcon, dashed: false)]
                                     : [.init(anchor: .launchButton, dashed: false), .init(anchor: .menuBarIcon, dashed: true)])
        case .attachOrFloat:
            return .init(step: step, count: n,
                title: SettingsText("The Deck is attached to the menu bar", "完整面板贴在菜单栏"),
                body: c.floating
                    ? SettingsText("Press ↙ or drag it back to the menu bar icon to attach it again.", "按 ↙ 或拖回菜单栏图标即可贴回菜单栏。")
                    : SettingsText("Click elsewhere and it closes. Drag the title strip or press ↗ to float it as a window; press ↙ to attach it again.",
                                   "点别处会自动收起。拖标题条或按 ↗ 改成独立窗口；按 ↙ 贴回菜单栏。"),
                footnote: nil, primary: next, secondary: nil,
                circles: [.init(anchor: .floatKey, dashed: false), .init(anchor: .menuBarIcon, dashed: true)])
        case .effortSliders:
            return .init(step: step, count: n,
                title: SettingsText("Each effort slider is a model", "每根档位推杆是一个模型"),
                body: SettingsText("Drag it to another effort to try it; the big screen compares cost and ability, and tool settings stay unchanged. ★ is the recommended effort.",
                                   "拖到别的档位试算，大屏比较成本和能力，不改工具设置。★ 是推荐档位。"),
                footnote: SettingsText("Hold ⌥ for help any time · Right-click the menu bar icon › Help… to replay the tour",
                                       "按住 ⌥ 随时看说明 · 菜单栏图标右键 › 帮助… 可重看导览"),
                primary: done, secondary: nil, circles: [.init(anchor: .firstEffortSliderCap, dashed: false)])
        }
    }
}
