// SPDX-License-Identifier: MIT
import Foundation

public struct ShellLayout: Decodable, Sendable {
  public enum LampStyle: String, Decodable, Sendable { case tier }
  public enum Family: String, CaseIterable, Decodable, Sendable {
    case deck, glance, widget, windows
  }
  public enum Kind: String, Decodable, Sendable {
    case key, knob, slider, lamp, lcd, label
    case plateRegion = "plate-region"
  }
  public struct Rect: Decodable, Equatable, Sendable {
    public let x, y, w, h: Double

    fileprivate var right: Double { x + w }
    fileprivate var bottom: Double { y + h }
    fileprivate var isValid: Bool { [x, y, w, h].allSatisfy(\.isFinite) && x >= 0 && y >= 0 && w > 0 && h > 0 }
    fileprivate func contains(_ inner: Rect) -> Bool {
      x <= inner.x && y <= inner.y && right >= inner.right && bottom >= inner.bottom
    }
    fileprivate func overlaps(_ other: Rect) -> Bool {
      x < other.right && right > other.x && y < other.bottom && bottom > other.y
    }
  }
  public struct Part: Decodable, Sendable {
    public let id: String
    public let kind: Kind
    public let rect: Rect
    public let section: String
    public let focusIndex: Int?
    public let a11yKey: String?
    public let parent: String?
    public let bezel: Rect?
    public let inkRect: Rect?
    public let lampStyle: LampStyle?

    private enum CodingKeys: String, CodingKey {
      case id, kind, rect, section, focusIndex, a11yKey, parent, bezel, inkRect, lampStyle
    }
    public init(from decoder: Decoder) throws {
      let fields = try decoder.container(keyedBy: CodingKeys.self)
      id = try fields.decode(String.self, forKey: .id)
      kind = try fields.decode(Kind.self, forKey: .kind)
      rect = try fields.decode(Rect.self, forKey: .rect)
      section = try fields.decode(String.self, forKey: .section)
      focusIndex = try fields.decode(Int?.self, forKey: .focusIndex)
      a11yKey = try fields.decode(String?.self, forKey: .a11yKey)
      parent = try fields.decodeIfPresent(String.self, forKey: .parent)
      bezel = try fields.decodeIfPresent(Rect.self, forKey: .bezel)
      inkRect = try fields.decodeIfPresent(Rect.self, forKey: .inkRect)
      lampStyle = try fields.decodeIfPresent(LampStyle.self, forKey: .lampStyle)
    }
  }
  public struct Surface: Decodable, Sendable {
    public let id: String
    public let width, height: Double
    public let parts: [Part]

    private static func overlaps(_ a: Part, _ b: Part) -> Bool {
      let pair: (Rect, Rect)
      if a.kind == .knob, b.lampStyle == .tier { pair = (a.rect, b.rect) }
      else if b.kind == .knob, a.lampStyle == .tier { pair = (b.rect, a.rect) }
      else { return (a.inkRect ?? a.rect).overlaps(b.inkRect ?? b.rect) }
      let (knob, lamp) = pair
      let x = knob.x + knob.w / 2, y = knob.y + knob.h / 2
      let dx = max(lamp.x - x, x - lamp.right, 0)
      let dy = max(lamp.y - y, y - lamp.bottom, 0)
      return hypot(dx, dy) < min(knob.w, knob.h) / 2
    }

    fileprivate func validate() throws {
      guard ShellLayout.isID(id), width.isFinite, height.isFinite, width > 0, height > 0, !parts.isEmpty else {
        throw LayoutError.invalidSurface(id)
      }
      let byID = Dictionary(grouping: parts, by: \.id)
      let focus = parts.compactMap(\.focusIndex).sorted()
      guard byID.count == parts.count, focus == Array(focus.indices) else { throw LayoutError.invalidSurface(id) }
      let bounds = Rect(x: 0, y: 0, w: width, h: height)
      for (index, part) in parts.enumerated() {
        guard ShellLayout.isID(part.id), ShellLayout.isID(part.section), part.rect.isValid, bounds.contains(part.rect),
              part.lampStyle == nil || part.kind == .lamp,
              part.a11yKey.map(ShellLayout.isID) ?? (part.focusIndex == nil) else { throw LayoutError.invalidPart(part.id) }
        if let bezel = part.bezel {
          guard part.kind == .lcd, bezel.isValid, part.rect.contains(bezel) else { throw LayoutError.invalidPart(part.id) }
        }
        if let inkRect = part.inkRect {
          guard part.kind == .label, inkRect.isValid, part.rect.contains(inkRect) else { throw LayoutError.invalidPart(part.id) }
        }
        if let parent = part.parent {
          guard let host = byID[parent]?.first, host.id != part.id, host.parent == nil, host.rect.contains(part.rect) else {
            throw LayoutError.invalidPart(part.id)
          }
        }
        for other in parts.dropFirst(index + 1) where part.parent != other.id && other.parent != part.id {
          guard !Self.overlaps(part, other) else {
            throw LayoutError.overlappingParts(part.id, other.id)
          }
        }
      }
    }
  }
  public enum LayoutError: Error, Equatable, Sendable {
    case unsupportedVersion(Int)
    case invalidSurfaceList
    case invalidSurface(String)
    case invalidPart(String)
    case overlappingParts(String, String)
  }

  public let version: Int
  public let family: Family
  public let surfaces: [Surface]

  private enum CodingKeys: String, CodingKey { case version, family, surfaces }

  public init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: CodingKeys.self)
    version = try fields.decode(Int.self, forKey: .version)
    guard version == 1 else { throw LayoutError.unsupportedVersion(version) }
    family = try fields.decode(Family.self, forKey: .family)
    surfaces = try fields.decode([Surface].self, forKey: .surfaces)
    guard !surfaces.isEmpty, Set(surfaces.map(\.id)).count == surfaces.count else { throw LayoutError.invalidSurfaceList }
    try surfaces.forEach { try $0.validate() }
  }

  public static func decode(_ data: Data) throws -> ShellLayout {
    try JSONDecoder().decode(Self.self, from: data)
  }

  fileprivate static func isID(_ value: String) -> Bool {
    value.range(of: #"\A[a-z0-9][a-z0-9.-]*\z"#, options: .regularExpression) != nil
  }
}
