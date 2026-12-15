// SPDX-License-Identifier: MIT
import Foundation

public struct TELayout: Sendable {
  public struct Rect: Decodable, Sendable, Equatable {
    public let x: Double
    public let y: Double
    public let w: Double
    public let h: Double

    fileprivate var right: Double { x + w }
    fileprivate var bottom: Double { y + h }

    fileprivate func overlaps(_ other: Rect) -> Bool {
      x < other.right && other.x < right && y < other.bottom && other.y < bottom
    }
  }

  public struct Part: Decodable, Sendable {
    public enum Kind: String, Decodable, Sendable {
      case mark, lcd, key, knob, lever
    }

    public let id: String
    public let kind: Kind
    public let rect: Rect
    public let focusIndex: Int?

    private enum CodingKeys: String, CodingKey {
      case id, kind, rect, focusIndex
    }

    fileprivate init(id: String, kind: Kind, rect: Rect, focusIndex: Int?) {
      self.id = id
      self.kind = kind
      self.rect = rect
      self.focusIndex = focusIndex
    }

    public init(from decoder: Decoder) throws {
      let fields = try decoder.container(keyedBy: CodingKeys.self)
      id = try fields.decode(String.self, forKey: .id)
      kind = try fields.decode(Kind.self, forKey: .kind)
      rect = try fields.decode(Rect.self, forKey: .rect)
      switch kind {
      case .mark, .lcd:
        guard !fields.contains(.focusIndex) else {
          throw LayoutError.invalidFocusIndex(id)
        }
        focusIndex = nil
      case .key, .knob, .lever:
        focusIndex = try fields.decode(Int.self, forKey: .focusIndex)
      }
    }
  }

  public struct Surface: Decodable, Sendable {
    public struct Wordmark: Decodable, Sendable {
      public let x: Double
      public let y: Double
      public let baseline: Double
    }

    public let width: Double
    public let height: Double
    public let wordmark: Wordmark
    public let parts: [Part]

    fileprivate func validate(_ name: String) throws {
      guard width.isFinite, height.isFinite, width > 0, height > 0, !parts.isEmpty,
            wordmark.x >= 0, wordmark.x < width, wordmark.y >= 0,
            wordmark.baseline > wordmark.y, wordmark.baseline <= height else {
        throw LayoutError.invalidSurface(name)
      }
      var ids: Set<String> = []
      for (index, part) in parts.enumerated() {
        let rect = part.rect
        guard !part.id.isEmpty, ids.insert(part.id).inserted,
              rect.x >= 0, rect.y >= 0, rect.w > 0, rect.h > 0,
              rect.right <= width, rect.bottom <= height else {
          throw LayoutError.invalidPart(part.id)
        }
        for other in parts.prefix(index) where rect.overlaps(other.rect) {
          throw LayoutError.overlap(part.id, other.id)
        }
      }
      let focus = parts.compactMap(\.focusIndex).sorted()
      guard focus.elementsEqual(focus.indices) else {
        throw LayoutError.invalidFocusIndex(name)
      }
    }
  }

  public enum LayoutError: Error, Equatable {
    case unsupportedVersion(Int)
    case invalidSurface(String)
    case invalidPart(String)
    case overlap(String, String)
    case invalidFocusIndex(String)
  }

  private struct Document: Decodable {
    struct Surfaces: Decodable {
      let deck: Surface
      let glance: Surface
    }

    let version: Int
    let surfaces: Surfaces
    let deckRangeLever: Rect
  }

  private static let rangeKeys: Set<String> = ["key-range-today", "key-range-7d", "key-range-30d"]

  public let deck: Surface
  public let deckWithRangeLever: Surface
  public let glance: Surface

  public static func load(_ data: Data) throws -> TELayout {
    let document = try JSONDecoder().decode(Document.self, from: data)
    guard document.version == 1 else { throw LayoutError.unsupportedVersion(document.version) }
    let deck = document.surfaces.deck
    try deck.validate("deck")
    try document.surfaces.glance.validate("glance")
    let lever = Part(id: "range-lever", kind: .lever, rect: document.deckRangeLever, focusIndex: 0)
    let parts = deck.parts.filter { !rangeKeys.contains($0.id) }.map { part in
      Part(id: part.id, kind: part.kind, rect: part.rect, focusIndex: part.focusIndex.map { $0 - 2 })
    }
    let deckWithRangeLever = Surface(width: deck.width, height: deck.height, wordmark: deck.wordmark, parts: [lever] + parts)
    try deckWithRangeLever.validate("deckWithRangeLever")
    return TELayout(deck: deck, deckWithRangeLever: deckWithRangeLever, glance: document.surfaces.glance)
  }

  public static func load(_ url: URL) throws -> TELayout {
    try load(Data(contentsOf: url))
  }
}
