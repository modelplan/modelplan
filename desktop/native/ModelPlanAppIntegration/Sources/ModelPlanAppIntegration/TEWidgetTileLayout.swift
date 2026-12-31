// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

/// Where the parts of one widget tile stand: the one place in which a tile differs by size (#3272).
///
/// The tile's state (`WireSurfaceRow.tile`) gives an ordered list of lines and each line has a smallest size, so nothing is
/// chosen by the length of a text. The measures are those of the 56-point tile times one factor, rounded, and a short list
/// of named exceptions. It chooses no word and derives no state: the engine's row says what stands on a tile.
struct TEWidgetTileLayout: Equatable {
    enum Size: Int, CaseIterable, Comparable {
        case small = 48, medium = 56, large = 64
        init(side: CGFloat) { self = side <= 48 ? .small : side <= 56 ? .medium : .large }
        static func < (a: Size, b: Size) -> Bool { a.rawValue < b.rawValue }
    }

    enum Part: String, CaseIterable {
        /// The subscription's mark, top left.
        case mark
        /// Beside the mark: the word that tells twins apart, the window or state word, what the figure counts, the reset time.
        case plan, label, counted, reset
        /// The large figure with its unit, and "!" or "?" after it.
        case number, badge
        /// Three dots in place of a figure while a tile waits for its first reading.
        case dots
        case bar
        /// The word under the figure of a tile without a bar, left as the figure.
        case under
        /// The word of a tile that has no mark, in the middle.
        case foot
        /// A tile that is no subscription: "+2", and "+" or "—" over its word.
        case count, sign
    }

    struct Line: Equatable {
        let part: Part
        var from = Size.small
    }

    /// The lines of a state, from the mark down. There is room for two words beside the mark, for one at small. A twin's plan
    /// word comes first, so the reset gives way at large and the window at small. While the figure counts what is used, that
    /// word stands under the window or "old", or under a twin's plan word, at every size. A kept reading ends in its bar, a
    /// kept wallet in the word under its amount (#3744).
    static func lines(_ tile: WireSurfaceTile, twin: Bool, counted: Bool = false) -> [Line] {
        let beside = counted ? [Line(part: twin ? .plan : .label), Line(part: .counted)]
            : twin ? [Line(part: .plan), Line(part: .label, from: .medium)] : [Line(part: .label)]
        switch tile {
        case .normal:
            let words = counted || twin ? beside : beside + [Line(part: .reset, from: .large)]
            return [Line(part: .mark)] + words + [Line(part: .number), Line(part: .badge), Line(part: .bar)]
        case .usedUp: return [Line(part: .mark)] + beside + [Line(part: .number), Line(part: .bar)]
        case .paidUse:
            return [Line(part: .mark)] + beside + [Line(part: .number), Line(part: .under)]
        case .amount: return [Line(part: .mark)] + (twin ? [Line(part: .plan)] : []) + [Line(part: .number), Line(part: .under)]
        case .kept: return [Line(part: .mark)] + beside + [Line(part: .number), Line(part: .badge), Line(part: .bar), Line(part: .under)]
        case .unreadable: return [Line(part: .mark), Line(part: .number), Line(part: .badge), Line(part: .under)]
        case .nothing: return [Line(part: .mark), Line(part: .number), Line(part: .under)]
        case .reading: return [Line(part: .mark), Line(part: .dots), Line(part: .under)]
        case .rest: return [Line(part: .count)]
        case .add: return [Line(part: .sign), Line(part: .foot)]
        case .unknown: return []
        }
    }

    /// The parts a tile has at one size. `showsNumbers` is off while the percentages are hidden: the same tile without its
    /// figure and without the word for what that figure counts. "—" is no figure and stays.
    static func parts(_ row: WireSurfaceRow, size: Size, showsNumbers: Bool = true) -> [Part] {
        guard let tile = row.tile else { return [] }
        return lines(tile, twin: !row.plan.en.isEmpty, counted: showsNumbers && row.counted != nil).compactMap { line in
            guard line.from <= size else { return nil }
            switch line.part {
            case .reset: return row.reset == nil ? nil : line.part
            case .badge: return sign(row) == nil ? nil : line.part
            case .bar: return row.bar == nil ? nil : line.part
            // A kept percentage has its bar there; a kept wallet has none and the engine's word instead.
            case .under: return tile == .kept && (row.bar != nil || row.detail.en.isEmpty) ? nil : line.part
            case .number: return showsNumbers || tile == .unreadable || tile == .nothing ? line.part : nil
            case .mark: return row.rowId.isEmpty ? nil : line.part
            default: return line.part
            }
        }
    }

    /// The engine's mark as drawn: a run-out is a "!" after the number and never an inverted band (#2088).
    static func sign(_ row: WireSurfaceRow) -> String? {
        switch row.mark {
        case .inverted, .warning: return "!"
        case .question: return "?"
        case .none, .unknown: return nil
        }
    }

    /// The word under the figure: a tile without a reading has no word beside its mark, so its one word stands here.
    static func under(_ row: WireSurfaceRow) -> RowsText {
        switch row.tile {
        case .unreadable, .nothing, .reading: return row.label
        default: return row.detail
        }
    }

    // MARK: Measures

    /// One line of text: its left edge, its baseline, its room and the sizes it may take, the largest first.
    struct Text: Equatable {
        let x: CGFloat, baseline: CGFloat, width: CGFloat
        let sizes: [CGFloat]
    }

    let size: Size
    /// The mark by its ink.
    let markCenter: CGPoint, markSide: CGFloat
    let lampCenter: CGPoint
    /// One line beside the mark, or two; the upper of two stops before a running lamp (`upperBesideLamp`).
    let caption: Text, upperCaption: Text, lowerCaption: Text
    let upperBesideLamp: CGFloat
    /// `numberOverLine` stands over the word under it (`under`), as an amount does.
    let number: Text, numberOverLine: Text
    /// An amount of money, which has no unit.
    let amount: Text
    private let amountWithQuestion: Text
    let unitSize: CGFloat, unitGap: CGFloat
    /// The badge follows the number at `badgeGap`; the number leaves `badgeRoom` for it.
    let badge: CGSize, badgeSize: CGFloat, badgeDrop: CGFloat, badgeGap: CGFloat, badgeRoom: CGFloat
    let dots: [CGRect]
    /// The left edge, top, height and the pitch and gap of the twelve cells.
    let bar: CGRect, barGap: CGFloat
    let under: Text, foot: Text
    let count: Text, sign: Text

    /// No text of a tile is smaller.
    static let smallestText: CGFloat = 8

    init(_ size: Size) {
        self.size = size
        let side = CGFloat(size.rawValue)
        /// A measure of the 56-point tile at this size.
        func m(_ value: CGFloat) -> CGFloat { size == .medium ? value : (value * side / 56).rounded() }
        func sizes(_ values: [CGFloat]) -> [CGFloat] {
            values.map { max(Self.smallestText, m($0)) }.reduce(into: []) { if $0.last != $1 { $0.append($1) } }
        }
        /// The named exceptions: a value for small, medium and large where the factor does not give the decided one.
        func by(_ small: CGFloat, _ medium: CGFloat, _ large: CGFloat) -> CGFloat {
            switch size { case .small: return small; case .medium: return medium; case .large: return large }
        }

        markCenter = CGPoint(x: m(15), y: m(14)); markSide = m(18)
        lampCenter = CGPoint(x: m(50), y: m(6))
        let beside = m(27), besideWidth = m(27)
        caption = Text(x: beside, baseline: m(18), width: besideWidth, sizes: sizes([10, 9, 8]))
        upperCaption = Text(x: beside, baseline: m(12), width: besideWidth, sizes: sizes([9, 8]))
        lowerCaption = Text(x: beside, baseline: m(22), width: besideWidth, sizes: sizes([9, 8]))
        upperBesideLamp = m(21)

        let left = m(6), room = m(48)
        number = Text(x: left, baseline: m(41), width: room, sizes: sizes([19, 17, 15, 13]))
        // Over the word under it a figure stands one point higher than over a bar.
        numberOverLine = Text(x: left, baseline: m(40), width: room, sizes: number.sizes)
        // Exception: the room of an amount is 40, 46 and 52 points, as decided.
        amount = Text(x: left, baseline: m(40), width: by(40, 46, 52), sizes: sizes([15, 14, 13, 12, 11]))
        // Exceptions: the unit and the badge are not proportional in the approved design.
        unitSize = by(9, 11, 12); unitGap = 1
        badge = CGSize(width: by(8, 10, 10), height: by(10, 12, 14)); badgeSize = by(9, 11, 12)
        badgeDrop = 2; badgeGap = 2; badgeRoom = badge.width + badgeGap
        // Only a kept wallet with a question needs smaller sizes to leave room for the badge.
        let minimum = amount.sizes.last ?? Self.smallestText
        let smaller = stride(from: minimum - 1, through: Self.smallestText, by: -1)
        amountWithQuestion = Text(x: left, baseline: amount.baseline, width: amount.width - badgeRoom,
                                  sizes: amount.sizes + Array(smaller))
        dots = (0..<3).map { CGRect(x: m(6) + CGFloat($0) * m(5), y: m(32), width: 3, height: 3) }
        // Exception: the cells of small and large stand on whole points, 3 and 4 apart, so that they are sharp at 1x and
        // 2x. Medium keeps the 44 points of the approved tile.
        barGap = 1
        bar = CGRect(x: left, y: m(45.5), width: by(12 * 3 - 1, 44, 12 * 4 - 1), height: 3)
        under = Text(x: left, baseline: m(50), width: room, sizes: sizes([9, 8]))
        foot = Text(x: 2, baseline: m(51), width: side - 4, sizes: sizes([10, 9]))
        // Exception: "+N" is 16 points at every size, in the middle of the tile.
        count = Text(x: 0, baseline: side / 2 + 6, width: side, sizes: [16])
        sign = Text(x: 0, baseline: m(33), width: side, sizes: sizes([19]))
    }

    static let small = TEWidgetTileLayout(.small), medium = TEWidgetTileLayout(.medium), large = TEWidgetTileLayout(.large)
    static func of(side: CGFloat) -> TEWidgetTileLayout {
        switch Size(side: side) { case .small: return small; case .medium: return medium; case .large: return large }
    }

    /// Where the figure of a tile stands. It gives way to a word under it, and to a badge after it.
    func number(_ row: WireSurfaceRow) -> Text {
        let place: Text
        switch row.tile {
        case .paidUse, .unreadable, .nothing: place = numberOverLine
        case .amount: place = amount
        // A wallet's amount that a failed read left has no unit either.
        case .kept:
            if row.unit.en.isEmpty && row.bar == nil && row.mark == .question { return amountWithQuestion }
            place = row.unit.en.isEmpty ? amount : number
        default: place = number
        }
        guard Self.sign(row) != nil else { return place }
        return Text(x: place.x, baseline: place.baseline, width: place.width - badgeRoom, sizes: place.sizes)
    }

    /// The figure and its unit, from the top of the digits to their baseline.
    var readoutRect: CGRect {
        CGRect(x: number.x, y: number.baseline - number.sizes[0], width: number.width, height: number.sizes[0])
    }
    var lampRect: CGRect { CGRect(x: lampCenter.x - 1.5, y: lampCenter.y - 1.5, width: 3, height: 3) }
}
