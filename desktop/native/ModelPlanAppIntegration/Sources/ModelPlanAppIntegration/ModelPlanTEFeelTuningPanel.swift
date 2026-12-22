// SPDX-License-Identifier: MIT
#if DEBUG && !MODELPLAN_E2E_JOURNEY
import AppKit
import ModelPlanCockpitWeb
import ModelPlanTEShell
import SwiftUI

struct TEFeelTuningValues {
    var controls: TEControlParameters
    var feedback: TEFeedbackParameters
}

// The packaged release check looks for this Objective-C class name in the shipped binaries.
@MainActor
@objc(ModelPlanTEFeelTuningPanel)
final class ModelPlanTEFeelTuningPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    init(input: DeckInput) {
        super.init(contentRect: .init(x: 0, y: 0, width: 440, height: 530),
                   styleMask: [.titled, .closable, .utilityWindow, .nonactivatingPanel], backing: .buffered, defer: false)
        title = "TE Feel Tuning"
        identifier = CockpitWindowController.debugFeelTuningIdentifier
        isReleasedWhenClosed = false
        contentView = NSHostingView(rootView: TEFeelTuningView(
            defaults: input.feelTuningDefaults,
            apply: { [weak input] values, sound in input?.applyFeelTuning(values, previewSound: sound) }
        ))
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func close() {
        parent?.removeChildWindow(self)
        super.close()
    }

    func show(for parent: NSWindow) {
        if !isVisible {
            if self.parent !== parent {
                self.parent?.removeChildWindow(self)
                level = parent.level
                parent.addChildWindow(self, ordered: .above)
            }
            if let screen = parent.screen?.visibleFrame {
                let right = parent.frame.maxX + 12
                let x = right + frame.width <= screen.maxX ? right : max(screen.minX, parent.frame.minX - frame.width - 12)
                let y = min(screen.maxY, max(screen.minY + frame.height, parent.frame.maxY))
                setFrameTopLeftPoint(.init(x: x, y: y))
            }
        }
        orderFront(nil)
    }
}

@MainActor
private struct TEFeelTuningView: View {
    private struct Field: Identifiable {
        let label: String
        let id: String
        let path: WritableKeyPath<TEFeelTuningValues, Double>
        let range: ClosedRange<Double>
        var step: Double = 1
    }

    private let fields: [Field] = [
        .init(label: "Knob drag start (pt)", id: "knobAddendum.values.dragStartPt", path: \.controls.knob.dragStartPt, range: 1...20),
        .init(label: "Knob detent change (fraction)", id: "knobAddendum.values.changeAtDetents", path: \.controls.knob.changeAt, range: 0.51...0.90, step: 0.01),
        .init(label: "Knob comparison hold (ms)", id: "knobAddendum.values.abHoldMs", path: \.controls.knob.abHoldMs, range: 50...1000),
        .init(label: "Knob keyboard repeat (ms)", id: "knobAddendum.values.keyRepeatMinMs", path: \.controls.knob.keyRepeatMinMs, range: 20...500),
        .init(label: "Smooth wheel first step (pt)", id: "knobAddendum.values.wheelFirstPt", path: \.controls.knob.scrollFirstPt, range: 4...200),
        .init(label: "Smooth wheel next step (pt)", id: "knobAddendum.values.wheelNextPt", path: \.controls.knob.scrollNextPt, range: 4...300),
        .init(label: "Smooth wheel minimum gap (ms)", id: "knobAddendum.values.wheelGapMs", path: \.controls.knob.scrollGapMs, range: 0...500),
        .init(label: "Smooth wheel noise floor (pt)", id: "knobAddendum.values.wheelNoisePt", path: \.controls.knob.scrollNoisePt, range: 0...12),
        .init(label: "Smooth wheel idle reset (ms)", id: "knobAddendum.values.wheelIdleMs", path: \.controls.knob.scrollIdleMs, range: 20...600),
        .init(label: "Key minimum hold (ms)", id: "tok26.press.minHoldFromDown", path: \.controls.press.minHoldFromDownMs, range: 0...400),
        .init(label: "Knob settle motion (ms)", id: "knobAddendum.values.snapMs", path: \.controls.knob.settleMs, range: 10...500),
        .init(label: "Knob end-stop motion (ms)", id: "knobAddendum.values.stopMs", path: \.controls.knob.endStopMs, range: 10...600),
        .init(label: "Lever adjacent-detent motion (ms)", id: "tok26.slider.adj", path: \.controls.lever.adjacentMs, range: 10...600),
        .init(label: "Knob haptic merge (ms)", id: "knobAddendum.values.hapticMergeMs", path: \.controls.knob.hapticMergeMs, range: 0...400),
        .init(label: "Feedback haptic coalescing (ms)", id: "feedback.haptic.coalesceMs", path: \.feedback.hapticCoalesceMs, range: 0...400),
        .init(label: "Sound release conflict (ms)", id: "feedback.sound.releaseConflictMs", path: \.feedback.releaseConflictMs, range: 0...200),
        .init(label: "Sound start budget (ms)", id: "feedback.sound.startBudgetMs", path: \.feedback.startBudgetMs, range: 0...100),
    ]
    let defaults: TEFeelTuningValues
    let apply: @MainActor (TEFeelTuningValues, Bool) -> Void
    @State private var values: TEFeelTuningValues
    @State private var previewSound = false

    init(defaults: TEFeelTuningValues, apply: @escaping @MainActor (TEFeelTuningValues, Bool) -> Void) {
        self.defaults = defaults
        self.apply = apply
        _values = State(initialValue: defaults)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(fields) { field in
                        let value = Binding(get: { values[keyPath: field.path] },
                                            set: { update(field, to: $0) })
                        HStack {
                            Text(field.label).frame(width: 204, alignment: .leading)
                            Slider(value: value, in: field.range, step: field.step)
                                .accessibilityLabel(Text(field.label))
                            Text(format(value.wrappedValue)).monospacedDigit().frame(width: 42, alignment: .trailing)
                        }
                    }
                    Toggle("Preview key sounds", isOn: Binding(
                        get: { previewSound }, set: { enabled in
                            previewSound = enabled
                            apply(values, enabled)
                        }
                    ))
                }
            }
            Divider()
            ScrollView {
                Text(changes.isEmpty ? "No changes" : changes)
                    .font(.system(.body, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(height: 75)
            HStack {
                Button("Reset") {
                    values = defaults
                    previewSound = false
                    apply(defaults, false)
                }
                Spacer()
                Button("Copy Changes") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(changes, forType: .string)
                }
                .disabled(changes.isEmpty)
            }
        }
        .padding()
        .frame(width: 440, height: 530)
    }

    private func update(_ field: Field, to value: Double) {
        values[keyPath: field.path] = value
        if field.path == \.controls.knob.changeAt {
            values.controls.knob.backAt = value == defaults.controls.knob.changeAt ? defaults.controls.knob.backAt : 1 - value
        }
        apply(values, previewSound)
    }

    private var changes: String {
        var lines = fields.compactMap { field -> String? in
            let value = values[keyPath: field.path]
            guard value != defaults[keyPath: field.path] else { return nil }
            return "\(field.id) = \(format(value))"
        }
        if values.controls.knob.backAt != defaults.controls.knob.backAt {
            lines.append("knobAddendum.values.backAtDetents = \(format(values.controls.knob.backAt))")
        }
        if previewSound { lines.append("previewKeySounds = true") }
        return lines.joined(separator: "\n")
    }

    private func format(_ value: Double) -> String {
        value.formatted(.number.precision(.fractionLength(0...2)).locale(Locale(identifier: "en_US_POSIX")))
    }
}
#endif
