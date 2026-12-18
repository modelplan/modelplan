// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanResourceLookup

public enum TEWindowLayoutResource {
    public static var deckURL: URL? { deckURL(main: .main) }
    public static var url: URL? { url(main: .main) }

    public static func deckURL(main: Bundle) -> URL? {
        ResourceLookup.file("ModelPlanTEWindowLayout", path: "deck.layout.json", appURL: main.bundleURL, module: .module)
    }

    public static func url(main: Bundle) -> URL? {
        ResourceLookup.file("ModelPlanTEWindowLayout", path: "windows.layout.json", appURL: main.bundleURL, module: .module)
    }
}
