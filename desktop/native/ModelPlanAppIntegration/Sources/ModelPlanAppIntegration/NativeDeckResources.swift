// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanShellInterface
import ModelPlanTEShell
import ModelPlanTEWindowLayout

/// P2-26: everything the native deck draws with, read and checked before the window takes the deck. A neutral package
/// has none of it and a damaged one may lack a part. Then the window keeps the web shell: never an empty deck, and
/// never one that loses its artwork at the next change of theme.
@MainActor struct NativeDeckResources {
    enum Failure: Error { case layout, scene, mark, font, device, shader }
    let layout: ShellLayout
    let surface: ShellLayout.Surface
    let marks: [String: NSImage]
    private let day: TEShellScene, night: TEShellScene

    init(main: Bundle = .main) throws {
        guard let url = TEWindowLayoutResource.deckURL(main: main), let data = try? Data(contentsOf: url),
              let layout = try? ShellLayout.decode(data),
              let surface = layout.surfaces.first(where: { $0.id == "range-lever" }) else { throw Failure.layout }
        func scene(_ theme: String) throws -> TEShellScene {
            guard let scene = try? TEShellScene.bundled(theme, main: main), scene.theme == theme,
                  (try? scene.checkDrawable()) != nil
            else { throw Failure.scene }
            return scene
        }
        self.layout = layout
        self.surface = surface
        day = try scene("silver")
        night = try scene("black")
        guard let points = surface.parts.first(where: { $0.id == "wordmark-logo" }).flatMap({ Int(exactly: $0.rect.w) }),
              let silver = TEShellView.brandMark("silver", points: points, main: main),
              let black = TEShellView.brandMark("black", points: points, main: main)
        else { throw Failure.mark }
        marks = ["silver": silver, "black": black]
    }

    func scene(_ theme: CockpitAppearance.Theme) -> TEShellScene { theme == .night ? night : day }
}
