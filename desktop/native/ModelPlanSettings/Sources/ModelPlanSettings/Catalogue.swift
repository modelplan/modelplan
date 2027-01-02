// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

public struct SettingsText: Equatable, Sendable {
    public static let hiddenReadingPaused = SettingsText("Hidden · quota reading paused", "已隐藏 · 已停止读取额度")
    public let english: String, chinese: String
    public init(_ english: String, _ chinese: String) { self.english = english; self.chinese = chinese }
    /// A sentence of the text catalogue, for a view that still takes both languages at once.
    init(catalogue sentence: (_ locale: String) -> String) {
        self.init(sentence(SettingsLanguage.english.rawValue), sentence(SettingsLanguage.chinese.rawValue))
    }
    public func value(_ language: SettingsLanguage) -> String { language == .english ? english : chinese }
}
public enum SettingKey: String, CaseIterable, Sendable {
    case theme, size, motion, transparency, percentageMode, showPercentages, percentagePin, redBelow, yellowBelow, sliverAlert
    case showAllModels, teRunLamp
    /// D604: the cockpit's night colourway (Settings > Appearance).
    case skin, teAppearance, teContrast, teKeySounds, teHaptics, teSelfTest
    case showDock, autoHide, reveal, magnification, fullscreen, captureHiding, activeDisplay, order
    case login, automaticUpdates, menuDisplay, openShortcut, dockShortcut, language, opening, countdown, resetHints, cockpitSize
    case notificationConsent, forecast, reset, official, expiring, stale
    case visible, alias, source, projectNames, retention, clearCLI, clearAppCache, privacyStatement
    case appVersion, cliStatus, architecture, diagnostics, exportDiagnostics, readerDetails, refreshHistory, feedback, exportDiagnosticsAbout, licenses, consentHelp
    case dockEdge, dockDisplay, dockPosition, detectedReaders, optionalReaders
    case updateStatus, updateChannel, updateChannelSummary, diskAccessHelp, keychainHelp, websiteLink, methodologyLink, privacyLink, repositoryLink
    case loginSystemSettings, notificationSystemSettings
}
public enum SettingAvailability: Equatable, Sendable {
    case available, readOnly, unsupportedCaptureHiding, cliOwned, serviceUnavailable, cacheUnavailable, unavailableWhileFloating
}
public enum SubscriptionSourceState: String, Sendable {
    case fresh, stale, unavailable, denied, readerDisabled
    /// Separates the raw state from an optional cause sentence in the Settings source row value.
    static let causeSeparator = "\u{1F}"
}
public struct SettingsReaderDiagnostic: Equatable, Sendable {
    public let name: SettingsText
    public let source: SettingsText?
    public let lastRead: Date?
    public let nextRefresh: Date?
    public let state: SettingsText?
    public init(name: SettingsText, source: SettingsText?, lastRead: Date?, nextRefresh: Date?, state: SettingsText? = nil) {
        self.name = name; self.source = source; self.lastRead = lastRead; self.nextRefresh = nextRefresh; self.state = state
    }
}
/// Sanitized producer-supplied entries; no raw logs or credentials belong here.
public struct SettingsRefreshAttempt: Equatable, Sendable {
    public let relativeTime: String, scope: String, outcome: String, reason: String
    /// The app's own entries: a moment and both wordings, formatted when the page is drawn.
    public let at: Date?, result: SettingsText?
    public init(at: Date, result: SettingsText) {
        relativeTime = ""; scope = ""; outcome = ""; reason = ""; self.at = at; self.result = result
    }
    public init(relativeTime: String, scope: String, outcome: String, reason: String) {
        self.relativeTime = relativeTime; self.scope = scope; self.outcome = outcome; self.reason = reason
        at = nil; result = nil
    }
}
public struct SettingsSubscription: Sendable {
    public let id: String, name: SettingsText, plan: String, vendor: String
    public let modelNames: [String], toolNames: [String]
    public let source: SubscriptionSourceState
    public let isUnstable: Bool
    /// Why this subscription's source has no new reading, if it failed (D87): the engine's code and words.
    public let cause: ReaderCause?
    public var causeCode: String? { cause?.code }
    /// #3001: for `never_read`, how the last read ended.
    public var lastCauseCode: String? { cause?.lastCause }
    /// The engine's tool id for this subscription's row (`codex`, `zai`, `opencodego`, ...). `vendor` is the
    /// row's vendor key (`openai`, `glm`, `opencode`, ...) and is not a tool id (macrev2-803-2).
    public let tool: String
    public let readRoute: RowsRoute?
    public let observedAt: Date?
    public let payAsYouGo: Bool
    public var persistenceDisabledReason: SettingsText? {
        isUnstable ? .init("Unverified account — changes can't be saved yet", "账号还没验证，设置暂时保存不了") : nil
    }
    public init(id: String, name: SettingsText, plan: String = "", vendor: String = "",
                modelNames: [String] = [], toolNames: [String] = [], source: SubscriptionSourceState = .unavailable,
                isUnstable: Bool = false, cause: ReaderCause? = nil, tool: String = "",
                readRoute: RowsRoute? = nil, observedAt: Date? = nil, payAsYouGo: Bool = false) {
        self.id = id; self.name = name; self.plan = plan; self.vendor = vendor
        self.modelNames = modelNames; self.toolNames = toolNames; self.source = source; self.isUnstable = isUnstable
        self.cause = cause
        self.readRoute = readRoute; self.observedAt = observedAt; self.payAsYouGo = payAsYouGo
        self.tool = tool.isEmpty ? SubscriptionRowModel.toolID(vendor: vendor) : tool
    }
}
public enum CLIReadState: String, Sendable { case ready, unavailable, denied, stale }
public enum SettingsArchitecture: String, Sendable { case appleSilicon, intelUntested }
public enum SettingsDiagnosticCode: String, Sendable { case permissionDenied, unsupported, stale, cliUnavailable, readerUnavailable }
public struct SettingsAbout: Sendable {
    public var appVersion: String, cliVersion: String
    /// Local display metadata only. Neither field goes into diagnosticText.
    public var buildNumber: String?
    public var cliExecutablePath: String?
    public var macOSVersion = "unknown"
    public var enabledReaders = Set<SettingsReaderID>()
    /// Explicitly enabled runtime reader IDs; never populated from detection or local consent flags.
    public var enabledConnectionTools = Set<SettingsConnectionTool>()
    public var recentErrorCodes: [SettingsDiagnosticCode] = []
    public var cliState: CLIReadState
    public var architecture: SettingsArchitecture
    public init(appVersion: String = "unknown", cliVersion: String = "unknown", cliState: CLIReadState = .unavailable,
                architecture: SettingsArchitecture = .appleSilicon) {
        self.appVersion = appVersion; self.cliVersion = cliVersion; self.cliState = cliState; self.architecture = architecture
    }
    func safeVersion(_ value: String) -> String {
        guard value.utf8.count <= 64,
              value.range(of: #"^v?[0-9]+(?:\.[0-9]+){1,3}(?:[+-][A-Za-z0-9.-]+)?$"#, options: .regularExpression) != nil else { return "unknown" }
        return value
    }
    public var version: String { safeVersion(appVersion) }

    public static func releaseVersion(_ version: String, language: SettingsLanguage) -> String {
        let safe = SettingsAbout(appVersion: version).version
        let parts = safe.components(separatedBy: "-beta.")
        guard parts.count == 2, Int(parts[1]) != nil else { return safe }
        let base = parts[0].hasSuffix(".0") && parts[0].split(separator: ".").count == 3
            ? String(parts[0].dropLast(2)) : parts[0]
        return WireCatalogue.sentence("about.betaVersion", locale: language.rawValue,
                                      params: ["base": base, "number": parts[1]]) ?? safe
    }
    private func diagnosticVersion(_ value: String) -> String {
        guard value.utf8.count <= 64, !value.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              let match = value.range(of: #"^v?[0-9]+(?:\.[0-9]+){1,3}(?:-(?:alpha|beta|rc)[0-9]*(?:\.[0-9]+)*)?(?:\+[A-Za-z0-9.-]+)?$"#,
                                      options: .regularExpression),
              match == (value.startIndex..<value.endIndex) else { return "unknown" }
        // Build metadata is free text, not needed for a shareable version. Do not copy host/user tags.
        return String(value.split(separator: "+", maxSplits: 1)[0])
    }
    /// Deliberate allowlist. No paths, aliases, projects, account IDs, raw CLI output/errors or machine identity.
    public var diagnosticText: String {
        let readers = Set(SettingsReaderID.allCases.filter { enabledReaders.contains($0) }.map(\.rawValue))
            .union(enabledConnectionTools.map(\.rawValue)).sorted()
        return "app=\(diagnosticVersion(appVersion))\ncli=\(diagnosticVersion(cliVersion))\nmacOS=\(diagnosticVersion(macOSVersion))\nreaders=\(readers.joined(separator: ","))\nerrors=\(recentErrorCodes.prefix(8).map(\.rawValue).joined(separator: ","))"
    }
    /// The bundled engine adds its source commit as "+app.<sha>": build information, kept in the engine's own report.
    private var shownCLIVersion: String {
        let value = safeVersion(cliVersion)
        return value.contains("app.") ? diagnosticVersion(value) : value
    }
    public var displayCLIVersion: String? {
        let value = shownCLIVersion
        return value == "unknown" ? nil : value
    }
    public var cliStatus: SettingsText {
        switch cliState {
        case .ready: return .init("CLI component verified (" + shownCLIVersion + "). Usage permission is separate.", "命令行工具正常（" + shownCLIVersion + "）；读取用量要另外授权")
        case .unavailable: return .init("A verified CLI component is not available.", "没找到可用的命令行工具")
        case .denied: return .init("CLI reading is blocked by current permissions.", "权限不够，读不了")
        case .stale: return .init("CLI status needs to be checked again.", "需要重新检查命令行工具")
        }
    }
    public static let consentHelpURL = URL(string: "https://github.com/modelplan/modelplan/blob/main/docs/cli-consent.md")!
    public static let feedbackURL = URL(string: "https://github.com/modelplan/modelplan/issues/new/choose")!
    public static let privacy = SettingsText("No local data is uploaded. Only public data is downloaded; a key you enter is sent only to its provider's official host.", "不上传任何本机数据，只下载公开数据；你输入的密钥只发送到对应服务商的官方主机。")
    public static let intelNote = SettingsText("Intel untested; 3D may stutter.", "Intel 未测试，3D 效果可能卡顿。")
    public static let trademarkNotice = SettingsText(
        "ModelPlan and Model Plan identify the official project. Software licenses do not grant endorsement or permission to impersonate it. Official visuals have a separate reserved license; the root MIT license does not cover them. Third-party marks belong to their respective owners.",
        "ModelPlan 和 Model Plan 标识官方项目。软件许可不授予官方背书或冒充项目的权利。官方视觉另有保留许可，不在根 MIT 许可范围内。第三方商标属于各自权利人。")
}
public struct SettingsLicenseNotice: Equatable, Sendable {
    public let component: String, license: String, text: String
    public init(component: String, license: String, text: String) {
        self.component = component; self.license = license; self.text = text
    }
}
public struct SettingsDisplayChoice: Equatable, Sendable {
    public let id: String, name: String
    public init(id: String, name: String) { self.id = id; self.name = name }
}
public struct SettingsPageContext: Sendable {
    /// The host has admitted the official cockpit bundle for this app.
    public var supportsTESkin = false
    /// True only for the shipping normal-entry v1 surface.
    public var v1NormalEntry = false
    /// SET-9-26: the service state, not the toggle, decides when a v1 fallback row appears.
    public var systemSettingsFallbacks: Set<SettingsSystemPane> {
        var panes: Set<SettingsSystemPane> = []
        if loginServiceObserved, [.requiresApproval, .unavailable].contains(capabilities.login) || capabilities.loginFailureReason != nil { panes.insert(.loginItems) }
        if notificationServiceObserved, [.denied, .unavailable].contains(notificationAuthorization) { panes.insert(.notifications) }
        return panes
    }
    /// Set by the host once it has asked the system; before that nothing is known to be wrong.
    public var loginServiceObserved = false
    public var notificationServiceObserved = false
    public var unavailableControls: [SettingKey: SettingsText] = [:]
    public mutating func configureV1NormalEntry() {
        v1NormalEntry = true
        let dock = SettingsText("The Quota Bar does not support this yet.", "额度条暂时用不了这个设置。")
        let members = SettingsText("Not available yet.", "暂不可用。")
        let services = SettingsText("Not available yet.", "暂不可用。")
        let shortcuts = SettingsText("Shortcuts are unavailable right now.", "快捷键暂时不可用。")
        let notices = SettingsText("Not available yet.", "暂不可用。")
        let surfaces = SettingsText("Not available yet.", "暂不可用。")
        for key in [SettingKey.magnification, .sliverAlert, .fullscreen] { unavailableControls[key] = dock }
        for key in [SettingKey.percentagePin, .order, .visible, .alias] { unavailableControls[key] = members }
        for key in [SettingKey.login, .notificationConsent, .websiteLink, .methodologyLink, .privacyLink, .repositoryLink, .feedback] { unavailableControls[key] = services }
        for key in [SettingKey.openShortcut, .dockShortcut] { unavailableControls[key] = shortcuts }
        for key in [SettingKey.forecast, .reset, .official, .expiring, .stale] { unavailableControls[key] = notices }
        for key in [SettingKey.menuDisplay, .projectNames] { unavailableControls[key] = surfaces }
        unavailableControls[.automaticUpdates] = .init("Cannot check for updates yet.", "暂时无法检查更新。")
        unavailableControls[.updateStatus] = .init("Cannot check for updates yet.", "暂时无法检查更新。")
        unavailableControls[.updateChannel] = .init("Cannot check for updates yet.", "暂时无法检查更新。")
        unavailableControls[.clearAppCache] = .init("Not available yet.", "暂不可用。")
        unavailableControls[.resetHints] = .init("Not available yet.", "暂不可用。")
    }
    /// The Quota Gauges settings whose effect the widget itself applies. Each becomes usable in
    /// v1 only once the widget reports that it consumes that key; until then the row keeps its
    /// visible reason. The saved preferences are never changed here.
    public static let widgetConsumedKeys: Set<SettingKey> = [.magnification, .showPercentages, .sliverAlert, .fullscreen, .redBelow, .yellowBelow]
    /// Called by the Quota Gauges host with the keys it applies (from the committed
    /// `SettingsPreferences`: `magnification`, `showPercentages`, `sliverAlert`,
    /// `showOverFullscreen`, `redBelow`). Keys outside `widgetConsumedKeys` are ignored.
    public mutating func observeWidgetConsumers(_ keys: Set<SettingKey>) {
        let dock = SettingsText("The Quota Bar does not support this yet.", "额度条暂时用不了这个设置。")
        for key in Self.widgetConsumedKeys {
            if keys.contains(key) { unavailableControls.removeValue(forKey: key) }
            else if v1NormalEntry { unavailableControls[key] = dock }
        }
    }
    /// SET-9-18: "Quota reset" and "Official reset" are delivered by the app once its
    /// notification delivery is wired; then their rows are usable. Saved kinds are unchanged.
    public mutating func observeNotificationDelivery(_ available: Bool) {
        let notices = SettingsText("Not available yet.", "暂不可用。")
        for key in [SettingKey.reset, .official] {
            if available { unavailableControls.removeValue(forKey: key) }
            else if v1NormalEntry { unavailableControls[key] = notices }
        }
    }
    /// SET-9-18 / SET-9-29: the forecast-exhaustion kind is offered only while the engine
    /// reports a forecast producer (F1); without one the v1 row is hidden, not shown disabled.
    /// The saved notification kinds are never changed here.
    public mutating func observeForecastProducer(_ available: Bool) {
        capabilities.forecastProducerAvailable = available
        if available { unavailableControls.removeValue(forKey: .forecast) }
        else if v1NormalEntry { unavailableControls[.forecast] = SettingsText("Unavailable until forecasts are available.", "预测可用前不可用。") }
    }
    public var dockPlacementObservation: SettingsDockPlacementObservation?
    /// #2997: the diagnostics file saved in this run; the export rows say where it is and offer Show in Finder.
    public var diagnosticsExportFile: URL?
    /// G3-22: the menu-bar icon is covered (full menu bar); Settings shows how to bring it back.
    public var statusItemNotice: SettingsText?
    public var displays: [SettingsDisplayChoice] = []
    /// b8-owner-13 / D500: the percent the cockpit is really drawn at on this screen for an option's raw value ("automatic",
    /// "100", ...), read when Settings draws; nil where the host does not know. Settings shows it beside a choice that does not fit.
    public var cockpitActualPercent: (@MainActor @Sendable (String) -> Int?)?
    public var subscriptions: [SettingsSubscription] = []
    public var readerDiagnostics: [SettingsReaderDiagnostic] = []
    /// Nil until the engine provides its admitted bounded history.
    /// Fixed tool and reason labels with numeric counts from the current cockpit delivery.
    public var unconfirmedSessions: [String: [String: Int]] = [:]
    public var refreshHistory: [SettingsRefreshAttempt]?
    /// Diagnostics times are local to the reader; tests pin a zone.
    public var timeZone: TimeZone = .autoupdatingCurrent
    public var capabilities = SettingsCapabilities()
    public var shortcutObservations: [SettingsShortcutObservation] = []
    public var about = SettingsAbout()
    /// Supplied by the app from its audited bundled notices, not a download or private source.
    public var readerObservations: [SettingsReaderID: ReaderObservation] = [:]
    public var licenseNotices: [SettingsLicenseNotice] = []
    public var notificationAuthorization: NotificationAuthorization = .unavailable
    public var updateState: SettingsUpdateState = .unavailable
    public var lastUpdateCheckDate: Date?
    public var availableUpdateVersion: String?
    public var skippedUpdateVersion: String?
    public init() {}
}
public struct SubscriptionRowValue: Equatable, Sendable {
    public let id: String, name: String, plan: String, value: String
    public let options: [String]
}
public enum SettingsRowValue: Equatable, Sendable {
    case choice(String, options: [String]), toggle(Bool), text(String), subscriptions([SubscriptionRowValue])
    case action(SettingsActionRequest?), link(URL), notices([SettingsLicenseNotice]), login(LoginSetting), readers([ReaderSetting])
}
public struct SettingsRow: Equatable, Sendable {
    public let key: SettingKey
    public let paneID: String
    public let groupID: String
    public let groupTitle: SettingsText?
    /// Compatibility only. Custom pane identifiers are intentionally not constrained to draft IDs.
    public var pane: SettingsPane? { SettingsPane(rawValue: paneID) }
    public let title: SettingsText
    public let subtitle: SettingsText
    public let availability: SettingAvailability
    public let value: SettingsRowValue
}

/// Semantic page data only: no view, geometry, drawing, artwork or platform service invocation.
public enum SettingsCatalogue {
    private struct Definition {
        let key: SettingKey, title: SettingsText, subtitle: SettingsText
        init(_ key: SettingKey, _ en: String, _ zh: String, _ hint: String, _ hintZH: String) {
            self.key = key; title = .init(en, zh); subtitle = .init(hint, hintZH)
        }
    }
    private static let definitions: [Definition] = [
        .init(.theme,"Theme","主题","Follow the system or choose day/night.","跟随系统或选择日间、夜间。"),
        .init(.size,"Quota Bar size","额度条大小","Choose small, medium or large.","选择小、中、大。"),
        .init(.motion,"Reduce motion","减少动态效果","Follow accessibility settings or always reduce motion.","跟随辅助功能设置或始终减少动态。"),
        .init(.transparency,"Reduce transparency","减少透明度","Follow accessibility settings or use solid surfaces.","跟随辅助功能设置，或使用不透明背景。"),
        .init(.percentageMode,"Percentage basis","百分比显示","Show remaining or used quota.","显示剩余或已用额度。"),
        .init(.showPercentages,"Quota Bar percentages","额度条百分比","Keep notification indicators when numbers are hidden.","隐藏数字后仍保留提示点。"),
        .init(.percentagePin,"Which quota","百分比取哪个额度","Per subscription: the one with the least left, 5-hour or weekly.","每个订阅可选：剩得最少的、5 小时额度或每周额度。"),
        .init(.redBelow,"Critical threshold","变红的剩余量","Red at remaining quota ≤ the threshold, even when displaying used quota.","剩余不超过这个值时变红（显示“已用”时也按剩余算）。"),
        .init(.yellowBelow,"Warning level","变黄的剩余量","Yellow at or below this, or when at this pace it runs out before reset.","剩余不超过这个值，或按当前速度撑不到重置时变黄。"),
        .init(.sliverAlert,"Color the collapsed strip","收起时变色提醒","The strip changes color when something needs a look.","额度条收起后，需要留意时细条会变色。"),
        .init(.showAllModels,"Show all models","显示全部模型","Off: the Deck shows your own plans' models, up to 12. On: every published model.","关闭：完整面板只显示你自己订阅的模型，最多 12 个；开启：显示所有已发布的模型。"),
        .init(.teAppearance,"Deck finish","完整面板配色","Follow the system or select silver or black.","跟随系统，或选银色、黑色。"),
        .init(.teContrast,"Enhanced Deck contrast","增强完整面板对比度","Use higher contrast on the Deck and Glance.","提高完整面板和速览的对比度。"),
        .init(.teKeySounds,"Key sounds","按键声","Play a sound when a Deck key is pressed.","按完整面板按键时播放声音。"),
        .init(.teHaptics,"Haptics","触感反馈","Play tactile feedback on supported Macs.","在支持的 Mac 上有轻微震动。"),
        .init(.teRunLamp,"Run light","运行灯","Choose how the run light appears.","选择运行灯的显示方式。"),
        .init(.teSelfTest,"Startup self-test","启动自检","Show the Deck's light check when it opens.","打开完整面板时进行灯光自检。"),
        .init(.skin,"Deck skin","完整面板外观","Choose system, silver or black. The change applies the next time you open the Deck.","选择跟随系统、银或黑。下次打开完整面板时应用。"),
        .init(.showDock,"Show Quota Bar","显示额度条","Same as Show Quota Bar in the menu bar icon's menu. When off, turn it back on there.","与菜单栏图标菜单里的「显示额度条」相同；关闭后可在那里重新打开。"),
        .init(.autoHide,"Auto-collapse when the pointer leaves","鼠标离开后自动收起","Shrinks to a strip on the edge; rest the pointer there to expand it. Same as Auto-Collapse in the Quota Bar menu.","缩成贴边细条，鼠标靠近稍停即可展开；与额度条右键菜单里的「自动收起」相同。"),
        .init(.reveal,"Pause before opening","展开前停顿","Wait before revealing the edge Quota Bar.","指针在边缘停一会儿才展开。"),
        .init(.magnification,"Hover magnification","悬停放大","Choose none, subtle or strong.","选择不放大、轻微或明显。"),
        .init(.fullscreen,"Show over full-screen apps","全屏应用上显示","Off by default.","默认关闭。"),
        .init(.captureHiding,"Hide from capture","录屏时隐藏","Unavailable: hiding from arbitrary recorders is not supported.","不可用：不支持对任意录屏程序隐藏。"),
        .init(.dockDisplay,"Display","显示器","Keep the selected display when it reconnects.","重新连接后恢复所选显示器。"),
        .init(.dockPosition,"Position along the edge","在边上的位置","Bottom to top on sides; left to right on bottom.","左右两边从下往上算，底边从左往右算。"),
        .init(.dockEdge,"Edge","停靠在哪一边","Choose right, bottom, left or top (below the menu bar).","选择右侧、底部、左侧或顶部（菜单栏下方）。"),
        .init(.detectedReaders,"Detected readers","已检测读取器","Read-only local reader status.","本地读取器的只读状态。"),
        .init(.optionalReaders,"Local reader choices","本地读取器选择","Legacy app choices only; not shared CLI authorization.","仅为旧版本地选择，不代表 CLI 共享授权。"),
        .init(.activeDisplay,"Follow active display","跟随当前屏幕","The bar moves to the screen you are using.","额度条跟到你正在用的屏幕上。"),
        .init(.order,"Subscription order","订阅顺序","One shared order for the Quota Bar and Deck; hidden entries remain editable.","额度条与完整面板共用顺序；隐藏项仍可编辑。"),
        .init(.login,LoginSetting.title.english,LoginSetting.title.chinese,"Start ModelPlan after signing in to your Mac.","登录 Mac 后自动启动 ModelPlan。"),
        .init(.automaticUpdates,"Check for updates automatically","自动检查更新","Mentions a new version quietly in the menu.","有新版本时，在菜单里轻轻提醒。"),
        .init(.menuDisplay,"Menu-bar display","菜单栏显示","Automatic: the icon, a number only when the quota runs low. Or choose icon only, the least-left percentage or two windows.","自动：平时只显示图标，额度偏低时才显示数字；也可选仅图标、剩得最少的百分比，或并排显示两个时段。"),
        .init(.openShortcut,"Open Deck shortcut","打开完整面板快捷键","It may not work from other apps; it still works inside ModelPlan.","有时无法在其他应用里触发；在 ModelPlan 里仍然可用。"),
        .init(.dockShortcut,"Find Quota Bar shortcut","找到额度条快捷键","Shows where the Quota Bar is. It does not fire while you are typing.","指出额度条在哪里；正在打字时不会触发。"),
        .init(.language,"Language","语言","Follow the system language, or choose Chinese or English.","跟随系统语言，或选中文、英文。"),
        .init(.opening,"Deck opening","打开完整面板方式","Open quickly when the Launch button is unavailable.","启动键不可用时使用快速打开。"),
        .init(.cockpitSize,"Deck size","完整面板大小","Auto draws the Deck as large as the screen allows, up to 100 %. On a screen too short for a fixed size, the whole Deck is drawn smaller to fit.","自动：在屏幕放得下的前提下尽量大，最大 100%。固定大小在小屏幕放不下时，完整面板会整体缩小。"),
        .init(.countdown,"Countdown beat","倒数节奏","Three beats follow the 200 ms hold boundary.","按住200毫秒后开始三拍倒数。"),
        .init(.resetHints,"Show hints again","重新显示提示","Shows the one-time hints and tour again.","让一次性提示和导览再出现一次。"),
        .init(.notificationConsent,"Enable notifications","开启通知","Ask for permission only after explicit opt-in.","仅在主动开启后请求通知权限。"),
        .init(.forecast,"May not last to reset","可能撑不到重置","Notify for a new forecast episode.","新出现的耗尽风险可通知。"),
        .init(.reset,"Quota reset","额度重置","Notify when a reset is read.","读取到重置时通知。"),
        .init(.official,"Official reset","官方重置","Notifies once for each official reset announcement.","官方每宣布一次重置，只通知一次。"),
        .init(.expiring,"Resets expiring","额外重置即将过期","Expired resets are never revived after wake.","已过期的重置不再重新显示。"),
        .init(.stale,"Data stopped arriving","数据停止更新","Notify once per stale-data episode.","每次数据停滞仅通知一次。"),
        .init(.visible,"Subscription visibility","订阅可见性","Apply to both Quota Bar and Deck.","同时用于额度条与完整面板。"),
        .init(.alias,"Subscription alias","订阅别名","Commit only completed text, never an active IME composition.","仅提交已完成的文本，不提交输入法组合内容。"),
        .init(.source,"Reading status","读取状态","View only; reading is not turned on here.","这里只能看，不能开启读取。"),
        .init(.projectNames,"Project names","项目名称","Shown by default; hiding also applies to notifications.","默认显示；隐藏时通知也不显示名称。"),
        .init(.retention,"Local retention","本机保留多久","Sessions are kept 35 days, daily totals 371 days.","会话记录保留 35 天，每日汇总保留 371 天。"),
        .init(.clearCLI,"Clear CLI data","清除CLI数据","Unavailable here; no mutating CLI command is issued.","此处不可用；不会执行写入型CLI命令。"),
        .init(.loginSystemSettings,"Open Login Items","打开登录项设置","macOS could not turn this on from here. Allow ModelPlan in System Settings.","macOS 无法在此开启，请在系统设置中允许 ModelPlan。"),
        .init(.notificationSystemSettings,"Open Notification Settings","打开通知设置","macOS is not allowing ModelPlan notifications. Change this in System Settings.","macOS 未允许 ModelPlan 发送通知，请在系统设置中更改。"),
        .init(.clearAppCache,"Clear app cache","清除应用缓存","Only app-owned derived caches; preferences and CLI data are kept.","仅清除应用衍生缓存，保留偏好和CLI数据。"),
        .init(.privacyStatement,"Privacy statement","隐私说明","No local data is uploaded. A key you enter is stored on this Mac and sent only to its official host (api.z.ai or open.bigmodel.cn for GLM, opencode.ai for OpenCode Go) to read plan usage. Everything else is public downloads.","不上传本机数据。你输入的密钥保存在本机，只发送到对应的官方主机（智谱 GLM 或 OpenCode Go 的官方站点）用于读取套餐用量；其余仅下载公开数据。"),
        .init(.appVersion,"App version","应用版本","The version you are running.","当前版本号。"),
        .init(.consentHelp,"Manual consent and cleanup instructions","授权与手动清理说明","Read the CLI disconnect instructions. Browser-cookie cleanup may require a separate approval; nothing is run automatically.","阅读 CLI 断开连接说明；浏览器缓存清理可能另需批准，此处不会自动执行。"),
        .init(.cliStatus,"Command-line tool","命令行工具状态","Whether it can be used.","命令行工具能不能用。"),
        .init(.architecture,"Architecture","架构","Intel is untested; 3D may stutter.","Intel未测试，3D效果可能卡顿。"),
        .init(.diagnostics,"Copy diagnostics","复制诊断","Versions, macOS, reader identifiers and error codes only.","仅含版本、macOS、读取器标识和错误代码。"),
        .init(.exportDiagnostics,"Diagnostics export","诊断导出","Save a diagnostics file from About.","在关于页面保存诊断文件。"),
        .init(.readerDetails,"Reader status","读取状态","Where and when each allowed tool was read.","已授权的工具从哪里读、什么时候读的。"),
        .init(.refreshHistory,"Recent refreshes","最近刷新","Results of the latest refreshes.","最近几次刷新的结果。"),
        .init(.exportDiagnosticsAbout,"Export diagnostics…","导出诊断包…","Saves the local diagnostics file on this Mac. Nothing is uploaded or attached to feedback for you.","在本机保存诊断包；不会上传，也不会替你附到反馈里。"),
        .init(.feedback,"Send feedback","发送反馈","Shows the exact versions, reader ids and error codes first; after you confirm, your browser opens a public issue form with them filled in. GitHub receives them when the page opens; publishing is up to you.","先列出版本、读取器标识和错误代码，原样展示；你确认后，浏览器才会打开已填好这些内容的公开问题表单。页面打开时网站就会收到这些内容，是否发布由你决定。"),
        .init(.licenses,"Third-party notices","第三方声明","Licence notices shipped with the app.","应用里附带的许可证声明。"),
        .init(.updateStatus,"App updates","应用更新","Check for a newer public version.","检查是否有新的公开版本。"),
        .init(.updateChannelSummary,"Update channel","更新渠道","Change the channel in General.","在通用中更改更新渠道。"),
        .init(.diskAccessHelp,"Full Disk Access","完全磁盘访问","Help with local history permissions.","本机历史记录权限说明。"),
        .init(.keychainHelp,"Keychain","钥匙串","Help with saved sign-in permissions.","已保存登录信息的权限说明。"),
        .init(.updateChannel,"Update channel","更新渠道","Stable gets tested releases. Beta gets new builds first and may have problems.","正式版只收到测试过的版本；测试版会先收到新版本，可能有问题。"),
        .init(.websiteLink,"Website","网站","Open the public ModelPlan website.","打开 ModelPlan 公开网站。"),
        .init(.methodologyLink,"Methodology","方法说明","Read how the published recommendations are worked out.","了解公开推荐的方法。"),
        .init(.privacyLink,"Privacy","隐私政策","Read what stays on this Mac.","了解哪些数据保留在本机。"),
        .init(.repositoryLink,"Source repository","源代码仓库","Browse the public source and notices.","浏览公开源代码与声明。"),
    ]
    public static func rows(preferences p: SettingsPreferences, context c: SettingsPageContext,
                            pane: SettingsPane? = nil, query: String = "",
                            structure: SettingsStructure = .task65) throws -> [SettingsRow] {
        try rows(preferences: p, context: c, paneID: pane?.rawValue, query: query, structure: structure)
    }
    public static func rows(preferences p: SettingsPreferences, context c: SettingsPageContext,
                            paneID: String?, query: String = "",
                            structure: SettingsStructure = .task65) throws -> [SettingsRow] {
        try p.validate()
        let catalogue = c.subscriptions.map(\.id)
        guard !catalogue.contains(""), Set(catalogue).count == catalogue.count,
              Set(definitions.map(\.key)) == Set(SettingKey.allCases) else { throw SettingsError.invalidCatalogue }
        let isTE = structure == .te
        let byID = Dictionary(uniqueKeysWithValues: c.subscriptions.map { ($0.id, $0) })
        let byKey = Dictionary(uniqueKeysWithValues: definitions.map { ($0.key, $0) })
        let ordered = try p.presentedSubscriptionIDs(catalogue, includingHidden: true).compactMap { byID[$0] }
        let query = normalized(query.trimmingCharacters(in: .whitespacesAndNewlines))
        return structure.panes.filter { paneID == nil || $0.id == paneID }.flatMap { pane in
            pane.groups.flatMap { group in
                group.keys.compactMap { key -> SettingsRow? in
                    // nil means that no history producer is connected; do not show a dead row.
                    if isTE && key == .reveal && !p.autoHide { return nil }
                    if key == .refreshHistory && c.refreshHistory == nil && !isTE { return nil }
                    if c.v1NormalEntry && [.theme, .opening, .countdown].contains(key) { return nil }
                    if c.v1NormalEntry && key == .loginSystemSettings && !c.systemSettingsFallbacks.contains(.loginItems) { return nil }
                    if c.v1NormalEntry && key == .notificationSystemSettings && !c.systemSettingsFallbacks.contains(.notifications) { return nil }
                    // ALR-52 (WP-11; supersedes SET-9-18/SET-9-29): v1 offers only the kinds it sends,
                    // "Quota reset" and "Official reset"; the forecast shows on the ALERT lamp instead.
                    if c.v1NormalEntry, let kind = NotificationKind(rawValue: key.rawValue), !NotificationKind.delivered.contains(kind) { return nil }
                    if c.v1NormalEntry && [.automaticUpdates, .updateChannel].contains(key) && (!c.capabilities.updateServiceAvailable || c.unavailableControls[key] != nil) { return nil }
                    // No dead control: the export row appears once the app can write the file.
                    if c.v1NormalEntry && key == .exportDiagnosticsAbout && !c.capabilities.diagnosticsExportAvailable { return nil }
                    guard let d = byKey[isTE && key == .exportDiagnostics ? .exportDiagnosticsAbout : key] else { return nil }
                    let title: SettingsText
                    switch (isTE, key) {
                    case (true, .dockEdge): title = .init("Position", "位置")
                    case (true, .teAppearance): title = .init("Finish", "外观")
                    case (true, .fullscreen): title = .init("Hide in full screen", "全屏时隐藏")
                    case (true, .reveal): title = .init("Pause before opening", "展开前停顿")
                    default: title = d.title
                    }
                    let baseMatches = query.isEmpty || [d.key.rawValue, title.english, title.chinese,
                        d.subtitle.english, d.subtitle.chinese, pane.title.english, pane.title.chinese,
                        group.title?.english ?? "", group.title?.chinese ?? ""].contains { normalized($0).contains(query) }
                    let perSubscription = [.percentagePin, .order, .visible, .alias, .source].contains(d.key)
                    let subs = baseMatches ? ordered : ordered.filter { sub in
                        [sub.id, sub.name.english, sub.name.chinese, sub.plan, sub.vendor, p.subscriptionSettings[sub.id]?.alias ?? ""]
                            .appending(contentsOf: sub.modelNames + sub.toolNames).contains { normalized($0).contains(query) }
                    }
                    guard baseMatches || (perSubscription && !subs.isEmpty) else { return nil }
                    let subtitle: SettingsText
                    let rowAvailability = availability(d.key, c)
                    if let reason = c.unavailableControls[key] {
                        subtitle = reason
                    } else if [.exportDiagnostics, .exportDiagnosticsAbout].contains(key), let file = c.diagnosticsExportFile {
                        subtitle = savedDiagnosticsLine(file)
                    } else if rowAvailability == .unavailableWhileFloating {
                        subtitle = SettingsDockPlacementText.unavailableWhileFloating
                    } else if isTE && key == .fullscreen {
                        subtitle = .init("Hide the Quota Bar while an app is in full screen.", "应用全屏时隐藏额度条。")
                    } else if isTE && key == .dockEdge {
                        subtitle = .init("Choose which side of the display holds the Quota Bar.", "选择额度条停靠在显示器的哪一侧。")
                    } else if [.dockDisplay, .dockPosition, .dockEdge].contains(key) {
                        let current = SettingsDockPlacementText.current(c.dockPlacementObservation, displays: c.displays)
                        subtitle = .init(current.english + " " + d.subtitle.english, current.chinese + " " + d.subtitle.chinese)
                    } else { subtitle = d.subtitle }
                    return .init(key: key, paneID: pane.id, groupID: group.id,
                                 groupTitle: group.title, title: title, subtitle: subtitle,
                                 availability: rowAvailability, value: value(key, p, c, subs, isTE: isTE))
                }
            }
        }
    }
    /// One line, in the words Finder uses for the folder.
    private static func savedDiagnosticsLine(_ file: URL) -> SettingsText {
        let folder = file.deletingLastPathComponent()
        let folderName = (try? folder.resourceValues(forKeys: [.localizedNameKey]))?.localizedName ?? folder.lastPathComponent
        let name = file.lastPathComponent
        return SettingsText("Diagnostics file saved: \(name), in the “\(folderName)” folder.", "诊断包已存好：“\(folderName)”文件夹里的 \(name)。")
    }
    private static func normalized(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: Locale(identifier: "en_US_POSIX"))
    }
    private static func availability(_ k: SettingKey, _ c: SettingsPageContext) -> SettingAvailability {
        if c.unavailableControls[k] != nil { return .serviceUnavailable }
        switch k {
        case .captureHiding: return .unsupportedCaptureHiding
        // A floating widget never auto-collapses; the saved choice returns when it docks.
        case .autoHide: return c.dockPlacementObservation?.floating == true ? .unavailableWhileFloating : .available
        case .retention, .clearCLI: return .cliOwned
        case .exportDiagnostics, .updateChannelSummary, .source, .detectedReaders, .privacyStatement, .appVersion, .cliStatus, .architecture, .diagnostics, .readerDetails, .refreshHistory, .licenses: return .readOnly
        case .login: return .available // The local choice stays editable even when service actions are unavailable.
        case .clearAppCache: return c.capabilities.appCacheClearAvailable ? .available : .cacheUnavailable
        case .updateStatus, .updateChannel: return c.capabilities.updateServiceAvailable ? .available : .serviceUnavailable
        case .exportDiagnosticsAbout: return c.capabilities.diagnosticsExportAvailable ? .available : .serviceUnavailable
        default: return .available
        }
    }
    private static func value(_ k: SettingKey, _ p: SettingsPreferences, _ c: SettingsPageContext, _ subs: [SettingsSubscription], isTE: Bool) -> SettingsRowValue {
        let p = p.withoutUnstableMemberChoices(c.subscriptions)
        func choices<T: RawRepresentable & CaseIterable>(_ v: T) -> SettingsRowValue where T.RawValue == String {
            .choice(v.rawValue, options: T.allCases.map(\.rawValue))
        }
        func perSub(options: [String] = [], _ transform: (SettingsSubscription) -> String) -> SettingsRowValue {
            .subscriptions(subs.map { .init(id: $0.id, name: $0.name.value(p.language), plan: $0.plan, value: transform($0), options: options) })
        }
        switch k {
        case .dockDisplay:
            var options = ["primary"] + c.displays.map(\.id).filter { $0 != "primary" }
            if let saved = p.dockDisplayID, !options.contains(saved) { options.append(saved) }
            return .choice(p.dockDisplayID ?? "primary", options: options)
        case .dockPosition:
            let selected = String(p.dockAlongFraction)
            var options = stride(from: 0, through: 100, by: 5).map { String(Double($0) / 100) }
            if !options.contains(selected) { options.append(selected) }
            return .choice(selected, options: options)
        case .dockEdge:
            guard isTE else { return choices(p.dockEdge) }
            let sides: [SettingsDockEdge] = p.dockEdge.isHorizontal ? [.left, .right, p.dockEdge] : [.left, .right]
            return .choice(p.dockEdge.rawValue, options: sides.map(\.rawValue))
        case .detectedReaders: return .readers(ReaderSetting.project(consent: p.readerConsent, observations: c.readerObservations).filter { $0.consent == nil })
        case .optionalReaders: return .readers(ReaderSetting.project(consent: p.readerConsent, observations: c.readerObservations).filter { $0.consent != nil })
        case .teAppearance: return choices(p.te.appearance)
        case .teContrast: return .toggle(p.te.contrast)
        case .teKeySounds: return .toggle(p.te.keySounds)
        case .teHaptics: return .toggle(p.te.haptics)
        case .teSelfTest: return .toggle(p.te.selfTest)
        case .teRunLamp: return choices(p.te.runLamp ?? .breathing)
        case .theme: return choices(p.theme)
        case .size: return choices(p.size)
        case .motion: return choices(p.motion)
        case .transparency: return .choice(p.transparency.rawValue, options: ["system", "on"])
        case .percentageMode: return choices(p.percentageMode)
        case .showPercentages: return .toggle(p.showPercentages)
        case .percentagePin: return perSub(options: PercentagePin.allCases.map(\.rawValue)) { (p.subscriptionSettings[$0.id]?.percentagePin ?? .auto).rawValue }
        case .redBelow: return .choice(String(p.effectiveRedBelow), options: SettingsPreferences.redBelowChoices.map(String.init))
        case .yellowBelow: return .choice(String(p.effectiveYellowBelow), options: p.yellowBelowChoices.map(String.init))
        case .sliverAlert: return .toggle(p.sliverAlert)
        case .showAllModels: return .toggle(p.showAllModels)
        case .skin:
            return .choice(p.skin.rawValue, options: SettingsSkin.allCases.map(\.rawValue))
        case .showDock: return .toggle(p.showDock)
        case .autoHide: return .toggle(p.autoHide)
        case .reveal: return .choice(String(p.revealMilliseconds), options: [100,150,300].map(String.init))
        case .magnification: return choices(p.magnification)
        case .fullscreen: return .toggle(isTE ? !p.showOverFullscreen : p.showOverFullscreen)
        case .captureHiding: return .text("unsupported")
        case .activeDisplay: return .toggle(p.followActiveDisplay)
        case .order: return perSub { $0.id }
        case .login: return .login(LoginSetting(preferences: p, capabilities: c.capabilities))
        case .automaticUpdates: return .toggle(p.automaticUpdates)
        case .menuDisplay: return choices(p.menuDisplay)
        case .openShortcut: return .text(shortcut(p.openShortcut))
        case .dockShortcut: return .text(shortcut(p.dockShortcut))
        case .language: return .choice(p.followsSystemLanguage ? SettingsLanguage.followSystemValue : p.language.rawValue,
                                       options: [SettingsLanguage.followSystemValue] + SettingsLanguage.allCases.map(\.rawValue))
        case .opening: return choices(p.opening)
        case .cockpitSize: return choices(p.cockpitSize)
        case .countdown: return .choice(String(p.beatMilliseconds), options: [150,200,250].map(String.init))
        case .resetHints: return .action(.resetHelpHints)
        case .loginSystemSettings, .notificationSystemSettings: return .action(nil)
        case .notificationConsent: return .toggle(p.notifications.optedIn)
        case .forecast, .reset, .official, .expiring, .stale: return .toggle(p.notifications.kinds.contains(NotificationKind(rawValue: k.rawValue)!))
        case .visible: return perSub(options: ["true", "false"]) { String(!p.subscriptions.hiddenIDs.contains($0.id)) }
        case .alias: return perSub { p.subscriptionSettings[$0.id]?.alias ?? "" }
        case .source: return perSub { sub in
            // The raw state stays first so the renderer can still parse it; the cause text rides after a
            // separator. A stale or current source keeps its own status: a cause only explains a failure.
            guard sub.source != .stale, sub.source != .fresh, let cause = sub.cause else { return sub.source.rawValue }
            let words = [cause.reason, cause.stepBesideReason].compactMap { $0?.value(p.language) }.joined(separator: " · ")
            return sub.source.rawValue + SubscriptionSourceState.causeSeparator + words
        }
        case .projectNames: return .toggle(p.showProjectNames)
        case .retention:
            if isTE { return .text(SettingsText("Sessions: 35 days. Daily totals: 371 days.", "会话保留 35 天，每日汇总保留 371 天。").value(p.language)) }
            return .text("sessions=35d; dailyTotals=371d; owner=CLI")
        case .clearCLI: return .action(nil)
        case .clearAppCache: return .action(c.capabilities.clearRequest)
        case .privacyStatement: return .text(SettingsAbout.privacy.value(p.language))
        case .appVersion: return .text(c.about.version)
        case .cliStatus: return .text(c.about.cliStatus.value(p.language))
        case .consentHelp, .diskAccessHelp, .keychainHelp: return .link(SettingsAbout.consentHelpURL)
        case .architecture: return .text(c.about.architecture == .intelUntested ? SettingsAbout.intelNote.value(p.language) : c.about.architecture.rawValue)
        case .diagnostics: return .text(c.about.diagnosticText)
        case .readerDetails:
            let time = localTime(p.language, c.timeZone)
            let lines = c.readerDiagnostics.map { value -> String in
                let source = value.source.map { $0.value(p.language) }.flatMap { $0.isEmpty ? nil : $0 } ?? "--"
                let read = value.lastRead.map(time) ?? "--"
                let next = value.nextRefresh.map(time) ?? "--"
                let state = value.state.map { $0.value(p.language) } ?? "--"
                return p.language == .english
                    ? "\(value.name.english) · Source: \(source) · State: \(state) · Last read: \(read) · Next refresh: \(next)"
                    : "\(value.name.chinese) · 来源：\(source) · 状态：\(state) · 上次读取：\(read) · 下次刷新：\(next)"
            }
            return .text(lines.isEmpty ? "--" : lines.joined(separator: "\n"))
        case .refreshHistory:
            guard let history = c.refreshHistory, !history.isEmpty else { return .text("--") }
            func safe(_ value: String) -> String {
                guard value.utf8.count <= 128, !value.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else { return "--" }
                return value
            }
            let time = localTime(p.language, c.timeZone)
            return .text(history.suffix(20).map { entry -> String in
                if let at = entry.at, let result = entry.result { return time(at) + " · " + result.value(p.language) }
                return [entry.relativeTime, entry.scope, entry.outcome, entry.reason].filter { !$0.isEmpty }.map(safe).joined(separator: " · ")
            }.joined(separator: "\n"))
        case .feedback: return .link(SettingsAbout.feedbackURL)
        case .licenses: return .notices(c.licenseNotices)
        case .websiteLink: return .link(SettingsPublicLink.website.url)
        case .methodologyLink: return .link(SettingsPublicLink.methodology.url)
        case .privacyLink: return .link(SettingsPublicLink.privacy.url)
        case .repositoryLink: return .link(SettingsPublicLink.repository.url)
        case .updateStatus: return .text(c.updateState.rawValue)
        case .updateChannel: return choices(p.updateChannel)
        case .updateChannelSummary: return .text(p.updateChannel == .stable ? SettingsText("Stable", "正式版").value(p.language) : SettingsText("Beta", "测试版").value(p.language))
        case .exportDiagnostics: return isTE ? .action(nil) : .text(SettingsText("About › Export diagnostics…", "关于 › 导出诊断包…").value(p.language))
        case .exportDiagnosticsAbout: return .action(nil)
        }
    }
    /// "Dec 20, 20:03" or its Chinese form; the day's wording comes from the language's own calendar format.
    private static func localTime(_ language: SettingsLanguage, _ zone: TimeZone) -> (Date) -> String {
        let day = DateFormatter(), clock = DateFormatter()
        day.locale = Locale(identifier: language.rawValue)
        day.timeZone = zone
        day.setLocalizedDateFormatFromTemplate("MMMd")
        clock.locale = Locale(identifier: "en_US_POSIX")
        clock.timeZone = zone
        clock.dateFormat = "HH:mm"
        let separator = language == .english ? ", " : " "
        return { day.string(from: $0) + separator + clock.string(from: $0) }
    }
    private static func shortcut(_ chord: ShortcutChord) -> String {
        guard !chord.isUnassigned else { return "--" }
        return [ShortcutChord.Modifier.command, .control, .option, .shift].filter { chord.modifiers.contains($0) }.map(\.rawValue).joined(separator: "+") + "+" + chord.key
    }
}
private extension Array { func appending(contentsOf values: [Element]) -> Self { self + values } }
