// SPDX-License-Identifier: MIT
import Foundation
import OSLog
import ModelPlanWire
import ModelPlanDock
import ModelPlanShellInterface

public enum CockpitBridgeError: Error {
  case invalidContext, unavailable, limit, invalidMessage, staleContext, unsupportedPageContract
}
public struct CockpitEngineContext: Equatable, Sendable {
  public let sessionID: UUID, storeEpoch: String, generation: UInt64
  public init(sessionID: UUID, storeEpoch: String, generation: UInt64) throws {
    guard !storeEpoch.isEmpty, storeEpoch.utf16.count <= 128,
      !storeEpoch.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }),
      !["legacy", "unavailable"].contains(storeEpoch)
    else { throw CockpitBridgeError.invalidContext }
    self.sessionID = sessionID
    self.storeEpoch = storeEpoch
    self.generation = generation
  }
}
public struct CockpitQueryTicket: Equatable, Sendable {
  public let pageID: UUID
  public let context: CockpitEngineContext
  public let viewRevision: UInt64
}
/// CKP-SHELL-40 (owner D205): v1 is night-only. The cockpit renders the night look whatever the macOS
/// appearance or the saved theme; the day paths in the page and in this module stay intact behind this one
/// switch. v1.1 turns the day cockpit back on by setting `dayCockpit` (default off) at launch.
public enum CockpitDayPolicy {
  private static let lock = NSLock()
  private static var enabled = false
  /// Off in v1. Tests flip it and restore it; nothing else writes it.
  public static var dayCockpit: Bool {
    get { lock.lock(); defer { lock.unlock() }; return enabled }
    set { lock.lock(); defer { lock.unlock() }; enabled = newValue }
  }
  /// The theme the cockpit may show for a requested one.
  public static func resolve(_ requested: CockpitAppearance.Theme) -> CockpitAppearance.Theme {
    dayCockpit ? requested : .night
  }
  /// The same pin for the field page's own theme enum.
  public static func resolveField(dark: Bool) -> Bool { dayCockpit ? dark : true }
}
public struct CockpitAppearance: Equatable, Sendable {
  public enum Theme: String, Sendable { case day, night }
  public enum Locale: String, Sendable {
    case en
    case zhCN = "zh-CN"
  }
  /// D444 (owner, 2026-11-25): one cockpit layout; the short (640) version is retired.
  public enum Profile: String, Sendable { case full }
  /// D604 (owner 2026-12-07): the night colourway from Settings > Appearance. Graphite is the page's default, so the wire
  /// carries `skin` only for grey and an absent field means graphite (like `memberOrder`).
  public enum Skin: String, Sendable {
    case graphite, grey, teSystem, teSilver, teBlack
    public var usesTE: Bool { self == .teSystem || self == .teSilver || self == .teBlack }
    /// Resolve the TE finish for every surface; system follows the current macOS appearance.
    public func teTheme(systemIsDark: @autoclosure () -> Bool) -> Theme {
      switch self {
      case .teSilver: return .day
      case .teBlack: return .night
      default: return systemIsDark() ? .night : .day
      }
    }
  }
  public let theme: Theme, locale: Locale, profile: Profile
  public let reduceMotion: Bool, reduceTransparency: Bool, shutterClosed: Bool, detached: Bool
  public let redBelow: Int
  public let yellowBelow: Int
  /// Settings "Project names": off withholds project labels from every cockpit surface.
  public let showProjectNames: Bool
  /// Settings "Percentage mode" = used (SET-9-10): the engine table shows used, text and bars.
  public let showUsedPercent: Bool
  /// Settings "Show all models" (D135): the fader deck lifts the own-plans filter and the 12-fader cap.
  public let showAllModels: Bool
  /// Settings "Cockpit size": native window geometry only, never sent to the page.
  public let size: CockpitSize
  /// D244 (owner 2026-11-13): the saved subscription order from Settings › Subscriptions, shared with the
  /// widget. Members it names come first in this order; the rest follow in the engine's order. Empty = default.
  public let memberOrder: [String]
  /// Subscription visibility from Settings and the TE Subscriptions window's Hide (member keys, or a tool id for an
  /// entry with no member key); session data remains available to the tape.
  public let hiddenMembers: [String]
  public let skin: Skin
  public let teContrast: Bool, teKeySounds: Bool, teSelfTest: Bool, teMotionOff: Bool, teTour: Bool, teCanUpdate: Bool, teSteadyLamp: Bool
  fileprivate var teFields: [String: Bool] {
    guard skin.usesTE else { return [:] }
    return ["teContrast": teContrast, "teKeySounds": teKeySounds, "teSelfTest": teSelfTest, "teMotionOff": teMotionOff, "teTour": teTour, "teCanUpdate": teCanUpdate, "teSteadyLamp": teSteadyLamp]
  }
  /// The same appearance with another theme. The Glance page takes its theme from its own plate's finish; the Deck keeps its own.
  public func withTheme(_ theme: Theme) -> CockpitAppearance {
    CockpitAppearance(theme: theme, locale: locale, profile: profile, reduceMotion: reduceMotion, reduceTransparency: reduceTransparency, shutterClosed: shutterClosed, detached: detached, redBelow: redBelow, yellowBelow: yellowBelow, showProjectNames: showProjectNames, showUsedPercent: showUsedPercent, showAllModels: showAllModels, size: size, memberOrder: memberOrder, hiddenMembers: hiddenMembers, skin: skin, teContrast: teContrast, teKeySounds: teKeySounds, teSelfTest: teSelfTest, teMotionOff: teMotionOff, teTour: teTour, teCanUpdate: teCanUpdate, teSteadyLamp: teSteadyLamp)
  }
  public init(theme: Theme, locale: Locale, profile: Profile, reduceMotion: Bool = false, reduceTransparency: Bool = false, shutterClosed: Bool = false, detached: Bool = false, redBelow: Int? = nil, yellowBelow: Int? = nil, showProjectNames: Bool = true, showUsedPercent: Bool = false, showAllModels: Bool = false, size: CockpitSize = .standard, memberOrder: [String] = [], hiddenMembers: [String] = [], skin: Skin = .graphite, teContrast: Bool = false, teKeySounds: Bool = false, teSelfTest: Bool = false, teMotionOff: Bool = false, teTour: Bool = false, teCanUpdate: Bool = false, teSteadyLamp: Bool = false) {
    self.skin = skin
    self.teContrast = teContrast; self.teKeySounds = teKeySounds; self.teSelfTest = teSelfTest; self.teMotionOff = teMotionOff; self.teTour = teTour; self.teCanUpdate = teCanUpdate; self.teSteadyLamp = teSteadyLamp
    self.showProjectNames = showProjectNames; self.showUsedPercent = showUsedPercent; self.showAllModels = showAllModels; self.size = size
    var seen = Set<String>()
    self.memberOrder = Array(memberOrder.filter { $0 != "all" && CockpitMemberScopes.isValidKey($0) && seen.insert($0).inserted }.prefix(256))
    seen.removeAll()
    self.hiddenMembers = Array(hiddenMembers.filter { CockpitMemberScopes.isHiddenEntry($0) && seen.insert($0).inserted }.prefix(256))
    let critical = QuotaColour.red(redBelow)
    self.redBelow = critical
    self.yellowBelow = QuotaColour.yellow(yellowBelow, above: critical)
    self.reduceMotion = reduceMotion; self.reduceTransparency = reduceTransparency; self.shutterClosed = shutterClosed; self.detached = detached
    self.theme = theme
    self.locale = locale
    self.profile = profile
  }
}
/// CKP-SHELL-50 (WP-09): the one time range every range-dependent figure follows (usage, ≈cost, speed, share,
/// ranking). The app owns it and keeps it across restarts; the menu bar, the title bar and the big-screen keys only
/// show it and ask to change it. Quota, resets, alerts and sessions are "now" and never follow it. A fresh profile
/// starts at 7d, the range the design's totals are drawn in (V1-FINAL §8.1 "7天 ≈$383 788M").
public enum CockpitRange: String, CaseIterable, Equatable, Sendable {
  case today, sevenDays = "7d", thirtyDays = "30d"
  public static let initial: CockpitRange = .sevenDays
  /// T cycles Today → 7d → 30d → Today.
  public var next: CockpitRange {
    switch self { case .today: return .sevenDays; case .sevenDays: return .thirtyDays; case .thirtyDays: return .today }
  }
}
public struct CockpitShellState: Equatable, Sendable {
  public enum Profile: String, Sendable { case open, closed }
  /// D444: one layout, so the wire's `tier` is always `tall` (the key stays for the page's exact-key check).
  public enum Tier: String, Sendable { case tall }
  public let profile: Profile
  public let tier: Tier
  public let scope: String
  /// Explicit app selection, including a repeated selection of the same member on a TE page.
  public let scopeRevision: Int?
  /// CKP-SHELL-50: the app's range, sent with the shell so the page has it before its first render.
  public let range: CockpitRange
  /// A native member read is in flight; the Overview refresh waits for it.
  public let refreshing: Bool
  /// b8-owner-63: the engine is slow to answer the open page's read; the page's waiting line says so (no alert).
  public let busy: Bool
  /// D532 option B: an app update is waiting; the page lights a small blue lamp on the gear. Sent only when true.
  public let updateAvailable: Bool
  public let readersOffText: [String: String]?
  public let attached: Bool, forcedClosed: Bool
  public init(closed: Bool, attached: Bool, forcedClosed: Bool, tier: Tier, scope: String = "all", range: CockpitRange = .initial, refreshing: Bool = false, busy: Bool = false, updateAvailable: Bool = false, scopeRevision: Int? = nil, readersOffText: [String: String]? = nil) {
    self.tier = tier; self.scope = scope; self.range = range; self.refreshing = refreshing; self.busy = busy; self.updateAvailable = updateAvailable
    self.scopeRevision = scopeRevision
    self.readersOffText = readersOffText
    self.profile = closed || forcedClosed ? .closed : .open
    self.attached = attached; self.forcedClosed = forcedClosed
  }
  var fields: [String: Any] {
    var out: [String: Any] = ["profile": profile.rawValue, "attached": attached, "forcedClosed": forcedClosed, "tier": tier.rawValue, "scope": scope, "range": range.rawValue, "refreshing": refreshing, "busy": busy]
    if updateAvailable { out["updateAvailable"] = true }
    if let scopeRevision { out["scopeRevision"] = scopeRevision }
    if let readersOffText { out["readersOffText"] = readersOffText }
    return out
  }
}
public struct CockpitVisibility: Equatable, Sendable {
  public let visible: Bool, occluded: Bool, key: Bool
  public init(visible: Bool, occluded: Bool, key: Bool) {
    self.visible = visible
    self.occluded = occluded
    self.key = key
  }
  var active: Bool { visible && !occluded && key }
}
/// D831: the offered app update as the pages list it. It stays listed once read; only `read` changes.
public struct TEUpdateAlert: Equatable, Sendable {
  public let id: UUID
  public let read: Bool
  public init(id: UUID, read: Bool) { self.id = id; self.read = read }
  var fields: [String: Any] { ["teUpdateReminder": id.uuidString.lowercased(), "teUpdateRead": read] }
}

public enum CockpitIntent: Equatable, Sendable {
  case historyConsent(String)
  case deckConsent(tool: String, sources: Set<String>), deckDetent, deckTape(Date?), teTourDone, teCheckUpdates, openReaderPermissions
  case chooseSetup, openSettings, openSettingsSubscriptions, openSettingsUpdate, close, detach, putBack, shutterToggle, openField
  case openHistory(String)
  /// D695 / spec 1.3 (TE Glance form only): the page's 展开 / 到完整面板 key and ⌘↩, its last Esc (after its own layers),
  /// and ⌘W. The host routes them to the entry state machine; a Deck page never sends them (`admitsGlanceActions`).
  case glanceToDeck, glanceEscape, glanceDismiss
  case glanceOpenMember(String)
  /// #1756: Glance's "Allow in the Deck" on this tool's consent disclosure: the Deck opens on that disclosure.
  case glanceConsent(String)
  /// D63: open the enlarged field focused on the rocket with this published display name (resolved by the host).
  case openFieldAt(String)
  case scopeSelect(String)
  /// CKP-SHELL-50: the page asks the app for this range (big-screen key or T). The app decides and echoes it in the shell.
  case rangeSelect(CockpitRange)
  /// Owner D277 (CKP-ENG-27): read this shown member again, or every member for `all`. The host resolves the key
  /// against its own members and asks the engine through the widget's per-member refresh.
  case retryReadings
  case refreshMember(String)
  /// b8-owner-55 (D549): open Settings › Subscriptions at a row: `supported` (the supported, not installed list), `detected`
  /// (the detected, not added section) or one tool the host named as detected in its last `detected` message.
  case openSettingsRow(String)
  /// G3-56: the caution identities the owner has acknowledged by pressing the lamp. The coordinator keeps them.
  case cautionAck([String])
  case unreadAck([String])
  case teAcknowledgeUpdate(UUID)
  /// D136: the favourite (long-press pinned) model ids, most recent first. The coordinator keeps them across restarts.
  case pinnedModels([String])
  case openWebsite(CockpitWebsiteLink)
  /// Plugin columns (macrevc-844-1): the plugins the page runs now; the host samples exactly these. Accepted while the
  /// page is hidden too (it reports [] when it stops showing them).
  case pluginsRunning([String])
  /// A plugin edit made on the page (right-click Remove or the + menu), as `CockpitPluginWire.canonical` JSON.
  case pluginsEdit(Data)
  /// D376: the page's right-click Remove on a plugin key; the app confirms and turns that plugin off.
  case pluginClose(String)
  /// D466: announcements the open cockpit drew for the first time; the host records them in the shared news clock.
  case newsLook([CockpitNewsLookEvent])
}
/// D466: one announcement's answer from the host's shared news clock (`DockNewsClock`, key `id#status`).
/// `until` is when it stops being news at the latest; nil means it is no longer news.
public struct CockpitNewsItem: Equatable, Sendable {
  public enum Status: String, Sendable { case announced, confirmed }
  public let id: String, status: Status, until: Date?
  public init(id: String, status: Status, until: Date?) { self.id = id; self.status = status; self.until = until }
}
public struct CockpitNewsLookEvent: Equatable, Sendable {
  public let id: String, status: CockpitNewsItem.Status
  /// A look the page made before the host negotiated news and replays now: when it was made. nil = just now.
  public let at: Date?
  public init(id: String, status: CockpitNewsItem.Status, at: Date? = nil) { self.id = id; self.status = status; self.at = at }
}
/// A typed public page, never a URL from the page: native builds the address from these fields.
public struct CockpitWebsiteLink: Equatable, Sendable {
  public enum Page: String, Sendable { case effort, methodology }
  public let page: Page, value: String
  public init?(page: String?, value: String?) {
    guard let page = page.flatMap(Page.init(rawValue:)), let value, (1...64).contains(value.utf8.count),
      value.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || [45, 46, 95].contains($0) })
    else { return nil }
    self.page = page; self.value = value
  }
  public var url: URL {
    var parts = URLComponents(); parts.scheme = "https"; parts.host = "modelplan.ai"; parts.path = "/" + page.rawValue
    switch page {
    case .effort: parts.queryItems = [.init(name: "model", value: value)]
    case .methodology: parts.fragment = value
    }
    return parts.url!
  }
}
public enum CockpitReceipt: Equatable {
  case ready, rendered, cleared
  case nextDeadline(UInt64?)
  case deadlinePending(UUID)
  /// D466: a deadline the page sent on its own (a news look from the user's input, outside any host message).
  case unsolicitedDeadline(UInt64?)
  /// D466: the page's deadline report in answer to a host message that needs no receipt (`news`, `seen`). It moves the
  /// refresh timing only; it is never a reason to send that message again (no message ping-pong).
  case answerDeadline(UInt64?)
  case action(CockpitIntent)
}
public struct CockpitMessageSource {
  public let mainFrame: Bool, origin: String
  public init(mainFrame: Bool, origin: String) {
    self.mainFrame = mainFrame
    self.origin = origin
  }
}

// Replies have scalar fields plus two bounded flat string arrays: the three-string `capabilities` of `ready` and the
// `ids` of `unreadAck`, `cautionAck`, `pinnedModels` and `pluginsRunning`. The only
// nested values are the `plugins` body of `pluginsEdit` (macrevc-844-1) and the `frame` of `hardwareFrame` (P2-22),
// scanned with their own bounds. No other key may carry an array or an object. Reject duplicate keys at every level
// before JSONSerialization can collapse them.
enum FlatReply {
  static let unreadIDLimit = 128
  static let nestedDepth = 4, nestedKeys = 64, nestedItems = 32, nestedBytes = 65_536
  static func parse(_ raw: String) throws -> [String: Any] {
    guard let bytes = raw.data(using: .utf8), bytes.count <= 1_048_576 else {
      throw CockpitBridgeError.limit
    }
    let a = Array(bytes)
    var i = 0
    var keys = Set<String>()
    func white() { while i < a.count && [9, 10, 13, 32].contains(a[i]) { i += 1 } }
    func string() throws -> String {
      let start = i
      guard i < a.count, a[i] == 34 else { throw CockpitBridgeError.invalidMessage }
      i += 1
      while i < a.count {
        let c = a[i]
        i += 1
        if c == 92 {
          guard i < a.count else { throw CockpitBridgeError.invalidMessage }
          i += 1
          continue
        }
        if c == 34 {
          let value = try JSONDecoder().decode(String.self, from: Data(a[start..<i]))
          guard value.utf16.count <= 65536 else { throw CockpitBridgeError.limit }
          return value
        }
      }
      throw CockpitBridgeError.invalidMessage
    }
    // The `plugins` body: objects, arrays and scalars, at most `nestedDepth` containers deep, `nestedKeys` unique keys per
    // object, `nestedItems` items per array and `nestedBytes` bytes. CockpitPluginWire.canonical then checks its shape.
    var nestedStart = 0
    // Items per nested array; the `newsLook` events list may carry up to 64 (one per news item the host sent).
    var nestedItemLimit = nestedItems
    func scalar() throws {
      let literal: (String) -> Bool = { word in
        let w = Array(word.utf8)
        guard i + w.count <= a.count, Array(a[i..<(i + w.count)]) == w else { return false }
        i += w.count; return true
      }
      if literal("true") || literal("false") || literal("null") { return }
      let start = i
      while i < a.count, a[i] == 45 || a[i] == 43 || a[i] == 46 || a[i] == 69 || a[i] == 101 || (48...57).contains(a[i]) { i += 1 }
      guard i > start, i - start <= 32 else { throw CockpitBridgeError.invalidMessage }
    }
    func nested(_ depth: Int) throws {
      guard depth <= nestedDepth, i - nestedStart <= nestedBytes else { throw CockpitBridgeError.limit }
      white()
      guard i < a.count else { throw CockpitBridgeError.invalidMessage }
      if a[i] == 34 { _ = try string(); return }
      guard a[i] == 123 || a[i] == 91 else { try scalar(); return }
      let object = a[i] == 123, close: UInt8 = object ? 125 : 93
      i += 1; white()
      if i < a.count, a[i] == close { i += 1; return }
      var names = Set<String>(), count = 0
      while true {
        count += 1
        guard count <= (object ? nestedKeys : nestedItemLimit) else { throw CockpitBridgeError.limit }
        if object {
          white()
          let name = try string()
          guard names.insert(name).inserted else { throw CockpitBridgeError.invalidMessage }
          white()
          guard i < a.count, a[i] == 58 else { throw CockpitBridgeError.invalidMessage }
          i += 1
        }
        try nested(depth + 1)
        white()
        guard i < a.count else { throw CockpitBridgeError.invalidMessage }
        let end = a[i]; i += 1
        if end == close { break }
        guard end == 44 else { throw CockpitBridgeError.invalidMessage }
      }
      guard i - nestedStart <= nestedBytes else { throw CockpitBridgeError.limit }
    }
    white()
    guard i < a.count, a[i] == 123 else { throw CockpitBridgeError.invalidMessage }
    i += 1
    while true {
      white()
      let key = try string()
      guard keys.insert(key).inserted, keys.count <= 64 else {
        throw CockpitBridgeError.invalidMessage
      }
      white()
      guard i < a.count, a[i] == 58 else { throw CockpitBridgeError.invalidMessage }
      i += 1
      white()
      if i < a.count, a[i] == 34 {
        _ = try string()
      } else if key == "plugins" || key == "frame", i < a.count, a[i] == 123 {
        // `frame` (P2-22, `hardwareFrame`): a te-hardware v1 frame; acceptHardwareFrame checks its exact shape.
        let start = i
        nestedStart = i
        try nested(1)
        guard i - start <= nestedBytes else { throw CockpitBridgeError.limit }
      } else if key == "events", i < a.count, a[i] == 91 {
        // D466 `newsLook {events:[{id,status[,atUnixMs]}]}`: one array of small objects; `accept` checks the exact shape.
        let start = i
        nestedStart = i; nestedItemLimit = 64
        try nested(1)
        nestedItemLimit = nestedItems
        guard i - start <= nestedBytes else { throw CockpitBridgeError.limit }
      } else if ["capabilities", "ids", "sources"].contains(key), i < a.count, a[i] == 91 {
        // Ready capabilities, action identities and the disclosed Deck sources are flat string arrays.
        let limit = key == "ids" ? unreadIDLimit : key == "sources" ? 2 : 3
        i += 1; white()
        var count = 0
        while i < a.count, a[i] != 93 {
          guard count < limit else { throw CockpitBridgeError.limit }
          _ = try string(); count += 1; white()
          guard i < a.count else { throw CockpitBridgeError.invalidMessage }
          if a[i] == 93 { break }
          guard a[i] == 44 else { throw CockpitBridgeError.invalidMessage }
          i += 1; white()
          guard i < a.count, a[i] != 93 else { throw CockpitBridgeError.invalidMessage }
        }
        guard i < a.count, a[i] == 93 else { throw CockpitBridgeError.invalidMessage }
        i += 1
      } else if key == "plugins", i < a.count, a[i] == 123 {
        // Plugin columns: the page's `pluginsEdit` body is the one nested value. Skip it as a balanced object (strings
        // read with escapes); CockpitPluginPreferences.fromPage then checks its exact shape.
        let start = i
        var depth = 0
        repeat {
          guard i < a.count, i - start <= 65_536 else { throw CockpitBridgeError.limit }
          switch a[i] {
          case 34: _ = try string(); continue
          case 123, 91: depth += 1
          case 125, 93: depth -= 1
          default: break
          }
          i += 1
        } while depth > 0
      } else if key == "deadlineUnixMs", i + 4 <= a.count, Array(a[i..<(i + 4)]) == Array("null".utf8) {
        i += 4
      } else {
        guard i < a.count, (key == "version" && a[i] == 50) || (key == "appearanceVersion" && (a[i] == 49 || a[i] == 50)) else {
          throw CockpitBridgeError.invalidMessage
        }
        i += 1
      }
      white()
      guard i < a.count else { throw CockpitBridgeError.invalidMessage }
      let end = a[i]
      i += 1
      if end == 125 { break }
      guard end == 44 else { throw CockpitBridgeError.invalidMessage }
    }
    white()
    guard i == a.count, let object = try JSONSerialization.jsonObject(with: bytes) as? [String: Any]
    else { throw CockpitBridgeError.invalidMessage }
    return object
  }
}

/// The page sends opaque caution identities (a member reference, a window id and a severity). Bounded and printable only.
public enum CockpitCautionIdentities {
  public static let maxCount = 64, maxBytes = 200
  public static func valid(_ ids: [String]) -> Bool {
    ids.count <= maxCount && ids.allSatisfy { !$0.isEmpty && $0.utf8.count <= maxBytes && $0.utf8.allSatisfy { $0 >= 32 && $0 != 127 } }
  }
  /// G3-135: only an identity led by a verified subscription reference (16 hex) names the same account after a restart.
  /// A fallback member's identity is kept in memory for the session and never written to disk.
  public static func durable(_ ids: [String]) -> [String] {
    ids.filter { id in
      guard let data = id.data(using: .utf8), let array = (try? JSONSerialization.jsonObject(with: data)) as? [Any], let first = array.first as? String else { return false }
      return first.utf8.count == 16 && first.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }
    }
  }
}

public final class CockpitBridgeState {
  public let pageID: UUID
  public private(set) var context: CockpitEngineContext
  public private(set) var viewRevision: UInt64 = 0
  public private(set) var blocked = true, disposed = false, ready = false
  /// b15: the page acknowledged a clear to an unknown floor (the engine connection was lost). It holds no private view
  /// and stays blocked for data until a context is adopted, but it may show its waiting state and take shell state.
  public private(set) var clearedAwaitingFloor = false
  /// macrevb-1810-1 (F05): the view a pending clear replaced (nil once its receipt arrives).
  private struct PreClearView: Equatable { let sessionID: UUID, storeEpoch: String, generation: UInt64, revision: UInt64 }
  private var preClear: PreClearView?
  public static let requiredCapabilities: Set<String> = ["appearanceUpdates", "shellState", "shellActions"]
  public private(set) var readyCapabilities: Set<String> = []
  public private(set) var appearanceVersion: Int?
  public var supportsAppearance: Bool { ready && readyCapabilities == Self.requiredCapabilities && appearanceVersion == 2 }
  private var authoritative = true
  public var teUpdateAlert: TEUpdateAlert?
  /// G3-56: set before `load`; the page restores its acknowledged cautions from it.
  public var ackedCautions: [String] = []
  /// D136: favourite model ids restored from the app's own file; sent on load.
  public var pinnedModels: [String] = []
  /// D695: only the Glance form's host takes the three Glance actions; a Deck page that sent one is refused.
  public var admitsGlanceActions = false
  /// Plugin columns: the host sent its plugin state (`plugins`); only then may it push readings or accept the page's
  /// plugin actions. The page keeps its negotiation across a clear, so this does too.
  public private(set) var pluginsSent = false
  /// D466: true once the host sent a `news` message; the page then posts `newsLook` actions.
  public private(set) var newsSent = false
  /// The request id of the last envelope built (set by `envelope`).
  private var lastEnvelopeID: UUID?
  /// The `news` / `seen` messages the page may still answer with a deadline report (bounded: older ones are forgotten,
  /// and an answer to a forgotten one is then taken as unsolicited, which never re-sends anything either).
  private var answerable: [UUID] = []
  private func noteAnswerable() {
    guard let id = lastEnvelopeID else { return }
    answerable.append(id); if answerable.count > 8 { answerable.removeFirst(answerable.count - 8) }
  }
  /// D474 decision 3: true once the host sent a `seen` message (the page answers it with a fresh deadline report).
  public private(set) var seenSent = false
  /// The clock a replayed look's `atUnixMs` is checked against (a test seam).
  var newsNow: () -> Date = { Date() }
  static let newsLookSkew: TimeInterval = 60, newsLookMaxAge: TimeInterval = 24 * 3600
  private var loaded = false, hostSequence: UInt64 = 0, pageSequence: UInt64 = 0
  private var visibility = CockpitVisibility(visible: false, occluded: true, key: false)
  private var retiredSessions = Set<UUID>(), retiredEpochs = Set<String>(),
    historyTools = Set<String>()
  private struct Pending {
    let kind: String
    let sequence: UInt64
    let tools: Set<String>
    let members: Set<String>
  }
  private var pending: [UUID: Pending] = [:]
  private var scopeMembers = Set<String>()
  struct BufferedDeadline { let value: UInt64? }
  private struct EarlyDeadline {
    let requestID: UUID, sequence: UInt64, floorSequence: UInt64, ticket: CockpitQueryTicket
    let value: UInt64?
  }
  private var latestDisplayRequest: UUID?, deadlineReportRequest: UUID?, appearanceAwaitingAck: UUID?
  private var earlyDeadline: EarlyDeadline?, bufferedDeadline: BufferedDeadline?
  private var deadlineBasisSequence: UInt64 = 0
  private static let maximumUnixMs: UInt64 = 8_640_000_000_000_000
  public init(context: CockpitEngineContext, pageID: UUID = UUID()) {
    self.context = context
    self.pageID = pageID
  }
  /// Recovery contract (step 2): the host's correlated health probe for this page. main.ts `state(pageId)` answers
  /// only for its own page; a replaced one answers "mismatch", which is never taken as liveness. The page id is a UUID,
  /// so it is safe inside the script's string literal. The controller adopts it in step 2b; until then it probes
  /// without the id, as before.
  public var probeScript: String {
    "const c=window.modelPlanCockpit;return c&&typeof c.state==='function'?String(c.state('\(pageID.uuidString)')):'missing'"
  }
  public var queryTicket: CockpitQueryTicket? {
    ready && !blocked && !disposed
      ? CockpitQueryTicket(pageID: pageID, context: context, viewRevision: viewRevision) : nil
  }
  private func envelope(
    _ type: String, extra: [String: Any] = [:], receipt: String? = nil, tools: Set<String> = [], members: Set<String> = [], deadlineReport: Bool = false, appearanceDeadline: Bool = false
  ) throws -> String {
    guard !disposed, hostSequence < UInt64.max, pending.count < 32 else {
      throw CockpitBridgeError.unavailable
    }
    hostSequence += 1
    let id = UUID()
    lastEnvelopeID = id
    var body: [String: Any] = [
      "version": 2, "pageId": pageID.uuidString, "requestId": id.uuidString,
      "sessionId": context.sessionID.uuidString, "storeEpoch": context.storeEpoch,
      "generation": String(context.generation), "viewRevision": String(viewRevision),
      "sequence": String(hostSequence), "type": type,
    ]
    for (k, v) in extra { body[k] = v }
    let data = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
    guard data.count <= 1_048_576 else { throw CockpitBridgeError.limit }
    if let receipt { pending[id] = Pending(kind: receipt, sequence: hostSequence, tools: tools, members: members) }
    if type == "display" { latestDisplayRequest = id; cancelDeadlineReports(); deadlineBasisSequence = hostSequence }
    if deadlineReport { cancelDeadlineReports(); deadlineReportRequest = id; deadlineBasisSequence = hostSequence }
    if appearanceDeadline { cancelDeadlineReports(); appearanceAwaitingAck = id; deadlineBasisSequence = hostSequence }
    return String(decoding: data, as: UTF8.self)
  }
  public func load(_ appearance: CockpitAppearance, shell: CockpitShellState) throws -> String {
    guard !loaded else { throw CockpitBridgeError.unavailable }
    guard CockpitMemberScopes.isValidKey(shell.scope) else { throw CockpitBridgeError.invalidMessage }
    loaded = true
    var presentation: [String: Any] = [
        "theme": appearance.theme.rawValue, "locale": appearance.locale.rawValue,
        "reduceMotion": appearance.reduceMotion, "reduceTransparency": appearance.reduceTransparency,
        "showProjectNames": appearance.showProjectNames,
    ]
    for (key, value) in appearance.teFields { presentation[key] = value }
    if appearance.skin.usesTE, let teUpdateAlert { presentation.merge(teUpdateAlert.fields) { _, new in new } }
    var extra: [String: Any] = [
      "appearance": presentation, "shell": shell.fields, "redBelow": appearance.redBelow, "yellowBelow": appearance.yellowBelow, "showUsedPercent": appearance.showUsedPercent, "showAllModels": appearance.showAllModels,
    ]
    // G3-56: sent only when there is something to restore, so a page that has none sees the unchanged contract.
    if CockpitCautionIdentities.valid(ackedCautions), !ackedCautions.isEmpty { extra["ackedCautions"] = ackedCautions }
    if CockpitCautionIdentities.valid(pinnedModels), Set(pinnedModels).count == pinnedModels.count, !pinnedModels.isEmpty { extra["pinnedModels"] = pinnedModels }
    // D244: likewise the saved member order; absent means the engine's default order.
    if !appearance.memberOrder.isEmpty { extra["memberOrder"] = appearance.memberOrder }
    if !appearance.hiddenMembers.isEmpty { extra["hiddenMembers"] = appearance.hiddenMembers }
    // D604: only grey is named; absent means graphite, so a page and a host that predate the skin still agree.
    if appearance.skin == .grey { extra["skin"] = appearance.skin.rawValue }
    return try envelope("load", extra: extra, receipt: "ready")
  }
  public func setAppearance(_ appearance: CockpitAppearance, deadlineEligible: Bool = false) throws -> String {
    guard ready, !blocked, supportsAppearance else { throw CockpitBridgeError.unavailable }
    let correlated = deadlineEligible && visibility.visible && !visibility.occluded
    var extra: [String: Any] = [
      "theme": appearance.theme.rawValue, "locale": appearance.locale.rawValue,
      "reduceMotion": appearance.reduceMotion, "reduceTransparency": appearance.reduceTransparency,
      "showProjectNames": appearance.showProjectNames, "redBelow": appearance.redBelow, "yellowBelow": appearance.yellowBelow, "showUsedPercent": appearance.showUsedPercent, "showAllModels": appearance.showAllModels,
    ]
    for (key, value) in appearance.teFields { extra[key] = value }
    if appearance.skin.usesTE, let teUpdateAlert { extra.merge(teUpdateAlert.fields) { _, new in new } }
    // D244: absent means the default order, so a reset in Settings reaches an open page too.
    if !appearance.memberOrder.isEmpty { extra["memberOrder"] = appearance.memberOrder }
    if !appearance.hiddenMembers.isEmpty { extra["hiddenMembers"] = appearance.hiddenMembers }
    if appearance.skin == .grey { extra["skin"] = appearance.skin.rawValue }
    return try envelope("appearance", extra: extra, appearanceDeadline: correlated)
  }
  public func setShell(_ shell: CockpitShellState) throws -> String {
    // b15: shell state carries no private data, so a page cleared to an unknown floor may take it (its busy line).
    guard ready, !blocked || clearedAwaitingFloor, !disposed, supportsAppearance else { throw CockpitBridgeError.unavailable }
    guard CockpitMemberScopes.isValidKey(shell.scope), scopeMembers.isEmpty || scopeMembers.contains(shell.scope) else { throw CockpitBridgeError.invalidMessage }
    return try envelope("shell", extra: shell.fields)
  }
  /// CKP-SHELL-33 (D178/D186/D188): lights (or puts out) every base bell with the amber nozzle glow during a rack
  /// put-back or a key detach. No receipt: the page only paints it.
  public func setIgnition(_ on: Bool) throws -> String {
    guard ready, !blocked, supportsAppearance else { throw CockpitBridgeError.unavailable }
    return try envelope("ignition", extra: ["on": on])
  }
  /// WP-22 (macrevb-1062-3): the enlarged field's selection, a public model id (the page's identity bound: 1-128
  /// characters, no control characters) or nil when it was cleared there. No receipt: the page only shows it.
  public func setSelection(_ model: String?) throws -> String {
    guard ready, !blocked, supportsAppearance else { throw CockpitBridgeError.unavailable }
    guard model.map(Self.isPublicModelID) ?? true else { throw CockpitBridgeError.invalidMessage }
    return try envelope("select", extra: ["model": model.map { $0 as Any } ?? NSNull()])
  }
  /// Owner 11-19 (#1062): the enlarged field closed (any close path); the page ignores the porthole click that bounces
  /// off it. No receipt.
  public func fieldClosed() throws -> String {
    guard ready, !blocked, supportsAppearance else { throw CockpitBridgeError.unavailable }
    return try envelope("fieldClosed")
  }
  static func isPublicModelID(_ id: String) -> Bool {
    !id.isEmpty && id.utf16.count <= 128 && !id.unicodeScalars.contains { $0.value < 0x20 || $0.value == 0x7f }
  }
  public func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) throws -> String {
    guard ticket == queryTicket else { throw CockpitBridgeError.staleContext }
    // A newer display retires all prior unacknowledged display receipts.
    pending = pending.filter { $0.value.kind != "rendered" }
    let (object, dropped) = try Self.finiteObject(data)
    lastNonFinitePaths = dropped
    let tools = Set(data.projection.rows.filter { $0.kind == .tool && !$0.invalid }.map { $0.id })
    return try envelope("display", extra: ["data": object], receipt: "rendered", tools: tools, members: CockpitMemberScopes.keys(data))
  }
  /// G3-86: JSON has no NaN or infinity, so one such number made the whole display unencodable. It is sent
  /// as null (the page shows that value as unavailable); the controller logs the field paths, never the values.
  public private(set) var lastNonFinitePaths: [String] = []
  private static let nonFiniteMarker = "\u{0}modelplan.nonfinite.7f1c2a"
  static func finiteObject(_ data: WireCockpitData) throws -> (Any, [String]) {
    let encoder = JSONEncoder()
    encoder.nonConformingFloatEncodingStrategy = .convertToString(
      positiveInfinity: nonFiniteMarker, negativeInfinity: nonFiniteMarker, nan: nonFiniteMarker)
    var dropped: [String] = []
    let object = replacingNonFinite(try JSONSerialization.jsonObject(with: encoder.encode(data)), path: "data", dropped: &dropped)
    return (object, dropped)
  }
  private static func replacingNonFinite(_ value: Any, path: String, dropped: inout [String]) -> Any {
    if let text = value as? String, text == nonFiniteMarker { dropped.append(path); return NSNull() }
    if let object = value as? [String: Any] {
      var out: [String: Any] = [:]
      for (key, child) in object { out[key] = replacingNonFinite(child, path: path + "." + key, dropped: &dropped) }
      return out
    }
    if let array = value as? [Any] {
      return array.enumerated().map { replacingNonFinite($0.element, path: path + "[\($0.offset)]", dropped: &dropped) }
    }
    return value
  }
  /// G3-86: a display the delivery queue refused never reaches the page, so no receipt is awaited for it.
  /// The page keeps the last display it rendered until the refresh that replaces this one.
  func abandonDisplay(_ id: UUID) {
    guard pending[id]?.kind == "rendered" else { return }
    pending[id] = nil
    if earlyDeadline?.requestID == id { earlyDeadline = nil }
  }
  func cancelDeadlineReports() {
    deadlineReportRequest = nil; appearanceAwaitingAck = nil; earlyDeadline = nil; bufferedDeadline = nil
  }
  var currentDisplayRequest: UUID? { latestDisplayRequest }
  var hasPendingDisplay: Bool {
    guard let id = latestDisplayRequest else { return false }
    return pending[id]?.kind == "rendered"
  }
  func awaitsDisplayReceipt(_ id: UUID) -> Bool {
    !disposed && !blocked && visibility.visible && !visibility.occluded &&
      latestDisplayRequest == id && pending[id]?.kind == "rendered"
  }
  var currentDeadlineTrigger: UUID? { deadlineReportRequest }
  var currentAppearanceTrigger: UUID? { appearanceAwaitingAck }
  func isCurrentAppearance(_ id: UUID) -> Bool { appearanceAwaitingAck == id && !disposed && !blocked }
  @discardableResult func acknowledgeAppearance(_ id: UUID) -> Bool {
    guard isCurrentAppearance(id), visibility.visible, !visibility.occluded else { return false }
    appearanceAwaitingAck = nil
    if let early = earlyDeadline {
      // Appearance has no Web rendered receipt: its early report reserves its
      // page sequence on arrival, so a later valid action may advance it.
      guard early.requestID == id, early.ticket == queryTicket, early.sequence <= pageSequence else {
        cancelDeadlineReports(); return false
      }
      bufferedDeadline = BufferedDeadline(value: early.value)
      earlyDeadline = nil; deadlineReportRequest = nil
    } else { deadlineReportRequest = id }
    return true
  }
  func isCurrentDisplay(_ id: UUID) -> Bool { latestDisplayRequest == id && !disposed && !blocked }
  func isCurrentDeadlineTrigger(_ id: UUID) -> Bool { deadlineReportRequest == id && !disposed && !blocked }
  func awaitsDeadlineReceipt(_ id: UUID) -> Bool {
    !disposed && !blocked && visibility.visible && !visibility.occluded &&
      (deadlineReportRequest == id || appearanceAwaitingAck == id ||
       (latestDisplayRequest == id && pending[id]?.kind == "rendered" && pending[id]?.sequence == deadlineBasisSequence) ||
       (earlyDeadline?.requestID == id && (latestDisplayRequest == id || appearanceAwaitingAck == id)))
  }
  func takeBufferedDeadline() -> BufferedDeadline? {
    defer { bufferedDeadline = nil }
    return bufferedDeadline
  }
  func tick(nowUnixMs: UInt64, reason: CockpitDeadlineReason) throws -> String {
    guard ready, !blocked, !disposed, visibility.visible, !visibility.occluded,
      nowUnixMs <= Self.maximumUnixMs else { throw CockpitBridgeError.unavailable }
    return try envelope("tick", extra: ["nowUnixMs": String(nowUnixMs), "reason": reason.rawValue], deadlineReport: true)
  }
  /// Plugin columns: the saved plugin choices (CockpitPluginPreferences.bridgeJSON), checked by the page's own rules.
  public func setPlugins(_ json: Data) throws -> String {
    guard ready, !blocked, supportsAppearance else { throw CockpitBridgeError.unavailable }
    guard let canonical = CockpitPluginWire.canonical(json: json),
      let body = try? JSONSerialization.jsonObject(with: canonical) else { throw CockpitBridgeError.invalidMessage }
    let raw = try envelope("plugins", extra: ["plugins": body])
    pluginsSent = true
    return raw
  }
  /// D466: the shared news clock's answers (at most 64). `untilUnixMs` is a decimal string, null = no longer news.
  /// No receipt: the page only reads it.
  public func news(_ items: [CockpitNewsItem]) throws -> String {
    guard ready, !blocked else { throw CockpitBridgeError.unavailable }
    guard items.count <= 64, items.allSatisfy({ Self.isPublicModelID($0.id) }) else { throw CockpitBridgeError.invalidMessage }
    let body: [[String: Any]] = items.map { item in
      let until: Any = item.until.flatMap { date -> String? in
        let ms = (date.timeIntervalSince1970 * 1000).rounded(.down)
        return ms.isFinite && ms >= 0 && ms <= 8_640_000_000_000_000 ? String(Int64(ms)) : nil
      }.map { $0 as Any } ?? NSNull()
      return ["id": item.id, "status": item.status.rawValue, "untilUnixMs": until]
    }
    let raw = try envelope("news", extra: ["items": body])
    newsSent = true; noteAnswerable()
    return raw
  }
  /// D474 decision 3 (C13, C45; contract `desktop/tests/shared/seen-subscriptions.json`): the member keys that had a good
  /// reading on this Mac. At most 64, no repeats, never "all", each a valid member key. No receipt: the page only reads it.
  public func seen(_ ids: [String]) throws -> String {
    guard ready, !blocked else { throw CockpitBridgeError.unavailable }
    guard ids.count <= 64, Set(ids).count == ids.count,
      ids.allSatisfy({ $0 != "all" && CockpitMemberScopes.isValidKey($0) }) else { throw CockpitBridgeError.invalidMessage }
    let raw = try envelope("seen", extra: ["ids": ids])
    seenSent = true; noteAnswerable()
    return raw
  }
  /// b8-owner-55 (D549): the tools this Mac has, from the engine's consent facts, so the empty cockpit can name a detected
  /// tool. At most 32, unique lowercase ids, short printable names. No receipt: the page only reads it. The ids marked
  /// detected are the only tools an `openSettingsRow` action may name afterwards.
  public func detected(_ tools: [CockpitDetectedTool], idle: Bool = false) throws -> String {
    guard ready, !blocked else { throw CockpitBridgeError.unavailable }
    guard tools.count <= 32, Set(tools.map(\.id)).count == tools.count, tools.allSatisfy(\.isValid) else { throw CockpitBridgeError.invalidMessage }
    var extra: [String: Any] = ["tools": tools.map { tool in
      var item: [String: Any] = ["id": tool.id, "name": tool.name, "detected": tool.detected]
      if !tool.quotaSources.isEmpty { item["quotaSources"] = tool.quotaSources }
      if !tool.quotaLocations.isEmpty { item["quotaLocations"] = tool.quotaLocations }
      if tool.historyConsentPending { item["historyConsentPending"] = true }
      return item
    }]
    // macrevb-1463-1: no reading path is allowed, so the engine will not answer; the page shows the guide, not "Reading".
    if idle { extra["idle"] = true }
    let raw = try envelope("detected", extra: extra)
    detectedToolIDs = Set(tools.filter(\.detected).map(\.id))
    historyConsentIDs = Set(tools.filter { $0.detected && $0.historyConsentPending }.map(\.id))
    deckQuotaSources = Dictionary(uniqueKeysWithValues: tools.filter { $0.detected && !$0.quotaSources.isEmpty }
      .map { ($0.id, Set($0.quotaSources)) })
    return raw
  }
  /// b8-owner-55: the tool ids the host last sent as detected.
  public private(set) var detectedToolIDs: Set<String> = []
  private var historyConsentIDs: Set<String> = []
  private var deckQuotaSources: [String: Set<String>] = [:]
  func stillDisclosesDeckQuota(forTool tool: String, sources: Set<String>) -> Bool {
    ready && !blocked && !disposed && !sources.isEmpty && deckQuotaSources[tool] == sources
  }
  /// Plugin columns: one reading for a running plugin. Only after `plugins`, and only to a visible, unoccluded page.
  public func pluginData(id: String, data: [String: Any]) throws -> String {
    guard ready, !blocked, pluginsSent, visibility.visible, !visibility.occluded else { throw CockpitBridgeError.unavailable }
    guard CockpitPluginWire.validID(id), JSONSerialization.isValidJSONObject(data) else { throw CockpitBridgeError.invalidMessage }
    return try envelope("pluginData", extra: ["id": id, "data": data])
  }
  /// Plugin columns: open this plugin's big screen (the widget card's action, #1096). Only after `plugins`; the page
  /// refuses it for a plugin that is not enabled. No receipt: presentation only.
  public func openPluginScreen(id: String) throws -> String {
    guard ready, !blocked, pluginsSent else { throw CockpitBridgeError.unavailable }
    guard CockpitPluginWire.validID(id) else { throw CockpitBridgeError.invalidMessage }
    return try envelope("pluginScreen", extra: ["id": id])
  }
  /// D695 (spec 1.3, TE Glance form): whether the Deck is open elsewhere, so the top key reads 到完整面板. No receipt:
  /// presentation only (bridge.ts `glance`).
  public func glance(offersDeck: Bool) throws -> String {
    guard ready, !blocked, admitsGlanceActions else { throw CockpitBridgeError.unavailable }
    return try envelope("glance", extra: ["offersDeck": offersDeck])
  }
  /// #3596: the Deck may have moved on by delivery time. Name the failed instant so it can check.
  func endFailedPreview(at: Date) throws -> String {
    guard ready, !blocked, supportsAppearance else { throw CockpitBridgeError.unavailable }
    let ms = (at.timeIntervalSince1970 * 1000).rounded()
    guard ms >= 0, ms <= Double(Self.maximumUnixMs) else { throw CockpitBridgeError.invalidMessage }
    return try envelope("endFailedPreview", extra: ["atUnixMs": String(UInt64(ms))])
  }
  /// #1756 (TE Deck): open this tool's consent disclosure (Glance handed it over). No receipt: presentation only.
  public func consentReview(tool: String) throws -> String {
    guard ready, !blocked else { throw CockpitBridgeError.unavailable }
    guard Self.isToolID(tool) else { throw CockpitBridgeError.invalidMessage }
    return try envelope("consentReview", extra: ["tool": tool])
  }
  /// An engine tool key as the page checks it (lowercase letters and digits, then also - and _; 1-32).
  static func isToolID(_ value: String) -> Bool {
    let scalars = Array(value.unicodeScalars)
    return (1...32).contains(scalars.count) && scalars.enumerated().allSatisfy { index, c in
      (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || (index > 0 && (c == "_" || c == "-"))
    }
  }
  public func setVisibility(_ value: CockpitVisibility) throws -> String {
    // F05: like shell state, visibility carries no private data; a page cleared to an unknown floor takes it so its keys
    // follow the window's key state during an engine restart.
    guard ready, !blocked || clearedAwaitingFloor, !disposed else { throw CockpitBridgeError.unavailable }
    if !value.visible || value.occluded { cancelDeadlineReports() }
    visibility = value
    return try envelope(
      "visibility", extra: ["visible": value.visible, "occluded": value.occluded, "key": value.key])
  }
  public func clear(adopting next: CockpitEngineContext? = nil) throws -> String {
    guard loaded, viewRevision < UInt64.max else { throw CockpitBridgeError.unavailable }
    let nextFloorKnown = next != nil
    let next = next ?? context
    guard !retiredSessions.contains(next.sessionID), !retiredEpochs.contains(next.storeEpoch),
      next.storeEpoch != context.storeEpoch || next.generation >= context.generation
    else { throw CockpitBridgeError.staleContext }
    if next.sessionID != context.sessionID { retiredSessions.insert(context.sessionID) }
    if next.storeEpoch != context.storeEpoch { retiredEpochs.insert(context.storeEpoch) }
    guard retiredSessions.count <= 128, retiredEpochs.count <= 128 else {
      throw CockpitBridgeError.limit
    }
    authoritative = nextFloorKnown
    // macrevb-1810-1: the view this clear replaces; until its receipt a dismissal from exactly this view is still taken.
    preClear = PreClearView(sessionID: context.sessionID, storeEpoch: context.storeEpoch, generation: context.generation, revision: viewRevision)
    context = next
    viewRevision += 1
    blocked = true
    clearedAwaitingFloor = false
    historyTools.removeAll()
    scopeMembers.removeAll()
    deckQuotaSources.removeAll()
    historyConsentIDs.removeAll()
    latestDisplayRequest = nil; cancelDeadlineReports()
    pending.removeAll()
    return try envelope("clear", receipt: "cleared")
  }
  public func unload() -> String? {
    let message = try? envelope("unload")
    dispose()
    return message
  }
  public func dispose() {
    disposed = true
    preClear = nil
    blocked = true
    clearedAwaitingFloor = false
    ready = false
    readyCapabilities.removeAll(); appearanceVersion = nil
    historyTools.removeAll()
    scopeMembers.removeAll()
    pending.removeAll()
    latestDisplayRequest = nil; cancelDeadlineReports()
    retiredEpochs.removeAll()
    retiredSessions.removeAll()
  }
  // MARK: te-hardware v1 (P2-22)

  /// The view a hardware input must name and a frame must carry. bridge.ts (`hardwareView`) builds the same string. It
  /// starts with the page: a replaced page has the same engine context and the same first revision.
  struct HardwareView: Equatable { let context: String, viewRevision: Int }
  /// Nil once the page is gone.
  var hardwareView: HardwareView? {
    guard !disposed, viewRevision <= Self.maximumSafeInteger else { return nil }
    return .init(context: "\(hardwarePage)\(context.sessionID.uuidString)/\(context.generation)/\(context.storeEpoch)", viewRevision: Int(viewRevision))
  }
  private var hardwarePage: String { pageID.uuidString + "/" }
  /// Whether the input was made on a frame of this page, in whatever view.
  func isOfThisPage(_ input: HardwareInput) -> Bool { input.context.hasPrefix(hardwarePage) }
  private static let maximumSafeInteger: UInt64 = 9_007_199_254_740_991
  /// One input of the native shell, with the window state it was made in, and the host sequence that names it. Like shell
  /// state and visibility, a page cleared to an unknown floor takes it (its Close key works during an engine restart).
  func hardwareInput(_ input: HardwareInput) throws -> (raw: String, sequence: UInt64) {
    guard ready, !blocked || clearedAwaitingFloor else { throw CockpitBridgeError.unavailable }
    guard let view = hardwareView, view == .init(context: input.context, viewRevision: input.viewRevision)
    else { throw CockpitBridgeError.staleContext }
    let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(input))
    let raw = try envelope("hardware", extra: [
      "visible": visibility.visible, "occluded": visibility.occluded, "key": visibility.key, "input": body])
    return (raw, hostSequence)
  }
  /// `sequence` is the page's, `through` the host sequence of the last input the page had taken when it drew the frame.
  struct HardwareFrameMessage { let frame: HardwareFrame, sequence: UInt64, through: UInt64 }
  /// A frame of exactly this page and view. It leaves the receipts' page sequence alone: frames are ordered among
  /// themselves (`CockpitHardwareLink`), so one can never make a receipt look late.
  func acceptHardwareFrame(_ raw: String, source: CockpitMessageSource) throws -> HardwareFrameMessage {
    guard !disposed, ready, source.mainFrame, source.origin == "modelplan-cockpit://bundle" else {
      throw CockpitBridgeError.invalidMessage
    }
    let m = try FlatReply.parse(raw)
    guard let head = pageHeader(m), head.type == "hardwareFrame", Set(m.keys) == Self.headerKeys.union(["through", "frame"]),
      let through = uint(m["through"]), through <= hostSequence, let body = m["frame"] as? [String: Any]
    else { throw CockpitBridgeError.invalidMessage }
    guard isCurrent(head), let view = hardwareView else { throw CockpitBridgeError.staleContext }
    let frame = try JSONDecoder().decode(HardwareFrame.self, from: JSONSerialization.data(withJSONObject: body))
    // The decoder ignores what it does not know; the same object must come back, so the frame is exactly v1.
    guard let again = try JSONSerialization.jsonObject(with: JSONEncoder().encode(frame)) as? NSDictionary,
      again.isEqual(to: body), frame.sliderPosition.map((0...2).contains) ?? true,
      frame.sliderPreview.map((0...3000).contains) ?? true
    else { throw CockpitBridgeError.invalidMessage }
    if let lock = frame.inputLock {
      guard !lock.reason.isEmpty, lock.allowedParts?.contains(where: \.isEmpty) != true else { throw CockpitBridgeError.invalidMessage }
    }
    if let tour = frame.tour {
      let rect = tour.rect
      guard (1...5).contains(tour.step), !tour.lockReason.isEmpty,
        rect.x >= 0, rect.y >= 0, rect.width > 0, rect.height > 0,
        tour.lockedParts.allSatisfy({ !$0.isEmpty })
      else { throw CockpitBridgeError.invalidMessage }
    }
    guard view == .init(context: frame.context, viewRevision: frame.viewRevision) else { throw CockpitBridgeError.staleContext }
    return .init(frame: frame, sequence: head.sequence, through: through)
  }

  private static let headerKeys: Set<String> = [
    "version", "pageId", "requestId", "sessionId", "storeEpoch", "generation", "viewRevision",
    "sequence", "type",
  ]
  private struct PageHeader {
    let id: UUID, sessionID: UUID, storeEpoch: String, generation: UInt64, revision: UInt64, sequence: UInt64, type: String
  }
  /// The header of a message from this page, whatever view it was posted for.
  private func pageHeader(_ m: [String: Any]) -> PageHeader? {
    guard m["version"] as? Int == 2, let page = m["pageId"] as? String,
      UUID(uuidString: page) == pageID, let request = m["requestId"] as? String,
      let id = UUID(uuidString: request), let session = m["sessionId"] as? String,
      let sessionID = UUID(uuidString: session), let storeEpoch = m["storeEpoch"] as? String,
      let generation = uint(m["generation"]), let revision = uint(m["viewRevision"]), let sequence = uint(m["sequence"]),
      let type = m["type"] as? String
    else { return nil }
    return .init(id: id, sessionID: sessionID, storeEpoch: storeEpoch, generation: generation, revision: revision, sequence: sequence, type: type)
  }
  private func isCurrent(_ head: PageHeader) -> Bool {
    head.sessionID == context.sessionID && head.storeEpoch == context.storeEpoch && head.generation == context.generation
      && head.revision == viewRevision
  }
  private func uint(_ value: Any?) -> UInt64? {
    guard let s = value as? String, !s.isEmpty, s == "0" || s.first != "0", let n = UInt64(s),
      String(n) == s
    else { return nil }
    return n
  }
  public func accept(_ raw: String, source: CockpitMessageSource, admitsDeckConsent: Bool = false) throws -> CockpitReceipt {
    guard !disposed, source.mainFrame, source.origin == "modelplan-cockpit://bundle" else {
      throw CockpitBridgeError.invalidMessage
    }
    let m = try FlatReply.parse(raw)
    let base = Self.headerKeys
    // F05: a user's dismissal (the Deck's Close, the Glance's Esc and Command-W) carries nothing and reveals nothing, so
    // it closes in any engine state: while a clear blocks the page (pending, or done to an unknown floor during an engine
    // restart), and when the page posted it before it saw a clear the host has sent since (an older view revision).
    let dismissal = m["type"] as? String == "action" && (m["action"] as? String).map {
      $0 == "close" || (admitsGlanceActions && ($0 == "glanceEscape" || $0 == "glanceDismiss"))
    } == true
    guard let head = pageHeader(m) else { throw CockpitBridgeError.invalidMessage }
    let id = head.id, sequence = head.sequence, type = head.type, current = isCurrent(head)
    // macrevb-1810-1: an older view counts only while its clear is pending, and only the exact view that clear replaced.
    let preClearView = blocked && preClear == PreClearView(sessionID: head.sessionID, storeEpoch: head.storeEpoch, generation: head.generation, revision: head.revision)
    guard current || (dismissal && preClearView) else { throw CockpitBridgeError.invalidMessage }
    // The page emits rendered before its deadline report, but transport may
    // deliver the report and a later action first. Admit only the matching,
    // still-current rendered receipt in the proven gap; never roll back the
    // monotonic page sequence or accept an older context.
    let earlyDisplay = earlyDeadline.flatMap { early -> EarlyDeadline? in
      guard early.requestID == latestDisplayRequest, early.ticket == queryTicket,
        pending[early.requestID]?.kind == "rendered",
        pending[early.requestID]?.sequence == deadlineBasisSequence else { return nil }
      return early
    }
    let lateRendered = type == "rendered" && earlyDisplay?.requestID == id &&
      sequence > (earlyDisplay?.floorSequence ?? UInt64.max) && sequence < (earlyDisplay?.sequence ?? 0)
    if type == "rendered", earlyDisplay?.requestID == id, !lateRendered { throw CockpitBridgeError.invalidMessage }
    guard sequence > pageSequence || lateRendered else { throw CockpitBridgeError.invalidMessage }
    if type == "nextDeadline" {
      guard Set(m.keys) == base.union(["deadlineUnixMs"]), ready, !blocked,
        visibility.visible, !visibility.occluded else { throw CockpitBridgeError.invalidMessage }
      let deadline: UInt64?
      if m["deadlineUnixMs"] is NSNull { deadline = nil }
      else {
        guard let value = uint(m["deadlineUnixMs"]), value <= Self.maximumUnixMs else {
          throw CockpitBridgeError.invalidMessage
        }
        deadline = value
      }
      if deadlineReportRequest == id {
        deadlineReportRequest = nil; pageSequence = sequence
        return .nextDeadline(deadline)
      }
      // D466: the page answers `news` and `seen` with its deadline. That answer is not a news look of its own.
      if let index = answerable.firstIndex(of: id) {
        answerable.remove(at: index); pageSequence = sequence
        return .answerDeadline(deadline)
      }
      // D466: a host that sends `news` also takes the page's unsolicited deadline: the page recorded a news look from the
      // user's own input (paging, the alert list, a strip hover) and its next deadline moved. It has a fresh request id
      // (no pending reply of ours) and must not collide with a display receipt or an early deadline in flight.
      if newsSent || seenSent, pending[id] == nil, id != latestDisplayRequest, appearanceAwaitingAck != id,
         earlyDeadline == nil, bufferedDeadline == nil {
        pageSequence = sequence
        return .unsolicitedDeadline(deadline)
      }
      let isCurrentDisplayReceipt = id == latestDisplayRequest && pending[id]?.kind == "rendered" && pending[id]?.sequence == deadlineBasisSequence
      guard earlyDeadline == nil, (isCurrentDisplayReceipt || appearanceAwaitingAck == id),
        let ticket = queryTicket else { throw CockpitBridgeError.invalidMessage }
      earlyDeadline = EarlyDeadline(requestID: id, sequence: sequence, floorSequence: pageSequence, ticket: ticket, value: deadline)
      if appearanceAwaitingAck == id { pageSequence = sequence }
      return .deadlinePending(id)
    }
    if type == "action" {
      // Strict page sequence rejects replays without a lifetime action cap.
      if let earlyDisplay, sequence <= earlyDisplay.sequence { throw CockpitBridgeError.invalidMessage }
      let action = m["action"] as? String
      let history = action == "openHistory", scope = action == "scopeSelect" || action == "rangeSelect" || action == "refreshMember" || action == "openSettingsRow" || action == "historyConsent" || action == "deckTape" || action == "teAcknowledgeUpdate", website = action == "openWebsite", ack = action == "cautionAck" || action == "unreadAck" || action == "pinnedModels"
      let focusedField = action == "openField" && m["key"] != nil, glanceMember = action == "glanceOpenMember", glanceConsent = action == "glanceConsent"
      let running = action == "pluginsRunning", pluginEdit = action == "pluginsEdit", pluginClose = action == "pluginClose", newsLook = action == "newsLook"
      let extra:Set<String> = action == "deckConsent" ? ["action","key","sources"] : history ? ["action","tool"] : scope || focusedField || glanceConsent || glanceMember ? ["action","key"] : website ? ["action","page","value"] : ack || running ? ["action","ids"] : pluginEdit ? ["action","plugins"] : pluginClose ? ["action","id"] : newsLook ? ["action","events"] : ["action"]
      // A page can stop its plugins or restore the widget's live readings when it loses focus.
      let resetsTape = action == "deckTape" && m["key"] as? String == "now"
      // F05: a blocked page's dismissal is taken without the visibility it was last sent (none is sent during a clear);
      // the host may close a shown window or cancel its queued reopen. Other actions wait for an unblocked page.
      let blockedDismissal = blocked && dismissal
      guard Set(m.keys) == base.union(extra), ready, !blocked || blockedDismissal,
        running ? pluginsSent : visibility.active || resetsTape || blockedDismissal, !pluginEdit || pluginsSent, !pluginClose || pluginsSent, !newsLook || newsSent
      else { throw CockpitBridgeError.invalidMessage }
      let intent: CockpitIntent
      switch action {
      case "chooseSetup": intent = .chooseSetup
      case "openSettings": intent = .openSettings
      // CKP-SHELL-39: the empty engine screen's one button; it opens the Subscriptions pane and carries nothing.
      case "openSettingsSubscriptions": intent = .openSettingsSubscriptions
      // D532 option B: the gear with the update lamp opens Settings on About; it carries nothing.
      case "openSettingsUpdate": intent = .openSettingsUpdate
      case "openReaderPermissions": intent = .openReaderPermissions
      case "glanceToDeck" where admitsGlanceActions: intent = .glanceToDeck
      case "glanceOpenMember" where admitsGlanceActions:
        guard let key = m["key"] as? String, key != "all", scopeMembers.contains(key),
          earlyDisplay.map({ pending[$0.requestID]?.members.contains(key) == true }) ?? true else { throw CockpitBridgeError.invalidMessage }
        if CockpitMemberScopes.isIndexedFallback(key), let latestDisplayRequest, pending[latestDisplayRequest] != nil {
          throw CockpitBridgeError.invalidMessage
        }
        intent = .glanceOpenMember(key)
      case "glanceEscape" where admitsGlanceActions: intent = .glanceEscape
      case "glanceDismiss" where admitsGlanceActions: intent = .glanceDismiss
      case "glanceConsent" where admitsGlanceActions:
        guard let key = m["key"] as? String, Self.isToolID(key) else { throw CockpitBridgeError.invalidMessage }
        intent = .glanceConsent(key)
      case "deckDetent": intent = .deckDetent
      case "deckTape":
        guard let key = m["key"] as? String else { throw CockpitBridgeError.invalidMessage }
        if key == "now" { intent = .deckTape(nil) }
        else {
          guard key.utf8.count == 13, key.utf8.allSatisfy({ (48...57).contains($0) }),
                let millis = Int64(key) else { throw CockpitBridgeError.invalidMessage }
          intent = .deckTape(Date(timeIntervalSince1970: Double(millis) / 1000))
        }
      case "teTourDone": intent = .teTourDone
      case "teCheckUpdates": intent = .teCheckUpdates
      case "teAcknowledgeUpdate":
        guard let key = m["key"] as? String, let id = UUID(uuidString: key), id == teUpdateAlert?.id
        else { throw CockpitBridgeError.invalidMessage }
        intent = .teAcknowledgeUpdate(id)
      case "historyConsent":
        guard admitsDeckConsent, let key = m["key"] as? String, historyConsentIDs.contains(key) else { throw CockpitBridgeError.invalidMessage }
        intent = .historyConsent(key)
      case "deckConsent":
        guard admitsDeckConsent, let key = m["key"] as? String, key != "all",
          let sources = m["sources"] as? [String], !sources.isEmpty, sources.count <= 2,
          Set(sources).count == sources.count, stillDisclosesDeckQuota(forTool: key, sources: Set(sources))
        else { throw CockpitBridgeError.invalidMessage }
        intent = .deckConsent(tool: key, sources: Set(sources))
      case "scopeSelect":
        guard let key=m["key"] as? String, scopeMembers.contains(key),
          earlyDisplay.map({ pending[$0.requestID]?.members.contains(key) == true }) ?? true else { throw CockpitBridgeError.invalidMessage }
        intent = .scopeSelect(key)
      case "rangeSelect":
        guard let key = m["key"] as? String, let range = CockpitRange(rawValue: key) else { throw CockpitBridgeError.invalidMessage }
        intent = .rangeSelect(range)
      case "openSettingsRow":
        guard let key = m["key"] as? String, key == "supported" || key == "detected" || detectedToolIDs.contains(key) else { throw CockpitBridgeError.invalidMessage }
        intent = .openSettingsRow(key)
      case "retryReadings":
        guard !scopeMembers.isEmpty else { throw CockpitBridgeError.invalidMessage }
        intent = .retryReadings
      case "refreshMember":
        guard let key=m["key"] as? String, scopeMembers.contains(key),
          earlyDisplay.map({ pending[$0.requestID]?.members.contains(key) == true }) ?? true else { throw CockpitBridgeError.invalidMessage }
        intent = .refreshMember(key)
      case "openWebsite":
        guard let link = CockpitWebsiteLink(page: m["page"] as? String, value: m["value"] as? String) else { throw CockpitBridgeError.invalidMessage }
        intent = .openWebsite(link)
      case "unreadAck":
        guard let ids = m["ids"] as? [String], (1...FlatReply.unreadIDLimit).contains(ids.count),
          Set(ids).count == ids.count, ids.allSatisfy({ id in
            id.utf8.count == 32 && id.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
          }) else { throw CockpitBridgeError.invalidMessage }
        intent = .unreadAck(ids)
      case "cautionAck":
        guard let ids = m["ids"] as? [String] else { throw CockpitBridgeError.invalidMessage }
        // The parser's bound for `ids` is the larger one of `unreadAck`; too many cautions stay a size refusal.
        guard ids.count <= CockpitCautionIdentities.maxCount else { throw CockpitBridgeError.limit }
        guard CockpitCautionIdentities.valid(ids) else { throw CockpitBridgeError.invalidMessage }
        intent = .cautionAck(ids)
      case "pinnedModels":
        guard let ids = m["ids"] as? [String], CockpitCautionIdentities.valid(ids), Set(ids).count == ids.count else { throw CockpitBridgeError.invalidMessage }
        intent = .pinnedModels(ids)
      case "pluginsRunning":
        // D124 (macrevb-1104-4): a stop is always taken; a start only from a shown page, so a report that was posted before
        // a hide and arrives after it cannot start sampling.
        guard let ids = m["ids"] as? [String], CockpitPluginWire.validRunning(ids),
          ids.isEmpty || (visibility.visible && !visibility.occluded) else { throw CockpitBridgeError.invalidMessage }
        intent = .pluginsRunning(ids)
      case "pluginsEdit":
        guard let body = m["plugins"], let canonical = CockpitPluginWire.canonical(body) else { throw CockpitBridgeError.invalidMessage }
        intent = .pluginsEdit(canonical)
      case "newsLook":
        guard let raw = m["events"] as? [[String: Any]], (1...64).contains(raw.count) else { throw CockpitBridgeError.invalidMessage }
        var events = [CockpitNewsLookEvent]()
        for entry in raw {
          let keys = Set(entry.keys)
          guard keys == ["id", "status"] || keys == ["id", "status", "atUnixMs"], let id = entry["id"] as? String, Self.isPublicModelID(id),
            let status = (entry["status"] as? String).flatMap(CockpitNewsItem.Status.init(rawValue:)) else { throw CockpitBridgeError.invalidMessage }
          var at: Date?
          if keys.contains("atUnixMs") {
            // A look replayed from before negotiation: a decimal string of milliseconds, not in the future beyond a small
            // skew and not older than 24 h.
            guard let text = entry["atUnixMs"] as? String, !text.isEmpty, text.utf8.count <= 16,
              text.utf8.allSatisfy({ (48...57).contains($0) }), text == "0" || text.first != "0",
              let ms = UInt64(text) else { throw CockpitBridgeError.invalidMessage }
            let date = Date(timeIntervalSince1970: Double(ms) / 1000), now = newsNow()
            guard date.timeIntervalSince(now) <= Self.newsLookSkew, now.timeIntervalSince(date) <= Self.newsLookMaxAge
            else { throw CockpitBridgeError.invalidMessage }
            at = min(date, now)
          }
          events.append(CockpitNewsLookEvent(id: id, status: status, at: at))
        }
        intent = .newsLook(events)
      case "pluginClose":
        guard let id = m["id"] as? String, CockpitPluginWire.validID(id) else { throw CockpitBridgeError.invalidMessage }
        intent = .pluginClose(id)
      case "close": intent = .close
      case "detach": intent = .detach
      case "putBack": intent = .putBack
      case "shutterToggle": intent = .shutterToggle
      case "openField":
        if focusedField {
          guard let key = m["key"] as? String, (1...64).contains(key.count),
            !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw CockpitBridgeError.invalidMessage }
          intent = .openFieldAt(key)
        } else { intent = .openField }
      case "openHistory":
        guard let tool = m["tool"] as? String, historyTools.contains(tool),
          earlyDisplay.map({ pending[$0.requestID]?.tools.contains(tool) == true }) ?? true else {
          throw CockpitBridgeError.invalidMessage
        }
        intent = .openHistory(tool)
      default: throw CockpitBridgeError.invalidMessage
      }
      pageSequence = sequence
      return .action(intent)
    }
    if type == "ready" {
      guard Set(m.keys) == base.union(["appearanceVersion", "capabilities"]),
        m["appearanceVersion"] as? Int == 2, let capabilities = m["capabilities"] as? [String],
        capabilities.count == 3, Set(capabilities) == Self.requiredCapabilities else {
        throw CockpitBridgeError.unsupportedPageContract
      }
    }
    guard Set(m.keys) == (type == "ready" ? base.union(["appearanceVersion", "capabilities"]) : base),
      let expected = pending[id], expected.kind == type else {
      throw CockpitBridgeError.invalidMessage
    }
    pending[id] = nil
    pageSequence = max(pageSequence, sequence)
    switch type {
    case "ready":
      readyCapabilities = Self.requiredCapabilities
      appearanceVersion = 2
      ready = true
      blocked = false
      return .ready
    case "cleared":
      preClear = nil
      blocked = !authoritative
      clearedAwaitingFloor = !authoritative
      return .cleared
    case "rendered":
      if id == latestDisplayRequest && expected.sequence == deadlineBasisSequence && visibility.visible && !visibility.occluded {
        if let early = earlyDeadline, early.requestID == id, early.ticket == queryTicket,
          early.sequence > early.floorSequence {
          pageSequence = max(pageSequence, early.sequence)
          bufferedDeadline = BufferedDeadline(value: early.value)
          earlyDeadline = nil; deadlineReportRequest = nil
        } else { deadlineReportRequest = id }
      }
      historyTools = expected.tools
      scopeMembers = expected.members
      return .rendered
    default: throw CockpitBridgeError.invalidMessage
    }
  }
}

/// b8-owner-55 (D549): one tool the cockpit's empty state may name. `id` is the engine's tool key, `name` its product name
/// (the same in both languages), `detected` whether this Mac has it.
public struct CockpitDetectedTool: Equatable, Sendable {
  public let id: String
  public let name: String
  public let detected: Bool
  public let quotaSources: [String]
  /// Display-only route codes for the native Settings handoff.
  public let quotaLocations: [String]
  public let historyConsentPending: Bool
  public init(id: String, name: String, detected: Bool, quotaSources: [String] = [], quotaLocations: [String] = [], historyConsentPending: Bool = false) {
    self.id = id; self.name = name; self.detected = detected; self.quotaSources = quotaSources
    self.quotaLocations = quotaLocations
    self.historyConsentPending = historyConsentPending
  }
  /// The page's own check (src/first-run-detection.ts); the host drops a tool that would fail it.
  public var isValidForPage: Bool { isValid }
  var isValid: Bool {
    let scalars = Array(id.unicodeScalars)
    let idOK = (1...32).contains(scalars.count) && scalars.enumerated().allSatisfy { index, c in
      (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || (index > 0 && (c == "_" || c == "-"))
    }
    let trimmed = name.trimmingCharacters(in: .whitespaces)
    let locationsOK = quotaLocations.isEmpty || (detected && quotaLocations.count <= 3 &&
      Set(quotaLocations).count == quotaLocations.count && quotaLocations.allSatisfy { ["runtime", "status", "saved-login"].contains($0) })
    return (!historyConsentPending || (detected && id == "antigravity")) && locationsOK && quotaSources.count <= 2 && Set(quotaSources).count == quotaSources.count &&
      quotaSources.allSatisfy { $0 == "runtime" || $0 == "status" } && idOK && !trimmed.isEmpty && name.count <= 48 && !name.unicodeScalars.contains { $0.value < 0x20 || $0.value == 0x7f }
  }
}
