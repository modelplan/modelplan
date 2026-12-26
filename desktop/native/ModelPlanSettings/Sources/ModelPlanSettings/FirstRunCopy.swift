// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanEngineClient

/// FR-9-11 (owner-approved mock, D189): the first-run page's own copy, one string table for both languages.
/// The large privacy promise and the FR-9-03 line stay in `FirstRunPage`; their wording is unchanged.
public enum FirstRunCopy {
    public static let learnMore = SettingsText("Learn more ›", "了解详情 ›")
    public static let toolsHeading = SettingsText("Tools ModelPlan reads", "读取这些工具的额度")
    public static let toolsHint = SettingsText("Untick to stop reading", "取消勾选即不读取")
    /// A tool with no system prompt: it is read as soon as Done is pressed.
    public static let detected = SettingsText("Detected · read without asking", "本机已检测到 · 无需授权")
    /// D41: a tool whose login is in the Keychain; the row carries Allow and Later.
    public static let keychainLine = SettingsText("Login is in the Keychain; macOS will ask once. Choose \u{201C}Always Allow\u{201D}.",
                                                  "登录信息在钥匙串里，macOS 会问一次，请选\u{201C}始终允许\u{201D}。")
    /// What a detected tool's card says about being read. Nil for a signed-out tool whose login would come from the
    /// Keychain: its card says "not signed in", and "the login is in the Keychain" would contradict that (#2990).
    static func readsLine(_ tool: FirstRunTool) -> SettingsText? {
        guard tool.promptsKeychain else { return detected }
        return tool.block == .notSignedIn ? nil : keychainLine
    }
    public static let allow = SettingsText("Allow", "允许")
    public static let later = SettingsText("Later", "稍后")
    public static let smallPrint = SettingsText(
        "You can change what ModelPlan reads in Settings › Data & Privacy.",
        "可在 设置 › 数据与隐私 中更改读取范围")
    public static func window(_ kind: FirstRunReadingKind) -> SettingsText {
        kind == .fiveHour ? .init("5h", "5小时") : .init("Weekly", "每周")
    }
    public static func left(_ percent: Int) -> SettingsText { .init("\(percent)% left", "剩 \(percent)%") }

    // MARK: Scan (first run v1, owner OK 2026-11-12). The strings follow the approved demo.
    public static let looking = SettingsText("Looking for tools on this Mac…", "正在查找本机的工具…")
    public static func progress(done: Int, total: Int) -> SettingsText {
        .init("Reading · \(done) of \(total) done", "正在读取 · \(done)/\(total) 完成")
    }
    public static func found(_ count: Int) -> SettingsText {
        .init("\(count) found · untick to stop reading", "找到 \(count) 个工具 · 取消勾选即不读取")
    }
    public static let engineStarting = SettingsText("Starting…", "正在启动…")
    public static func engineWaiting(_ seconds: Int) -> SettingsText {
        .init("Starting · \(seconds) s so far. The first start takes longer; the tools below are already listed.",
              "正在启动 · 已等 \(seconds) 秒。第一次会慢一些，可以先看看下面的工具。")
    }
    public static func engineSlow(_ seconds: Int) -> SettingsText {
        .init("Still not ready (\(seconds) s), much slower than usual. Keep waiting, or close this window and pick up next time.",
              "还没启动好（已等 \(seconds) 秒），比平时慢很多。可以继续等，也可以先关掉窗口，下次打开接着来。")
    }
    public static let engineFailed = SettingsText("ModelPlan could not start reading, so quota can\u{2019}t be read and your choices can\u{2019}t be saved yet.",
                                                  "读取没能启动，暂时读不了额度，选择也保存不了。")
    public static let retry = SettingsText("Try again", "重试")
    public static let waitingForReader = SettingsText("Detected on this Mac · read once started", "本机已检测到 · 启动好后读取")
    public static let finding = SettingsText("Looking…", "正在查找…")
    public static let reading = SettingsText("Detected on this Mac · reading…", "本机已检测到 · 正在读取…")
    public static func readingSlow(_ seconds: Int) -> SettingsText {
        .init("Still reading · \(seconds) s. You can press Done now; it joins the Quota Bar when it arrives.",
              "还在读取 · 已等 \(seconds) 秒。可以先点\u{201C}完成\u{201D}，读到后会自动出现在额度条上。")
    }
    public static let couldNotRead = SettingsText("Couldn\u{2019}t read it this time (waited 15 s). It\u{2019}s retried in the background after Done.",
                                                  "这次没读到（等了 15 秒）。完成后会在后台再试。")
    public static let notRead = SettingsText("Not read", "不读取")
    public static func notFound(names: [String]) -> SettingsText {
        let examples = names.prefix(3)
        let hasMore = names.count > examples.count
        return .init("Not on this Mac: " + examples.joined(separator: ", ") + (hasMore ? ", and more (\(names.count) tools)" : "") + " ›",
                     "本机没找到：" + examples.joined(separator: "、") + (hasMore ? " 等 \(names.count) 个" : "") + " ›")
    }
    public static let notFoundOpen = SettingsText("Not on this Mac (read automatically once installed):", "本机没找到这些（装好后会自动读取）：")
    public static let emptyTitle = SettingsText("No supported tools found on this Mac yet", "这台 Mac 上还没找到支持的工具")
    public static func emptyBody(supportedCount: Int) -> SettingsText {
        .init("ModelPlan supports \(supportedCount) tools, including Claude Code, Codex and ZCode / GLM. Once one is installed and signed in, it\u{2019}s read automatically; no need to come back here.",
              "ModelPlan 支持 Claude Code、Codex、ZCode / GLM 等 \(supportedCount) 个工具。装好并登录后会自动读取，不用回到这里。")
    }
    public static let lookAgain = SettingsText("Look again", "重新查找")
    // Why Done is disabled (owner 11-12, answer 3).
    public static let needEngine = SettingsText("Your choices can be saved once it has started.", "启动好后才能保存选择。")
    public static let needOne = SettingsText("Tick at least one tool.", "至少勾选一个工具。")
    public static let rejected = SettingsText("Your choices couldn\u{2019}t be saved. Press Done again.", "选择没能保存，请再点一次\u{201C}完成\u{201D}。")
    public static let notSaved = SettingsText("Not saved · tick to try again", "没能保存 · 勾选可重试")
    /// Issue #2984: names each tool the engine did not save and why; the other choices are saved. A tool that is on by
    /// default stays on, so its line says that its setting is unchanged and the text does not promise to finish without it.
    @MainActor static func refused(_ refusals: [FirstRunRefusal], savedOthers: Bool, retrying: Bool = false) -> SettingsText {
        let lines = refusals.map { refusal -> SettingsText in
            let name = SettingsScopeConsentView.toolName(refusal.tool), why = reason(refusal.reason)
            if refusal.onByDefault {
                return .init("\(name.english) wasn\u{2019}t saved: \(why.english); its setting is unchanged.", "\(name.chinese) 没能保存：\(why.chinese)，设置没有改变。")
            }
            return .init("\(name.english) wasn\u{2019}t saved: \(why.english).", "\(name.chinese) 没能保存：\(why.chinese)。")
        }
        let next: SettingsText
        switch (retrying, refusals.contains(where: \.onByDefault), refusals.count > 1) {
        case (true, _, _): next = .init("Press Done to retry the ticked choices.", "点\u{201C}完成\u{201D}可重试已勾选的选项。")
        case (false, true, false): next = .init("Press Done to finish, or tick it to try again.", "点\u{201C}完成\u{201D}可结束设置，或重新勾选再试。")
        case (false, true, true): next = .init("Press Done to finish, or tick them to try again.", "点\u{201C}完成\u{201D}可结束设置，或重新勾选再试。")
        case (false, false, false): next = .init("Press Done to finish without it, or tick it to try again.", "点\u{201C}完成\u{201D}可先跳过，或重新勾选再试。")
        case (false, false, true): next = .init("Press Done to finish without them, or tick them to try again.", "点\u{201C}完成\u{201D}可先跳过它们，或重新勾选再试。")
        }
        return .init((lines.map(\.english) + (savedOthers ? ["Your other choices are saved."] : [])
                        + [next.english]).joined(separator: " "),
                     (lines.map(\.chinese) + (savedOthers ? ["其他选择已保存。"] : [])
                        + [next.chinese]).joined())
    }
    /// The engine's reason code in words. An unknown code is shown as it is, so that it can be reported.
    static func reason(_ code: String) -> SettingsText {
        switch code {
        case "unknown_tool": return .init("it is no longer found on this Mac", "这台 Mac 上已找不到它")
        case "reader_unavailable": return .init("ModelPlan can\u{2019}t read the installed version, and updating the tool may help", "ModelPlan 读不了本机安装的版本，更新该工具后可能可以读取")
        case "policy_pending": return .init("reading it is not available yet", "暂未开放读取")
        case "unknown_scope", "keychain_not_supported": return .init("this version of ModelPlan can\u{2019}t read it that way", "此版本的 ModelPlan 不支持这种读取方式")
        default: return .init("the reader refused it (\(DiagnosticsLog.safeID(code)))", "读取引擎拒绝了它（\(DiagnosticsLog.safeID(code))）")
        }
    }
    // The menu bar while setup is not finished (E6).
    public static let menuSettingUp = SettingsText("ModelPlan is setting up\u{2026}", "ModelPlan 还在初次设置\u{2026}")
    public static let menuContinue = SettingsText("Continue Setup\u{2026}", "继续设置\u{2026}")
    public static let menuTip = SettingsText("ModelPlan is setting up · click to return to setup", "还没设置完 · 点按回到设置窗口")
}
