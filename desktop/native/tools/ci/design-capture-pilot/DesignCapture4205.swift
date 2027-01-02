// SPDX-License-Identifier: MIT
// #4205: synthetic deliveries shared with the bilingual Deck state checks.
import AppKit
import WebKit
import XCTest
@testable import ModelPlanAppIntegration

private struct QuotaPictureLabels: Decodable {
    let shortName, longName: String
    let five, day, used, model, models, reset, wait, paid, returnLine, basis: String
    let month, period, incomplete, nothing, missing, today, past, none, one, all, some: String
    let showUsed, available, early, likely, compactLikely: String
    let modelReturn, unknownModel, failedToday, lateDay, monthlyReset, monthlyFull: String
    let failedLate: String
    let allLate, widest: [String]
}

extension G1SettingsJourneys {
    func testHostedDesignCapture4205() async throws {
        try await edgeCaptures("quota-verdict") { capture, suffix, locale, dark in
            let labels = try JSONDecoder().decode(QuotaPictureLabels.self, from: edgeOutput(["quota-4205-labels", locale]))
            func draw(_ state: String, at: Date? = nil, _ steps: @escaping EdgeDeckSteps) async throws -> [[String: Any]] {
                try await edgeDeck(capture, area: "quota-4205-" + state, suffix: suffix, locale: locale, dark: dark,
                                   fixedNow: at, freezeClock: true, initialRange: .sevenDays,
                                   showUsed: state == "show-used", steps: steps)
            }
            var images = try await edgeDeck(capture, area: "quota-verdict", suffix: suffix, locale: locale, dark: dark,
                               freezeClock: true) { page in
                try await page.waitDOM("[...document.querySelectorAll('[data-role=quota-verdict]')].filter(cell => cell.textContent.trim()).length === 4")
                let all = try await page.image("deck-quota-all")
                try await page.press("key-sub-1")
                try await page.waitDOM("""
                    ['quota-today', 'quota-days', 'quota-weeks'].every(role =>
                      document.querySelector('[data-role=' + role + ']')?.textContent.trim())
                    && document.querySelector('[data-role=quota-today]')?.textContent.includes('09:10')
                    && document.querySelector('[data-role=quota-days]')?.textContent.includes('\(labels.day)')
                    && !document.querySelector('[data-role=quota-days]')?.textContent.includes('12%')
                    && document.querySelector('[data-role=tape-lane] > span')?.textContent === '\(labels.five)'
                    && document.querySelector('.te-window-row [role=rowheader] b')?.textContent === '\(labels.five)'
                    """)
                return [all, try await page.image("deck-quota-one")]
            }
            images += try await draw("used-up") { page in
                try await page.waitDOM("""
                    (() => {
                      const cells = [...document.querySelectorAll('[data-role=quota-verdict]')];
                      return cells.length === 4 && cells[0].textContent.includes('\(labels.used)')
                        && cells[1].textContent.includes('\(labels.model)')
                        && cells[2].textContent.includes('\(labels.reset)')
                        && !cells[3].textContent.trim() && !!cells[3].closest('[role=row]').querySelector('[data-role=never-read]');
                    })()
                    """)
                let all = try await page.image("deck-quota-all-used-up")
                try await page.press("key-sub-1")
                try await page.waitDOM("""
                    document.querySelector('.te-home-window-note')?.textContent.toLowerCase().includes('\(labels.wait)')
                    && document.querySelector('.te-quota-conclusion')?.textContent.includes('12:00')
                    """)
                return [all, try await page.image("deck-quota-one-used-up")]
            }
            images += try await draw("models") { page in
                try await page.waitDOM("""
                    [...document.querySelectorAll('[data-role=quota-verdict]')].some(cell =>
                      cell.textContent.includes('\(labels.models)') && cell.textContent.includes('\(labels.modelReturn)'))
                    """)
                return [try await page.image("deck-quota-all-used-up-models")]
            }
            images += try await draw("paid") { page in
                try await page.press("key-sub-1")
                try await page.waitDOM("""
                    document.querySelector('.te-home-window-note')?.textContent.includes('\(labels.paid)')
                    && document.querySelector('.te-quota-conclusion')?.textContent.toLowerCase().includes('\(labels.returnLine)')
                    """)
                return [try await page.image("deck-quota-one-used-up-paid")]
            }
            images += try await draw("forecast") { page in
                try await page.waitDOM("""
                    document.querySelector('.te-quota-conclusion')?.textContent.includes('\(labels.shortName)')
                    && document.querySelector('[data-role=pace-basis]')?.hidden === false
                    && document.querySelector('.te-quota-conclusion')?.textContent.includes('15:30')
                    """)
                return [try await page.image("deck-quota-all-forecast-line")]
            }
            images += try await draw("forecast-claude") { page in
                try await page.waitDOM("""
                    document.querySelector('.te-quota-conclusion')?.textContent.includes('\(labels.longName)')
                    && document.querySelector('[data-role=pace-basis]')?.hidden === true
                    && document.querySelector('.te-quota-conclusion')?.title.includes('\(labels.basis)')
                    && document.querySelector('.te-quota-conclusion')?.textContent.includes('21:00')
                    """)
                return [try await page.image("deck-quota-all-forecast-line-claude")]
            }
            images += try await draw("monthly") { page in
                try await page.waitDOM("[...document.querySelectorAll('.te-quota-home-labels small')].some(label => label.textContent === '\(labels.month)')")
                let all = try await page.image("deck-quota-all-monthly")
                try await page.press("key-sub-1")
                try await page.waitDOM("document.querySelector('.te-home-window-label small')?.textContent === '\(labels.period)'")
                try await page.waitDOM("""
                    (() => {
                      const time = document.querySelector('.te-window-row [data-role=quota-value] small');
                      return !!time && (time.title || time.textContent) === '\(labels.monthlyFull)'
                        && ['\(labels.monthlyFull)', '\(labels.monthlyReset)'].includes(time.textContent)
                        && time.scrollWidth <= time.clientWidth;
                    })()
                    """)
                return [all, try await page.image("deck-quota-all-monthly-one")]
            }
            images += try await draw("history") { page in
                func open(_ key: Int, today: String, weeks: String) async throws {
                    if key > 1 {
                        try await page.press("key-all")
                        try await page.waitDOM("document.querySelectorAll('[data-role=quota-verdict]').length === 4")
                    }
                    try await page.press("key-sub-\(key)")
                    try await page.waitDOM("""
                        document.querySelector('[data-role=quota-today]')?.textContent.includes('\(today)')
                        && document.querySelector('[data-role=quota-weeks]')?.textContent.includes('\(weeks)')
                        && document.querySelectorAll('[data-role=quota-days] span[title]').length === 3
                        """)
                }
                try await open(1, today: labels.incomplete, weeks: labels.none)
                let incomplete = try await page.image("deck-quota-one-incomplete")
                try await open(2, today: labels.nothing, weeks: labels.one)
                let nothing = try await page.image("deck-quota-one-incomplete-nothing")
                try await open(3, today: labels.missing, weeks: labels.all)
                let missing = try await page.image("deck-quota-one-incomplete-no-reading")
                try await open(4, today: labels.today, weeks: labels.some)
                try await page.waitDOM("document.querySelector('[data-role=quota-days]')?.textContent.includes('\(labels.past)')")
                return [incomplete, nothing, missing, try await page.image("deck-quota-one-incomplete-past")]
            }
            images += try await draw("show-used") { page in
                try await page.press("key-sub-1")
                try await page.waitDOM("""
                    (() => {
                      const week = document.querySelector('[data-reading$=":week"]');
                      const clip = week?.querySelector('.te-reading-clip');
                      const figure = [...(clip?.children ?? [])].filter(node => !node.matches('.te-warning'))
                        .map(node => node.textContent).join('').trim();
                      return week?.dataset.remaining === '52'
                        && clip.querySelector('.te-warning')?.textContent === '!'
                        && figure === '\(labels.showUsed)';
                    })()
                    """)
                return [try await page.image("deck-quota-one-show-used")]
            }
            images += try await draw("reserve") { page in
                try await page.press("key-sub-1")
                try await page.waitDOM("""
                    document.querySelector('[data-role=quota-home-position]')?.textContent === '1–4 / 5'
                    && !!document.querySelector('.te-home-reserve')
                    && !!document.querySelector('[data-role=quota-today]')
                    && !!document.querySelector('[data-role=quota-days]')
                    """)
                let first = try await page.image("deck-quota-one-reserve")
                _ = try await page.web.evaluateJavaScript("""
                    const list = document.querySelector('[data-role=quota-home-window-scroll]');
                    list.scrollTop = list.scrollHeight;
                    """)
                try await page.waitDOM("document.querySelector('[data-role=quota-home-position]')?.textContent === '2–5 / 5'")
                return [first, try await page.image("deck-quota-one-reserve-end")]
            }
            images += try await draw("api-spend") { page in
                try await page.press("key-sub-1")
                try await page.waitDOM("""
                    document.querySelector('[data-role=quota-spend][data-range=today]')?.textContent.includes('$1.50')
                    && document.querySelector('[data-role=quota-spend][data-range="7d"]')?.textContent.includes('$3.25')
                    && !document.querySelector('[data-role=quota-home-balance], [data-role=quota-home-single-usage]')
                    """)
                return [try await page.image("deck-quota-one-api-spend")]
            }
            images += try await draw("preview") { page in
                try await page.press("key-sub-1")
                try await page.waitDOM("!!document.querySelector('.te-window-row [data-reading$=\":week\"]')")
                XCTAssertTrue(page.window.makeFirstResponder(page.web))
                _ = try await page.web.evaluateJavaScript("document.querySelector('[data-role=quota-tape]').focus()")
                try await self.stepQuotaTape(page, count: 1)
                try await page.waitDOM("""
                    document.querySelector('.te-quota-conclusion')?.textContent.includes('\(labels.available)')
                    && document.querySelector('.te-window-row:has([data-reading$=":week"]) .te-home-window-note')?.textContent.includes('\(labels.early)')
                    && document.querySelector('.te-window-row:has([data-reading$=":week:opus"]) .te-home-window-note')?.textContent.trim() === ''
                    """)
                let left = try await page.image("deck-quota-preview-left")
                // Each preview picture counts only while the page is still in the preview after it.
                try await page.waitDOM("""
                    !!document.querySelector('.te-quota-conclusion [data-role=tape-preview-word]')
                    && document.querySelector('.te-quota-conclusion')?.textContent.includes('\(labels.available)')
                    """)
                try await self.stepQuotaTape(page, count: 4)
                try await page.waitDOM("""
                    document.querySelector('.te-quota-conclusion')?.title.includes('\(labels.likely)')
                    && document.querySelector('.te-quota-conclusion .te-tape-event-name')?.textContent === '\(labels.shortName)'
                    && ['\(labels.likely)', '\(labels.compactLikely)'].some(text =>
                      document.querySelector('.te-quota-conclusion [data-role=tape-state]')?.textContent.includes(text))
                    && document.querySelector('.te-window-row:has([data-reading$=":week"]) .te-home-window-note')?.textContent.includes('\(labels.used)')
                    && document.querySelector('.te-window-row:has([data-reading$=":week:opus"]) .te-home-window-note')?.textContent.trim() === ''
                    && document.querySelector('.te-window-row:has([data-reading$=":week"]) [data-role=reading-number]')?.textContent === '12%'
                    && document.querySelector('.te-quota-conclusion').getBoundingClientRect().height
                      < 1.5 * parseFloat(getComputedStyle(document.querySelector('.te-quota-conclusion')).lineHeight)
                    && document.querySelector('.te-quota-conclusion [data-role=tape-state]').getBoundingClientRect().right
                      - document.querySelector('.te-quota-conclusion').getBoundingClientRect().right <= 0.001
                    """)
                let used = try await page.image("deck-quota-preview-used")
                try await page.waitDOM("document.querySelector('.te-quota-conclusion')?.title.includes('\(labels.likely)')")
                return [left, used]
            }
            images += try await draw("days-late") { page in
                try await page.press("key-sub-1")
                try await page.waitDOM("document.querySelector('[data-role=quota-days]')?.textContent.includes('\(labels.lateDay)')")
                return [try await page.image("deck-quota-one-days-late")]
            }
            // Every word of the days row is on the glass: none past the cell's side or under its row, and no line cut.
            func daysWhole(_ texts: [String]) -> String {
                """
                (() => {
                  const cell = document.querySelector('[data-role=quota-days] .te-quota-history');
                  if (!cell) return false;
                  const box = cell.getBoundingClientRect(), row = cell.closest('[role=row]').getBoundingClientRect();
                  const words = document.createRange();
                  words.selectNodeContents(cell);
                  return ['\(texts.joined(separator: "', '"))'].every(text => cell.textContent.includes(text))
                    && [...cell.querySelectorAll('*')].every(part => part.scrollWidth <= part.clientWidth)
                    && [...words.getClientRects()].every(part => part.right <= box.right + .5 && part.bottom <= row.bottom + .5);
                })()
                """
            }
            images += try await draw("days-all-late") { page in
                try await page.press("key-sub-1")
                try await page.waitDOM(daysWhole(labels.allLate))
                return [try await page.image("deck-quota-one-days-all-late")]
            }
            images += try await draw("days-widest") { page in
                try await page.press("key-sub-1")
                try await page.waitDOM(daysWhole(labels.widest))
                return [try await page.image("deck-quota-one-days-widest")]
            }
            let failedAt = try XCTUnwrap(Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 30, hour: 14, minute: 5)))
            images += try await draw("today-failed", at: failedAt) { page in
                try await page.press("key-sub-1")
                try await page.waitDOM("document.querySelector('[data-role=quota-today] .te-muted')?.textContent === '\(labels.failedToday)'")
                return [try await page.image("deck-quota-one-today-failed")]
            }
            images += try await draw("today-failed-late", at: failedAt) { page in
                try await page.press("key-sub-1")
                try await page.waitDOM("""
                    (() => {
                      const line = document.querySelector('[data-role=quota-today] .te-quota-history > b.te-muted');
                      return line?.textContent === '\(labels.failedLate)' && line.scrollWidth <= line.clientWidth;
                    })()
                    """)
                return [try await page.image("deck-quota-one-today-failed-late")]
            }
            images += try await draw("model-unknown") { page in
                try await page.waitDOM("""
                    [...document.querySelectorAll('[data-role=quota-verdict]')].some(cell =>
                      cell.textContent.includes('\(labels.unknownModel)') && cell.textContent.includes('\(labels.modelReturn)'))
                    """)
                return [try await page.image("deck-quota-all-model-unknown")]
            }
            return images
        }
    }

    private func stepQuotaTape(_ page: EdgeDeckPage, count: Int) async throws {
        for _ in 0..<count {
            for type in [NSEvent.EventType.keyDown, .keyUp] {
                let event = try XCTUnwrap(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: .shift,
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: page.window.windowNumber,
                    context: nil, characters: "\u{F703}", charactersIgnoringModifiers: "\u{F703}",
                    isARepeat: false, keyCode: 124))
                if type == .keyDown { page.web.keyDown(with: event) } else { page.web.keyUp(with: event) }
            }
            try await Task.sleep(for: .milliseconds(50))
        }
    }
}
