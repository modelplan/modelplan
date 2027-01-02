// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

/// D90 (2026-11-09): an optional manual key for the key-only providers, offered in the Subscriptions
/// area after auto-detect. A signed app keeps the key in its own Keychain item (P2-54), any
/// other build in the engine's 0600 file; the engine sends it only to the official host of the chosen region. The app holds the typed key only
/// while the field is on screen and never keeps, logs or echoes it.
public enum ReaderKeyProvider: String, CaseIterable, Sendable {
    case zai, opencodego, deepseek

    public var title: SettingsText {
        switch self {
        case .zai: return .init("GLM Coding Plan (z.ai)", "GLM 编程套餐（z.ai）")
        case .opencodego: return .init("OpenCode Go", "OpenCode Go")
        case .deepseek: return .init("DeepSeek API", "DeepSeek API")
        }
    }
    public var hasRegion: Bool { self == .zai }
    /// #3135: a prepaid API account. There is nothing to install and no plan, only a balance, so the key itself is what
    /// finds it: its row takes the key also when nothing on this Mac detects it.
    public var isAPIAccount: Bool { self == .deepseek }
    /// The one line of help under the field.
    public var help: SettingsText {
        switch self {
        case .zai: return .init("Stored on this Mac and sent only to api.z.ai / open.bigmodel.cn to read plan usage",
                                "保存在本机，只发送到智谱的官方站点用于读取套餐用量")
        case .opencodego: return .init("Stored on this Mac and sent only to opencode.ai to read plan usage",
                                       "保存在本机，只发送到 opencode.ai 用于读取套餐用量")
        case .deepseek: return .init("Stored on this Mac and sent only to api.deepseek.com to read the account balance",
                                     "保存在本机，只发送到 api.deepseek.com 用于读取账户余额")
        }
    }
}

public enum ReaderKeyRegion: String, CaseIterable, Sendable {
    case global, china
    public var title: SettingsText {
        self == .global ? .init("Global (z.ai)", "国际站") : .init("China (bigmodel.cn)", "国内站")
    }
    /// Owner 11-22: where to get a key, by region (the official consoles: Z.ai international, BigModel / 智谱 mainland).
    public var keyConsoleURL: URL {
        URL(string: self == .global ? "https://z.ai/manage-apikey/apikey-list" : "https://bigmodel.cn/usercenter/proj-mgmt/apikeys")!
    }
}

/// The engine's fixed outcome words (`readerkey/set|test|remove`).
public enum ReaderKeyOutcome: Equatable, Sendable {
    case saved, removed, ok, keyRefused, planLapsed, noKey, unreachable, failed, notAccepted, fileUnsafe
    /// Reading is refused or revoked: the saved key was neither read nor sent.
    case notAllowed
    /// The Keychain item could not be read, written or deleted without asking (P2-54).
    case keychainUnavailable
    /// Remove took one of two unconfirmed keys (#4292), and the Keychain refused to delete the other.
    case oneKeyRemoved
    case removalStopped
    case removeRefused
    /// A signed ModelPlan app keeps the key in its Keychain item; this build neither reads nor removes it (P2-54).
    case keptBySignedApp
    public init(wire: String) {
        switch wire {
        case "saved": self = .saved
        case "removed": self = .removed
        case "ok": self = .ok
        case "key_refused": self = .keyRefused
        case "plan_lapsed": self = .planLapsed
        case "no_key": self = .noKey
        case "unreachable": self = .unreachable
        case "not_accepted": self = .notAccepted
        case "file_unsafe": self = .fileUnsafe
        case "not_allowed": self = .notAllowed
        case "keychain_unavailable": self = .keychainUnavailable
        default: self = .failed
        }
    }
    /// What a passed test means for a prepaid account, which has a balance and no plan.
    public static let balanceReadable = SettingsText("The key works. The balance can be read.", "密钥可用，可以读取余额。")
    /// The sentence under one provider's field. Only a provider with a site picker can be told to check the chosen site;
    /// the others are named as their row is.
    @MainActor public func message(for provider: ReaderKeyProvider) -> SettingsText {
        if self == .ok && provider.isAPIAccount { return Self.balanceReadable }
        guard self == .keyRefused && !provider.hasRegion else { return message }
        let name = SettingsScopeConsentView.toolName(provider.rawValue)
        let article = name.english.first.map { "AEIOU".contains($0) } == true ? "an" : "a"
        return .init("The provider did not accept this key. Check that it is \(article) \(name.english) key, not a relay or third-party key.",
                     "服务商不接受这个密钥。请确认它是 \(name.chinese) 的密钥，而不是中转或第三方服务的密钥。")
    }
    public var message: SettingsText {
        switch self {
        case .saved: return .init("Key saved on this Mac.", "密钥已保存在本机。")
        case .removed: return .init("Key removed.", "密钥已移除。")
        case .ok: return .init("The key works. Plan usage can be read.", "密钥可用，可以读取套餐用量。")
        case .keyRefused: return .init("The provider did not accept this key. Check that it is a key for the chosen site, not a relay or third-party key.",
                                       "服务商不接受这个密钥。请确认它是所选站点的密钥，而不是中转或第三方服务的密钥。")
        case .planLapsed: return .init("The key is valid, but this account has no active plan.", "密钥有效，但这个账号目前没有有效的套餐。")
        case .noKey: return .init("Enter a key first.", "请先输入密钥。")
        case .unreachable: return .init("Could not reach the provider. Check the network and try again.", "无法连接服务商，请检查网络后重试。")
        case .notAccepted: return .init("This does not look like a key.", "这看起来不是密钥。")
        case .fileUnsafe: return .init("The key file can't be read safely, so nothing was changed. Fix or remove reader-keys-v1.json in ModelPlan's support folder, then try again.",
                                       "无法安全读取密钥文件，所以没有做任何更改。请修复或删除 ModelPlan 支持文件夹里的密钥文件后重试。")
        case .notAllowed: return .init("Reading is off for this provider, so the saved key was not tested. Allow it under Permissions first.",
                                       "这个服务商的读取未获允许，因此没有测试已保存的密钥。请先在“权限”里允许。")
        case .keychainUnavailable: return .init("Keychain access needed. Nothing was changed; paste the key again.", "需要允许读取钥匙串。没有做任何更改，请重新粘贴密钥。")
        case .oneKeyRemoved: return .init("Only one of the two keys was removed. Allow Keychain access, then remove again.", "只移除了两个密钥中的一个。请允许读取钥匙串，然后再次移除。")
        case .keptBySignedApp: return ReaderKeyStatus.keptBySignedAppLine
        case .removalStopped: return ReaderKeyStatus.removalStoppedLine
        case .removeRefused: return SettingsText(catalogue: { WireCatalogue.sentence("readerKey.removeRefused", locale: $0)! })
        case .failed: return .init("The check could not be completed.", "无法完成检查。")
        }
    }
}

public struct ReaderKeyStatus: Equatable, Sendable {
    public let present: Bool
    public let region: ReaderKeyRegion?
    /// Owner decision 2026-11-14: the entered key is in use and a different key was also detected.
    public let otherKeyFound: Bool
    /// The app holds the key in its Keychain item; the engine has no copy to test.
    public let inKeychain: Bool
    /// The app's Keychain item holds a key the engine has no record of: a save that did not finish.
    public let foundInKeychain: Bool
    /// `inKeychain`, in a build without a stable signature: only the signed app reads or removes the key.
    public let keptBySignedApp: Bool
    /// #2986: the provider refused the key saved now. It stays saved until the user replaces or removes it.
    public let refused: Bool
    /// #4291: the saved entry holds no key that can be sent, so no provider refused it. `refused` is set too: the user
    /// replaces or removes it the same way.
    public let unusable: Bool
    /// #4292: a replacement waits beside the earlier key, and the engine's record does not tell which of them counts.
    public let saveUnconfirmed: Bool
    /// A key remains in the Keychain after an incomplete removal. Its region is unknown.
    public let removalStopped: Bool
    public init(present: Bool, region: ReaderKeyRegion?, otherKeyFound: Bool = false, inKeychain: Bool = false,
                foundInKeychain: Bool = false, keptBySignedApp: Bool = false, refused: Bool = false, unusable: Bool = false,
                saveUnconfirmed: Bool = false, removalStopped: Bool = false) {
        self.present = present; self.region = region; self.otherKeyFound = otherKeyFound; self.inKeychain = inKeychain
        self.foundInKeychain = foundInKeychain; self.keptBySignedApp = keptBySignedApp; self.refused = refused
        self.unusable = unusable; self.saveUnconfirmed = saveUnconfirmed
        self.removalStopped = removalStopped
    }
    public func keptBySignedBuild() -> ReaderKeyStatus {
        .init(present: present, region: region, otherKeyFound: otherKeyFound, inKeychain: inKeychain, keptBySignedApp: true, refused: refused, unusable: unusable)
    }
    public func unconfirmedSave() -> ReaderKeyStatus {
        .init(present: present, region: region, otherKeyFound: otherKeyFound, inKeychain: inKeychain, refused: refused, unusable: unusable, saveUnconfirmed: true)
    }
    public static let unconfirmedLine = SettingsText("Couldn't confirm that your new key was saved, so neither it nor the earlier key is in use. Remove both, then paste your key again.",
                                                     "无法确认新密钥是否已保存，因此新旧密钥都暂不使用。请移除这两个密钥，再重新粘贴。")
    /// The same state as a row's short reason, in the engine's words for `key_save_unconfirmed`.
    public static let unconfirmedReason = SettingsText("Key save not confirmed", "密钥保存未确认")
    public static let foundLine = SettingsText("The Keychain holds a ModelPlan key that is not in use. Use it or remove it.",
                                               "钥匙串里有一个 ModelPlan 保存但未启用的密钥。可以使用它，也可以移除它。")
    public static let keptBySignedAppLine = SettingsText("The signed ModelPlan app keeps this key in the Keychain. This build does not read or remove it.",
                                                         "这个密钥由已签名的 ModelPlan 应用保管在钥匙串中，当前版本不会读取或移除它。")
    /// #2986: what the key field says about the key itself, also while another allowed source supplies the reading.
    public static let refusedLine = SettingsText("Key no longer works", "密钥已失效")
    /// #4291: the same place for an entry that was never sent to a provider.
    public static let unusableLine = SettingsText(catalogue: { WireCatalogue.sentence("settings.unusableKey", locale: $0)! })
    /// Why the saved key has to be replaced or removed.
    public static func problemLine(unusable: Bool) -> SettingsText { unusable ? unusableLine : refusedLine }
    /// The standing line about where the key is, when the user has something to know or decide.
    public static let removalStoppedLine = SettingsText(catalogue: { WireCatalogue.sentence("readerKey.removalStopped", locale: $0)! })
    public static let removalStep = SettingsText(catalogue: { WireCatalogue.sentence("readerKey.removalStep", locale: $0)! })
    public static let removalCause = ReaderCause(code: "key_removal_unfinished", kind: .userMustAct,
        reason: SettingsText(catalogue: { WireCatalogue.sentence("readerKey.removalCause", locale: $0)! }),
        nextStep: removalStep)
    public var keychainLine: SettingsText? {
        if removalStopped { return Self.removalStoppedLine }
        if saveUnconfirmed { return Self.unconfirmedLine }
        if foundInKeychain { return Self.foundLine }
        return keptBySignedApp ? Self.keptBySignedAppLine : nil
    }
    /// There is a key to test, remove or use, so the entry stays reachable.
    public var hasKey: Bool { present || foundInKeychain || saveUnconfirmed }
    /// The short line on the row when another key was also found (one row; the entered key wins).
    public static let otherKeyLine = SettingsText("Another key was also found; using the key you entered.",
                                                  "还检测到另一个密钥，当前使用你手动填写的密钥。")
}

public struct ReaderKeyReply: Equatable, Sendable {
    /// What the backend established about a Save, independently of the engine's outcome.
    public enum SaveFailure: Equatable, Sendable {
        case notSaved(earlierKeyKept: Bool), unconfirmed
        /// An earlier Save is still unconfirmed, so this one was not started.
        case earlierUnconfirmed
        /// #4269: the answer was lost and no record names a key, but the pasted key is in its item. The standing line
        /// says that it is not in use and offers it, so the result adds nothing.
        case storedNotInUse

        var message: SettingsText? {
            switch self {
            case .notSaved(let earlierKeyKept):
                return earlierKeyKept
                    ? .init("The new key was not saved. The earlier key is unchanged.", "新密钥未保存，原密钥未改动。")
                    : .init("The new key was not saved.", "新密钥未保存。")
            case .unconfirmed: return .init("Couldn't confirm whether the key was saved.", "无法确认密钥是否已保存。")
            case .earlierUnconfirmed:
                return .init("This key was not saved. An earlier save is still unconfirmed; remove the saved keys first.",
                             "这次的密钥没有保存。之前的一次保存仍未确认，请先移除已存的密钥。")
            case .storedNotInUse: return nil
            }
        }
    }

    public let outcome: ReaderKeyOutcome
    public let status: ReaderKeyStatus
    public let saveFailure: SaveFailure?
    public init(outcome: ReaderKeyOutcome, status: ReaderKeyStatus, saveFailure: SaveFailure? = nil) {
        self.outcome = outcome; self.status = status; self.saveFailure = saveFailure
    }
}

/// The engine seam: `readerkey/set`, `readerkey/test` and `readerkey/remove`. `key` is nil to test
/// the key already stored.
@MainActor public protocol ReaderKeyBackend: AnyObject {
    /// Where this backend saves a newly pasted key.
    var savesInKeychain: Bool { get }
    /// The last recorded location of this provider's saved key, if any.
    func savedInKeychain(_ provider: ReaderKeyProvider) -> Bool?
    func status(_ provider: ReaderKeyProvider) async -> ReaderKeyStatus
    func set(_ provider: ReaderKeyProvider, key: String, region: ReaderKeyRegion?) async -> ReaderKeyReply
    func test(_ provider: ReaderKeyProvider, key: String?, region: ReaderKeyRegion?) async -> ReaderKeyReply
    func remove(_ provider: ReaderKeyProvider) async -> ReaderKeyReply
    /// Use the key found in the Keychain without a record (`foundInKeychain`): record it, grant the provider's
    /// consent, then test it as a saved key. `.saved` means that all three worked; otherwise it is still offered.
    func useFound(_ provider: ReaderKeyProvider, region: ReaderKeyRegion?) async -> ReaderKeyReply
    /// Whether the last comparison found such a key, for a host that builds its rows without waiting.
    func offersFoundKey(_ provider: ReaderKeyProvider) -> Bool
    /// Whether the key was last seen in the signed app's Keychain item, which this build leaves alone (`keptBySignedApp`).
    func leavesKeyToSignedApp(_ provider: ReaderKeyProvider) -> Bool
    /// Whether the last comparison could not tell which of two keys counts (`ReaderKeyStatus.saveUnconfirmed`).
    func leavesSaveUnconfirmed(_ provider: ReaderKeyProvider) -> Bool
    func leavesRemovalUnfinished(_ provider: ReaderKeyProvider) -> Bool
    /// Whether the engine last said that the provider refused the saved key (`ReaderKeyStatus.refused`).
    func savedKeyRefused(_ provider: ReaderKeyProvider) -> Bool
    /// Whether the engine last said that the saved entry holds no usable key (`ReaderKeyStatus.unusable`).
    func savedKeyUnusable(_ provider: ReaderKeyProvider) -> Bool
    /// Saving a key is the user's explicit choice to have this provider read: grant its consent
    /// through the existing grant path. Returns false when the grant could not be requested.
    func allowReading(_ provider: ReaderKeyProvider) async -> Bool
}

public extension ReaderKeyBackend {
    var savesInKeychain: Bool { false }
    func savedInKeychain(_ provider: ReaderKeyProvider) -> Bool? { nil }
    func savedKeyRefused(_ provider: ReaderKeyProvider) -> Bool { false }
    func savedKeyUnusable(_ provider: ReaderKeyProvider) -> Bool { false }
    func leavesSaveUnconfirmed(_ provider: ReaderKeyProvider) -> Bool { false }
    func leavesRemovalUnfinished(_ provider: ReaderKeyProvider) -> Bool { false }
}

/// State of one key entry. The typed text lives only here, and is cleared after a successful save,
/// a removal and when the entry is dismissed.
@MainActor public final class ReaderKeyEntry {
    public let provider: ReaderKeyProvider
    public private(set) var typed = ""
    public var region: ReaderKeyRegion = .global {
        didSet { if region != oldValue { verifiedKey = nil; message = nil; onChange?() } }
    }
    public private(set) var status = ReaderKeyStatus(present: false, region: nil)
    public private(set) var message: SettingsText?
    public private(set) var isBusy = false
    public var onChange: (() -> Void)?
    /// Remove took the key away; called before `onChange` reports that none is saved.
    public var onRemoved: (() -> Void)?
    private let backend: ReaderKeyBackend
    /// The typed text that last passed a Test.
    private var verifiedKey: String?

    public init(provider: ReaderKeyProvider, backend: ReaderKeyBackend) { self.provider = provider; self.backend = backend }

    private var trimmed: String { typed.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var effectiveRegion: ReaderKeyRegion? { provider.hasRegion ? region : nil }

    public func setTyped(_ text: String) { typed = text; message = nil; if text.trimmingCharacters(in: .whitespacesAndNewlines) != verifiedKey { verifiedKey = nil }; onChange?() }
    /// Test is available with a typed key, or with a saved one when the field is empty. Beside two unconfirmed keys (#4292)
    /// there is nothing to test: neither is read, and a typed key cannot be saved before both are removed.
    public var canTest: Bool { !isBusy && !status.saveUnconfirmed && (!trimmed.isEmpty || status.present) }
    public var canSave: Bool { !isBusy && !trimmed.isEmpty }
    public var canRemove: Bool { !isBusy && status.hasKey }
    public var canUseFound: Bool { !isBusy && status.foundInKeychain }

    public func load() async {
        let current = await backend.status(provider)
        status = current
        if let saved = current.region { region = saved }
        onChange?()
    }
    /// After a new reading: take the engine's current answer for the saved key (present, region, whether
    /// another key was also found). What is typed, the picker and any message stay as they are, but a result from
    /// before a save became unconfirmed goes: it spoke of a key in use.
    public func refreshStatus() async {
        let current = await backend.status(provider)
        guard current != status else { return }
        if (current.saveUnconfirmed && !status.saveUnconfirmed) || (current.removalStopped && !status.removalStopped) {
            message = nil
        }
        status = current; onChange?()
    }
    public func test() async {
        guard canTest else { return }
        let key: String? = trimmed.isEmpty ? nil : trimmed
        begin()
        let reply = await backend.test(provider, key: key, region: effectiveRegion)
        if reply.status.saveUnconfirmed { finishUntested(reply.status); return }
        if reply.outcome == .ok, let key { verifiedKey = key }
        finish(reply)
    }
    /// Save tests the key first (unless this exact text just passed a Test), saves only a key that
    /// works, then grants the provider's consent so it starts reading without a second step.
    public func save() async {
        guard canSave else { return }
        let key = trimmed
        begin()
        // While an earlier save is unconfirmed this one cannot start, so its key is not sent to the provider either.
        if backend.leavesSaveUnconfirmed(provider) {
            let current = await backend.status(provider)
            if current.saveUnconfirmed {
                finish(.init(outcome: .failed, status: current), saveFailure: .earlierUnconfirmed)
                return
            }
        }
        if verifiedKey != key {
            let check = await backend.test(provider, key: key, region: effectiveRegion)
            // The backend found the pair only now, for example before its first comparison, and sent nothing.
            if check.status.saveUnconfirmed { finish(check, saveFailure: .earlierUnconfirmed); return }
            guard check.outcome == .ok else {
                // A failed check during Save stopped the write before it started.
                let failure = ReaderKeyReply.SaveFailure.notSaved(earlierKeyKept: check.status.hasKey || status.hasKey)
                finish(check, saveFailure: check.outcome == .failed ? failure : nil)
                return
            }
            verifiedKey = key
        }
        let reply = await backend.set(provider, key: key, region: effectiveRegion)
        await finishSave(reply)
    }
    /// Use the key an unfinished save left in the Keychain. The backend grants the consent before the key is read,
    /// so nothing is granted here: a consent withdrawn in the meantime stays withdrawn.
    public func useFound() async {
        guard canUseFound else { return }
        begin()
        let reply = await backend.useFound(provider, region: effectiveRegion)
        if reply.outcome == .saved { typed = ""; verifiedKey = nil }
        finish(reply)
    }
    private func finishSave(_ reply: ReaderKeyReply) async {
        guard reply.outcome == .saved else {
            let failure = reply.saveFailure ?? (reply.outcome == .failed ? .unconfirmed : nil)
            finish(reply, saveFailure: failure)
            return
        }
        typed = ""; verifiedKey = nil
        let allowed = await backend.allowReading(provider)
        isBusy = false; status = reply.status
        message = allowed ? ReaderKeyOutcome.saved.message
            : .init("Key saved, but ModelPlan could not turn reading on. Allow it under Permissions.", "密钥已保存，但未能开启读取。请在“权限”里允许。")
        onChange?()
    }
    public func remove() async {
        guard canRemove else { return }
        begin()
        let reply = await backend.remove(provider)
        if reply.outcome == .removed { typed = ""; onRemoved?() }
        finish(reply)
    }
    /// Drop the typed key, for example when Settings closes.
    public func dismiss() { typed = ""; verifiedKey = nil; message = nil; onChange?() }

    private func begin() { isBusy = true; message = nil; onChange?() }
    private func finish(_ reply: ReaderKeyReply, saveFailure: ReaderKeyReply.SaveFailure? = nil) {
        isBusy = false
        // Keep the last known status when the engine could not confirm the record.
        if saveFailure != .unconfirmed || reply.status.hasKey { status = reply.status }
        if let saveFailure { message = saveFailure.message } else { message = reply.outcome.message(for: provider) }
        onChange?()
    }
    /// A Test found an unconfirmed pair, so no key was tested: nothing is wrong with the Keychain or the check, and the
    /// standing line says what to do.
    private func finishUntested(_ status: ReaderKeyStatus) {
        isBusy = false; self.status = status; message = nil
        onChange?()
    }
}
