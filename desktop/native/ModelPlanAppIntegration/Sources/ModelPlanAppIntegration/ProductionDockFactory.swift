// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanDock
import ModelPlanPrimitives
import ModelPlanOfficialDock

/// D57/D321: which visuals a packaged app carries. `package-neutral.sh` writes `ModelPlanEdition`; a package
/// built from source is `neutral` and ships no reserved Dock artwork. Outside a package (tests, `swift run`)
/// there is no key and the official appearance stays the default, as before.
public enum ProductionEdition: String, Sendable {
    case official, neutral
    public static func from(info: [String: Any]?) -> ProductionEdition {
        (info?["ModelPlanEdition"] as? String) == ProductionEdition.neutral.rawValue ? .neutral : .official
    }
    public static var current: ProductionEdition { from(info: Bundle.main.infoDictionary) }
}

/// Production always uses the existing native interactive controller/panel path.
/// Official material stays external; missing official input never silently becomes community.
@MainActor public enum ProductionDockFactory {
    public enum WiringError: Error { case missingAppearance }
    /// Archived Rocket renderers for fixture and visual-reference tooling.
    public static func appearance(for edition: ProductionEdition) -> StaticDockPreviewHost.Appearance? {
        edition == .official ? T2ProductionAppearance().apply : nil
    }
    public static func community(createsNativePanels: Bool = true,
                                 nativeEnvironment: (@MainActor () -> DockEdgeEnvironment)? = nil,
                                 elapsedClock: (() -> TimeInterval)? = nil,
                                 edgeScheduling: (any DockEdgeScheduling)? = nil,
                                 currentDate: @escaping @MainActor () -> Date = { Date() },
                                 edition: ProductionEdition = .current) -> StaticDockPreviewHost {
        StaticDockPreviewHost(currentDate: currentDate, createsNativePanels: createsNativePanels,
            prepareDetachedAlternateAppearances: true, sliverParameters: .widgetStrip, nativeEnvironment: nativeEnvironment,
            elapsedClock: elapsedClock, edgeScheduling: edgeScheduling, purpose: .production, usesTEWidget: true)
    }

    public static func rocketReference(createsNativePanels: Bool = false,
                                       nativeEnvironment: (@MainActor () -> DockEdgeEnvironment)? = nil,
                                       currentDate: @escaping @MainActor () -> Date = { Date() }) -> StaticDockPreviewHost {
        let host = StaticDockPreviewHost(appearance: appearance(for: .official), currentDate: currentDate,
            createsNativePanels: createsNativePanels, prepareDetachedAlternateAppearances: true,
            nativeEnvironment: nativeEnvironment, purpose: .selfTest)
        do { host.installWorkingEffects(pool: EffectResourcePool(), provider: try T2FlameFrameProvider.bundled()) }
        catch { host.recordWorkingEffectFailure(error) }
        return host
    }
    public static func official(appearance: StaticDockPreviewHost.Appearance?) throws -> StaticDockPreviewHost {
        guard let appearance else { throw WiringError.missingAppearance }
        return StaticDockPreviewHost(purpose: .production, appearance: appearance)
    }
}
