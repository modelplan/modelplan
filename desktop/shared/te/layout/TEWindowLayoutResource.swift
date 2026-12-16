// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanResourceLookup

public enum TEWindowLayoutResource {
    public static var deckURL: URL? { ResourceLookup.file("ModelPlanTEWindowLayout", path: "deck.layout.json", module: .module) }
    public static var url: URL? { ResourceLookup.file("ModelPlanTEWindowLayout", path: "windows.layout.json", module: .module) }
}
