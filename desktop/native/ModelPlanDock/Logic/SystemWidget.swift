// SPDX-License-Identifier: MIT
import Foundation

// Compiled directly into the extension too. Only a current verdict has a freshness deadline.
public enum SystemWidgetState: Codable, Equatable, Sendable {
    case fresh(staleAt: Date?), risk(staleAt: Date?), usedUp(staleAt: Date?)
    case paidUse(staleAt: Date?), amount(staleAt: Date?), today(staleAt: Date?)
    case stale, unavailable, loading

    public func caption(english: Bool) -> String {
        switch self {
        case .fresh: return english ? "left" : "剩"
        case .risk: return english ? "runs out early" : "会提前用完"
        case .usedUp: return english ? "used up" : "用完"
        case .paidUse: return english ? "Overage" : "超额"
        case .amount: return english ? "Balance" : "余额"
        case .today: return english ? "today" : "今天"
        case .stale: return english ? "old" : "旧"
        case .unavailable: return english ? "No data" : "读不到"
        case .loading: return english ? "Reading" : "读取中"
        }
    }

    var deadline: Date? {
        switch self {
        case .fresh(let date), .risk(let date), .usedUp(let date),
             .paidUse(let date), .amount(let date), .today(let date): return date
        default: return nil
        }
    }

    // surfaces.glanceRest keeps the engine order within each urgency class.
    var rank: Int {
        switch self {
        case .usedUp: return 0
        case .risk: return 1
        default: return 2
        }
    }
}

public struct SystemWidgetRow: Codable, Equatable, Sendable {
    public let name: String
    public let remaining: Int?
    public let reset: Date?
    public let readAt: Date?
    public let state: SystemWidgetState

    public init(name: String, remaining: Int?, reset: Date?, readAt: Date?, state: SystemWidgetState) {
        self.name = name
        self.remaining = remaining
        self.reset = reset
        self.readAt = readAt
        self.state = state
    }

    func at(_ date: Date) -> Self {
        // A reset does not prove a refill. Retain only the last observed value.
        let passed = reset.map { $0 <= date } ?? false
        let old = passed || (state.deadline.map { $0 <= date } ?? false)
        return Self(name: name, remaining: remaining, reset: passed ? nil : reset,
                    readAt: readAt, state: old ? .stale : state)
    }
}

public struct SystemWidgetTimeline: Sendable {
    public let date: Date
    public let rows: [SystemWidgetRow]

    public static func entries(_ rows: [SystemWidgetRow], now: Date) -> [Self] {
        let changes = rows.flatMap { [$0.reset, $0.state.deadline].compactMap { $0 } }
        var result = [Self]()
        for date in [now] + Set(changes.filter { $0 > now }).sorted() {
            let ordered = rows.map { $0.at(date) }.sorted { $0.state.rank < $1.state.rank }
            if ordered != result.last?.rows {
                result.append(Self(date: date, rows: ordered))
            }
        }
        return result
    }
}

public enum SystemWidgetLink {
    public static func url(for row: SystemWidgetRow) -> URL? {
        var link = URLComponents()
        link.scheme = "modelplan-widget"
        link.host = "deck"
        link.queryItems = [URLQueryItem(name: "name", value: row.name)]
        return link.url
    }

    public static func isValid(_ url: URL) -> Bool {
        guard let link = URLComponents(url: url, resolvingAgainstBaseURL: false),
              link.scheme == "modelplan-widget", link.host == "deck", link.path.isEmpty,
              link.port == nil, link.user == nil, link.password == nil, link.fragment == nil,
              let items = link.queryItems, items.count == 1, items[0].name == "name",
              let value = items[0].value else { return false }
        return !value.isEmpty && value.utf8.count <= 256
    }

    public static func index(for url: URL, rows: [SystemWidgetRow]) -> Int? {
        guard isValid(url) else { return nil }
        let matches = rows.indices.filter { self.url(for: rows[$0]) == url }
        return matches.count == 1 ? matches.first : nil
    }
}

public enum SystemWidgetStore {
    public static let kind = "ModelPlan.SystemWidget"

    private static var file: URL? {
        #if os(macOS)
        guard let group = Bundle.main.object(forInfoDictionaryKey: "ModelPlanWidgetGroup") as? String,
              !group.isEmpty else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?
            .appendingPathComponent("subscriptions-v1.json")
        #else
        return nil
        #endif
    }

    public static var enabled: Bool { file != nil }

    public static func read() -> [SystemWidgetRow] {
        guard let file else { return [] }
        return (try? JSONDecoder().decode([SystemWidgetRow].self, from: Data(contentsOf: file))) ?? []
    }

    public static func publish(_ rows: [SystemWidgetRow]) throws -> Bool {
        guard let file else { return false }
        return try publish(rows, to: file)
    }

    public static func publish(_ rows: [SystemWidgetRow], to file: URL) throws -> Bool {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        let data = try encoder.encode(rows)
        let previous = try? Data(contentsOf: file)
        guard data != previous else { return false }
        try data.write(to: file, options: .atomic)
        guard let previous, let old = try? JSONDecoder().decode([SystemWidgetRow].self, from: previous)
        else { return true }
        // The face displays clocks to the minute. Persist finer clock changes without
        // spending a reload on every poll within the same minute.
        func minute(_ date: Date?) -> Double? { date.map { floor($0.timeIntervalSince1970 / 60) } }
        let now = Date()
        func visible(_ rows: [SystemWidgetRow]) -> [SystemWidgetRow] {
            rows.map { $0.at(now) }.sorted { $0.state.rank < $1.state.rank }
        }
        return !visible(old).elementsEqual(visible(rows)) { a, b in
            a.name == b.name && a.remaining == b.remaining &&
            a.state.caption(english: true) == b.state.caption(english: true) &&
            minute(a.readAt) == minute(b.readAt) && minute(a.reset) == minute(b.reset)
        }
    }
}
