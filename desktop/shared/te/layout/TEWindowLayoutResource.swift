// SPDX-License-Identifier: MIT
import Foundation

public enum TEWindowLayoutResource {
    public static var deckURL: URL? { Bundle.module.url(forResource: "deck.layout", withExtension: "json") }
    public static var url: URL? { Bundle.module.url(forResource: "windows.layout", withExtension: "json") }
}
