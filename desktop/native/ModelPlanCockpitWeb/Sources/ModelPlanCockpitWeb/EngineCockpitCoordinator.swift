// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanEngineClient
import ModelPlanWire

@MainActor public protocol CockpitPageSurface: AnyObject {
  var queryTicket: CockpitQueryTicket? { get }
  var onReady: (() -> Void)? { get set }
  var onIntent: ((CockpitIntent) -> Void)? { get set }
  var onClosed: (() -> Void)? { get set }
  var onFrozenClose: (() -> Void)? { get set }
  /// CKP-SHELL-20: once per open, when the page is first confirmed visible.
  var onShown: (() -> Void)? { get set }
  /// G3-42: the page admitted the rendered receipt of a display it was sent.
  var onDataRendered: (() -> Void)? { get set }
  /// G3-42: whether this page reports `onDataRendered`. Only such a page holds the fresh query for its first render.
  var reportsDataRendered: Bool { get }
  /// D88: the attachment or the settled open changed (detach, put back, drop, entrance end).
  var onShellChanged: (() -> Void)? { get set }
  /// Recovery contract: the page acknowledged a rendered display (verified data on screen).
  var onRenderVerified: (() -> Void)? { get set }
  /// A submitted display terminated without a rendered receipt.
  var onDisplayAbandoned: (() -> Void)? { get set }
  /// D88: the detach / put-back key on screen for the one-time hints; nil while not settled.
  var attachmentHintAnchor: CockpitAttachmentHintAnchor? { get }
  /// D641: the first-run tour's cockpit targets on screen (shutter, expand, cap); `refreshTourAnchors()` updates them.
  var tourAnchorFrames: [String: CGRect] { get }
  func refreshTourAnchors()
  /// G3-80: the cockpit window's frame while it is on screen; the enlarged field opens on its display.
  var cockpitFrame: CGRect? { get }
  /// D695 (D204 facts): the user can see the window: shown, on screen, active Space, not minimised or fully covered.
  var isVisibleToUser: Bool { get }
  /// macrevb-1742-1: a close has started (its animation runs) and has not been undone by a re-open. The window is then
  /// not visible to the user, but the Deck is not "still opening" either.
  var isClosing: Bool { get }
  /// D695: `open()` now takes the running user close back and keeps this page. False with no close, and once the page is
  /// being disposed of.
  var closeCanBeUndone: Bool { get }
  /// #2624: another window lies over a part of this one.
  var isOverlapped: Bool { get }
  /// #2624: the open window goes to its place on the app's target display, without a flight.
  func goHome()
  /// b9-owner-81: the cockpit is the key window of the active app, i.e. in front of the user. False for a covered one.
  var isInFront: Bool { get }
  /// CKP-SHELL-33: the open just made runs the rack-first entrance, so the page is shown only once the rack is out.
  var entersWithRack: Bool { get }
  /// CKP-SHELL-20: build and load the page without showing it or taking focus.
  func prewarm()
  func open()
  func requestClose()
  func updateAppearance(_ appearance: CockpitAppearance)
  func updateScope(_ key:String)
  func selectScopeFromApp(_ key: String)
  /// CKP-SHELL-50: the app's range; before the page loads it only sets what the load carries (no repaint, no flicker).
  func updateRange(_ value: CockpitRange)
  /// WP-22 (macrevb-1062-3): the enlarged field's selection by public model id; nil clears it.
  func selectModel(_ id:String?)
  /// Owner 11-19 (#1062): the enlarged field closed.
  func fieldClosed()
  /// D88: the detach key (false) or the put-back key (true), asked from outside the page (the menu bar menu).
  func setAttached(_ attached: Bool)
  /// D635: Center and Move to <display> (the display's frame; nil = where it is) from the Window menu and the menu bar menu.
  func centerCockpit(onDisplay displayFrame: CGRect?)
  /// D635: Bring Cockpit Back: to the front, pulled back onto a display when it is mostly off-screen.
  func bringCockpitBack()
  /// G3-56: the acknowledged caution identities to restore; applied before the page loads.
  func setAckedCautions(_ ids:[String])
  /// D136: the favourite model ids to restore; applied before the page loads.
  func setPinnedModels(_ ids:[String])
  /// Plugin columns (macrevc-844-1): the saved plugin choices (sent on ready and on change) and one reading for a
  /// running plugin.
  func setPlugins(_ json: Data)
  func sendPluginData(id: String, data: [String: Any])
  /// Open this plugin's big screen once the page can (after its plugin state).
  func openPluginScreen(_ id: String)
  /// D466: the shared news clock's answers for the page (sent on load, with each display, and on change).
  func setNews(_ items: [CockpitNewsItem])
  /// D474 decision 3 (C45): the member keys that had a good reading on this Mac (sent on load, with each display, and
  /// on change); the page draws a column only for these or a good reading now.
  func setSeen(_ ids: [String])
  /// b8-owner-55 (D549): the tools this Mac has, from the engine's consent facts (sent on load and on change), so the
  /// empty cockpit can name a detected tool and open its Settings row.
  func setDetected(_ tools: [CockpitDetectedTool])
  /// macrevb-1463-1: true while no reading path is allowed (the engine refuses the cockpit query); sent with the detection list.
  func setDetectedIdle(_ idle: Bool)
  /// macrevb-1104-8: a screen request the page holds and has not delivered yet.
  var heldPluginScreen: String? { get }
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket)
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket, trace: DeliveryTrace.DisplayReceipt?)
  func clearPrivateViews(adopting: CockpitEngineContext?) async
  func discard()
  /// b8-owner-63: the engine is slow to answer this page's read (a busy Mac). The page says so in its waiting line; no alert.
  func setEngineBusy(_ busy: Bool)
  func setReadersOffText(_ text: [String: String]?)
  /// #1756: open this tool's consent disclosure (Glance handed it to the Deck). False while the page cannot take it yet.
  func reviewConsent(_ tool: String) -> Bool
}
public extension CockpitPageSurface {
  func display(_ data: WireCockpitData, ticket: CockpitQueryTicket, trace: DeliveryTrace.DisplayReceipt?) {
    display(data, ticket: ticket)
  }
  func setEngineBusy(_ busy: Bool) {}
  func setReadersOffText(_ text: [String: String]?) {}
  func reviewConsent(_ tool: String) -> Bool { false }
  var onFrozenClose: (() -> Void)? { get { nil } set {} }
  var onShown: (() -> Void)? { get { nil } set {} }
  var onDataRendered: (() -> Void)? { get { nil } set {} }
  var reportsDataRendered: Bool { false }
  var onShellChanged: (() -> Void)? { get { nil } set {} }
  var onRenderVerified: (() -> Void)? { get { nil } set {} }
  var onDisplayAbandoned: (() -> Void)? { get { nil } set {} }
  var attachmentHintAnchor: CockpitAttachmentHintAnchor? { nil }
  var tourAnchorFrames: [String: CGRect] { [:] }
  func refreshTourAnchors() {}
  var cockpitFrame: CGRect? { nil }
  var isVisibleToUser: Bool { true }
  var isClosing: Bool { false }
  var closeCanBeUndone: Bool { false }
  var isOverlapped: Bool { false }
  func goHome() {}
  var isInFront: Bool { true }
  var entersWithRack: Bool { false }
  func prewarm() {}
  func requestClose() { discard() }
  func updateAppearance(_ appearance: CockpitAppearance) {}
  func updateScope(_ key:String) {}
  func selectScopeFromApp(_ key: String) { updateScope(key) }
  func updateRange(_ value: CockpitRange) {}
  func selectModel(_ id:String?) {}
  func fieldClosed() {}
  func setAttached(_ attached: Bool) {}
  func centerCockpit(onDisplay displayFrame: CGRect?) {}
  func bringCockpitBack() {}
  func setAckedCautions(_ ids:[String]) {}
  func setPinnedModels(_ ids:[String]) {}
  func setPlugins(_ json: Data) {}
  func sendPluginData(id: String, data: [String: Any]) {}
  func openPluginScreen(_ id: String) {}
  func setNews(_ items: [CockpitNewsItem]) {}
  func setSeen(_ ids: [String]) {}
  func setDetected(_ tools: [CockpitDetectedTool]) {}
  func setDetectedIdle(_ idle: Bool) {}
  var heldPluginScreen: String? { nil }
}
extension CockpitWindowController: CockpitPageSurface {}

/// CKP-SHELL-50 (supersedes CKP-ENTRY-04 / D64's day rule): where the app keeps the cockpit scope, so it outlives
/// every restart. A consent or store change still removes it.
@MainActor public protocol CockpitScopeMemory: AnyObject {
  func load() -> String?
  func save(_ key: String?)
}

/// G3-56: where the app keeps the caution identities the owner acknowledged, so the lamp stays steady after a restart.
@MainActor public protocol CockpitCautionMemory: AnyObject {
  func load() -> [String]
  func save(_ ids: [String])
}

/// D136: where the app keeps the favourite (pinned) model ids, so they survive a restart. Public model ids only.
@MainActor public protocol CockpitPinMemory: AnyObject {
  func load() -> [String]
  func save(_ ids: [String])
}

private final class WeakCockpitConsumer: EngineClientEventConsumer, @unchecked Sendable {
  @MainActor weak var owner: EngineCockpitCoordinator?
  @MainActor init(_ owner: EngineCockpitCoordinator) { self.owner = owner }
  func consume(_ event: EngineClientEvent) async { await owner?.consume(event) }
}

/// The App retains this consumer and calls open() from its cockpit action.
/// This is the sole cockpit/query requester on its client. Other feature events
/// continue through the existing consumer, with clear acknowledged last.
@MainActor public final class EngineCockpitCoordinator: EngineClientEventConsumer {
  public typealias PageFactory = (CockpitEngineContext) throws -> any CockpitPageSurface
  private let makePage: PageFactory
  private let downstream: (any EngineClientEventConsumer)?
  private var ownedClient: (any EngineClient)?
  private weak var borrowedClient: (any EngineClient)?
  private var client: (any EngineClient)? { ownedClient ?? borrowedClient }
  private var delivery: EngineDeliveryContext?
  private var page: (any CockpitPageSurface)? {
    // A page that goes away (close, failure, replacement) runs no plugin any more.
    didSet { if oldValue != nil, page !== oldValue { reportPluginsRunning([]) } }
  }
  /// Plugin columns (macrevc-844-1): the saved choices for every page, handed to a new page before it loads and to the
  /// current page on change. Only a state that passes the page's own rules is kept.
  public var pluginsJSON: Data? {
    didSet {
      if let json = pluginsJSON, CockpitPluginWire.canonical(json: json) == nil { pluginsJSON = oldValue; return }
      if let pluginsJSON { page?.setPlugins(pluginsJSON) }
    }
  }
  /// The plugins the page runs now ([] without a shown page); the app samples exactly these.
  public var onPluginsRunning: (([String]) -> Void)?
  /// A page edit (right-click Remove or the + menu) as canonical JSON; the app saves it like a Settings edit.
  public var onPluginsEdit: ((Data) -> Void)?
  /// D376: the page's right-click Remove on a plugin key (a valid plugin id); the app confirms before it turns the plugin off.
  public var onPluginClose: ((String) -> Void)?
  public private(set) var pluginsRunning: [String] = []
  /// D466: the app's shared news clock answers (`DockNewsClock`); handed to every page and re-sent when they change.
  public var newsItems: [CockpitNewsItem] = [] {
    didSet {
      guard newsItems != oldValue else { return }
      page?.setNews(newsItems)
      glancePage?.setNews(newsItems)
    }
  }
  /// D474 decision 3 (C45): the app's seen-subscriptions memory; handed to every page and re-sent when it changes.
  /// Nil (an app without the store) sends nothing, so the page keeps every member.
  public var seenIDs: [String]? {
    didSet { if seenIDs != oldValue, let seenIDs { page?.setSeen(seenIDs); glancePage?.setSeen(seenIDs) } }
  }
  /// The engine’s accepted rows summary for the Deck when tool readers are off.
  public var readersOffText: [String: String]? {
    didSet { if readersOffText != oldValue { page?.setReadersOffText(readersOffText) } }
  }
  /// b8-owner-55 (D549): the engine's detection list for the empty state; handed to every page and re-sent when it changes.
  /// Nil (no consent facts yet) sends nothing.
  public var detectedTools: [CockpitDetectedTool]? {
    didSet {
      if detectedTools != oldValue, let detectedTools { page?.setDetected(detectedTools); glancePage?.setDetected(detectedTools, idle: detectedIdle) }
    }
  }
  /// macrevb-1463-1: no reading path is allowed on this Mac, so the cockpit query is refused and no display will come.
  public var detectedIdle = false {
    didSet {
      guard detectedIdle != oldValue else { return }
      page?.setDetectedIdle(detectedIdle)
      if let detectedTools { glancePage?.setDetected(detectedTools, idle: detectedIdle) }
    }
  }
  /// D466: announcements the open cockpit drew for the first time; the app records them (`recordNewsLook`).
  public var onNewsLook: (([CockpitNewsLookEvent]) -> Void)?
  private func reportPluginsRunning(_ ids: [String]) {
    guard ids != pluginsRunning else { return }
    pluginsRunning = ids; onPluginsRunning?(ids)
  }
  /// A request to open a plugin's big screen (the widget card's action) that no page has taken yet.
  public private(set) var pluginScreenRequest: String?
  /// Opens this plugin's big screen on the current page, or on the next page made (the app shows the cockpit itself).
  public func openPluginScreen(_ id: String) {
    guard CockpitPluginWire.validID(id) else { return }
    if let page { page.openPluginScreen(id); pluginScreenRequest = nil } else { pluginScreenRequest = id }
  }
  /// D371 B4e: a subscription card's footer row opens the cockpit on that subscription: its tab lights and the engine
  /// table turns to it (the same state as a tab click). `key` is the member's scope key (its Dock ID). A key that is
  /// not a current member is ignored once a reply is known; before the first reply it is held, and `showLastReply`
  /// resets it to All if the reply has no such member. A cockpit that is already open only switches.
  public func selectScope(_ key: String) {
    let handoff = admittingGlanceScope.flatMap { $0.key == key ? $0 : nil }
    let indexed = CockpitMemberScopes.isIndexedFallback(key)
    guard CockpitMemberScopes.isValidKey(key), !hiddenMembers.contains(key), !indexed || handoff != nil,
      handoff != nil || scopeMembers.isEmpty || scopeMembers.contains(key) else { return }
    indexedGlanceScope = indexed ? handoff : nil
    selectedScope = key
    if !indexed || deckReplyID == handoff?.replyID { page?.selectScopeFromApp(key) }
    glancePage?.updateScope("all") // D879: the Glance always shows every subscription; the Deck's selection never reaches it
    scopeMemory?.save(Self.persistable(key) ? key : nil)
  }
  /// One reading for a running plugin, to the current page only.
  public func sendPluginData(id: String, data: [String: Any]) {
    guard pluginsRunning.contains(id) else { return }
    page?.sendPluginData(id: id, data: data)
  }
  private var pageGeneration: UUID?
  public private(set) var selectedScope = "all" {
    didSet { if selectedScope != oldValue { onScopeChange?() } }
  }
  /// #2645: the widget's one orange line follows what the Deck shows, however the selection changed.
  public var onScopeChange: (() -> Void)?
  /// The app clock. Kept for the hosts that set it; since CKP-SHELL-50 the scope no longer depends on the day.
  public var currentDate: @MainActor () -> Date = { Date() }
  /// CKP-SHELL-50: a saved scope is restored whatever day it was chosen. A numbered (positional) fallback is never
  /// kept, and a restored scope is still checked against each reply.
  public var scopeMemory: (any CockpitScopeMemory)? {
    didSet {
      guard let saved = scopeMemory?.load(), Self.persistable(saved) else { return }
      selectedScope = saved
    }
  }
  /// CKP-SHELL-50: the app-owned range. The coordinator hands it to every page before that page loads and passes the
  /// page's requests (big-screen key, T) back to it; the menu bar asks the same object.
  public var rangeState: CockpitRangeState? {
    didSet {
      if let token = rangeObservation { oldValue?.removeObserver(token); rangeObservation = nil }
      rangeObservation = rangeState?.observe { [weak self] value in self?.page?.updateRange(value); self?.glancePage?.updateRange(value) }
      page?.updateRange(selectedRange); glancePage?.updateRange(selectedRange)
    }
  }
  private var rangeObservation: UUID?
  public var selectedRange: CockpitRange { rangeState?.value ?? .initial }
  /// G3-56: the acknowledged caution identities. Restored at load, replaced whenever the page reports a press.
  public private(set) var ackedCautions: [String] = []
  public var cautionMemory: (any CockpitCautionMemory)? {
    didSet { let ids = cautionMemory?.load() ?? []; ackedCautions = CockpitCautionIdentities.valid(ids) ? CockpitCautionIdentities.durable(ids) : [] }
  }
  /// D136: the favourite model ids. Restored at load and replaced whenever the page reports a long-press. A user
  /// preference, so a store barrier does not clear them.
  public private(set) var pinnedModels: [String] = []
  public var pinMemory: (any CockpitPinMemory)? {
    didSet { let ids = pinMemory?.load() ?? []; pinnedModels = CockpitCautionIdentities.valid(ids) && Set(ids).count == ids.count ? ids : [] }
  }
  private static func persistable(_ key: String) -> Bool {
    key != "all" && CockpitMemberScopes.isValidKey(key) && !CockpitMemberScopes.isIndexedFallback(key)
  }
  private var scopeMembers = Set<String>()
  private var hiddenMembers = Set<String>()
  /// The hidden members the engine knows by reference; a fallback key (tool#route) names none. At most 128 (the wire's limit).
  private var hiddenReferences: [String] {
    Array(hiddenMembers.filter { $0 != "all" && !$0.contains("#") && CockpitMemberScopes.isValidKey($0) }.sorted().prefix(128))
  }
  private struct ReplyScope {
    let key: String
    let replyID: UUID
  }
  private var admittingGlanceScope: ReplyScope?
  private var indexedGlanceScope: ReplyScope?
  private var deckReplyID: UUID?
  private var glanceReplyID: UUID?
  private var request: Task<Void, Never>?
  private var requestToken: UUID?
  private var requestTicket: CockpitQueryTicket?
  private var requestTrace: (mark: DeliveryTrace.QueryMark, surface: DeliveryTraceEvent.Surface)?
  public var deliveryTrace: DeliveryTrace?
  private var refreshAgain = false
  /// True from open() until the shown page closes. A prewarmed page is not presented.
  public private(set) var presented = false
  /// The last accepted cockpit reply, kept only for the exact delivery it was answered for. It is shown
  /// at the next open before the fresh query returns, and dropped with every private-view clear,
  /// delivery change, feature failure and shutdown. The page applies the same freshness rules to it as
  /// to any data, against the clock at display time.
  ///
  /// b9-owner-97 (owner 12-04): this is the reading cache across a close. It is one snapshot (each accepted reply
  /// replaces it), in memory only (never written to disk, gone when the app quits), tagged by the exact delivery
  /// (session, store epoch, consent generation, delivery revision; any scope consent change advances the generation),
  /// and kept across a close only while its JSON form fits `replyCacheLimit`.
  private struct ReadingReply {
    let id = UUID()
    let delivery: EngineDeliveryContext
    let data: WireCockpitData
    let trace: DeliveryTrace.QueryMark?
  }
  /// Only accepted replies reach Settings. Clearing the reply clears the counts with it, except at the size cap.
  public var onHistoryBindings: (([WireCockpitUsageBinding]) -> Void)?
  private var droppingOversizedReply = false
  /// Settings › Diagnostics asked for fresh counts and no query has started since.
  private var diagnosticsWanted = false
  private var lastReply: ReadingReply? {
    didSet {
      cachedReplyBytes = nil
      if lastReply == nil { openingReply = nil; openingFreshPending = false; openingShown = false }
      if !droppingOversizedReply { onHistoryBindings?(lastReply?.data.history?.usage?.recent30d.bindings ?? []) }
    }
  }
  /// b9-owner-97: the most a reply kept across a close (or for a hidden page) may weigh as JSON; a larger one is dropped
  /// and the next open waits for its fresh reply.
  public var replyCacheLimit = 1 << 20
  /// b9-owner-97: the JSON size of the kept reply when it was last measured; nil when none is kept or not yet measured.
  public private(set) var cachedReplyBytes: Int?
  /// The delivery whose hidden reply was too large to keep: a hidden page does not ask again for it on every row change.
  private var uncachedDelivery: EngineDeliveryContext?
  /// b9-owner-97: measure the kept reply and drop it when it is over the cap. Sizes only reach the timing log.
  private func capCachedReply() {
    guard let last = lastReply else { return }
    let bytes = (try? JSONEncoder().encode(last.data).count) ?? Int.max
    CockpitTimingLog.record("prewarm cache bytes=\(bytes) limit=\(replyCacheLimit)")
    guard bytes <= replyCacheLimit else {
      // The cap is about the readings' memory. The session counts in Settings are a few numbers and stay.
      uncachedDelivery = last.delivery
      droppingOversizedReply = true; lastReply = nil; droppingOversizedReply = false
      return
    }
    cachedReplyBytes = bytes
  }
  // A warm open holds the reply present at the click until onShown; a faster fresh query waits behind it.
  private var openingReply: ReadingReply?
  private var openingFreshPending = false
  private var openingShown = false
  /// The last settled history-import state seen for this delivery (phase, rows, coverage). The cockpit reads
  /// imported history on every query, but an import finishing or a removal need not change the engine's rows,
  /// so a change here is what asks the cockpit again (HIST-IMP-05).
  private var importState: String?
  /// CKP-SHELL-20 (owner D50): keep one loaded, hidden, empty page ready so a click does not wait for a
  /// WebKit cold start. Off by default; the app turns it on when the cockpit entry is enabled.
  public var prewarmEnabled = false {
    didSet {
      guard prewarmEnabled != oldValue else { return }
      if prewarmEnabled { watchMemoryPressure(); schedulePrewarm() }
      else { stopWatchingMemoryPressure(); releaseWarmPage() }
    }
  }
  /// WP-17: one speculative load once the engine admits the page.
  public var prewarmDelay: Duration = .zero
  private var attemptedPrewarm = false
  private var prewarmTask: Task<Void, Never>?
  /// Hidden pages that ended on their own (a failure, not a release or a clear) since the last open.
  /// Three stop prewarming until the next open, so a page that cannot load is not rebuilt in a loop.
  private var warmFailures = 0
  /// G3-66: an open that found no engine context yet. The first context completes it, so a click during the
  /// engine start is not lost and needs no second click.
  private var pendingOpen = false
  /// Which engine-side inputs exist, for the failure log. Counters and flags only, never engine data.
  public var diagnosticState: String {
    "client=\(client != nil) delivery=\(delivery != nil) page=\(page != nil) presented=\(presented) pendingOpen=\(pendingOpen) warmFailures=\(warmFailures)"
  }
  private var memoryPressured = false
  private var releasingWarmPage = false
  private var memorySource: (any DispatchSourceMemoryPressure)?
  /// G3-42 timing lines: hidden pages built this launch, when the current one was built, and whether the
  /// fresh reply of the current open has been logged.
  private var warmBuilds = 0
  private var warmBuiltAt: TimeInterval?
  private var freshLogged = true
  /// G3-42: at a show, the last reply is drawn before the fresh query starts. On the first open of a launch the
  /// page's first visible render competed with the engine's query for the CPU; the last reply's receipt then came
  /// only after the fresh reply had replaced it, so the click waited for the query (636 to 1574 ms on hosted
  /// runners, against 20 to 50 ms on later opens). The query waits for that render, at most this long.
  public var lastRenderGrace: Duration = .seconds(1)
  private var lastRenderHold: (token: UUID, task: Task<Void, Never>)?
  #if MODELPLAN_TEST_ONLY_SPI
  /// Names each step of a prewarm and an open, in order, for timing tests. Never engine data.
  public var verificationTrace: ((String) -> Void)?
  #endif
  private func trace(_ step: String) {
    #if MODELPLAN_TEST_ONLY_SPI
    verificationTrace?(step)
    #endif
  }
  public var onIntent: ((CockpitIntent) -> Void)?
  public var onUnavailable: ((CockpitUnavailableReason) -> Void)?
  public var onClosed: (() -> Void)?
  public var onOpened: (() -> Void)?
  /// A fresh reply was handed to the presented page: the cockpit is showing data again (audit A-5: a query failure
  /// followed by this is a recovery, not an unavailable cockpit).
  public var onDisplayed: (() -> Void)?
  /// Recovery contract: the presented page acknowledged a rendered display. Unlike `onDisplayed` (a reply handed to
  /// the page), this is verified data on screen; the console's rebuild budget counts health from it.
  public var onRenderVerified: (() -> Void)?
  /// The engine answered that no tool may be read now (readers off, or nothing allowed yet). The presented page stays open
  /// with its own empty state: a wait for the engine is over and nothing is unavailable.
  public var onNothingAllowed: (() -> Void)?
  /// Recovery step 4: the presented page has shown verified data since it opened (or since the last privacy clear).
  /// While it has, a failed query or a feature failure keeps the page and its last data, and the read is retried with a
  /// backoff instead of announcing an unavailable cockpit.
  public private(set) var presentedPageRendered = false
  /// Recovery step 4: retries of a failed cockpit read, 1, 2, 4 ... at most 30 s. Injected in tests.
  public var schedule: CockpitArm = { CockpitScheduling.task($0, $1) }
  private var readRetry: (() -> Void)?
  private var readRetryAttempt = 0
  private func cancelReadRetry() { readRetry?(); readRetry = nil }
  /// b8-owner-63 (Pulse UsageStore: a slow pass keeps what is shown and the window opens at once): a read on the
  /// presented page that has not answered after this long marks the page busy ("reading; your Mac is busy"); the
  /// answer, a close or a clear ends it. Never an alert by itself.
  public var busyAfter: Duration = .seconds(3)
  private var busyTimer: Task<Void, Never>?
  private func armBusy() {
    busyTimer?.cancel()
    guard presented else { return }
    let wait = busyAfter
    busyTimer = Task { @MainActor [weak self] in
      try? await Task.sleep(for: wait)
      guard !Task.isCancelled, let self, self.presented, self.request != nil || self.readRetry != nil else { return }
      self.page?.setEngineBusy(true)
    }
  }
  /// b15: the engine connection was lost (a crash or a protocol fault) and no reply of the replacement session has been
  /// accepted yet. The page was cleared with the old session's data, so it says the engine is busy instead of sitting
  /// empty and silent; a page built meanwhile (a WebContent rebuild, a reopen) starts busy too. Ends with the first
  /// accepted reply, a clear for any other reason, or shutdown.
  public private(set) var engineRestarting = false
  private func endBusy() { busyTimer?.cancel(); busyTimer = nil; page?.setEngineBusy(engineRestarting) }
  /// b8-owner-63: a read that timed out or lost its engine connection says the engine is slow or restarting, not that
  /// the cockpit is broken. The page keeps waiting (busy) and the read is retried; the console waits its long deadline.
  static func isTransient(_ error: Error) -> Bool {
    switch error as? EngineClientError {
    case .deadlineExceeded?, .interrupted?, .notReady?, .localBusy?: return true
    default: return false
    }
  }
  private func scheduleReadRetry(_ cause: String) {
    guard presented, readRetry == nil else { return }
    let delay = UInt64(min(30_000, 1_000 << min(readRetryAttempt, 5)))
    readRetryAttempt += 1
    CockpitFailureLog.record("cockpit-read retry=\(readRetryAttempt) delayMs=\(delay) after=\(cause)")
    readRetry = schedule(delay) { [weak self] in
      guard let self else { return }
      self.readRetry = nil
      self.refresh()
    }
  }
  /// D88: forwarded from the presented page only.
  public var onShellChanged: (() -> Void)?
  /// D88: the presented page's detach / put-back key, for the one-time hints.
  public var attachmentHintAnchor: CockpitAttachmentHintAnchor? { presented ? page?.attachmentHintAnchor : nil }
  /// D641: the presented page's tour targets.
  public var tourAnchorFrames: [String: CGRect] { presented ? page?.tourAnchorFrames ?? [:] : [:] }
  public func refreshTourAnchors() { if presented { page?.refreshTourAnchors() } }
  /// G3-80: the presented page's window frame.
  public var cockpitFrame: CGRect? { presented ? page?.cockpitFrame : nil }
  /// D695: the presented page's window can be seen by the user.
  public var isVisibleToUser: Bool { presented ? page?.isVisibleToUser ?? false : false }
  /// macrevb-1742-1: the presented page is closing.
  public var isClosing: Bool { presented ? page?.isClosing ?? false : false }
  /// D695: `open()` would keep the presented page although its close runs.
  public var closeCanBeUndone: Bool { presented && client != nil && delivery != nil && page?.closeCanBeUndone == true }
  public var isOverlapped: Bool { presented && page?.isOverlapped == true }
  public func goHome() { if presented { page?.goHome() } }
  /// b9-owner-81: whether the shown cockpit is in front of the user (key window of the active app).
  public var isInFront: Bool { presented ? page?.isInFront ?? true : false }
  // MARK: D695 TE Glance (spec 1.3, F01)

  public typealias GlancePageFactory = (CockpitEngineContext) throws -> any CockpitGlancePage
  /// Builds the Glance form of the page for a context (the app's verified bundle and appearance).
  public var makeGlancePage: GlancePageFactory?
  /// The Glance page was made or went away; the app installs its view in the Glance panel's content host.
  public var onGlancePageChanged: (((any CockpitGlancePage)?) -> Void)?
  /// What the Glance page asks the app for (its three entry actions, Alerts' retry and Settings keys).
  public var onGlanceIntent: ((CockpitIntent) -> Void)?
  public var onTEUpdateAcknowledged: ((UUID) -> Void)?
  public private(set) var glancePage: (any CockpitGlancePage)?
  /// The theme the Glance page shows. The app answers with its plate's finish (black is night, silver is day), so the
  /// plate and the page cannot disagree; nil leaves the Deck's theme. Read at every send to the Glance page.
  public var glanceTheme: (@MainActor () -> CockpitAppearance.Theme)?
  /// The theme the Glance page was last handed (nil: none yet, or no `glanceTheme`).
  private var glanceThemeSent: CockpitAppearance.Theme?
  private func glanceAppearance(_ appearance: CockpitAppearance) -> CockpitAppearance {
    guard let glanceTheme else { glanceThemeSent = nil; return appearance }
    let theme = glanceTheme()
    glanceThemeSent = theme
    return appearance.withTheme(theme)
  }
  /// The plate's finish can change with no settings change (macOS switched light or dark, or Glance was hidden when it
  /// did): the page is sent its appearance again, only when its theme is not the one it was last handed.
  public func refreshGlanceTheme() {
    guard let page = glancePage, let lastAppearance, let glanceTheme, glanceTheme() != glanceThemeSent else { return }
    page.updateAppearance(glanceAppearance(lastAppearance))
  }
  /// True from `showGlance` until `hideGlance`.
  public private(set) var glancePresented = false
  private var glanceGeneration: UUID?
  /// The open waiting for its first draw (the panel grows only once the page shows the data it was given).
  private var glanceDrawn: (@MainActor () -> Void)?
  /// Pages that went away before they ever drew; three stop rebuilding until Glance is enabled again.
  private var glanceFailures = 0
  /// The app has a Glance (the TE skin): keep one loaded page for it; without one the page goes.
  public var glanceEnabled = false {
    didSet {
      guard glanceEnabled != oldValue else { return }
      glanceFailures = 0
      if glanceEnabled { prewarmGlance() } else { hideGlance(); discardGlance() }
    }
  }

  /// Builds and loads the Glance page once there is a context, so the first open waits for one display only.
  public func prewarmGlance() {
    guard glanceEnabled, glancePage == nil, glanceFailures < 3, let makeGlancePage, let delivery,
      let context = try? Self.bridgeContext(delivery), let page = try? makeGlancePage(context) else { return }
    let generation = UUID()
    glanceGeneration = generation
    if let lastAppearance { page.updateAppearance(glanceAppearance(lastAppearance)) } else { glanceThemeSent = nil }
    page.updateScope("all")
    page.updateRange(selectedRange)
    page.setNews(newsItems)
    page.setSeen(seenIDs ?? [])
    if let detectedTools { page.setDetected(detectedTools, idle: detectedIdle) }
    page.onReady = { [weak self] in
      guard let self, self.glanceGeneration == generation else { return }
      self.glanceReady()
    }
    page.onRendered = { [weak self] in
      guard let self, self.glanceGeneration == generation else { return }
      self.glanceFailures = 0
      let drawn = self.glanceDrawn; self.glanceDrawn = nil; drawn?()
    }
    page.onIntent = { [weak self] intent in
      guard let self, self.glanceGeneration == generation else { return }
      self.receiveGlanceIntent(intent)
    }
    page.onClosed = { [weak self] in
      guard let self, self.glanceGeneration == generation else { return }
      self.glanceGeneration = nil
      self.glancePage = nil
      self.glanceFailures += 1
      self.onGlancePageChanged?(nil)
      // An open never waits on a page that is gone; the plate shows and the next page is fed when it is ready.
      let drawn = self.glanceDrawn; self.glanceDrawn = nil; drawn?()
      self.prewarmGlance()
    }
    glancePage = page
    onGlancePageChanged?(page)
    if glancePresented { page.present(true, offersDeck: glanceOffersDeck) }
    page.load()
  }
  private var glanceOffersDeck = false

  /// #1756: a consent disclosure Glance handed to the Deck, held until a Deck page can show it.
  public private(set) var consentReviewRequest: String?
  /// Opens this tool's consent disclosure on the Deck page now, or on the next page once it is ready.
  public func requestConsentReview(_ tool: String) {
    guard CockpitBridgeState.isToolID(tool) else { return }
    if let page, page.reviewConsent(tool) { consentReviewRequest = nil } else { consentReviewRequest = tool }
  }
  private func deliverConsentReview() {
    guard let tool = consentReviewRequest, let page, page.reviewConsent(tool) else { return }
    consentReviewRequest = nil
  }

  /// Glance is about to grow: the page becomes visible and is fed the last reply for this delivery; `drawn` runs once
  /// that is on screen, at once when there is nothing to draw yet, or when the page goes away. A Deck that is not
  /// presented leaves the fresh query to Glance.
  public func showGlance(offersDeck: Bool, drawn: @escaping @MainActor () -> Void) {
    guard glanceEnabled else { drawn(); return }
    glancePresented = true
    glanceOffersDeck = offersDeck
    glanceDrawn = drawn
    if let page = glancePage {
      refreshGlanceTheme()
      page.present(true, offersDeck: offersDeck)
      if page.queryTicket != nil { glanceReady() }
    } else {
      glanceFailures = 0
      prewarmGlance()
      // The empty panel may grow while the engine starts. A late page will still mount and request its data.
      if glancePage == nil { glanceDrawn = nil; drawn() }
    }
  }
  /// Glance went away (closed, or handed to the Deck): the page empties itself; nothing private stays in it.
  public func hideGlance() {
    guard glancePresented else { return }
    glancePresented = false
    glanceDrawn = nil; glanceReplyID = nil
    if !presented, let ticket = requestTicket, ticket == glancePage?.queryTicket { cancelQuery() }
    glancePage?.present(false, offersDeck: false)
  }
  private func glanceReady() {
    guard glancePresented, let page = glancePage, page.queryTicket != nil else { return }
    // macrevb-1756-2: with nothing cached the open keeps waiting (the window's own cap ends the wait), so a first reply
    // that lands within it is drawn before Glance grows.
    if let last = lastReply { displayOnGlance(last) }
    // A presented Deck's own query feeds both; otherwise Glance asks for fresh data now.
    if !presented { refresh() }
  }
  /// The reply for the current delivery, on a shown Glance whose page holds the same context. Never retagged.
  @discardableResult private func displayOnGlance(_ reply: ReadingReply) -> Bool {
    guard glancePresented, let page = glancePage, let ticket = page.queryTicket, let delivery, reply.delivery == delivery,
      let context = try? Self.bridgeContext(delivery), ticket.context == context else { return false }
    if !presented {
      scopeMembers = CockpitMemberScopes.keys(reply.data)
      if CockpitMemberScopes.isIndexedFallback(selectedScope) || !scopeMembers.contains(selectedScope) { selectedScope = "all" }
    }
    glanceReplyID = reply.id
    page.display(reply.data, ticket: ticket, trace: deliveryTrace?.displayReceipt(reply.trace, surface: .glance))
    page.updateScope("all")
    return true
  }
  private func receiveGlanceIntent(_ intent: CockpitIntent) {
    switch intent {
    case .scopeSelect, .cautionAck, .pinnedModels, .rangeSelect, .newsLook, .unreadAck, .teAcknowledgeUpdate: receiveIntent(intent)
    case .glanceOpenMember(let key):
      guard glancePresented, let delivery, key != "all", !hiddenMembers.contains(key) else { return }
      if let reply = lastReply, reply.id == glanceReplyID, reply.delivery == delivery, CockpitMemberScopes.keys(reply.data).contains(key) {
        admittingGlanceScope = ReplyScope(key: key, replyID: reply.id)
      } else if CockpitMemberScopes.isIndexedFallback(key) || !scopeMembers.contains(key) {
        return
      }
      defer { admittingGlanceScope = nil }
      onGlanceIntent?(intent)
    // Glance has no plugin columns.
    case .pluginsRunning, .pluginsEdit, .pluginClose: return
    default: onGlanceIntent?(intent)
    }
  }
  /// Privacy: a clear reaches Glance before the consumer acknowledges it; a page that cannot clear is disposed.
  private func clearGlance() async {
    glanceDrawn = nil; glanceReplyID = nil
    if let glance = glancePage { await glance.clearPrivateViews(adopting: nil) }
  }
  private func discardGlance() {
    let page = glancePage
    glanceGeneration = nil; glancePage = nil; glanceDrawn = nil; glanceReplyID = nil
    page?.discard()
    if page != nil { onGlancePageChanged?(nil) }
  }


  public init(downstream: (any EngineClientEventConsumer)? = nil, makePage: @escaping PageFactory) {
    self.downstream = downstream
    self.makePage = makePage
  }
  public convenience init(
    bundle: VerifiedCockpitBundle, appearance: CockpitAppearance,
    downstream: (any EngineClientEventConsumer)? = nil
  ) {
    self.init(downstream: downstream) {
      CockpitWindowController(bundle: bundle, context: $0, appearance: appearance)
    }
  }
  /// Builds the actual production protocol client; no second DTO return path.
  /// The consumer proxy is weak so the client/consumer graph has no retain cycle.
  @discardableResult public func makeClient(
    configuration: EngineClientConfiguration, credentialAgent: (any CredentialAgent)? = nil
  ) -> ProcessEngineClient {
    precondition(client == nil)
    let value = ProcessEngineClient(
      configuration: configuration, credentialAgent: credentialAgent,
      consumer: WeakCockpitConsumer(self))
    ownedClient = value
    return value
  }
  /// Injection seam for an already-constructed client whose consumer routes to
  /// consume(). Never construct a second client to display one cockpit.
  public func bind(client: any EngineClient) {
    precondition(self.client == nil)
    self.borrowedClient = client
  }
  public static func bridgeContext(_ context: EngineDeliveryContext) throws -> CockpitEngineContext
  {
    // ProcessEngineClient uses s-<UUID>. Preserve that exact UUID identity;
    // never invent a session when an unsupported identity reaches the seam.
    let raw =
      context.sessionID.hasPrefix("s-") ? String(context.sessionID.dropFirst(2)) : context.sessionID
    guard let session = UUID(uuidString: raw) else { throw CockpitBridgeError.invalidContext }
    return try CockpitEngineContext(
      sessionID: session, storeEpoch: context.floor.storeEpoch, generation: context.floor.generation
    )
  }
  public func start() async throws {
    guard let client else { throw CockpitBridgeError.unavailable }
    _ = try await client.start()
  }
  public func open() {
    guard client != nil else { onUnavailable?(.noClient); return }
    guard let delivery else { pendingOpen = true; onUnavailable?(.noDelivery); return }
    guard let context = try? Self.bridgeContext(delivery) else { onUnavailable?(.invalidContext); return }
    prewarmTask?.cancel(); prewarmTask = nil
    attemptedPrewarm = true
    warmFailures = 0
    if let page {
      if !presented {
        // The prewarmed page: the click only shows it. Its scope starts as a new page's does.
        presented = true; presentedPageRendered = false
        openingReply = lastReply; openingFreshPending = false; openingShown = false
        freshLogged = false
        CockpitTimingLog.record("open page=\(page.queryTicket == nil ? "warm-loading" : "warm-ready") clickMs=\(CockpitTimingLog.sinceClick())")
        trace("open.warm")
        page.updateScope(selectedScope)
      }
      page.open()
      // CKP-SHELL-33 (owner, D186): a rack-first open asks for fresh data at the click, not when the page is first
      // confirmed visible, so the reply can land while the rack extends; the page shows the last reply meanwhile and
      // never waits for this one. A plain fade open keeps G3-42's order (last reply shown, then the fresh query): a query
      // started at that click can land before the page is confirmed visible and hold back its first show (G3-42).
      if self.page === page, page.entersWithRack, request == nil { trace("open.refresh"); refresh() }
      if self.page === page { onOpened?() }
      return
    }
    let newPage: any CockpitPageSurface
    do { newPage = try makeWiredPage(context) } catch {
      onUnavailable?(.pageCreation(CockpitFailureLog.errorName(error))); return
    }
    presented = true; presentedPageRendered = false
    freshLogged = false
    CockpitTimingLog.record("open page=cold clickMs=\(CockpitTimingLog.sinceClick())")
    trace("open.cold")
    page = newPage
    newPage.updateScope(selectedScope)
    newPage.open()
    if page === newPage { onOpened?() }
  }
  /// One page and its callbacks; the same for a prewarmed page and one made by a click.
  private func makeWiredPage(_ context: CockpitEngineContext) throws -> any CockpitPageSurface {
    let newPage = try makePage(context)
    newPage.setNews(newsItems)
    newPage.setReadersOffText(readersOffText)
    if let seenIDs { newPage.setSeen(seenIDs) }
    else if lastAppearance?.skin.usesTE == true { newPage.setSeen([]) }
    if let detectedTools { newPage.setDetected(detectedTools); newPage.setDetectedIdle(detectedIdle) }
    newPage.setAckedCautions(ackedCautions)
    newPage.setPinnedModels(pinnedModels)
    if let pluginsJSON { newPage.setPlugins(pluginsJSON) }
    if let id = pluginScreenRequest { newPage.openPluginScreen(id); pluginScreenRequest = nil }
    newPage.updateRange(selectedRange)
    if engineRestarting { newPage.setEngineBusy(true) }
    let generation = UUID()
    pageGeneration = generation
    newPage.onReady = { [weak self] in
      guard let self, self.pageGeneration == generation else { return }
      if !self.presented { CockpitTimingLog.record("prewarm ready buildMs=\(self.warmBuiltAt.map { CockpitTimingLog.ms(since: $0) } ?? -1)") }
      else { CockpitTimingLog.record("open ready clickMs=\(CockpitTimingLog.sinceClick())") }
      self.trace(self.presented ? "page.ready" : "warm.ready")
      self.deliverConsentReview()
      self.refresh()
    }
    newPage.onShown = { [weak self] in
      guard let self, self.pageGeneration == generation, self.presented else { return }
      CockpitTimingLog.record("open shown clickMs=\(CockpitTimingLog.sinceClick())")
      self.trace("page.shown")
      self.openingShown = true
      let showedLast = self.showLastReply(self.openingReply ?? self.lastReply)
      // Do not ask twice when the click-time query has already completed or is running (its reply is fresh).
      guard !self.openingFreshPending && self.request == nil else { return }
      // G3-42: the last reply is drawn first; the fresh query starts once the page has rendered it.
      if showedLast, self.page?.reportsDataRendered == true { self.holdQueryForLastRender() } else { self.refresh() }
    }
    newPage.onDataRendered = { [weak self] in
      guard let self, self.pageGeneration == generation, self.presented else { return }
      self.releaseHeldQuery("after-last")
    }
    newPage.onShellChanged = { [weak self] in
      guard let self, self.pageGeneration == generation, self.presented else { return }
      self.onShellChanged?()
    }
    newPage.onRenderVerified = { [weak self] in
      guard let self, self.pageGeneration == generation, self.presented else { return }
      self.presentedPageRendered = true; self.readRetryAttempt = 0
      self.releaseOpeningReply()
      self.onRenderVerified?()
    }
    newPage.onDisplayAbandoned = { [weak self] in
      guard let self, self.pageGeneration == generation, self.presented else { return }
      self.releaseOpeningReply()
    }
    newPage.onIntent = { [weak self] intent in
      guard self?.pageGeneration == generation else { return }; self?.receiveIntent(intent)
    }
    newPage.onFrozenClose = { [weak self] in
      guard let self, self.pageGeneration == generation, self.presented else { return }
      self.cancelQuery()
      self.scopeMembers.removeAll()
      self.presented = false; self.presentedPageRendered = false
      self.openingReply = nil; self.openingFreshPending = false; self.openingShown = false
      self.capCachedReply()
      self.reportPluginsRunning([])
      self.onClosed?()
    }
    newPage.onClosed = { [weak self] in
      guard let self, self.pageGeneration == generation else { return }
      self.pageGeneration = nil
      self.scopeMembers.removeAll()
      self.cancelQuery()
      let wasPresented = self.presented
      // macrevb-1104-8: a hidden page that goes before it could open a requested screen hands it to the next page.
      if !wasPresented, let held = self.page?.heldPluginScreen { self.pluginScreenRequest = held }
      self.page = nil
      self.presented = false; self.presentedPageRendered = false
      self.openingReply = nil; self.openingFreshPending = false; self.openingShown = false
      if wasPresented { self.capCachedReply(); self.consentReviewRequest = nil; self.onClosed?() }
      else if !self.releasingWarmPage {
        self.warmFailures += 1
        CockpitTimingLog.record("prewarm ended failures=\(self.warmFailures)")
      }
    }
    return newPage
  }
  /// A rendered or terminally refused cached display releases the latest fresh reply, if one arrived.
  private func releaseOpeningReply() {
    guard openingShown, openingReply != nil else { return }
    let hasFresh = openingFreshPending
    openingReply = nil; openingFreshPending = false; openingShown = false
    if hasFresh { showLastReply(lastReply); onDisplayed?() }
  }
  /// The last reply for this exact delivery, on a page confirmed visible. Never retagged to a newer context.
  @discardableResult private func showLastReply(_ reply: ReadingReply?) -> Bool {
    guard let page, let ticket = page.queryTicket, let delivery, let last = reply, last.delivery == delivery,
      let context = try? Self.bridgeContext(delivery), ticket.context == context else { return false }
    scopeMembers = CockpitMemberScopes.keys(last.data)
    let matchesGlanceReply = indexedGlanceScope?.key == selectedScope && indexedGlanceScope?.replyID == last.id
    if (CockpitMemberScopes.isIndexedFallback(selectedScope) && !matchesGlanceReply) || !scopeMembers.contains(selectedScope) {
      selectedScope = "all"; indexedGlanceScope = nil
    }
    CockpitTimingLog.record("open display=last clickMs=\(CockpitTimingLog.sinceClick())")
    trace("display.last")
    deckReplyID = last.id
    page.display(last.data, ticket: ticket, trace: deliveryTrace?.displayReceipt(last.trace, surface: .deck))
    page.updateScope(selectedScope)
    return true
  }
  /// G3-42: hold the fresh query of this show until the page renders the last reply, or the grace ends.
  private func holdQueryForLastRender() {
    lastRenderHold?.task.cancel()
    let token = UUID(), grace = lastRenderGrace
    trace("query.held")
    let task = Task { @MainActor [weak self] in
      do { try await Task.sleep(for: grace) } catch { return }
      guard let self, self.lastRenderHold?.token == token else { return }
      self.releaseHeldQuery("after-grace")
    }
    lastRenderHold = (token, task)
  }
  private func releaseHeldQuery(_ reason: String) {
    guard let hold = lastRenderHold else { return }
    hold.task.cancel(); lastRenderHold = nil
    CockpitTimingLog.record("open query=\(reason) clickMs=\(CockpitTimingLog.sinceClick())")
    trace("query.released")
    refresh()
  }
  private func schedulePrewarm() {
    guard prewarmEnabled, !memoryPressured, !attemptedPrewarm, warmFailures < 3, page == nil, prewarmTask == nil,
      client != nil, delivery != nil else { return }
    let delay = prewarmDelay
    prewarmTask = Task { @MainActor [weak self] in
      if delay > .zero { do { try await Task.sleep(for: delay) } catch { return } }
      guard let self, !Task.isCancelled else { return }
      self.prewarmTask = nil
      self.prewarmNow()
    }
  }
  private func prewarmNow() {
    guard prewarmEnabled, !memoryPressured, !attemptedPrewarm, warmFailures < 3, page == nil, client != nil,
      let delivery, let context = try? Self.bridgeContext(delivery) else { return }
    attemptedPrewarm = true
    do {
      let warm = try makeWiredPage(context)
      page = warm
      warmBuilds += 1; warmBuiltAt = CockpitTimingLog.now
      CockpitTimingLog.record("prewarm build n=\(warmBuilds)")
      trace("warm.start")
      warm.prewarm()
    } catch {
      // Nothing is shown for a page nobody asked for; a click reports its own failure.
      warmFailures = 3
      CockpitFailureLog.record("prewarm-unavailable error=\(CockpitFailureLog.errorName(error))")
    }
  }
  /// A hidden page that a clear discards before it loaded was not a failure; build the next one as usual.
  private func clearKeepingWarmCount(_ page: any CockpitPageSurface, adopting context: CockpitEngineContext?) async {
    let hidden = !presented
    if hidden { releasingWarmPage = true }
    // D124 (macrev2-1104-6): sampling stops when the clear starts (the page is hidden at once), not when its receipt
    // arrives; the page's own [] report carries the old view revision and is refused.
    reportPluginsRunning([])
    deckReplyID = nil // the page shows no reply from here on
    await page.clearPrivateViews(adopting: context)
    if hidden { releasingWarmPage = false }
  }
  /// Go's decision that no tool is allowed (`consent_rejected` on `cockpit/query` only) is an answer, not a failure: no
  /// notice and no timed retry. A grant moves the generation and a row change asks again, so the open page fills by itself.
  /// The set can also empty at one generation, without a clear event: then what the pages still show is cleared here.
  private func showNothingAllowed() async {
    requestTicket = nil // nothing may be admitted for this request any more
    cancelReadRetry(); readRetryAttempt = 0
    lastReply = nil; presentedPageRendered = false; scopeMembers.removeAll()
    engineRestarting = false; endBusy()
    if presented { CockpitFailureLog.record("cockpit-read nothing-allowed"); onNothingAllowed?() }
    guard deckReplyID != nil || glanceReplyID != nil, let delivery, let context = try? Self.bridgeContext(delivery) else { return }
    let clear = Task { @MainActor [weak self] in
      guard let self else { return }
      if let page = self.page, self.deckReplyID != nil {
        await self.clearKeepingWarmCount(page, adopting: context); page.updateScope(self.selectedScope)
      }
      if let glance = self.glancePage, self.glanceReplyID != nil {
        self.glanceReplyID = nil
        await glance.clearPrivateViews(adopting: context); glance.updateScope("all")
      }
    }
    emptying = clear
    await clear.value
    if emptying == clear { emptying = nil }
  }
  /// The clear above while it waits for a receipt. A consent or session clear waits for it: a page asked to clear twice at
  /// once is disposed.
  private var emptying: Task<Void, Never>?
  /// Discards the hidden page, never a shown one. A released page is not counted as a failure.
  public func releaseWarmPage() {
    prewarmTask?.cancel(); prewarmTask = nil
    guard let warm = page, !presented else { return }
    cancelQuery()
    if let held = warm.heldPluginScreen { pluginScreenRequest = held }
    page = nil; pageGeneration = nil; scopeMembers.removeAll()
    warm.discard()
    CockpitTimingLog.record("prewarm released")
    trace("warm.released")
  }
  /// Under memory pressure the hidden page goes; it comes back once the system reports normal again.
  func memoryPressureChanged(pressured: Bool) {
    memoryPressured = pressured
    if pressured { releaseWarmPage() } else { schedulePrewarm() }
  }
  private func watchMemoryPressure() {
    guard memorySource == nil else { return }
    let source = DispatchSource.makeMemoryPressureSource(eventMask: [.normal, .warning, .critical], queue: .main)
    source.setEventHandler { [weak self] in
      MainActor.assumeIsolated {
        guard let self, let event = self.memorySource?.data else { return }
        self.memoryPressureChanged(pressured: !event.contains(.normal))
      }
    }
    source.resume()
    memorySource = source
  }
  private func stopWatchingMemoryPressure() { memorySource?.cancel(); memorySource = nil }
  private func receiveIntent(_ intent:CockpitIntent) {
    if case .pluginsRunning(let ids) = intent {
      guard CockpitPluginWire.validRunning(ids) else { return }
      reportPluginsRunning(ids); return
    }
    if case .pluginsEdit(let state) = intent { onPluginsEdit?(state); return }
    if case .newsLook(let events) = intent { if (1...64).contains(events.count) { onNewsLook?(events) }; return }
    if case .pluginClose(let id) = intent { if CockpitPluginWire.validID(id) { onPluginClose?(id) }; return }
    if case .teAcknowledgeUpdate(let id) = intent { onTEUpdateAcknowledged?(id); return }
    if case .unreadAck(let ids) = intent {
      guard let client, let delivery, let params = try? WireUnreadAcknowledgeParams(ids: ids) else { return }
      // A lost request can be tried again by the user. Rows from Go drive both lamps.
      Task { _ = try? await client.acknowledgeUnread(params, in: delivery, timeout: nil) }
      return
    }
    if case .cautionAck(let ids)=intent {
      guard CockpitCautionIdentities.valid(ids) else { return }
      ackedCautions=ids; cautionMemory?.save(CockpitCautionIdentities.durable(ids)); return
    }
    if case .pinnedModels(let ids)=intent {
      guard CockpitCautionIdentities.valid(ids), Set(ids).count == ids.count else { return }
      pinnedModels=ids; pinMemory?.save(ids); return
    }
    if case .scopeSelect(let key)=intent {
      guard delivery != nil,scopeMembers.contains(key), !hiddenMembers.contains(key) else { return }
      indexedGlanceScope = nil
      selectedScope=key; page?.updateScope(key); glancePage?.updateScope("all")
      scopeMemory?.save(Self.persistable(key) ? key : nil); return
    }
    if case .rangeSelect(let value)=intent {
      // The app decides; its observer echoes the range to the page in the shell (one source of truth).
      rangeState?.select(value); return
    }
    onIntent?(intent)
  }
  private var lastAppearance: CockpitAppearance?
  public func updateAppearance(_ appearance: CockpitAppearance) {
    let previouslyHidden = hiddenReferences
    hiddenMembers = Set(appearance.hiddenMembers)
    if hiddenMembers.contains(selectedScope) {
      selectedScope = "all"; scopeMemory?.save(nil); page?.updateScope("all"); glancePage?.updateScope("all")
    }
    if let old = lastAppearance, old.skin.usesTE != appearance.skin.usesTE { close() }
    lastAppearance = appearance
    page?.updateAppearance(appearance)
    if let glance = glancePage { glance.updateAppearance(glanceAppearance(appearance)) }
    // The engine ranks "all" without the hidden subscriptions, so a change asks again (AUD-05).
    if hiddenReferences != previouslyHidden { refresh() }
  }
  /// WP-22 (macrevb-1062-3): the enlarged field's selection reaches the cockpit page (HUD, faders, porthole).
  public func selectModel(_ id: String?) { page?.selectModel(id) }
  /// Owner 11-19 (#1062): the enlarged field closed; the page guards its porthole against the close's bounce.
  public func fieldClosed() { page?.fieldClosed() }
  /// The menu bar menu's attach item: the same switch as the strip's detach / put-back key. Nothing while no page is up.
  public func setAttached(_ attached: Bool) { guard presented else { return }; page?.setAttached(attached) }
  public func centerCockpit(onDisplay displayFrame: CGRect?) { guard presented else { return }; page?.centerCockpit(onDisplay: displayFrame) }
  public func bringCockpitBack() { guard presented else { return }; page?.bringCockpitBack() }
  /// User close retains the page until its normal transition completes.
  /// Privacy/shutdown continue to use close() for immediate disposal.
  public func requestClose() {
    pendingOpen = false
    guard presented else { return }
    cancelQuery(); page?.requestClose()
  }
  public func close() {
    pendingOpen = false
    cancelQuery()
    prewarmTask?.cancel(); prewarmTask = nil
    let previous = page, wasPresented = presented
    page = nil; pageGeneration = nil; scopeMembers.removeAll(); presented = false; presentedPageRendered = false
    deckReplyID = nil; indexedGlanceScope = nil
    openingReply = nil; openingFreshPending = false; openingShown = false
    if wasPresented { capCachedReply() }
    previous?.discard()
    if previous != nil, wasPresented { onClosed?() }
  }
  private func cancelQuery() {
    lastRenderHold?.task.cancel(); lastRenderHold = nil
    cancelReadRetry(); endBusy()
    request?.cancel()
    request = nil
    requestToken = nil
    requestTicket = nil
    requestTrace = nil
    refreshAgain = false
  }
  /// #2157 L4: the app's presentation is ready again. Ask once more although no row changed: the read made when the
  /// context arrived can have been refused before consent and rows were accepted, and nothing else would ask.
  public func recover() {
    cancelReadRetry(); readRetryAttempt = 0
    refresh()
  }
  /// Settings › Diagnostics came on screen. A hidden Deck and Glance do not ask again by themselves, so the counts they
  /// left may be old: take them down and ask. Without a loaded page to ask through, none are shown.
  public func refreshHistoryDiagnostics() {
    if !presented, !glancePresented { onHistoryBindings?([]) }
    diagnosticsWanted = true
    refresh()
  }
  public func refresh() {
    // D695 (F01): a shown Glance asks with its own ticket while the Deck has no loaded page; the reply feeds both.
    guard let client, let ticket = page?.queryTicket ?? (glancePresented ? glancePage?.queryTicket : nil), let delivery else { return }
    // A hidden page asks only to fill an empty last reply, or for Diagnostics; while it stays hidden, row changes wait for
    // the open.
    guard presented || glancePresented || diagnosticsWanted ||
      (lastReply?.delivery != delivery && uncachedDelivery != delivery) else { return }
    guard request == nil else {
      refreshAgain = true
      return
    }
    diagnosticsWanted = false
    // Another reason to ask (a row change, a page that asks again) ends a hold; the query starts now.
    lastRenderHold?.task.cancel(); lastRenderHold = nil
    let token = UUID()
    requestToken = token
    requestTicket = ticket
    let surface: DeliveryTraceEvent.Surface = page?.queryTicket == nil ? .glance : .deck
    if let mark = deliveryTrace?.queryStarted(for: delivery, surface: surface) {
      requestTrace = (mark, surface)
    }
    let hiddenSubscriptions = hiddenReferences
    trace("query.start")
    if presented, busyTimer == nil { armBusy() }
    request = Task { @MainActor [weak self] in
      do { _ = try await client.cockpit(hiddenSubscriptions: hiddenSubscriptions, timeout: .seconds(10)) }
      catch EngineClientError.featureDecode(.cockpit) {
        // ProcessEngineClient pairs this completion with the ordered feature
        // event. That event alone owns the notice, in either scheduling order.
      } catch EngineClientError.rpc(let code, _) where code == WireErrorCode.consentRejected {
        if let self, self.requestToken == token { await self.showNothingAllowed() }
      } catch {
        // A query for a hidden page that fails shows nothing; the open asks again.
        if let self, self.requestToken == token, self.presented {
          // Recovery step 4: a page with verified data keeps it; the read is retried. Only a page with nothing to show
          // reports the failure (the console's notice grace decides from there).
          if self.presentedPageRendered { self.scheduleReadRetry("query." + CockpitFailureLog.errorName(error)) }
          else if Self.isTransient(error) {
            // b8-owner-63: nothing shown yet and the engine is only slow: keep the page open, busy, and ask again.
            self.page?.setEngineBusy(true)
            self.scheduleReadRetry("query." + CockpitFailureLog.errorName(error))
            self.onUnavailable?(.query(CockpitFailureLog.errorName(error)))
          }
          else { self.onUnavailable?(.query(CockpitFailureLog.errorName(error))) }
        }
      }
      guard let self, self.requestToken == token else { return }
      self.request = nil
      self.requestToken = nil
      self.requestTicket = nil
      self.requestTrace = nil
      if self.refreshAgain {
        self.refreshAgain = false
        self.refresh()
      }
    }
  }
  #if DEBUG
  // A completion-only join lets verification force the inverse event order;
  // no response value or publication path is exposed.
  func joinCurrentQueryForVerification() async { await request?.value }
  #endif
  private func adopt(_ next: EngineDeliveryContext) async {
    guard delivery != next else { return }
    cancelQuery()
    lastReply = nil; importState = nil
    // A restored scope (CKP-SHELL-50) waits for the first context; a change of session or floor after that returns to All.
    if let previous = delivery, previous.sessionID != next.sessionID || previous.floor != next.floor { selectedScope="all" }
    scopeMembers.removeAll()
    delivery = next
    await emptying?.value
    do {
      let context = try Self.bridgeContext(next)
      if let page { await clearKeepingWarmCount(page, adopting: context); page.updateScope(selectedScope) }
      if let glance = glancePage { glanceReplyID = nil; await glance.clearPrivateViews(adopting: context); glance.updateScope("all") }
      refresh()
      if pendingOpen { pendingOpen = false; open() }
      schedulePrewarm()
      prewarmGlance()
    } catch {
      delivery = nil
      close()
      onUnavailable?(.contextRejected)
    }
  }
  public func consume(_ event: EngineClientEvent) async {
    switch event {
    case .clearPrivateViews(let invalidation):
      // b15: set before cancelQuery, whose endBusy shows it on the page that is being cleared.
      // macrevb-1785-2: the replacement child's own first floor arrives with no previous session (its launch closed the
      // delivery gate, so even an unchanged floor is a generationAdvanced clear): that leaves the restart state as it is.
      // Only a clear of a live session decides it: a lost connection starts it, a consent or store change ends it.
      if invalidation.previous != nil {
        engineRestarting = invalidation.reason == .connectionLost || invalidation.reason == .protocolFault
      }
      cancelQuery(); presentedPageRendered = false; consentReviewRequest = nil
      lastReply = nil; importState = nil
      // The engine's first floor arrives as a clear with no previous session; nothing private was shown yet, so a
      // restored scope (CKP-SHELL-50) stays, and is still checked against the first reply. After a session, a consent or
      // store change forgets the saved scope; an engine stop (the app quitting) keeps it.
      if invalidation.previous == nil {
        delivery = nil; scopeMembers.removeAll()
        await emptying?.value
        // A prewarmed page cleared here is not a failure of that page (CKP-SHELL-20).
        if let page { await clearKeepingWarmCount(page, adopting: nil); page.updateScope(selectedScope) }
        await clearGlance()
        break
      }
      if invalidation.reason == .generationAdvanced || invalidation.reason == .epochChanged { scopeMemory?.save(nil); cautionMemory?.save([]); ackedCautions = [] }
      delivery = nil; selectedScope="all"; scopeMembers.removeAll()
      await emptying?.value
      // Do not adopt a guessed session from nextFloor. The subsequent
      // admitted context event supplies the complete authoritative identity.
      if let page { await clearKeepingWarmCount(page, adopting: nil); page.updateScope("all") }
      await clearGlance()
    case .context(let context), .connection(.ready(let context)):
      await adopt(context)
    case .response(_, .cockpit(let reply)):
      if let ticket = requestTicket, let delivery, reply.delivery == delivery,
        ticket == page?.queryTicket || ticket == glancePage?.queryTicket,
        reply.envelope.sessionId == delivery.sessionID,
        reply.envelope.storeEpoch == delivery.floor.storeEpoch,
        reply.envelope.consentGeneration == delivery.floor.generation
      {
        if let requestTrace { deliveryTrace?.queryAccepted(requestTrace.mark, surface: requestTrace.surface) }
        let reading = ReadingReply(delivery: delivery, data: reply.envelope.data, trace: requestTrace?.mark)
        lastReply = reading; readRetryAttempt = 0
        engineRestarting = false
        if presented { endBusy() }
        LaunchTimingLog.shared.mark("first-cockpit-reply", detail: "presented=\(presented)")
        trace(presented ? "query.reply" : "warm.reply")
        if !presented { CockpitTimingLog.record("prewarm last-reply buildMs=\(warmBuiltAt.map { CockpitTimingLog.ms(since: $0) } ?? -1)"); capCachedReply() }
        else if !freshLogged { freshLogged = true; CockpitTimingLog.record("open display=fresh clickMs=\(CockpitTimingLog.sinceClick())") }
        if presented, openingReply != nil {
          openingFreshPending = true
        } else if presented {
          scopeMembers=CockpitMemberScopes.keys(reply.envelope.data)
          if CockpitMemberScopes.isIndexedFallback(selectedScope) || !scopeMembers.contains(selectedScope) { selectedScope="all"; indexedGlanceScope = nil }
          deckReplyID = reading.id
          page?.display(reply.envelope.data, ticket: ticket, trace: deliveryTrace?.displayReceipt(reading.trace, surface: .deck))
          page?.updateScope(selectedScope)
          onDisplayed?()
        }
        // D695 (F01): a shown Glance draws the same reply, with its own page's ticket for the same context.
        displayOnGlance(reading)
      }
    case .rowsChanged: refresh()
    case .connection(.stopped(let reason)):
      // b15: past the crash limit (or a child that would not exit) the supervisor waits before its next attempt. A shown
      // page with nothing of this session to draw must not stay blank without a word: the console's slow notice says the
      // engine keeps trying. A requested stop (quit) is not a failure.
      if reason == .requested { engineRestarting = false; endBusy() }
      else if presented, delivery == nil || engineRestarting { onUnavailable?(.engineStopped) }
    case .response(_, .historyImport(let reply)):
      guard let delivery, reply.delivery == delivery else { break }
      let status = reply.envelope.data
      // Progress while running changes nothing the cockpit draws; a finished, cancelled or removed import may.
      guard status.phase != .running else { break }
      // HIST-IMP-07: one re-query per import operation. The engine's revision changes exactly when a run settles
      // or imported history is removed; a fast run's start reply can already be done, so neither the summary nor
      // an observed running status identifies an operation. Repeated polls of one revision do not ask again.
      // An older engine sends no revision: then every settled status may be a new completion and asks again.
      if let revision = status.revision {
        let state = String(revision)
        guard state != importState else { break }
        importState = state
      } else {
        importState = nil
      }
      // The kept reply may still hold the removed or superseded history; a hidden page refills too.
      lastReply = nil
      trace("import.changed")
      refresh()
    case .featureFailure(.cockpit, _) where presented && presentedPageRendered:
      // Recovery step 4: one bad reply on a page that shows verified data is a data problem: the page keeps its last
      // data (lastReply stays, it is the previous valid reply for this delivery) and the read is retried with a backoff.
      cancelQuery()
      scheduleReadRetry("feature.cockpit")
    case .featureFailure(.cockpit, _):
      cancelQuery()
      lastReply = nil
      // Do not rebuild a page that the engine cannot fill; the next open tries again.
      warmFailures = 3
      // Capture the foreground recovery intent before onClosed retires it.
      onUnavailable?(.featureFailure)
      close()
    default: break
    }
    await downstream?.consume(event)
  }
  /// Owner calls outside the delivery turn; stop itself emits a clear event.
  public func shutdown() async {
    prewarmEnabled = false
    engineRestarting = false
    close()
    glanceEnabled = false
    delivery = nil; selectedScope="all"; scopeMembers.removeAll(); lastReply = nil
    let current = ownedClient
    ownedClient = nil; borrowedClient = nil
    await current?.stop()
  }
}
