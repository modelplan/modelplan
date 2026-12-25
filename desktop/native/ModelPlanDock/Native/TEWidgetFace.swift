// SPDX-License-Identifier: MIT
import AppKit

/// The tiles of the widget, all from one answer of the engine: which there are, in which order and what stands on each.
/// Another module draws them from the finished rows; the face keeps the shell, the lit cell, the orange line, the lamp's
/// rule and the fill of a bar.
@MainActor public struct TEWidgetTiles {
    /// `empty` is the one tile of a widget without subscriptions: "+ Add", "reading" or "cannot be read".
    public enum Tile: Hashable, Sendable { case subscription(String), rest, empty }
    /// What the shell needs to know of one tile.
    public struct Fact: Equatable, Sendable {
        public let tile: Tile
        /// The whole sentence VoiceOver says, with or without its number as the tile is drawn. A tile without a sentence
        /// (empty) is spoken by its name, its number and its word.
        public let spoken: String
        public let name: String
        /// The word and the number as drawn; no number where the tile shows none.
        public let word: String
        public let number: String?
        /// The tile shows a reading of now, so its running lamp may light.
        public let isCurrent: Bool
        /// The lit cells of a current bar, the count at which a fill ends too; nil without one.
        public let cells: Int?
        /// The mark of this tile on the collapsed strip.
        public let strip: DockTEStrip.Kind?
        public init(tile: Tile, spoken: String, name: String = "", word: String = "", number: String? = nil, isCurrent: Bool = false,
                    cells: Int? = nil, strip: DockTEStrip.Kind? = nil) {
            self.tile = tile; self.spoken = spoken; self.name = name; self.word = word; self.number = number; self.isCurrent = isCurrent
            self.cells = cells; self.strip = strip
        }
    }
    /// What the face adds to one drawing of a tile: the running lamp's opacity (nil: no lamp), the bar while it fills, and
    /// whether its reading has ended since the answer.
    public struct Moment: Equatable, Sendable {
        public let lamp: Double?
        public let fill: [Double]?
        public let ended: Bool
        public init(lamp: Double? = nil, fill: [Double]? = nil, ended: Bool = false) {
            self.lamp = lamp; self.fill = fill; self.ended = ended
        }
    }
    public let facts: [Fact]
    /// Draws the tile at this index and returns each string it painted, for the checks.
    public let draw: @MainActor (Int, CGRect, Moment) -> [String]
    /// Where the number and the running lamp of a tile in this rectangle stand.
    public let readout: @MainActor (CGRect) -> CGRect
    public let lamp: @MainActor (CGRect) -> CGRect
    public init(_ facts: [Fact], draw: @escaping @MainActor (Int, CGRect, Moment) -> [String],
                readout: @escaping @MainActor (CGRect) -> CGRect, lamp: @escaping @MainActor (CGRect) -> CGRect) {
        self.facts = facts; self.draw = draw; self.readout = readout; self.lamp = lamp
    }
    var subscriptionIDs: [String] {
        facts.compactMap { fact -> String? in
            if case .subscription(let id) = fact.tile { return id }
            return nil
        }
    }
    func fact(_ id: String) -> Fact? { facts.first { $0.tile == .subscription(id) } }
    func index(_ tile: Tile) -> Int? { facts.firstIndex { $0.tile == tile } }
}

@MainActor struct TEWidgetFace {
    let layout: TEWidgetLayout
    let tiles: TEWidgetTiles
    let dark: Bool
    let topMark: NSImage?
    let overflowIDs: Set<String>
    let now: Date
    let showsPercentages: Bool
    let reduceMotion: Bool
    let steadyLamp: Bool
    let tapeTime: Date?
    let font: (@MainActor (CGFloat, NSFont.Weight) -> NSFont)?
    var hoveredID: String?
    var deckOpen: Bool
    /// The top lamp turns white for unread items while the Deck is closed.
    var unread: Bool
    /// #2645: the Deck window itself is showing (`deckOpen` also lights the key for the Glance), and the one
    /// subscription it shows.
    var deckShowing = false
    var deckSubscriptionID: String?
    /// #2645: the cell under the pointer.
    var pointedID: String?
    /// #2392: the bar that fills after a confirmed reset, as drawn in this one frame; nil draws every bar as it stands.
    var refill: (id: String, cells: [Double])?
    /// #2777: readings that ended while the widget is held. Their tiles keep the mark and lose everything else.
    var endedIDs: Set<String> = []
    /// Checks only: receives each string as the face paints it.
    var onPaint: ((String) -> Void)?

    private let light = DockInstrumentView.teWidgetLegendInk
    private let accent = NSColor(srgbRed: 0.875, green: 0.376, blue: 0.298, alpha: 1)
    private var plate: NSColor { NSColor(white: dark ? 0.025 : 0.045, alpha: 1) }

    func draw(readings: [String: DockInstrumentReading], activityTime: TimeInterval, aluminium: NSImage?) {
        if let aluminium {
            aluminium.draw(in: layout.body, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        } else {
            NSColor(white: dark ? 0.16 : 0.84, alpha: 1).setFill()
            NSBezierPath(roundedRect: layout.body, xRadius: 9, yRadius: 9).fill()
        }
        if aluminium == nil {
            // Metal draws the cap with the body; without it a flat one keeps the rocket at 3:1 or more.
            (dark ? NSColor(srgbRed: 74 / 255, green: 76 / 255, blue: 80 / 255, alpha: 1)
                  : NSColor(srgbRed: 96 / 255, green: 97 / 255, blue: 99 / 255, alpha: 1)).setFill()
            NSBezierPath(roundedRect: layout.topKey, xRadius: 4, yRadius: 4).fill()
        }
        if let tapeTime {
            let parts = Calendar.current.dateComponents([.hour, .minute], from: tapeTime)
            let time = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
            label(time, at: layout.topKey.offsetBy(dx: 0, dy: 3), size: 9, ink: light, weight: .bold)
        } else {
            let logo = CGRect(x: layout.topKey.midX - 6.5, y: layout.topKey.midY - 6.5, width: 13, height: 13)
            topMark?.draw(in: logo, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
        (deckOpen ? accent : light).setFill()
        NSGraphicsContext.saveGraphicsState()
        if deckOpen || unread {
            // Unread blooms like the web --te-white-glow; the open Deck keeps its orange bloom.
            let glow = NSShadow()
            glow.shadowColor = deckOpen ? accent.withAlphaComponent(dark ? 0.50 : 0.38) : light.withAlphaComponent(0.66)
            glow.shadowBlurRadius = deckOpen ? (dark ? 6 : 5) : (dark ? 5 : 4)
            glow.set()
        }
        let key = layout.topKey
        let horizontal = layout.dragStrip.height > layout.dragStrip.width
        let lamp = horizontal ? CGRect(x: key.minX + 7.5, y: key.maxY - 9, width: 3, height: 3)
                              : CGRect(x: key.maxX - 9, y: key.minY + 7.5, width: 3, height: 3)
        if deckOpen || unread { NSBezierPath(ovalIn: lamp).fill() } else { drawUnlitLens(lamp) }
        NSGraphicsContext.restoreGraphicsState()
        for (index, (fact, tile)) in zip(tiles.facts, layout.tiles).enumerated() {
            if aluminium == nil {
                plate.setFill()
                NSBezierPath(roundedRect: tile, xRadius: 3, yRadius: 3).fill()
            }
            var moment = TEWidgetTiles.Moment()
            if case .subscription(let id) = fact.tile {
                if id == pointedID {
                    NSColor(white: 1, alpha: 0.09).setFill()
                    NSBezierPath(roundedRect: tile, xRadius: 3, yRadius: 3).fill()
                }
                let steady = reduceMotion || steadyLamp
                moment = .init(lamp: showsActivity(id, readings) ? (steady ? 1 : TEWidgetActivityLamp.opacity(at: activityTime)) : nil,
                               fill: refill?.id == id ? refill?.cells : nil, ended: endedIDs.contains(id))
            }
            for string in tiles.draw(index, tile, moment) { onPaint?(string) }
            if case .subscription(let id) = fact.tile, id == markedSubscriptionID {
                accent.setFill()
                CGRect(x: tile.minX, y: tile.minY + 8, width: 3, height: tile.height - 16).fill()
            }
        }
        // widget18's .grip is a transparent 16 × 3 strip with two 1 pt rules.
        NSColor(white: dark ? 1 : 0, alpha: dark ? 0.22 : 0.25).setFill()
        let grip = layout.grip
        if horizontal {
            CGRect(x: grip.minX, y: grip.minY, width: 1, height: grip.height).fill()
            CGRect(x: grip.maxX - 1, y: grip.minY, width: 1, height: grip.height).fill()
        } else {
            CGRect(x: grip.minX, y: grip.minY, width: grip.width, height: 1).fill()
            CGRect(x: grip.minX, y: grip.maxY - 1, width: grip.width, height: 1).fill()
        }
    }

    /// The unlit top lamp is a small lens, pale on the silver widget and smoked on the black one: a dark rim round a
    /// face that catches the light, and a lit lip under it. Only unread items and the open Deck light it.
    private func drawUnlitLens(_ lamp: CGRect) {
        func tone(_ red: CGFloat, _ green: CGFloat, _ blue: CGFloat) -> NSColor {
            NSColor(srgbRed: red / 255, green: green / 255, blue: blue / 255, alpha: 1)
        }
        let rimWidth: CGFloat = dark ? 0.45 : 0.5
        NSColor(white: 1, alpha: dark ? 0.19 : 0.35).setFill()
        NSBezierPath(ovalIn: lamp.offsetBy(dx: 0, dy: rimWidth)).fill()
        let colours = dark ? [tone(92, 94, 98), tone(92, 94, 98), tone(53, 55, 59), tone(36, 37, 41)]
                           : [tone(163, 164, 166), tone(151, 152, 154), tone(151, 152, 154)]
        let stops: [CGFloat] = dark ? [0, 0.08, 0.5, 1] : [0, 0.7, 1]
        let centre = CGPoint(x: lamp.minX + lamp.width * (dark ? 0.36 : 0.5), y: lamp.minY + lamp.height * (dark ? 0.27 : 0.6))
        let reach = hypot(max(centre.x - lamp.minX, lamp.maxX - centre.x), max(centre.y - lamp.minY, lamp.maxY - centre.y))
        NSGraphicsContext.saveGraphicsState()
        NSBezierPath(ovalIn: lamp).addClip()
        NSGradient(colors: colours, atLocations: stops, colorSpace: .sRGB)?.draw(
            fromCenter: centre, radius: 0, toCenter: centre, radius: reach, options: [.drawsAfterEndingLocation])
        NSGraphicsContext.restoreGraphicsState()
        (dark ? tone(20, 21, 24) : NSColor(white: 0, alpha: 0.55)).setStroke()
        let rim = NSBezierPath(ovalIn: lamp.insetBy(dx: rimWidth / 2, dy: rimWidth / 2))
        rim.lineWidth = rimWidth
        rim.stroke()
    }

    var markedSubscriptionID: String? {
        TEWidgetLayout.markedSubscriptionID(deckShowing: deckShowing, deckSubscriptionID: deckSubscriptionID, cardID: hoveredID)
    }

    /// The running lamps that breathe: what one frame of them redraws.
    func activityLampRects(readings: [String: DockInstrumentReading]) -> [CGRect] {
        guard !reduceMotion, !steadyLamp else { return [] }
        return zip(tiles.facts, layout.tiles).compactMap { fact, tile in
            guard case .subscription(let id) = fact.tile, showsActivity(id, readings) else { return nil }
            return tiles.lamp(tile).insetBy(dx: -5, dy: -5).intersection(tile)
        }
    }

    private func showsActivity(_ id: String, _ readings: [String: DockInstrumentReading]) -> Bool {
        readings[id]?.isWorking == true && tiles.fact(id)?.isCurrent == true && !endedIDs.contains(id)
    }

    private func label(_ text: String, at rect: CGRect, size: CGFloat, ink: NSColor, weight: NSFont.Weight) {
        onPaint?(text)
        let style = NSMutableParagraphStyle()
        style.alignment = .center
        style.lineBreakMode = .byTruncatingTail
        let face = font?(size, weight) ?? .systemFont(ofSize: size, weight: weight)
        (text as NSString).draw(in: rect, withAttributes: [.font: face, .foregroundColor: ink, .paragraphStyle: style])
    }
}
