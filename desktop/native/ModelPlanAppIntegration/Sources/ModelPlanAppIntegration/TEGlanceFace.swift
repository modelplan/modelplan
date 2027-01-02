// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock
import ModelPlanTEShell
import ModelPlanWire

/// The native Glance, drawn from the engine's finished rows (`WireSurfaces.glance`) at 368 x 424 (#2607, D925): two quota
/// columns, no page turning, up to eight rows. A single subscription has one row for each of its windows instead.
///
/// The engine supplies the quota text. The face labels used percentages once in the header. `TEGlanceNativeContent`
/// shows it in `TEGlanceWindow` and answers the presses on `elements`.
@MainActor struct TEGlanceFace {
    let surface: WireSurface
    let now: Date
    let chinese: Bool
    let dark: Bool
    let zaiMarkEnabled: Bool
    /// The word on the second key, from what mounts the face (`TEGlanceNativeContent.panelWord`). The approved one is
    /// `top-key-full-panel` in desktop/tests/shared/states/glance.json (D935).
    let panelWord: String
    var countsUsed = false
    /// Where the Deck will stand in the room it can move in on its display: 0 to 1 from the left and from the top.
    var deckPlace: CGPoint?
    var unread = false
    /// The alerts while their key is on. They take the place of the conclusion and the strip.
    var alerts: TEGlanceAlerts?
    var retiredReset = false

    /// The engine selects the announcement. The clock supplies its current phase and retirement.
    static func isRetiredReset(_ subject: WireSurfaceSubject, events: [EngineResetEvent], clock: DockNewsClockStore, now: Date) -> Bool {
        func retired(_ event: EngineResetEvent) -> Bool {
            let identity = event.newsIdentity(at: now)
            let key = DockNewsClock.key(eventID: identity.id, status: event.status)
            return !clock.isLive(key, anchor: identity.anchor, at: now)
        }
        if let id = subject.resetEventId {
            guard let event = events.first(where: { $0.id == id && $0.status == "announced" }) else { return true }
            return retired(event)
        }
        // Older engines send only the finished words. Confirmations use the latest one for the plan.
        if subject.rest.en.hasPrefix(WireCatalogue.sentence("glance.extraReset", locale: "en")!) {
            func anchor(_ event: EngineResetEvent) -> Date { event.newsIdentity(at: now).anchor }
            let confirmed = events.filter { $0.status == "confirmed" && anchor($0) <= now }
            return confirmed.max { anchor($0) < anchor($1) }.map(retired) ?? false
        }
        guard subject.rest.en.contains(WireCatalogue.sentence("glance.announcedReset", locale: "en")!) else { return false }
        let settled = Set(events.compactMap(\.confirms))
        let announced = events.filter {
            if case .arrived? = $0.arrivals[subject.memberId] { return false }
            return $0.status == "announced" && $0.scheduledFrom != nil && !settled.contains($0.id)
        }
        return !announced.isEmpty && announced.allSatisfy(retired)
    }

    private var subject: WireSurfaceSubject? {
        retiredReset && back.isEmpty ? nil : surface.subject
    }
    // A conditional reset can share its line with the ordinary return time.
    private var back: String {
        guard retiredReset, let subject = surface.subject else { return "" }
        let words = local(subject.rest)
        var locale = "en"
        if chinese { locale = "zh-CN" }
        let separator = WireCatalogue.sentence("glance.conditionalResetSeparator", locale: locale)!
        guard let suffix = words.range(of: separator) else { return "" }
        return String(words[..<suffix.lowerBound])
    }
    private var sentence: String {
        guard retiredReset else { return local(surface.sentence) }
        return subject.map { local($0.name) + back } ?? ""
    }
    private var note: String { retiredReset ? "" : local(surface.note) }
    var hovered: TEGlanceTarget?
    var pressed: TEGlanceTarget?
    var focused: TEGlanceTarget?
    /// Days begin where the engine was told that they do.
    var calendar = Calendar.modelPlan

    static let size = TEGlanceGeometry.size
    // The same boxes as the plate of `TEGlanceBodyView`.
    static let keys = TEGlanceGeometry.keys
    static let glass = CGRect(x: 10, y: 50, width: size.width - 20, height: size.height - 60)
    /// The approved screen inside the glass. Everything on it is placed in its own points.
    static let screen = CGRect(x: 12, y: 52, width: 344, height: 360)

    private static let left: CGFloat = 30
    private static let right: CGFloat = 338
    private static let short: CGFloat = 150
    private static let long: CGFloat = 246
    static let laneLeft: CGFloat = 104
    /// The line between the rows and the conclusion.
    private static let lower: CGFloat = 232
    private static let laneTop = lower + 52.5
    private static let lanePitch: CGFloat = 16

    static func laneMiddle(_ index: Int) -> CGFloat {
        laneTop + (CGFloat(index) + 0.5) * lanePitch
    }

    // MARK: What it holds

    /// One thing on the face, in the points of the window. Without an action it is only read out.
    struct Element: Equatable {
        let target: TEGlanceTarget
        let frame: CGRect
        let spoken: String
        let action: TEGlanceAction?
        /// What the place has no room for, under the resting pointer and as VoiceOver's help.
        var tooltip: String?
    }

    /// In reading and Tab order.
    var elements: [Element] {
        var all: [Element] = []
        if let single = surface.single {
            let spoken = single.windows.map {
                [local($0.name), local($0.value) + local($0.unit), local($0.period), local($0.detail), local($0.pace),
                 single.spokenRead.map(local) ?? ""]
            } + (single.reserve.map { [[local($0.name), local($0.value), local($0.expiry)]] } ?? [])
            for (index, words) in spoken.enumerated() {
                all.append(Element(target: .row("\(single.memberId)#\(index)"), frame: rowFrame(index),
                                   spoken: words.filter { !$0.isEmpty }.joined(separator: chinese ? "，" : ", "),
                                   action: .route(.glanceOpenMember(single.memberId)),
                                   tooltip: index < single.windows.count ? single.windows[index].tooltip.map(local) : nil))
            }
        } else {
            for (index, row) in rows.enumerated() {
                all.append(Element(target: target(row, index), frame: rowFrame(index), spoken: local(row.spoken), action: Self.action(row, index: index),
                                   tooltip: row.tooltip.map(local)))
            }
        }
        if alerts == nil, let subject {
            let line = conclusion(TEQuotaInk())
            all.append(Element(target: .conclusion,
                               frame: line.frame.offsetBy(dx: Self.screen.minX, dy: Self.screen.minY),
                               spoken: local(subject.spoken), action: .route(.glanceOpenMember(subject.memberId)), tooltip: summary))
        }
        for (index, alert) in (alerts?.rows ?? []).enumerated() {
            let spoken = [alert.name, alert.message, alert.time].filter { !$0.isEmpty }.joined(separator: " ")
            let action: TEGlanceAction?
            if let id = alerts?.listedUpdate, alert.id == id.uuidString {
                action = .viewUpdate(id)
            } else if alert.memberID.isEmpty {
                action = nil
            } else {
                action = .route(.glanceOpenMember(alert.memberID))
            }
            all.append(Element(target: .alert(alert.id), frame: alertFrame(index), spoken: spoken, action: action, tooltip: spoken))
        }
        if let alerts, let more = alerts.more {
            all.append(Element(target: .alert("more"), frame: alertFrame(alerts.rows.count), spoken: more, action: nil))
        }
        all.append(Element(target: .alertsKey, frame: Self.keys[0], spoken: chinese ? "提醒" : "Alerts", action: .toggleAlerts))
        all.append(Element(target: .panelKey, frame: Self.keys[1], spoken: panelWord, action: .route(.glanceToDeck)))
        return all
    }

    /// The conclusion, or the line over the alerts, for VoiceOver.
    var summary: String {
        let parts = alerts.map { [$0.heading, $0.hint, $0.note] }
            ?? [sentence, note, (surface.lanesRest ?? surface.peakLegend).map(local) ?? ""]
        return parts.filter { !$0.isEmpty }.joined(separator: " ")
    }
    static let summaryFrame = CGRect(x: screen.minX + left, y: screen.minY + lower, width: right - left, height: 32)

    /// Under the resting pointer on a conclusion that names no subscription: its sentence and the grey note beside it.
    /// What else `summary` holds stands below the strip and is for VoiceOver only. Nil without such a conclusion.
    var conclusionTip: String? {
        guard alerts == nil, subject == nil else { return nil }
        // A Chinese note in brackets follows without a space, as the state table writes it.
        let gap = note.hasPrefix("（") ? "" : " "
        let said = [sentence, note].filter { !$0.isEmpty }.joined(separator: gap)
        return said.isEmpty ? nil : said
    }

    private func alertFrame(_ index: Int) -> CGRect {
        CGRect(x: 4, y: Self.alertTop + CGFloat(index) * 20, width: Self.screen.width - 8, height: 20)
            .offsetBy(dx: Self.screen.minX, dy: Self.screen.minY)
    }

    private func rowFrame(_ index: Int) -> CGRect {
        CGRect(x: 4, y: 41 + CGFloat(index) * pitch, width: Self.screen.width - 8, height: pitch - 1)
            .offsetBy(dx: Self.screen.minX, dy: Self.screen.minY)
    }

    private func target(_ row: WireSurfaceRow, _ index: Int) -> TEGlanceTarget {
        .row(row.memberId.isEmpty ? "#\(index)" : row.memberId)
    }

    private static let consentPrefix = "consent:"

    private static func action(_ row: WireSurfaceRow, index: Int) -> TEGlanceAction? {
        switch row.kind {
        // Its subscriptions are on the Deck: the Glance does not turn pages (D935).
        case .rest: return .route(.glanceMore(index))
        case .add: return .addSubscription
        case .subscriptions: return .manageSubscriptions
        case .reading, .front: return nil
        default:
            if row.memberId.hasPrefix(consentPrefix) { return .reviewConsent(tool: String(row.memberId.dropFirst(consentPrefix.count))) }
            return row.memberId.isEmpty ? nil : .route(.glanceOpenMember(row.memberId))
        }
    }

    private func isLit(_ target: TEGlanceTarget) -> Bool { target == hovered || target == pressed || target == focused }

    private var rows: ArraySlice<WireSurfaceRow> { surface.rows.prefix(8) }
    private var dense: Bool { rows.count > 4 }
    private var pitch: CGFloat { rows.count > 6 ? 24 : dense ? 32 : 48 }
    // In dense rows the time stands above the bar: two points stay free between it and the needle.
    private var firstLine: CGFloat { rows.count > 6 ? 12.5 : dense ? 18.5 : 20 }
    private var barTop: CGFloat { rows.count > 6 ? 18 : 25 }
    private var needleReach: CGFloat { rows.count > 6 ? 1 : 2 }

    /// Draws into the current flipped context, in top-left points, and returns the text it drew (for the scene tests).
    @discardableResult
    func draw(plate: TECompactPlate, scale: CGFloat) -> [TEQuotaInk.Line] {
        guard let context = NSGraphicsContext.current?.cgContext else { return [] }
        let ink = TEQuotaInk()
        drawPlate(plate, scale: scale, in: context, ink)
        drawHeader(ink)
        context.saveGState()
        defer { context.restoreGState() }
        context.clip(to: Self.screen)
        context.translateBy(x: Self.screen.minX, y: Self.screen.minY)
        drawTitle(ink)
        for element in elements { drawHighlight(element, ink) }
        if let single = surface.single {
            drawSingle(single, ink)
        } else {
            for (index, row) in rows.enumerated() { draw(row, index, at: 40 + CGFloat(index) * pitch, ink) }
        }
        if let alerts { drawAlerts(alerts, ink) } else { drawConclusion(ink) }
        return ink.lines
    }

    private func local(_ value: RowsText) -> String { chinese ? value.zh : value.en }

    // MARK: Body

    private func drawPlate(_ plate: TECompactPlate, scale: CGFloat, in context: CGContext, _ ink: TEQuotaInk) {
        let bounds = CGRect(origin: .zero, size: Self.size)
        if let image = plate.image(.glance, size: Self.size, radius: TEGlanceGeometry.cornerRadius, dark: dark, scale: scale,
                                   keys: Self.keys, glass: Self.glass) {
            image.draw(in: bounds, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            return
        }
        // Without the Deck material (no Metal) the text still needs its dark glass and keys.
        context.saveGState()
        context.translateBy(x: 0, y: bounds.height)
        context.scaleBy(x: 1, y: -1)
        TEGlancePlate.draw(in: context, size: Self.size, finish: dark ? .black : .silver, keys: Self.keys)
        context.restoreGState()
        TEAluminium.finish(dark: dark).glass.setFill()
        NSBezierPath(roundedRect: Self.glass, xRadius: 7, yRadius: 7).fill()
        TEGlancePlate.keyFace(dark ? .black : .silver).setFill()
        for key in Self.keys { NSBezierPath(roundedRect: key, xRadius: 4, yRadius: 4).fill() }
    }

    private func drawHeader(_ ink: TEQuotaInk) {
        typealias Print = TEDesignParams.DeckPrint
        TEShellView.brandMark(dark ? "black" : "silver", points: 32)?
            .draw(in: CGRect(x: 12, y: 16, width: 32, height: 32), from: .zero, operation: .sourceOver, fraction: 1,
                  respectFlipped: true, hints: nil)
        let showsUsed = countsUsed && hasPercentage
        let brand = TEQuotaInk.color(dark ? Print.Black.brand : Print.Silver.brand)
        ink.text("ModelPlan", x: 52, baseline: 36.5, width: showsUsed ? 76 : 136, size: 13, color: brand)
        let legend = TEQuotaInk.color(dark ? Print.Black.grey : Print.Silver.grey)
        if showsUsed {
            ink.text(chinese ? "已用比例" : "% used", x: 132, baseline: 36.5, width: 52, size: 11, color: brand, align: .right)
        }
        let alerts = Self.keys[0], panel = Self.keys[1], on = self.alerts != nil
        for (key, target) in [(alerts, TEGlanceTarget.alertsKey), (panel, .panelKey)] {
            if target == pressed || on && target == .alertsKey { drawKeyDown(key) }
            if target == focused { drawFocus(key.insetBy(dx: 1.5, dy: 1.5), radius: 3) }
        }
        ink.text(chinese ? "提醒" : "Alerts", x: alerts.minX, baseline: alerts.midY + 3.75, width: alerts.width, size: 11,
                 color: legend, align: .center)
        let hasUnread = self.alerts.map { $0.count > 0 } ?? unread
        TECompactPlate.drawLamp(at: CGPoint(x: alerts.maxX - 7.5, y: alerts.minY + 7.5),
                                color: hasUnread ? (on ? .orange : .white) : nil, dark: dark, greyKey: true)
        // D935: keep the mark and four points of space before the whole word.
        let gap: CGFloat = 4, mark: CGFloat = 12
        let available = panel.width - mark - gap - 4
        let size = ink.width(panelWord, size: 11) <= available ? CGFloat(11) : 10
        let width = ink.width(panelWord, size: size)
        let x = panel.midX - (mark + gap + width) / 2
        legend.setStroke()
        let frame = NSBezierPath(roundedRect: CGRect(x: x + 0.6, y: panel.midY - 4.4, width: 10.8, height: 8.8), xRadius: 1, yRadius: 1)
        frame.lineWidth = 1.2
        frame.stroke()
        let place = deckPlace ?? CGPoint(x: 0.5, y: 0.5)
        let left = min(1, max(0, place.x)), top = min(1, max(0, place.y))
        ink.fill(CGRect(x: x + 1.8 + 3.8 * left, y: panel.midY - 3.2 + 2.6 * top, width: 4.6, height: 3.8), legend)
        ink.text(panelWord, x: x + mark + gap, baseline: panel.midY + 3.75, width: width + 0.1, size: size, color: legend)
    }

    private var hasPercentage: Bool {
        if let single = surface.single {
            return single.windows.contains { local($0.unit) == "%" }
        }
        return rows.contains { row in
            local(row.unit) == "%" || [row.short, row.long].compactMap { $0 }.contains { local($0.unit) == "%" }
        }
    }

    /// A key held down: a darker face under a shaded upper lip. It is the key's own colour in the shade, so that it stays
    /// the darker one of the two.
    private func drawKeyDown(_ key: CGRect) {
        let path = NSBezierPath(roundedRect: key, xRadius: 4, yRadius: 4)
        for color in [TEGlancePlate.keyFace(dark ? .black : .silver), NSColor(white: 0, alpha: TEAluminium.pressedFace)] {
            color.setFill()
            path.fill()
        }
        NSGraphicsContext.saveGraphicsState()
        path.addClip()
        NSGradient(starting: NSColor(white: 0, alpha: TEAluminium.pressedLip), ending: NSColor(white: 0, alpha: 0))?
            .draw(from: CGPoint(x: key.minX, y: key.minY), to: CGPoint(x: key.minX, y: key.minY + TEAluminium.pressedDepth), options: [])
        NSGraphicsContext.restoreGraphicsState()
    }

    private func drawFocus(_ rect: CGRect, radius: CGFloat) {
        let ring = NSBezierPath(roundedRect: rect.insetBy(dx: 0.75, dy: 0.75), xRadius: radius, yRadius: radius)
        ring.lineWidth = 1.5
        TEQuotaInk.light.setStroke()
        ring.stroke()
    }

    // MARK: Rows

    /// Under the text of a row the pointer or the keyboard is on.
    private func drawHighlight(_ element: Element, _ ink: TEQuotaInk) {
        guard !element.target.isKey, isLit(element.target) else { return }
        let rect = element.frame.offsetBy(dx: -Self.screen.minX, dy: -Self.screen.minY)
        NSColor(white: 1, alpha: element.target == pressed ? 0.17 : 0.075).setFill()
        NSBezierPath(roundedRect: rect, xRadius: 3, yRadius: 3).fill()
        guard element.target == focused else { return }
        var ring = rect
        switch element.target {
        case .row:
            // Leave the running lamp outside the ring, just before the subscription mark.
            ring.origin.x += 2.5
            ring.size.width -= 2.5
        case .conclusion:
            ring.size.width -= 1
        default: break
        }
        drawFocus(ring, radius: 3)
    }

    private func rule(_ y: CGFloat, _ ink: TEQuotaInk) {
        ink.fill(CGRect(x: Self.left, y: y, width: Self.right - Self.left, height: 1), TEQuotaInk.rule)
    }

    private func drawTitle(_ ink: TEQuotaInk) {
        ink.fill(CGRect(x: 0, y: 10, width: 3, height: 20), TEQuotaInk.light)
        // The days on the strip say how far it reaches, so the range is not written here.
        let single = surface.single
        let short = single == nil ? surface.columns.map { local($0.short) } ?? "" : ""
        let long = single == nil ? surface.columns.map { local($0.long) } ?? "" : ""
        let titled = !(short + long).isEmpty
        let end = Self.left + ink.text(local(surface.title), x: Self.left, baseline: 24.25,
                                       width: titled ? Self.short - Self.left - 8 : 200, size: 11, color: TEQuotaInk.light, bold: true)
        for (word, x, limit) in [(short, Self.short, CGFloat(80)), (long, Self.long, Self.right - Self.long)] where !word.isEmpty {
            ink.text(word, x: x, baseline: 24.25, width: limit, size: 11, color: TEQuotaInk.muted)
        }
        if let single {
            ink.text(local(single.plan), x: end + 8, baseline: 24.25, width: Self.right - end - 8, size: 11, color: TEQuotaInk.muted,
                     align: .right)
        }
        rule(40, ink)
    }

    /// One subscription alone: its windows and its reserve, each with a row.
    private func drawSingle(_ single: WireSurfaceSingle, _ ink: TEQuotaInk) {
        if let row = rows.first { drawMark(row, base: 40 + firstLine, ink) }
        for (index, window) in single.windows.enumerated() {
            let y = 40 + CGFloat(index) * pitch
            drawLabel(window.name, window.period, index, at: y, of: single, ink)
            draw(Cell(value: local(window.value), unit: local(window.unit), details: [local(window.detail)],
                      warning: window.mark == .warning, emphasis: window.emphasis, bar: window.bar), x: Self.short, y: y, ink)
            // What the pace is worth, then what it rests on; that goes first when there is no room.
            let room = Self.right - Self.long
            var lines = Self.split(local(window.pace)) { ink.width($0, size: 11) <= room }
            let basis = local(window.paceBasis)
            if lines.count == 1, !basis.isEmpty, ink.width(basis, size: 11) <= room { lines.append(basis) }
            for (line, text) in lines.enumerated() {
                ink.text(text, x: Self.long, baseline: y + firstLine + CGFloat(line) * 14, width: room, size: 11,
                         color: text == basis ? TEQuotaInk.muted : TEQuotaInk.light)
            }
        }
        if let reserve = single.reserve {
            let index = single.windows.count, y = 40 + CGFloat(index) * pitch
            drawLabel(reserve.name, nil, index, at: y, of: single, ink)
            ink.text(local(reserve.value), x: Self.short, baseline: y + firstLine, width: 80, size: 14, color: TEQuotaInk.light, bold: true)
            ink.text(local(reserve.expiry), x: Self.short, baseline: y + 42.25, width: Self.right - Self.short, size: 11, color: TEQuotaInk.muted)
        }
    }

    private func drawLabel(_ name: RowsText, _ period: RowsText?, _ index: Int, at y: CGFloat, of single: WireSurfaceSingle, _ ink: TEQuotaInk) {
        rule(y + pitch, ink)
        let end = Self.left + ink.text(local(name), x: Self.left, baseline: y + firstLine, width: 104, size: 14, color: TEQuotaInk.light, bold: true)
        ink.chevron(x: end + 4, baseline: y + firstLine, lit: isLit(.row("\(single.memberId)#\(index)")))
        if let period { ink.text(local(period), x: Self.left, baseline: y + 42.25, width: 112, size: 11, color: TEQuotaInk.muted) }
    }

    /// At most two lines: broken at the last space that fits, or between two characters where there is none. An empty text has no line.
    static func split(_ text: String, fits: (String) -> Bool) -> [String] {
        guard !text.isEmpty, !fits(text) else { return text.isEmpty ? [] : [text] }
        var head = text
        while head.count > 1, !fits(head) { head.removeLast() }
        if let space = head.lastIndex(of: " ") { head = String(head[..<space]) }
        return [head, text.dropFirst(head.count).trimmingCharacters(in: .whitespaces)]
    }

    /// The lamp of a tool at work and the mark of the subscription.
    private func drawMark(_ row: WireSurfaceRow, base: CGFloat, _ ink: TEQuotaInk) {
        if let end = EngineResetTimestampContract.date(row.runningUntil), now < end {
            TECompactPlate.drawLamp(at: CGPoint(x: 4.5, y: base - 4.5), color: .white, dark: true)
        }
        ink.vendor(row, name: local(row.name), zaiMarkEnabled: zaiMarkEnabled, center: CGPoint(x: 15, y: base - 5))
    }

    private func draw(_ row: WireSurfaceRow, _ index: Int, at y: CGFloat, _ ink: TEQuotaInk) {
        let base = y + firstLine
        let lit = isLit(target(row, index))
        if row.kind == .rest || row.kind == .front {
            let used = ink.text(local(row.name), x: Self.left, baseline: y + 16.25, width: 90, size: 11, color: TEQuotaInk.light)
            ink.chevron(x: Self.left + used + 4, baseline: y + 16.25, lit: lit)
            let x = Self.left + used + 15
            ink.text(local(row.plan), x: x, baseline: y + 16.25, width: Self.right - x, size: 11, color: TEQuotaInk.muted)
            return
        }
        rule(y + pitch, ink)
        let name = local(row.name), plan = local(row.plan)
        // A row with nothing in the columns, such as "add" or a tool the engine cannot name, has the whole line.
        let settingsLink = row.kind == .add || row.kind == .subscriptions
        let alone = settingsLink || row.rowId.isEmpty
        if settingsLink {
            ink.text(local(row.value), x: 4, baseline: base, width: 22, size: 14, color: TEQuotaInk.light, bold: true, align: .center)
        } else {
            drawMark(row, base: base, ink)
        }
        let room: CGFloat = alone ? 280 : 118
        // From five rows there is no second line: the age of an old value, or the plan that tells twins apart, stands
        // behind the name. The name gives way first, and the time at the end of the age is never cut.
        let old = row.kind == .subscription && row.emphasis == .none
        // With kept numbers, "?" precedes the cause on the second line. In dense rows it sits between the name
        // and the read time, with the cause in the tooltip.
        let asks = row.mark == .question && hasNumbers(row)
        let badge: CGFloat = asks ? 15 : 0
        let tag = dense && (row.planIsAge == true || old || isTwin(row)) ? plan : ""
        let tagRoom = min(ink.width(tag, size: 11), 76)
        let markRoom = dense && asks ? (tag.isEmpty ? 10 : badge) : 0
        let besideName = markRoom > 0 || !tag.isEmpty
        // The arrow takes only spare room. Keep the age and the twin number before shortening the name.
        let nameRoom = besideName ? room - markRoom - tagRoom - 5 : room
        // Old twins have no plan to tell them apart: the number the engine puts behind the second name stays whole, and
        // a name of the user's own keeps its end.
        let oldTwin = besideName && (old || asks || row.planIsAge == true) && isTwin(row)
        var shown = name, number = ""
        if oldTwin, ink.width(name, size: 14, bold: true) > nameRoom,
           let suffix = name.range(of: " · [0-9]+$", options: .regularExpression) {
            shown = String(name[..<suffix.lowerBound])
            number = String(name[suffix].dropFirst())
        }
        let numberRoom = number.isEmpty ? 0 : ink.width(number, size: 11) + 3
        var end = Self.left + ink.text(shown, x: Self.left, baseline: base, width: nameRoom - numberRoom, size: 14,
                                       color: TEQuotaInk.light, bold: true, cut: oldTwin && number.isEmpty ? .middle : .end)
        if !number.isEmpty {
            end += 3 + ink.text(number, x: end + 3, baseline: base, width: numberRoom, size: 11, color: TEQuotaInk.light)
        }
        if besideName {
            end += 5
            if asks {
                ink.badge("?", x: end, baseline: base)
                end += markRoom
            }
            if !tag.isEmpty {
                end += ink.text(tag, x: end, baseline: base, width: tagRoom + 0.1, size: 11,
                                color: old || row.planIsAge == true ? TEQuotaInk.muted : TEQuotaInk.light, cut: .middle)
            }
        }
        if !row.memberId.isEmpty || settingsLink, ink.width(name, size: 14, bold: true) <= nameRoom,
           end + 10 <= Self.left + room {
            ink.chevron(x: end + 4, baseline: base, lit: lit)
        }
        // A long cause leaves 12 pt before the short cell's column. The wider of the two languages decides for both.
        let longCause = !dense && asks
            && max(ink.width(row.plan.en, size: 11), ink.width(row.plan.zh, size: 11)) > room - badge - 12
        // It takes that cell's reset line where the line only counts down to the 5-hour reset; the number and bar stay above
        // it. A return time, paid use and the name of another window stay, and the cause ends before them with an ellipsis.
        let wideCause = longCause && Self.isBareCountdown(row.short)
        if !dense, let recovery = row.recovery, asks {
            let step = local(recovery), date = local(row.detail)
            let baseline = y + 42.25
            let dateWidth = ink.width(date, size: 11)
            let stepWidth = ink.width(step, size: 11)
            // Move the date to the first line when all three fields would crowd the
            // cause on the second: into a vacant window column, or with both windows
            // to the right end, beyond the second number.
            let causeWidth = ink.width(plan, size: 11)
            let dateAbove = causeWidth + stepWidth + dateWidth + badge + 14 > Self.right - Self.left
            let end = dateAbove ? Self.right : Self.right - dateWidth
            let stepX = end - stepWidth - 8
            ink.badge("?", x: Self.left, baseline: baseline)
            ink.text(plan, x: Self.left + badge, baseline: baseline, width: stepX - Self.left - badge - 6,
                     size: 11, color: TEQuotaInk.muted)
            ink.text(step, x: stepX, baseline: baseline, width: stepWidth + 0.5, size: 11, color: TEQuotaInk.light)
            let dateX = !dateAbove ? end : row.short == nil ? Self.short : row.long == nil ? Self.long : Self.right - dateWidth
            ink.text(date, x: dateX, baseline: dateAbove ? base : baseline, width: dateWidth + 0.5, size: 11, color: TEQuotaInk.muted)
            drawReading(row, at: y, alone: alone, hideShortTime: true, ink)
            return
        }
        if !dense {
            // The wallet's label stands on this line in the second column; every other row without numbers leaves it free.
            let planWidth: CGFloat = hasNumbers(row) || !local(row.detail).isEmpty ? 118 : Self.right - Self.left
            let width = wideCause ? Self.long - Self.left : longCause ? planWidth - 12 : planWidth
            if asks { ink.badge("?", x: Self.left, baseline: y + 42.25) }
            // Keep the last-read label and its entire timestamp together. Drop the failure lead first.
            var shownPlan = plan
            if old, !asks, ink.width(plan, size: 11) > width, let separator = plan.range(of: " · ") {
                shownPlan = String(plan[separator.upperBound...])
            }
            ink.text(shownPlan, x: Self.left + badge, baseline: y + 42.25, width: width - badge, size: 11,
                     color: row.emphasis == .plan ? TEQuotaInk.light : TEQuotaInk.muted, cut: old && !asks ? .middle : .end)
        }
        if !settingsLink { drawReading(row, at: y, alone: alone, hideShortTime: wideCause, ink) }
    }

    /// Two subscriptions of one tool.
    private func isTwin(_ row: WireSurfaceRow) -> Bool {
        !row.rowId.isEmpty && rows.filter { $0.rowId == row.rowId }.count > 1
    }

    private func hasNumbers(_ row: WireSurfaceRow) -> Bool { row.short != nil || row.long != nil || row.bar != nil }

    /// No cell, no small text, or "in …" / "…后" alone. A window's own name before it, "back in", "Overage" and "expires
    /// in" all say more. The engine's forms are pinned by TestOnlyABareCountdownReadsAsOne (cli/internal/surfaces).
    private static func isBareCountdown(_ cell: WireSurfaceCell?) -> Bool {
        guard let detail = cell?.detail else { return true }
        return detail.en.isEmpty || detail.en.hasPrefix("in ") && detail.zh.hasSuffix("后")
    }

    private func drawReading(_ row: WireSurfaceRow, at y: CGFloat, alone: Bool, hideShortTime: Bool, _ ink: TEQuotaInk) {
        let base = y + firstLine, value = local(row.value), detail = local(row.detail)
        if row.kind == .reading {
            for index in 0..<3 {
                ink.fill(CGRect(x: Self.short + CGFloat(index) * 5, y: base - 4, width: 3, height: 3),
                         index == 0 ? TEQuotaInk.muted : TEQuotaInk.unlit)
            }
            return
        }
        if row.short != nil || row.long != nil {
            for (cell, x) in [(row.short, Self.short), (row.long, Self.long)] {
                guard let cell else { continue }
                let details = (hideShortTime && x == Self.short) || (row.recovery != nil && !dense) ? [] : [local(cell.detail), local(cell.detailShort)]
                draw(Cell(value: local(cell.value), unit: local(cell.unit), details: details,
                          warning: cell.mark == .warning, emphasis: cell.emphasis, bar: cell.bar), x: x, y: y, ink)
            }
            return
        }
        if row.mark == .question, !hasNumbers(row) {
            // The cause. A row without a tool carries it on its own second line.
            let line = alone && !dense ? y + 42.25 : base, x = alone && !dense ? Self.left : Self.short
            ink.badge("?", x: x, baseline: line)
            ink.text(value, x: x + 15, baseline: line, width: Self.right - x - 15, size: 11, color: TEQuotaInk.light)
            if !dense, !alone {
                ink.text(row.recovery.map(local) ?? detail, x: x, baseline: y + 42.25, width: Self.right - x, size: 11, color: TEQuotaInk.muted)
            }
            return
        }
        if row.emphasis == .plan {
            ink.text(value, x: Self.short, baseline: base, width: Self.right - Self.short, size: 11, color: TEQuotaInk.light)
            return
        }
        if let bar = row.bar {
            // Rows of an engine without the two columns: the main number, with its window's own name beside it.
            ink.text(local(row.label), x: Self.short, baseline: base, width: 80, size: 11, color: TEQuotaInk.muted)
            draw(Cell(value: value, unit: local(row.unit), details: [detail], warning: row.mark == .warning,
                      emphasis: row.emphasis, bar: bar), x: Self.long, y: y, ink)
            return
        }
        // A wallet: the amount in the second column, its label under it or, from five rows, in the first.
        let room = Self.right - Self.long
        let size: CGFloat = ink.width(value, size: 14, bold: true) <= room ? 14 : 11
        ink.text(value, x: Self.long, baseline: base, width: room, size: size,
                 color: row.emphasis == .value ? TEQuotaInk.light : TEQuotaInk.muted, bold: true)
        ink.text(detail, x: dense ? Self.short : Self.long, baseline: dense ? base : y + 42.25, width: dense ? 80 : room, size: 11,
                 color: TEQuotaInk.muted)
    }

    private struct Cell {
        let value: String
        let unit: String
        /// The small text, then its shorter form.
        let details: [String]
        let warning: Bool
        let emphasis: WireSurfaceEmphasis
        let bar: WireSurfaceBar?
    }

    private func draw(_ cell: Cell, x: CGFloat, y: CGFloat, _ ink: TEQuotaInk) {
        let width: CGFloat = 80, base = y + firstLine
        let color = cell.emphasis == .value ? TEQuotaInk.light : TEQuotaInk.muted
        let number = !cell.unit.isEmpty
        let size: CGFloat = number ? (cell.emphasis == .value && !dense ? 19 : 14) : dense ? 11 : 14
        var end = x + ink.text(cell.value, x: x, baseline: base, width: width, size: size, color: color, bold: true)
        if number {
            end += 1 + ink.text(cell.unit, x: end + 1, baseline: base, width: x + width - end - 1, size: 11, color: TEQuotaInk.muted)
        }
        if cell.warning {
            ink.badge("!", x: end + 5, baseline: base)
            end += 15
        }
        if let bar = cell.bar { ink.bar(bar, in: CGRect(x: x, y: y + barTop, width: 79.8, height: 4), lit: color, reach: needleReach) }
        // A time is never cut: its shorter form, else nothing.
        let room = dense ? x + width - end - 4 : 84
        guard let detail = cell.details.first(where: { !$0.isEmpty && ink.width($0, size: 11) <= room }) else { return }
        ink.text(detail, x: dense ? end + 4 : x, baseline: dense ? base : y + 42.25, width: room, size: 11,
                 color: cell.emphasis == .detail ? TEQuotaInk.light : TEQuotaInk.muted, align: dense ? .right : .left)
    }

    // MARK: Conclusion and time strip

    /// Where the parts of the conclusion stand.
    @MainActor private struct Conclusion {
        var size: CGFloat = 14
        var baseline: CGFloat = lower + 19.75
        /// What a forecast assumes, where the line has room for it, and where it stands.
        var lead = ""
        var leadLeft: CGFloat = left
        var leadWidth: CGFloat = 0
        /// The room of the name, and where its arrow stands. Without a subject there are none.
        var nameLeft: CGFloat = left
        var name: CGFloat = 0
        var chevron: CGFloat = left
        var rest: CGFloat = left
        var note: CGPoint?
        var frame: CGRect {
            CGRect(x: left - 4, y: lower + 2, width: chevron + 8 - left + 4, height: 29)
        }
    }
    private static let longestName: CGFloat = 140
    private static let shortestName: CGFloat = 60

    /// One line: "!" before a run-out, what a forecast assumes, the name, its arrow, what is said of it, and the grey note. The
    /// lead goes first, as on the Deck (#3192), where the line with the whole name is too long. Then the name gives way and
    /// the rest is never cut; only where that is not enough the type gets smaller. Of the notes only the basis of a forecast
    /// may go (`noteDrops`): any other one takes room from the name, else a line of its own.
    private func conclusion(_ ink: TEQuotaInk) -> Conclusion {
        let width = Self.right - Self.left, noted = ink.width(note, size: 11) + 5
        let strip = !(surface.lanes ?? []).isEmpty
        var out = Conclusion()
        /// The line without its name, and the least and the most the name takes.
        var fixed: CGFloat = 0, least: CGFloat = 0, most: CGFloat = 0
        var start = Self.left + (subject?.mark == .warning ? 15 : 0)
        let arrow: CGFloat = 13
        if let subject {
            let said = lead(subject), width14 = ink.width(said, size: 14, bold: true)
            let name = min(Self.longestName, ink.width(local(subject.name), size: 14, bold: true) + 0.1)
            if start - Self.left + width14 + name + arrow + ink.width(rest(subject), size: 14, bold: true) <= width {
                (out.lead, out.leadLeft, out.leadWidth) = (said, start, width14)
                start += width14
            }
        }
        for size: CGFloat in [14, 13, 12, 11] {
            out.size = size
            if let subject {
                most = min(Self.longestName, ink.width(local(subject.name), size: size, bold: true) + 0.1)
                least = min(most, Self.shortestName)
                fixed = start - Self.left + arrow + ink.width(rest(subject), size: size, bold: true)
            } else {
                fixed = ink.width(sentence, size: size, bold: true)
            }
            if fixed + least <= width { break }
        }
        var room = width - fixed
        if strip, !note.isEmpty {
            if room - noted >= (surface.noteDrops == true ? min(most, room) : least) {
                room -= noted
                out.note = CGPoint(x: 0, y: out.baseline)
            } else if surface.noteDrops != true {
                out.baseline = Self.lower + 13.5
                out.note = CGPoint(x: Self.left, y: Self.lower + 27)
            }
        } else if !note.isEmpty {
            out.note = CGPoint(x: Self.left, y: out.baseline + 20)
        }
        out.name = max(0, min(most, room))
        if let subject {
            // The highlight and hit area follow the ink, including the space left by an ellipsis.
            out.nameLeft = start
            let drawn = ink.fittedWidth(local(subject.name), width: out.name, size: out.size, bold: true)
            out.chevron = start + drawn + 4
            out.rest = start + drawn + arrow
        }
        if out.note?.x == 0 { out.note?.x = Self.left + min(width, fixed + out.name) + 5 }
        return out
    }

    private func rest(_ subject: WireSurfaceSubject) -> String {
        (retiredReset ? back : local(subject.rest)).trimmingCharacters(in: .whitespaces)
    }

    /// What the sentence says before the name: the pace that a forecast assumes (#3192).
    private func lead(_ subject: WireSurfaceSubject) -> String {
        let sentence = local(surface.sentence), said = local(subject.name) + local(subject.rest)
        return sentence.hasSuffix(said) ? String(sentence.dropLast(said.count)) : ""
    }

    private func drawConclusion(_ ink: TEQuotaInk) {
        guard subject != nil || !sentence.isEmpty || !note.isEmpty
            || surface.lanes?.isEmpty == false else { return }
        rule(Self.lower, ink)
        let line = conclusion(ink)
        if let subject {
            if subject.mark == .warning { ink.badge("!", x: Self.left, baseline: line.baseline) }
            ink.text(line.lead, x: line.leadLeft, baseline: line.baseline, width: line.leadWidth + 0.1, size: line.size,
                     color: TEQuotaInk.light, bold: true)
            ink.text(local(subject.name), x: line.nameLeft,
                     baseline: line.baseline, width: line.name, size: line.size, color: TEQuotaInk.light, bold: true)
            ink.chevron(x: line.chevron, baseline: line.baseline, lit: isLit(.conclusion))
            ink.text(rest(subject), x: line.rest, baseline: line.baseline, width: Self.right - line.rest + 0.1, size: line.size,
                     color: TEQuotaInk.light, bold: true)
        } else {
            ink.text(sentence, x: Self.left, baseline: line.baseline, width: Self.right - Self.left, size: line.size,
                     color: TEQuotaInk.light, bold: true, cut: .middle)
        }
        if let note = line.note {
            ink.text(self.note, x: note.x, baseline: note.y, width: Self.right - note.x + 0.1, size: 11, color: TEQuotaInk.muted)
        }
        drawStrip(ink)
        // About the subscriptions without a lane, or the peak hours of the only one.
        if let rest = surface.lanesRest {
            ink.text(local(rest), x: Self.left, baseline: Self.lower + 112, width: Self.right - Self.left, size: 11, color: TEQuotaInk.muted)
        } else if let legend = surface.peakLegend {
            // From 112 on; the longest one begins further left, so that it stays whole.
            let words = local(legend), width = ink.width(words, size: 11) + 0.1, x = max(Self.left, min(112, Self.right - width))
            ink.text(words, x: x, baseline: Self.lower + 112, width: Self.right - x, size: 11, color: TEQuotaInk.muted)
        }
    }

    /// The lanes the engine chose.
    private func drawStrip(_ ink: TEQuotaInk) {
        guard let lanes = surface.lanes, !lanes.isEmpty else { return }
        rule(Self.lower + 32, ink)
        let top = Self.laneTop, height: CGFloat = 7
        let bottom = top + CGFloat(lanes.count) * Self.lanePitch
        for day in surface.days {
            let label = local(day.label), width = ink.width(label, size: 11), at = EngineResetTimestampContract.date(day.at)
            let x = at.map { min(position($0) - width / 2, Self.right - width) } ?? Self.left
            ink.text(label, x: x, baseline: top - 6.25, width: width + 0.1, size: 11, color: TEQuotaInk.muted)
            // The label stands at noon, the tick where that day begins.
            guard let start = at.map({ position(calendar.startOfDay(for: $0)) }), start > Self.laneLeft, start < Self.right else { continue }
            ink.fill(CGRect(x: start - 0.5, y: top, width: 1, height: bottom - top), TEQuotaInk.unlit)
        }
        for (index, lane) in lanes.enumerated() {
            let middle = Self.laneMiddle(index)
            ink.text(local(lane.name), x: Self.left, baseline: middle + 3.75, width: 70, size: 11, color: TEQuotaInk.muted)
            // An old value does not say when the subscription can be used now: its lane is one grey band. One that has
            // no value, or waits for consent, has an empty lane.
            let row = surface.rows.first { $0.memberId == lane.memberId }
            let old = row?.emphasis == WireSurfaceEmphasis.none
            let known = row.map { ($0.mark != .question || hasNumbers($0)) && $0.emphasis != .plan } ?? true
            if old, known {
                ink.fill(CGRect(x: Self.laneLeft, y: middle - height / 2, width: Self.right - Self.laneLeft, height: height), TEQuotaInk.retained)
            }
            if known, !old { draw(lane.lane.bands, middle: middle, height: height, ink) }
            for peak in known ? lane.lane.peaks ?? [] : [] {
                guard let from = EngineResetTimestampContract.date(peak.from).map(position) else { continue }
                let end = EngineResetTimestampContract.date(peak.until).map(position) ?? Self.right
                guard end > from else { continue }
                ink.hatch(CGRect(x: from, y: middle - height / 2, width: end - from, height: height),
                          color: NSColor(white: 0, alpha: 0.85), width: 1, step: 3)
            }
            for reset in lane.lane.resets.compactMap({ EngineResetTimestampContract.date($0) }) {
                let x = position(reset), mark = height + 6
                ink.fill(CGRect(x: x - 1.5, y: middle - mark / 2, width: 3, height: mark), .black)
                ink.fill(CGRect(x: x - 0.5, y: middle - mark / 2, width: 1, height: mark), old ? TEQuotaInk.muted : TEQuotaInk.light)
            }
            for reset in (lane.lane.announced ?? []).compactMap({ EngineResetTimestampContract.date($0) }) {
                // #4288: only a day-only reset of today lies behind now. Its mark stands 8 pt in, as on the Deck
                // (#4142): whole and clear of the now line.
                let x = reset <= now ? Self.laneLeft + 8 : position(reset)
                ink.diamond(center: CGPoint(x: x, y: middle))
            }
        }
        ink.fill(CGRect(x: Self.laneLeft, y: top - 1, width: 1, height: bottom - top + 1), TEQuotaInk.accent)
    }

    /// The engine supplies a single weekday character on the strip. Keep clocks and calendar dates as given.
    static func stripTime(_ time: RowsText, chinese: Bool) -> String {
        guard chinese else { return time.en }
        let label = time.zh
        if let first = label.first, "日一二三四五六".contains(first), label.dropFirst().first == " " {
            return "周" + label
        }
        return label
    }

    /// Solid while the subscription can be used, dots while it cannot. The dots carry the two times around them: when it
    /// ran out at their left, when it is back at their right.
    private func draw(_ bands: [WireSurfaceBand], middle: CGFloat, height: CGFloat, _ ink: TEQuotaInk) {
        var start = Self.laneLeft
        var before: WireSurfaceBand?
        for band in bands {
            let end = max(start, EngineResetTimestampContract.date(band.until).map(position) ?? Self.right)
            defer { start = end; before = band }
            if band.usable {
                ink.fill(CGRect(x: start, y: middle - height / 2, width: end - start, height: height), TEQuotaInk.usable)
                continue
            }
            for x in stride(from: start, to: end, by: 3) {
                ink.fill(CGRect(x: x, y: middle - 0.5, width: min(1, end - x), height: 1), TEQuotaInk.muted)
            }
            // Short stretches stay without a time.
            guard end - start >= 0.22 * (Self.right - Self.laneLeft) else { continue }
            var room = end - start - 8
            /// A time is never cut: its shorter form, else nothing.
            func write(_ band: WireSurfaceBand?, atEnd: Bool, _ color: NSColor) {
                // Reserve the wider label in both languages so they show the same endpoints.
                for form in [band?.time, band?.timeShort].compactMap({ $0 }) {
                    let time = Self.stripTime(form, chinese: chinese)
                    guard !time.isEmpty else { continue }
                    let width = ink.width(time, size: 11)
                    let reserved = max(ink.width(form.en, size: 11), ink.width(Self.stripTime(form, chinese: true), size: 11))
                    guard reserved <= room else { continue }
                    let x = atEnd ? end - 4 - width : start + 4
                    ink.fill(CGRect(x: x - 2, y: middle - 5.5, width: width + 4, height: 11), .black)
                    ink.text(time, x: x, baseline: middle + 3.75, width: width + 0.1, size: 11, color: color)
                    room -= reserved + 8
                    return
                }
            }
            write(band, atEnd: true, before == nil ? TEQuotaInk.light : TEQuotaInk.muted)
            write(before, atEnd: false, TEQuotaInk.muted)
        }
    }

    private func position(_ date: Date) -> CGFloat {
        let share = date.timeIntervalSince(now) / (Double(surface.rangeDays ?? 7) * 86_400)
        return Self.laneLeft + CGFloat(min(1, max(0, share))) * (Self.right - Self.laneLeft)
    }

    // MARK: Alerts

    private static let alertTop: CGFloat = lower + 37

    private func drawAlerts(_ alerts: TEGlanceAlerts, _ ink: TEQuotaInk) {
        rule(Self.lower, ink)
        let baseline = Self.lower + (alerts.note.isEmpty ? 19.75 : 14)
        let used = ink.text(alerts.heading, x: Self.left, baseline: baseline, width: 200, size: 14, color: TEQuotaInk.light, bold: true)
        let rightColumn = Self.left + used + 8
        if !alerts.note.isEmpty {
            ink.text(alerts.note, x: rightColumn, baseline: baseline, width: Self.right - rightColumn, size: 11,
                     color: TEQuotaInk.muted, align: .right)
        }
        let hintLeft = alerts.note.isEmpty ? rightColumn : Self.left
        ink.text(alerts.hint, x: hintLeft, baseline: alerts.note.isEmpty ? baseline : Self.lower + 28,
                 width: Self.right - hintLeft, size: 11, color: TEQuotaInk.muted, align: .right)
        rule(Self.lower + 32, ink)
        for (index, row) in alerts.rows.enumerated() {
            let baseline = Self.alertTop + CGFloat(index) * 20 + 13.75
            if row.id == alerts.listedUpdate?.uuidString {
                ink.text(row.message, x: Self.left, baseline: baseline, width: Self.right - Self.left, size: 11,
                         color: alerts.update == nil ? TEQuotaInk.muted : TEQuotaInk.light)
                continue
            }
            let time = ink.width(row.time, size: 11), message = Self.left + 78
            ink.text(row.name, x: Self.left, baseline: baseline, width: 70, size: 11, color: TEQuotaInk.muted)
            ink.text(row.message, x: message, baseline: baseline, width: Self.right - message - (time > 0 ? time + 8 : 0), size: 11,
                     color: TEQuotaInk.light)
            ink.text(row.time, x: Self.right - time - 0.1, baseline: baseline, width: time + 0.1, size: 11, color: TEQuotaInk.muted)
        }
        if let more = alerts.more {
            ink.text(more, x: Self.left, baseline: Self.alertTop + CGFloat(alerts.rows.count) * 20 + 13.75, width: 200, size: 11,
                     color: TEQuotaInk.muted)
        }
    }
}
