// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanTEShell
import ModelPlanWire
import WebKit
import QuartzCore

@MainActor final class PortholeMessageProxy: NSObject, WKScriptMessageHandler {
  weak var owner: CockpitWindowController?
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) { owner?.receivePorthole(message) }
}

@MainActor final class MessageProxy: NSObject, WKScriptMessageHandler {
  weak var owner: CockpitWindowController?
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) { owner?.receive(message) }
}

/// CKP-SHELL-20: construction creates state only. prewarm() builds the sole web view and loads the page in
/// a panel that is never ordered front, with no data, focus or outside-press monitor; open() shows it, or
/// builds it first. Each close discards the page. Production contains no private WebKit selectors.
@MainActor
public final class CockpitWindowController: NSWindowController, NSWindowDelegate,
  WKNavigationDelegate, WKUIDelegate
{
  /// DOCK-3.1-26: a short press opens with this fade.
  static let openFade: TimeInterval = 0.18
  /// D49 (b7-owner-18): the widget stays visible while the cockpit is open, so it sits ABOVE the attached cockpit
  /// (`widgetLevel`); the cockpit and its launch rack are one level below. A widget being dragged rises to
  /// `.statusBar`, above all of these.
  public static let panelLevel = NSWindow.Level(rawValue: NSWindow.Level.floating.rawValue + 1)
  /// D49: the Quota Gauges's resting level, one above the cockpit, so the cockpit never covers it. Its order among
  /// windows of other levels is all that changes; the widget never takes focus (non-activating panel).
  public static let widgetLevel = NSWindow.Level(rawValue: panelLevel.rawValue + 1)
  /// Windows the open cockpit brings up (the enlarged field, the Help overlay) sit above it and above the widget.
  public static let aboveCockpitLevel = NSWindow.Level(rawValue: widgetLevel.rawValue + 1)
  /// G3-108 (owner, build 14e): the shutter reads as the porthole closing or opening, 250 ms, the same time as the
  /// page's own porthole motion (cockpit.css `cockpit-shutter`); Reduce Motion is instant (CKP-MOT-03).
  public static let shutterDuration: TimeInterval = 0.25
  /// D88: help and hint panels carry this identifier; a press on one is not an outside click.
  public static let helpOverlayIdentifier = NSUserInterfaceItemIdentifier("modelplan.help-overlay")
  /// The enlarged field's panel carries this identifier. It opens from the cockpit and is wider than it, so a press on
  /// it outside the cockpit's frame is not an outside click either (audit A-1: it closed both windows).
  public static let fieldWindowIdentifier = NSUserInterfaceItemIdentifier("modelplan.field")
  #if DEBUG && !MODELPLAN_E2E_JOURNEY
  public static let debugFeelTuningIdentifier = NSUserInterfaceItemIdentifier("modelplan.te-feel-tuning")
  #endif
  /// D88: the detach / put-back key, at the prototype strip position (Settings 460, this 502, Close 544).
  static let attachmentKeyX: CGFloat = 502, attachmentKeySize: CGFloat = 32
  let bundle: VerifiedCockpitBundle
  var appearance: CockpitAppearance
  let shellSession: CockpitShellSession
  let anchor: () -> CGRect?
  private let statusScreen: () -> CGRect?
  /// Build 14c (G3-79): the screen point an open came from (the widget's ignition click). Only a detached open uses it;
  /// an attached cockpit goes to `statusScreen`, the app's target display (D627).
  private let openPoint: () -> CGPoint?
  /// The displays placement and drags use; tests replace it with a fixed arrangement.
  var screens: @MainActor () -> [CockpitScreen] = { CockpitScreenSelection.system() }
  /// D204 (G3-94): the widget ignition's frame on screen. A press on it is the ignition's own toggle, decided on
  /// mouse-up; its mouse-down is not an outside click that closes the attached cockpit first.
  public var ignitionFrame: (@MainActor () -> CGRect?)?
  /// Spec item 1 (1.7 d, D244): the widget's frame on screen. A left press there is decided at its release: a carry
  /// keeps the attached cockpit open, a click closes it as any outside press does.
  public var widgetFrame: (@MainActor () -> CGRect?)?
  /// The widget press in progress: where it started, whether it moved past the carry threshold, and the `.drag` hold
  /// that keeps the carry's own key and activation changes from closing the cockpit.
  var widgetPress: (start: CGPoint, moved: Bool, hold: DismissalHold)?
  /// The widget's own click threshold (PulsePanelDrag: a press that moves more than 5 pt is a carry).
  static let widgetCarryThreshold: CGFloat = 5
  /// D204: the occlusion state counts only once the window server has reported it since the last order-front;
  /// until then a freshly ordered-in window is not mistaken for a covered one.
  var occlusionReported = false
  var layout: CockpitShellLayout?
  var scope = "all"
  var scopeRevision: Int?
  /// CKP-SHELL-50: the app's range; not private data, so a privacy clear keeps it.
  var range: CockpitRange = .initial
  let input = CockpitWindowInput()
  var closeTask: Task<Void, Never>?
  /// Walkthrough 11-17: a user put back keeps an active app active across the regular-to-accessory flip it causes.
  var putBackActivation = CockpitPutBackActivation()
  /// G3-108: true while the shutter moves the window's bottom edge; the content then keeps the live window size, so
  /// nothing is rescaled (the D88 grow and shrink keep the layout size and scale with the frame).
  var shutterMoving = false
  /// b7-owner-11h (owner 11-29): the scale a shutter toggle kept (`CockpitShellLayout.fit(keepingScale:)`), so the
  /// attached fit the rack, the catch zone and the put back read matches the window until the next full relayout
  /// (open, display change, size setting), which fits afresh and clears it.
  var shutterScale: CGFloat?
  /// G3-108: a later toggle's motion owns `shutterMoving`; an earlier motion's completion leaves it alone.
  var shutterGeneration = 0
  /// G3-108: a detached close lowers the top edge once the page has closed its porthole.
  var shutterTask: Task<Void, Never>? {
    didSet { if shutterTask == nil { (window as? CockpitPanel)?.pendingTopDrop = 0 } }
  }
  var dragStart: (point: CGPoint, frame: CGRect, detached: Bool)?
  var dragRegion: CockpitWindowDragArea?
  /// CKP-SHELL-33: the drag has been outside the catch zone since it tore off, and the rack is now reaching for it.
  var dragArmed = false, dragCatching = false
  /// CKP-SHELL-33: this open came from the menu bar icon, so an attached close reverses the rack-first open.
  var openedFromIcon = false
  /// True while the open's entrance runs; the hint anchor waits for its end.
  var entering = false
  /// CKP-SHELL-33: the launch rack under the attached cockpit, and its motion (see the Launch rack section).
  lazy var rack = CockpitLaunchRack(art: CockpitRackArt.load(bundle))
  var rackExtension: CGFloat = 0, rackTarget: CGFloat = 0
  /// D439/D446: the boom's clamp, 0 open ... 1 closed on the lug. It closes once the boom is down and the cockpit is home.
  var clampClosure: CGFloat = 0
  /// D439 (macrev2-1207-1): a departure is holding the cockpit at home while the clamp opens.
  var clampReleasing = false
  var rackPace: TimeInterval = CockpitLaunchRackTiming.fullTravel
  var rackSettledWaiters: [@MainActor () -> Void] = []
  let animation = CockpitWindowAnimation()
  /// The nozzles are lit (the page's amber bell glow).
  var ignited = false
  /// D459: what the motions ask for (`ignite`) and the launch burn after a detach; the nozzles burn while either holds.
  var ignitionRequested = false, launchBurning = false
  var launchBurnTask: Task<Void, Never>?
  /// The rack stays hidden inside the attached frame while the open's slide or the close runs.
  var rackHidesInHome = false
  let menuTarget = CockpitMenuTarget()
  public let bridge: CockpitBridgeState
  public var makeNativeDeck: ((CockpitAppearance) -> (any CockpitDeckMount)?)?
  var deck: (any CockpitDeckMount)?
  /// #2083 (experimental): the lamp over the Deck follows its window. Asked at every move, so a change needs no restart.
  public var deckLightFollows: () -> Bool = { false }
  /// The display a drag began on, for the drag that started at this frame.
  var deckLightDrag: (start: CGRect, display: TEDeckLight.Display?)?
  public var hasSubscriptions: () -> Bool = { false }
  var web: WKWebView?
  /// G3-55: set by the first main-frame navigation of this web view; later ones (Reload) are cancelled.
  var pageLoadStarted = false
  /// The app's own right-click menu for the page. Nil shows nothing; WebKit's menu never appears.
  public var contextMenuProvider: (() -> NSMenu?)?
  let proxy = MessageProxy()
  /// D644: the live porthole under the page (official edition with Metal; nil until built and after discard).
  var porthole: PortholeLiveHost?
  let portholeProxy = PortholeMessageProxy()
  var observers: [NSObjectProtocol] = []
  var systemAppearanceObservation: NSKeyValueObservation?
  var freshnessObservers: [(NotificationCenter, NSObjectProtocol)] = []
  /// Spec item 2: the app's one wake/unlock/clock/display source; nil keeps this page's own observers.
  let systemSignals: CockpitSystemSignalSource?
  var cancelSystemSignals: (() -> Void)?
  /// Spec item 1: the one decision point for closing the attached cockpit. Armed only while attached and shown.
  public private(set) lazy var dismissal = DismissalFunnel(now: { [weak self] in self?.dismissalNow() ?? 0 }, live: { [weak self] in
    guard let self else { return [] }
    var live: DismissalSuppression = []
    if self.dragStart != nil { live.insert(.drag) }
    if self.entering { live.insert(.opening) }
    if NSApp.modalWindow != nil || self.window?.attachedSheet != nil { live.insert(.modal) }
    return live
  }, close: { [weak self] reason in
    guard let self else { return }
    #if MODELPLAN_TEST_ONLY_SPI
    self.verificationCloseOrigin?(reason == .outsidePress ? "outside" : reason.rawValue)
    #endif
    self.closeAnimated()
  })
  var menuTrackingDepth = 0
  var menuTrackingHold: DismissalHold?
  /// Spec item 4: the detached window appeared, went or was minimised. `true` when a user action caused it (the app
  /// may then be activated). The host turns this into the Dock icon / Cmd-Tab presence.
  public var onPresenceChanged: ((_ userInitiated: Bool) -> Void)?
  /// Test seam: the funnel's clock in milliseconds (default: system uptime).
  var dismissalClock: (() -> UInt64)?
  var freshnessHasRendered = false
  var refreshAfterHiddenDisplay = false
  var appearanceGate = CockpitAppearanceGate()
  var pendingFreshnessReason: CockpitDeadlineReason?
  /// W1: the page's outbound delivery, clear wait and backlog (CockpitPageDelivery). The window keeps occlusion,
  /// show/hide, invalidation and teardown.
  lazy var delivery = CockpitPageDelivery(bridge: bridge, host: deliveryHost())
  var visibilityTimeout: CockpitTimerHandle?
  var visibilityFence = CockpitVisibilityFence()
  lazy var freshnessDriver = CockpitDeadlineDriver(
    now: { [weak self] in self?.deadlineNow() ?? 0 }, arm: { [weak self] delay, fire in self?.armDeadline(delay, fire) ?? {} },
    onExhausted: { CockpitFailureLog.record("deadline-throttled immediate=\(CockpitDeadlineDriver.maximumImmediateAdvances)") },
    tick: { [weak self] reason in self?.sendFreshnessTick(reason) })
  // Recovery contract: a receipt that is late is a slow page, not a dead one. The reading is marked delayed (the last
  // rendered data stays) and the page is probed; only `CockpitPageHealth` can end it as unresponsive.
  lazy var receiptWatchdog = CockpitDeadlineReceiptWatchdog(
    arm: { [weak self] delay, fire in self?.armDeadline(delay, fire) ?? {} }, timedOut: { [weak self] id in
      guard let self, !self.ending, self.bridge.awaitsDeadlineReceipt(id) else { return }
      self.pageLate("deadlineReceipt")
    })
  /// macrevb-981-1: measured from the oldest display not yet rendered. A replacement does not restart it (only a
  /// rendered receipt, a hide or a refusal ends it), so a stream of replies cannot keep a silent page unprobed.
  lazy var renderWatchdog = CockpitDeadlineReceiptWatchdog(
    arm: { [weak self] delay, fire in self?.armDeadline(delay, fire) ?? {} }, timedOut: { [weak self] _ in
      guard let self, !self.ending, let current = self.bridge.currentDisplayRequest,
            self.bridge.awaitsDisplayReceipt(current) else { return }
      self.pageLate("renderReceipt")
    })
  /// Replaces #959's progress extensions, their four-extension ceiling and its one-shot retry: a deferred appearance
  /// waits one period for the display receipt, then goes out anyway (correlated when the receipt has cleared, else
  /// behind the pending display without a deadline correlation). It never fails the page.
  lazy var appearanceWatchdog: CockpitDeadlineReceiptWatchdog = CockpitDeadlineReceiptWatchdog(
    arm: { [weak self] delay, fire in self?.armDeadline(delay, fire) ?? {} }, timedOut: { [weak self] _ in
      guard let self, !self.ending, self.visibilityFence.isConfirmedVisible, self.appearanceGate.isDeferred,
            self.bridge.ready, !self.bridge.blocked else { return }
      if self.appearanceGate.retry(visible: true, displayPending: self.bridge.hasPendingDisplay) {
        CockpitFailureLog.record("page-resync appearance retry after wait")
        self.publishAppearance()
      } else {
        CockpitFailureLog.record("page-resync appearance applied behind pending display")
        self.publishAppearance(behindPendingDisplay: true)
      }
    })
  var health = CockpitPageHealth()
  var probeTimer: (() -> Void)?
  var probeSerial: UInt64 = 0
  var bootstrapCheck: (() -> Void)?
  /// Recovery contract: from 2 s without a receipt the reading is delayed; the last rendered data stays on screen.
  /// The page shows it with step 2 of the recovery design; the host tracks it here.
  public internal(set) var readingDelayed = false
  public var onReadingDelayed: ((Bool) -> Void)?
  var tickRetries = 0
  static let maxTickRetries = 3
  var lastVisibility: CockpitVisibility?
  var openedAt: TimeInterval?
  var ending = false
  public var onReady: (() -> Void)?
  /// D88: the attachment, or the settled open, changed. Fired after a detach, a put back, a drop and the
  /// end of the entrance, never on every step of a drag.
  public var onShellChanged: (() -> Void)?
  public var onIntent: ((CockpitIntent) -> Void)?
  public var onRendered: (() -> Void)?
  /// G3-42: the coordinator's hook for an admitted rendered receipt; `onRendered` stays free for observers.
  public var onDataRendered: (() -> Void)?
  /// Recovery contract: every accepted rendered receipt, for the coordinator (verified data on screen). Separate from
  /// `onRendered`, which verification and timing hooks own.
  public var onRenderVerified: (() -> Void)?
  var deliveryDisplayTrace: DeliveryTrace.DisplayReceipt?
  public var onDisplayAbandoned: (() -> Void)?
  public var onClosed: (() -> Void)?
  /// #2624: the app's entry decision for a close the page or window asks for; true when it closed the Deck.
  public var closesThroughEntry: (() -> Bool)?
  /// A normal close can keep the same page after its private view is cleared.
  public var keepClearedPageAfterClose = false
  public var onFrozenClose: (() -> Void)?
  var freezeInProgress = false
  var reopenAfterFreeze = false
  /// P2-50: Glance's frame of the open waiting for that clear (`shellSession.nextGlance` then).
  var reopenGlance: CockpitDeckPlacement.Entry?
  /// The display the open panel was last laid out on, to see that it is gone.
  var standsOn: CockpitScreen?
  /// #2624: the app's target follows the panel onto the display its drag ended on or its put back starts from, so the
  /// place under the mark is that display's.
  public var onDisplayTaken: ((CGRect) -> Void)?
  /// Once per open, when the page is first confirmed visible. It replaces the hidden-display refresh then.
  public var onShown: (() -> Void)?
  var shown = false, awaitingShown = false
  /// The first visible paint of a WebKit process (its GPU and compositing start) took about 2.3 s on a
  /// hosted runner even with the page loaded. A prewarmed page pays it in the background: the empty page is
  /// ordered in at alpha 0, ignoring the mouse and never key, until two animation frames have painted, then
  /// ordered out.
  var warmPainting = false
  /// G3-42: every new page pays part of this, not only the process's first. In the packaged walkthrough a
  /// page rebuilt after a close took 0.9 s from the click to its first visibility receipt and 1.3 s to data,
  /// and the hosted test once 2.5 s, against 0.1 s and 0.5 s for the warm-painted first page. So every hidden
  /// page is warm-painted. A warm paint that reaches its cap means this process does not paint at alpha 0,
  /// and then none is tried again, so an invisible panel is not ordered in for six seconds after each close.
  static var warmPaintUnavailable = false
  var warmPaintEnd: Task<Void, Never>?
  var warmPaintStarted: TimeInterval?
  /// G3-42 timing: render receipts logged since the last open, the first two only.
  var rendersSinceOpen = 2
  #if MODELPLAN_TEST_ONLY_SPI
  public var verificationWarmPainted: ((Bool) -> Void)?
  /// Holds back the receipt of a hidden visibility state, as a busy WebKit process at launch does.
  public var verificationHoldHiddenVisibilityReceipt = false
  #endif
  public var onFailure: ((CockpitWindowFailure) -> Void)?
  public var onBridgeDiagnostic: ((CockpitBridgeDiagnostic) -> Void)?
  public internal(set) var rejectedBridgeMessageCount: UInt64 = 0
  #if MODELPLAN_TEST_ONLY_SPI
    var verificationNoWindowDelivery: ((String, @escaping (CockpitDeliveryResult) -> Void) -> Void)?
    var verificationNoWindowClock: (() -> UInt64)?
    var verificationNoWindowArm: CockpitDeadlineDriver.Arm?
    var verificationNoWindowShell: CockpitShellState?
    /// Recovery contract seams: the monotonic clock, the probe and bootstrap timers, and the probe itself.
    var verificationMonotonicClock: (() -> UInt64)?
    var verificationHealthArm: CockpitDeadlineDriver.Arm?
    var verificationProbe: ((@escaping @MainActor (String?) -> Void) -> Void)?
    var verificationHealth: CockpitPageHealth { health }
    func verificationWake() { grantHealthGrace(); freshnessDriver.notify(.wake) }
    /// Window facts for test pages without a real display, or on a synthetic display.
    public var verificationNoWindowVisibility: CockpitVisibility?
    /// WP-17 measures the ordered window independently of other windows on the CI desktop.
    public var verificationIgnoreDesktopOcclusion = false
    /// The bridge.ts reject code a fake `.rejected` completion carries (the real path parses "rejected:<code>").
    var verificationRejectCode: String?
    /// A no-window page shown before it is ready, as open() shows a cold page: liveness runs and bootstrap is watched.
    func verificationShowUnready() { shown = true; health.resume(); if !bridge.ready { armBootstrapCheck() } }
    func verificationSetHostVisibility(_ value: CockpitVisibility) {
      shown = true; verificationNoWindowVisibility = value; visibilityChanged()
    }
    /// G3-86: the next this many submissions are refused as a full delivery queue refuses them.
    var verificationRefuseSubmissions = 0
    /// Calls admitted to the ordered delivery and not completed yet, the active one included.
    var verificationOutstanding: Int { delivery.outstanding }
    /// A data-deadline tick for the given reason, as the deadline driver or a wake would send it.
    func verificationFreshnessTick(_ reason: CockpitDeadlineReason) { sendFreshnessTick(reason) }
    /// Actions are admitted only from the key window (`CockpitVisibility.active`), so a window that is shown for
    /// an action test must be key; pass `key: false` for a shown-but-inactive window.
    func verificationConfirmVisible(key: Bool = true) throws {
      _ = try bridge.setVisibility(.init(visible: true, occluded: false, key: key))
      let token = visibilityFence.begin(visible: true); _ = visibilityFence.confirm(token)
      health.resume()
      freshnessDriver.show()
    }
    func verificationReceive(_ raw: String, source: CockpitMessageSource) { receiveRaw(raw, source: source) }
    func verificationHideWithoutWindow() throws {
      suspendDeckInput(); suspendForHiddenPage(); visibilityFence.invalidate()
      _ = try bridge.setVisibility(.init(visible: false, occluded: true, key: false))
    }
    public var verificationWebView: WKWebView? { web }
    public var verificationFrozen: Bool {
      !shown && !freezeInProgress && web != nil && web?.superview == nil && bridge.queryTicket != nil
    }
    public var verificationCloseStarted: ((TimeInterval) -> Void)?
    public var verificationDidDiscard: (() -> Void)?
    /// Stands in for `NSApp.isActive` (and, with it, the panel's key state) and for `NSApp.activate()`.
    var verificationApplicationActive: (() -> Bool)?
    var verificationActivateApplication: (() -> Void)?
    /// Stands in for `NSApp.activationPolicy() == .regular`, which the host's presence flips.
    var verificationApplicationRegular: (() -> Bool)?
    /// Stands in for `NSEvent.modifierFlags.contains(.command)` at the latch.
    var verificationCommandHeld: (() -> Bool)?
    /// Whether a put-back recovery is armed.
    var verificationPutBackArmed: Bool { putBackActivation.armedUntil != nil }
    public var verificationOutsidePress: ((NSEvent.EventType,Bool)->Void)?
    /// D454: holds the pointer at a screen point for the pass-through (the real pointer cannot be held still in CI).
    public var verificationPointer: (() -> CGPoint)?
    public var verificationCloseOrigin: ((String)->Void)?
    /// "rack", "fade" or "instant" for each first show; "rack", "fade" or "instant" for each close (CKP-SHELL-33).
    public var verificationEntrance: ((String)->Void)?
    public var verificationContextMenu: NSMenu? { contextMenu() }
    public var verificationPlacement: (usable: CGRect, anchor: CGRect)? {
      didSet { applyLayout() }
    }
    public var verificationShellState: CockpitShellState? { currentShell }
    public var verificationRootHeight: CGFloat? { layout?.rootHeight }
    public var verificationLayout: CockpitShellLayout? { layout }
    /// AppKit finished the animated destination layout; observing it never changes the animation or its frame.
    public var verificationLayoutAnimationCompleted: (() -> Void)?
    public var verificationDragRegion: NSView? { dragRegion }
    /// CKP-SHELL-33: the launch rack as last drawn (extension 0-1, where it is heading, its panel when on screen),
    /// whether the nozzles are lit, and whether a motion (open, landing, flight) is running.
    public var verificationRack: (ext: CGFloat, target: CGFloat, panel: CGRect?, ignited: Bool, moving: Bool) {
      (rackExtension, rackTarget, rack.panel?.isVisible == true ? rack.panel?.frame : nil, ignited, animation.isMoving)
    }
    /// G3-156: whether the rack is behind the cockpit window right now (nil while the rack is not on screen).
    public var verificationRackBehindCockpit: Bool? { window.flatMap { rack.isBehind($0) } }
    /// G3-156: called after every rack placement (each 60 Hz frame of an open, close, detach or put back).
    public var verificationRackDrawn: (() -> Void)?
    /// macrev2-1207-1 (test-only seam): while set, the rack driver's clock in seconds. The 60 Hz timer stops and the test
    /// advances the driver tick by tick with `verificationAdvanceRack(by:)`, so a 0.14 s clamp release is observed frame
    /// by frame on any runner. Clearing it hands the driver back to the real timer.
    public var verificationManualRackClock: TimeInterval? {
      didSet {
        guard let verificationManualRackClock else { ensureRackTimer(); return }
        // Only on entry: the last tick's time starts at the manual clock. Advancing the clock must not move it, or every
        // manual tick would see no elapsed time (macrev2 round 4).
        guard oldValue == nil else { return }
        animation.enterManualClock(at: verificationManualRackClock)
      }
    }
    /// Runs one driver tick `dt` seconds after the last one (manual clock only).
    public func verificationAdvanceRack(by dt: TimeInterval) {
      guard let clock = verificationManualRackClock else { return }
      verificationManualRackClock = clock + dt
      rackTick()
    }
    /// The rack clipping rectangle in its flipped view coordinates.
    public var verificationRackMask: CGRect? { (rack.panel?.contentView as? CockpitRackView)?.maskedOut }
    /// b7-owner-15: the rack's hidden-region polygon in its flipped view coordinates.
    public var verificationRackMaskOutline: [CGPoint]? { (rack.panel?.contentView as? CockpitRackView)?.maskedOutline }
    /// D430/D439/D538: the docking boom's pose as last drawn (nil while it is not on screen) and its clamp target.
    public var verificationBoom: (pose: CockpitDockingBoom.Pose?, clampTarget: CGFloat) { (rack.pose, clampTarget()) }
    /// Every ignition change sent to the page, in order.
    public var verificationIgnition: ((Bool) -> Void)?
    /// The cockpit's put-back motion reached home; carries the rack's extension (0-1) at that exact moment, observed
    /// directly (not sampled), before the latch waits for the rack.
    public var verificationLanded: ((CGFloat) -> Void)?
    /// The landing a key detach chose (D187).
    public var verificationLanding: ((CockpitDetachLanding.Plan) -> Void)?
    public var verificationDidOpen: ((WKWebView, NSWindow) -> Void)?
    public var verificationResource: ((String) -> Void)?
    public var configureVerification: ((WKWebViewConfiguration) -> Void)?
  #endif
  public init(
    bundle: VerifiedCockpitBundle, context: CockpitEngineContext, appearance: CockpitAppearance,
    shellSession: CockpitShellSession? = nil, anchor: @escaping () -> CGRect? = { nil },
    statusScreen: @escaping () -> CGRect? = { nil }, openPoint: @escaping () -> CGPoint? = { nil }, systemSignals: CockpitSystemSignalSource? = nil
  ) {
    self.systemSignals = systemSignals
    self.bundle = bundle
    self.shellSession = shellSession ?? CockpitShellSession()
    self.anchor = anchor
    self.statusScreen = statusScreen
    self.openPoint = openPoint
    self.appearance = appearance
    self.bridge = CockpitBridgeState(context: context)
    super.init(window: nil)
  }
  required init?(coder: NSCoder) { nil }
  var transitionTiming = CockpitTransitionTiming()
  /// WP-17 (G3-123): when this page's navigation started, and the bundle's served-file counters then.
  var pageLoadTiming: (at: TimeInterval, served: VerifiedCockpitBundle.ServedStats)?
  /// G3-123 timing only: the fade-in entrance still running (its number), so a second open during it keeps measuring
  /// from the first click instead of starting a new transition. Read by nothing but the timing calls.
  var fadeEntranceTiming: Int?
  var fadeEntranceTimingCount = 0
  /// Plugin columns (macrevc-844-1): the saved plugin choices (canonical JSON). Sent on ready, after every clear that
  /// leaves the page usable, on change and when the page is shown again; the queue keeps only the newest one.
  /// macrevb-1104-3 / macrevd-1104-2: `pluginsAccepted` is the state the page confirmed (its receive returned true, or
  /// its own edit), never one merely queued. A refused, failed, dropped or invalidated delivery leaves it unconfirmed,
  /// so the newest committed state is sent again; only a confirmed identical state is skipped.
  /// macrevb-1104-6 (CKP-PLG-50/54): the page ends on the newest committed state. A change skipped because it equalled
  /// the confirmed state while another state was in flight is sent once that delivery is accepted (the page then shows
  /// the in-flight state, not the skipped one). A failed call or an invalidated in-flight call leaves the page's state
  /// unknown, so the confirmed state is forgotten and the committed one is sent again.
  var pluginsWanted: Data?, pluginsInFlight: Data?, pluginsResend = false
  var pluginsAccepted: Data?
  /// macrevb-1104-8: this page took a plugin state (accepted receive or its own edit), so it has negotiated plugins and
  /// can open a plugin screen. A state merely created or queued (`bridge.pluginsSent`) is not enough.
  var pluginsConfirmedOnPage = false
  /// D466: the host's shared news clock answers. Sent on load, with each display and whenever an answer changes.
  /// Nil until the app calls `setNews`: a host that never negotiated news sends no `news` message at all.
  var newsWanted: [CockpitNewsItem]?
  var newsSentValue: [CockpitNewsItem]?
  /// D474 decision 3: the host's seen-subscriptions memory. Nil until the app sets it (then the page keeps every member).
  var seenWanted: [String]?
  var seenSentValue: [String]?
  /// b8-owner-55 (D549): the tools this Mac has (the engine's consent facts), for the empty state. Nil until the app sets it.
  var detectedWanted: [CockpitDetectedTool]?
  var detectedSentValue: [CockpitDetectedTool]?
  var detectedIdleWanted = false, detectedIdleSent = false
  /// Sample S3 (#1104 PLG-A1): the running set the page last reported. The host stops sampling on its own hidden or
  /// occluded fact at once (`stopPluginSampling`), before the page answers. When that hidden update is replaced in the
  /// queue by a visible one, the page never sees the hide, keeps running and reports nothing new, so the host restores
  /// the page's own set once the page accepts the visible update. A page that did take the hide reported [] first.
  var pageRunning: [String] = []
  /// Plugin columns: a request to open a plugin's big screen. Held until this page is ready and has confirmed the NEWEST
  /// committed plugin state (macrevb-1104-8: an earlier confirmation is not enough while a newer state is in flight,
  /// failed or queued; the page would refuse the screen under older preferences), then sent once; a newer request replaces a held one. A failed or dropped call is held
  /// again and resent when the queue moves; a refusal from a negotiated page (the plugin is off) ends the request.
  var pluginScreenWanted: String?
  var pluginScreenInFlight: String?
  var updateAvailable = false
  var readersOffText: [String: String]?
  /// b8-owner-63: the engine has not answered this page's read for a while (a busy Mac); the waiting line says so.
  public internal(set) var engineBusy = false
  /// F05: the visibility last sent to the restart waiting state (reset by each clear receipt).
  var waitingVisibility: CockpitVisibility?
  var memberRefreshActive = false
  lazy var windowLayout = CockpitWindowLayout(
    shellSession: shellSession, screens: { [weak self] in self?.screens() ?? [] },
    anchor: anchor, statusScreen: statusScreen, openPoint: openPoint,
    size: { [weak self] in self?.appearance.size ?? .automatic },
    usesTE: { [weak self] in self?.usesTE == true },
    currentLayout: { [weak self] in self?.layout },
    windowFrame: { [weak self] in self?.window?.frame },
    shutterScale: { [weak self] in self?.shutterScale },
    placementOverride: { [weak self] in
      #if MODELPLAN_TEST_ONLY_SPI
      self?.verificationPlacement
      #else
      nil
      #endif
    })

  /// D641: the tour's cockpit targets on screen, keyed shutter / expand / cap. The page's DOM answers asynchronously, so
  /// this keeps the last answer; `refreshTourAnchors()` asks again. Empty while the cockpit is not settled on screen.
  public internal(set) var tourAnchorFrames: [String: CGRect] = [:]
  /// A put back is flying (key, menu or a drag released in the catch zone) and latches at its end.
  var flying = false
}
