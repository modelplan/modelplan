// SPDX-License-Identifier: MIT
// Code generated from Go wire DTOs and JSON tags. DO NOT EDIT.
// Regenerate: cd cli && go run ./internal/swiftwire/cmd --write
import Foundation
public enum WireProtocol {
    public static let version = "1.0"
    public static let jsonrpc = "2.0"
    public static let rowsVersion = 1
    public static let maxFrameBytes = 8388608
}

// Named JSON-RPC error codes used by the Swift client.
public enum WireErrorCode {
    public static let protocolMismatch: Int = -32010
    public static let busy: Int = -32013
    /// No tool may be read at this consent generation (or a grant was refused).
    public static let consentRejected: Int = -32021
    public static let consentChanged: Int = -32023
}

// Generated from Go supervision; key names only, never environment values.
public enum WireChildEnvironment {
    public static let allowedKeys: Set<String> = ["ALL_PROXY", "DEEPSEEK_API_KEY", "HOME", "HTTPS_PROXY", "HTTP_PROXY", "KIMI_CODE_API_KEY", "LANG", "LC_ALL", "LC_CTYPE", "MINIMAX_CODING_API_KEY", "MODELPLAN_CODEX_ACCOUNT", "MODELPLAN_EFFORT_SUGGESTION", "MODELPLAN_GEMINI", "MODELPLAN_HISTORY", "MODELPLAN_IDENTITY", "MODELPLAN_NATIVE", "MODELPLAN_PROFILE_ROOT", "MODELPLAN_QWEN", "MODELPLAN_READERS", "MODELPLAN_TASK_BRIEF", "MODELPLAN_VERIFY_READERS", "NO_PROXY", "OPENCODE_API_KEY", "PATH", "TMPDIR", "ZCODE_DATA_BASE_DIR", "Z_AI_API_KEY", "all_proxy", "http_proxy", "https_proxy", "no_proxy"]
    public static let restrictedValues: [String: Set<String>] = [
        "MODELPLAN_EFFORT_SUGGESTION": ["off"],
    ]
    public static func allows(key: String, value: String) -> Bool {
        return allowedKeys.contains(key) && (restrictedValues[key]?.contains(value) ?? true)
    }
}

// This support code is emitted with the DTOs; it never stores engine state.
public enum WireDecodeError: Error, Sendable {
    case invalidIdentity, invalidAuthorization, invalidVersion, invalidBound, invalidFrame, tokenPlacement, invalidRowEncoding
}

private struct WireCodingKey: CodingKey {
    let stringValue: String
    let intValue: Int? = nil
    init?(stringValue: String) { self.stringValue = stringValue }
    init(_ value: String) { self.stringValue = value }
    init?(intValue: Int) { return nil }
}

private enum WireValidation {
    static func identity(_ value: String) throws {
        guard !value.isEmpty,
              !value.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) })
        else { throw WireDecodeError.invalidIdentity }
    }
    static func reference(_ value: String) throws {
        guard value.count == 16, value.allSatisfy({ "0123456789abcdef".contains($0) })
        else { throw WireDecodeError.invalidIdentity }
    }
    static func toolID(_ value: String) throws {
        guard value.range(of: "^[a-z][a-z0-9-]{0,47}$", options: .regularExpression) != nil
        else { throw WireDecodeError.invalidIdentity }
    }
    static func protocolVersion(_ value: String) throws {
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 2, parts[0] == WireProtocol.version.split(separator: ".")[0],
              !parts[1].isEmpty, parts[1].allSatisfy({ $0.isASCII && $0.isNumber })
        else { throw WireDecodeError.invalidVersion }
    }
}

public struct WireTimestamp: Codable, Sendable, Equatable {
    public let rawValue: String
    public init(_ rawValue: String) throws {
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard plain.date(from: rawValue) != nil || fractional.date(from: rawValue) != nil
        else { throw WireDecodeError.invalidBound }
        self.rawValue = rawValue
    }
    public init(from decoder: Decoder) throws { try self.init(decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}

public enum WireRequestID: Codable, Sendable, Equatable {
    case string(String), signed(Int64), unsigned(UInt64)
    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let value = try? c.decode(String.self) { try WireValidation.identity(value); self = .string(value) }
        else if let value = try? c.decode(Int64.self) { self = .signed(value) }
        else if let value = try? c.decode(UInt64.self) { self = .unsigned(value) }
        else { throw WireDecodeError.invalidIdentity }
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let value): try WireValidation.identity(value); try c.encode(value)
        case .signed(let value): try c.encode(value)
        case .unsigned(let value): try c.encode(value)
        }
    }
}

public indirect enum WireJSONValue: Codable, Sendable, Equatable {
    case object([String: WireJSONValue]), array([WireJSONValue]), string(String)
    case signed(Int64), unsigned(UInt64), number(Double), bool(Bool), null
    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let value = try? c.decode(Bool.self) { self = .bool(value) }
        else if let value = try? c.decode(String.self) { self = .string(value) }
        else if let value = try? c.decode(Int64.self) { self = .signed(value) }
        else if let value = try? c.decode(UInt64.self) { self = .unsigned(value) }
        else if let value = try? c.decode(Double.self) { self = .number(value) }
        else if let value = try? c.decode([WireJSONValue].self) { self = .array(value) }
        else { self = .object(try c.decode([String: WireJSONValue].self)) }
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .object(let v): try c.encode(v)
        case .array(let v): try c.encode(v)
        case .string(let v): try c.encode(v)
        case .signed(let v): try c.encode(v)
        case .unsigned(let v): try c.encode(v)
        case .number(let v): try c.encode(v)
        case .bool(let v): try c.encode(v)
        case .null: try c.encodeNil()
        }
    }
}

public struct WireDecoded<Value> {
    public let value: Value
    public let invalidRowCount: Int
}
extension WireDecoded: Sendable where Value: Sendable {}

private final class WireDecodeCounter {
    var invalidRows = 0
}
private let wireDecodeCounterKey = CodingUserInfoKey(rawValue: "modelplan.invalidRows")!

private enum WireRowDecoding {
    static func decode(from decoder: Decoder) throws -> RowsRow {
        do { return try RowsRow(from: decoder) }
        catch let error as WireDecodeError {
            // Only semantic row validation is isolated. An undecodable identity
            // binding or structurally malformed payload is still a malformed frame.
            switch error {
            case .invalidIdentity, .invalidAuthorization, .invalidVersion, .invalidBound:
                let fields = try decoder.container(keyedBy: WireCodingKey.self)
                let id = try fields.decode(String.self, forKey: WireCodingKey("id"))
                guard !id.isEmpty else { throw WireDecodeError.invalidFrame }
                let order = try fields.decode(Int.self, forKey: WireCodingKey("order"))
                let surfaces = try fields.decode([RowsSurface].self, forKey: WireCodingKey("surfaces"))
                let placeholder = try RowsRow(invalidID: id, invalidOrder: order, invalidSurfaces: surfaces)
                (decoder.userInfo[wireDecodeCounterKey] as? WireDecodeCounter)?.invalidRows += 1
                return placeholder
            default: throw error
            }
        }
    }
}

public enum WireDecoder {
    // M0 owns feature isolation and the state/floor; this function never updates a store.
    public static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        try decodeWithDiagnostics(type, from: data).value
    }
    public static func decodeWithDiagnostics<T: Decodable>(_ type: T.Type, from data: Data) throws -> WireDecoded<T> {
        // Older Foundation dictionary fast paths can trap on malformed keys.
        // Validate syntax first; discard this tree and decode the original bytes
        // below so identifiers never pass through NSNumber/Double conversion.
        guard data.count <= WireProtocol.maxFrameBytes,
              String(data: data, encoding: .utf8) != nil else { throw WireDecodeError.invalidFrame }
        do { _ = try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) }
        catch { throw WireDecodeError.invalidFrame }
        let tree = try JSONDecoder().decode(WireJSONValue.self, from: data)
        let credential = type == WireCredentialResult.self
        let credentialRequest: Bool
        if type == WireRequest.self, case .object(let fields) = tree,
           fields["method"] == .string("credentials/result") { credentialRequest = true }
        else { credentialRequest = false }
        try checkTokens(tree, path: [], directCredential: credential, credentialRequest: credentialRequest)
        let counter = WireDecodeCounter()
        let decoder = JSONDecoder()
        decoder.userInfo[wireDecodeCounterKey] = counter
        let value = try decoder.decode(type, from: data)
        return WireDecoded(value: value, invalidRowCount: counter.invalidRows)
    }
    private static func checkTokens(_ value: WireJSONValue, path: [String], directCredential: Bool, credentialRequest: Bool) throws {
        switch value {
        case .object(let fields):
            for (key, child) in fields {
                if key == "accessToken" && !((directCredential && path.isEmpty) || (credentialRequest && path == ["params"])) {
                    throw WireDecodeError.tokenPlacement
                }
                try checkTokens(child, path: path + [key], directCredential: directCredential, credentialRequest: credentialRequest)
            }
        case .array(let items):
            for child in items { try checkTokens(child, path: path + ["[]"], directCredential: directCredential, credentialRequest: credentialRequest) }
        default: break
        }
    }
}

public struct RowsAccount: Codable, Sendable {
    public let `kind`: RowsAccountKind?
    public let `today`: RowsAccountToday?
    public let `liveSpeed`: RowsLiveSpeed?
    public let `activity`: [RowsAccountActivity]?
    public let `resetCards`: RowsResetCards?
    public let `refreshNotBefore`: WireTimestamp?
    public let `route`: RowsRoute
    public let `sourceDetail`: RowsSourceDetail?
    public let `subscriptionRef`: String?
    public let `accountLocator`: String?
    public let `plan`: RowsPlan
    public let `beta`: Bool
    public let `credits`: RowsCredits?
    public let `valueState`: RowsValueState
    public let `observedAt`: WireTimestamp?
    public let `freshUntil`: WireTimestamp?
    public let `lastFailure`: RowsFailure?
    public let `windows`: [RowsWindow]
    public let `nextChangeAt`: WireTimestamp?
    public let `quotaDisplay`: [RowsQuotaDisplay]?
    public let `quotaConclusionPreview`: [RowsQuotaConclusionAt]?
    public let `widgetRefill`: RowsWidgetRefill?
    private enum CodingKeys: String, CodingKey {
        case `kind`
        case `today`
        case `liveSpeed`
        case `activity`
        case `resetCards`
        case `refreshNotBefore`
        case `route`
        case `sourceDetail`
        case `subscriptionRef`
        case `accountLocator`
        case `plan`
        case `beta`
        case `credits`
        case `valueState`
        case `observedAt`
        case `freshUntil`
        case `lastFailure`
        case `windows`
        case `nextChangeAt`
        case `quotaDisplay`
        case `quotaConclusionPreview`
        case `widgetRefill`
    }
    public init(`kind`: RowsAccountKind? = nil, `today`: RowsAccountToday? = nil, `liveSpeed`: RowsLiveSpeed? = nil, `activity`: [RowsAccountActivity]? = nil, `resetCards`: RowsResetCards? = nil, `refreshNotBefore`: WireTimestamp? = nil, `route`: RowsRoute, `sourceDetail`: RowsSourceDetail? = nil, `subscriptionRef`: String? = nil, `accountLocator`: String? = nil, `plan`: RowsPlan, `beta`: Bool, `credits`: RowsCredits? = nil, `valueState`: RowsValueState, `observedAt`: WireTimestamp? = nil, `freshUntil`: WireTimestamp? = nil, `lastFailure`: RowsFailure? = nil, `windows`: [RowsWindow], `nextChangeAt`: WireTimestamp? = nil, `quotaDisplay`: [RowsQuotaDisplay]? = nil, `quotaConclusionPreview`: [RowsQuotaConclusionAt]? = nil, `widgetRefill`: RowsWidgetRefill? = nil) throws {
        self.`kind` = `kind`
        self.`today` = `today`
        self.`liveSpeed` = `liveSpeed`
        self.`activity` = `activity`
        self.`resetCards` = `resetCards`
        self.`refreshNotBefore` = `refreshNotBefore`
        self.`route` = `route`
        self.`sourceDetail` = `sourceDetail`
        self.`subscriptionRef` = `subscriptionRef`
        self.`accountLocator` = `accountLocator`
        self.`plan` = `plan`
        self.`beta` = `beta`
        self.`credits` = `credits`
        self.`valueState` = `valueState`
        self.`observedAt` = `observedAt`
        self.`freshUntil` = `freshUntil`
        self.`lastFailure` = `lastFailure`
        self.`windows` = `windows`
        self.`nextChangeAt` = `nextChangeAt`
        self.`quotaDisplay` = `quotaDisplay`
        self.`quotaConclusionPreview` = `quotaConclusionPreview`
        self.`widgetRefill` = `widgetRefill`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`kind`), try c.decodeNil(forKey: .`kind`) { throw WireDecodeError.invalidIdentity }
        self.`kind` = try? c.decodeIfPresent(RowsAccountKind.self, forKey: .`kind`)
        if c.contains(.`today`), try c.decodeNil(forKey: .`today`) { throw WireDecodeError.invalidIdentity }
        self.`today` = try c.decodeIfPresent(RowsAccountToday.self, forKey: .`today`)
        if c.contains(.`liveSpeed`), try c.decodeNil(forKey: .`liveSpeed`) { throw WireDecodeError.invalidIdentity }
        self.`liveSpeed` = try c.decodeIfPresent(RowsLiveSpeed.self, forKey: .`liveSpeed`)
        self.`activity` = try? c.decodeIfPresent([RowsAccountActivity].self, forKey: .`activity`)
        if c.contains(.`resetCards`), try c.decodeNil(forKey: .`resetCards`) { throw WireDecodeError.invalidIdentity }
        self.`resetCards` = try c.decodeIfPresent(RowsResetCards.self, forKey: .`resetCards`)
        self.`refreshNotBefore` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`refreshNotBefore`)
        self.`route` = try c.decode(RowsRoute.self, forKey: .`route`)
        if c.contains(.`sourceDetail`), try c.decodeNil(forKey: .`sourceDetail`) { throw WireDecodeError.invalidIdentity }
        self.`sourceDetail` = try? c.decodeIfPresent(RowsSourceDetail.self, forKey: .`sourceDetail`)
        self.`subscriptionRef` = try c.decodeIfPresent(String.self, forKey: .`subscriptionRef`)
        self.`accountLocator` = try c.decodeIfPresent(String.self, forKey: .`accountLocator`)
        self.`plan` = try c.decode(RowsPlan.self, forKey: .`plan`)
        self.`beta` = try c.decode(Bool.self, forKey: .`beta`)
        self.`credits` = try? c.decodeIfPresent(RowsCredits.self, forKey: .`credits`)
        self.`valueState` = try c.decode(RowsValueState.self, forKey: .`valueState`)
        self.`observedAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`observedAt`)
        self.`freshUntil` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`freshUntil`)
        self.`lastFailure` = try? c.decodeIfPresent(RowsFailure.self, forKey: .`lastFailure`)
        self.`windows` = try c.decode([RowsWindow].self, forKey: .`windows`)
        if c.contains(.`nextChangeAt`), try c.decodeNil(forKey: .`nextChangeAt`) { throw WireDecodeError.invalidIdentity }
        self.`nextChangeAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`nextChangeAt`)
        if c.contains(.`quotaDisplay`), try c.decodeNil(forKey: .`quotaDisplay`) { throw WireDecodeError.invalidIdentity }
        self.`quotaDisplay` = try? c.decodeIfPresent([RowsQuotaDisplay].self, forKey: .`quotaDisplay`)
        if c.contains(.`quotaConclusionPreview`), try c.decodeNil(forKey: .`quotaConclusionPreview`) { throw WireDecodeError.invalidIdentity }
        self.`quotaConclusionPreview` = try? c.decodeIfPresent([RowsQuotaConclusionAt].self, forKey: .`quotaConclusionPreview`)
        if c.contains(.`widgetRefill`), try c.decodeNil(forKey: .`widgetRefill`) { throw WireDecodeError.invalidIdentity }
        self.`widgetRefill` = try? c.decodeIfPresent(RowsWidgetRefill.self, forKey: .`widgetRefill`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`kind`, forKey: .`kind`)
        try c.encodeIfPresent(`today`, forKey: .`today`)
        try c.encodeIfPresent(`liveSpeed`, forKey: .`liveSpeed`)
        try c.encodeIfPresent(`activity`, forKey: .`activity`)
        try c.encodeIfPresent(`resetCards`, forKey: .`resetCards`)
        try c.encodeIfPresent(`refreshNotBefore`, forKey: .`refreshNotBefore`)
        try c.encode(`route`, forKey: .`route`)
        try c.encodeIfPresent(`sourceDetail`, forKey: .`sourceDetail`)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`accountLocator`, forKey: .`accountLocator`)
        try c.encode(`plan`, forKey: .`plan`)
        try c.encode(`beta`, forKey: .`beta`)
        try c.encode(`credits`, forKey: .`credits`)
        try c.encode(`valueState`, forKey: .`valueState`)
        try c.encode(`observedAt`, forKey: .`observedAt`)
        try c.encode(`freshUntil`, forKey: .`freshUntil`)
        try c.encode(`lastFailure`, forKey: .`lastFailure`)
        try c.encode(`windows`, forKey: .`windows`)
        try c.encodeIfPresent(`nextChangeAt`, forKey: .`nextChangeAt`)
        try c.encodeIfPresent(`quotaDisplay`, forKey: .`quotaDisplay`)
        try c.encodeIfPresent(`quotaConclusionPreview`, forKey: .`quotaConclusionPreview`)
        try c.encodeIfPresent(`widgetRefill`, forKey: .`widgetRefill`)
    }
    private func validate() throws {
        if let value = `subscriptionRef` { try WireValidation.reference(value) }
        if let value = `accountLocator` { try WireValidation.reference(value) }
    }
}

public struct RowsAccountActivity: Codable, Sendable {
    public let `sessionRef`: String
    public let `subscriptionRef`: String
    public let `bindingVerified`: Bool
    public let `phase`: RowsActivityPhase
    public let `recordAt`: WireTimestamp
    public let `expiresAt`: WireTimestamp
    public let `subagentAt`: WireTimestamp?
    private enum CodingKeys: String, CodingKey {
        case `sessionRef`
        case `subscriptionRef`
        case `bindingVerified`
        case `phase`
        case `recordAt`
        case `expiresAt`
        case `subagentAt`
    }
    public init(`sessionRef`: String, `subscriptionRef`: String, `bindingVerified`: Bool, `phase`: RowsActivityPhase, `recordAt`: WireTimestamp, `expiresAt`: WireTimestamp, `subagentAt`: WireTimestamp? = nil) throws {
        self.`sessionRef` = `sessionRef`
        self.`subscriptionRef` = `subscriptionRef`
        self.`bindingVerified` = `bindingVerified`
        self.`phase` = `phase`
        self.`recordAt` = `recordAt`
        self.`expiresAt` = `expiresAt`
        self.`subagentAt` = `subagentAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`sessionRef` = try c.decode(String.self, forKey: .`sessionRef`)
        self.`subscriptionRef` = try c.decode(String.self, forKey: .`subscriptionRef`)
        self.`bindingVerified` = try c.decode(Bool.self, forKey: .`bindingVerified`)
        self.`phase` = try c.decode(RowsActivityPhase.self, forKey: .`phase`)
        self.`recordAt` = try c.decode(WireTimestamp.self, forKey: .`recordAt`)
        self.`expiresAt` = try c.decode(WireTimestamp.self, forKey: .`expiresAt`)
        if c.contains(.`subagentAt`), try c.decodeNil(forKey: .`subagentAt`) { throw WireDecodeError.invalidIdentity }
        self.`subagentAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`subagentAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`sessionRef`, forKey: .`sessionRef`)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`bindingVerified`, forKey: .`bindingVerified`)
        try c.encode(`phase`, forKey: .`phase`)
        try c.encode(`recordAt`, forKey: .`recordAt`)
        try c.encode(`expiresAt`, forKey: .`expiresAt`)
        try c.encodeIfPresent(`subagentAt`, forKey: .`subagentAt`)
    }
    private func validate() throws {
        try WireValidation.reference(`sessionRef`)
        try WireValidation.reference(`subscriptionRef`)
    }
}

public enum RowsAccountKind: Codable, Sendable, Equatable {
    case `subscription`
    case `api`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "subscription": self = .`subscription`
        case "api": self = .`api`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`subscription`: return "subscription"
        case .`api`: return "api"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsAccountToday: Codable, Sendable {
    public let `observedTotalTokens`: Int64?
    public let `observedOutputTokens`: Int64?
    public let `generationTps`: Double?
    public let `runningSessions`: Int?
    public let `bindingBasis`: RowsTodayBindingBasis
    private enum CodingKeys: String, CodingKey {
        case `observedTotalTokens`
        case `observedOutputTokens`
        case `generationTps`
        case `runningSessions`
        case `bindingBasis`
    }
    public init(`observedTotalTokens`: Int64? = nil, `observedOutputTokens`: Int64? = nil, `generationTps`: Double? = nil, `runningSessions`: Int? = nil, `bindingBasis`: RowsTodayBindingBasis) throws {
        self.`observedTotalTokens` = `observedTotalTokens`
        self.`observedOutputTokens` = `observedOutputTokens`
        self.`generationTps` = `generationTps`
        self.`runningSessions` = `runningSessions`
        self.`bindingBasis` = `bindingBasis`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`observedTotalTokens`), try c.decodeNil(forKey: .`observedTotalTokens`) { throw WireDecodeError.invalidIdentity }
        self.`observedTotalTokens` = try c.decodeIfPresent(Int64.self, forKey: .`observedTotalTokens`)
        if c.contains(.`observedOutputTokens`), try c.decodeNil(forKey: .`observedOutputTokens`) { throw WireDecodeError.invalidIdentity }
        self.`observedOutputTokens` = try c.decodeIfPresent(Int64.self, forKey: .`observedOutputTokens`)
        if c.contains(.`generationTps`), try c.decodeNil(forKey: .`generationTps`) { throw WireDecodeError.invalidIdentity }
        self.`generationTps` = try c.decodeIfPresent(Double.self, forKey: .`generationTps`)
        if c.contains(.`runningSessions`), try c.decodeNil(forKey: .`runningSessions`) { throw WireDecodeError.invalidIdentity }
        self.`runningSessions` = try c.decodeIfPresent(Int.self, forKey: .`runningSessions`)
        self.`bindingBasis` = try c.decode(RowsTodayBindingBasis.self, forKey: .`bindingBasis`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`observedTotalTokens`, forKey: .`observedTotalTokens`)
        try c.encodeIfPresent(`observedOutputTokens`, forKey: .`observedOutputTokens`)
        try c.encodeIfPresent(`generationTps`, forKey: .`generationTps`)
        try c.encodeIfPresent(`runningSessions`, forKey: .`runningSessions`)
        try c.encode(`bindingBasis`, forKey: .`bindingBasis`)
    }
    private func validate() throws {
    }
}

public enum RowsAction: Codable, Sendable, Equatable {
    case `openSettingsConsent`
    case `openSettingsKeychain`
    case `openTool`
    case `installRuntime`
    case `refresh`
    case `updateCli`
    case `none`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "open_settings_consent": self = .`openSettingsConsent`
        case "open_settings_keychain": self = .`openSettingsKeychain`
        case "open_tool": self = .`openTool`
        case "install_runtime": self = .`installRuntime`
        case "refresh": self = .`refresh`
        case "update_cli": self = .`updateCli`
        case "none": self = .`none`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`openSettingsConsent`: return "open_settings_consent"
        case .`openSettingsKeychain`: return "open_settings_keychain"
        case .`openTool`: return "open_tool"
        case .`installRuntime`: return "install_runtime"
        case .`refresh`: return "refresh"
        case .`updateCli`: return "update_cli"
        case .`none`: return "none"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsActivityPhase: Codable, Sendable, Equatable {
    case `model`
    case `tool`
    case `finished`
    case `fallback`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "model": self = .`model`
        case "tool": self = .`tool`
        case "finished": self = .`finished`
        case "fallback": self = .`fallback`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`model`: return "model"
        case .`tool`: return "tool"
        case .`finished`: return "finished"
        case .`fallback`: return "fallback"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsClass: Codable, Sendable, Equatable {
    case `reading`
    case `userMustAct`
    case `nothingToDo`
    case `notApplicable`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "reading": self = .`reading`
        case "user_must_act": self = .`userMustAct`
        case "nothing_to_do": self = .`nothingToDo`
        case "not_applicable": self = .`notApplicable`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`reading`: return "reading"
        case .`userMustAct`: return "user_must_act"
        case .`nothingToDo`: return "nothing_to_do"
        case .`notApplicable`: return "not_applicable"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsCode: Codable, Sendable, Equatable {
    case `ok`
    case `estimated`
    case `usageNotReported`
    case `staleReading`
    case `observationTimeUnknown`
    case `notReadYet`
    case `readerBusy`
    case `consentChanged`
    case `noManualReading`
    case `noUsageWindows`
    case `neverRead`
    case `consentRequired`
    case `consentDenied`
    case `consentOutdated`
    case `keychainUnset`
    case `keychainDenied`
    case `keychainCanceled`
    case `keychainNotFound`
    case `keychainUnavailable`
    case `keychainTemporarilyUnavailable`
    case `keychainConfirmationNeeded`
    case `loginExpired`
    case `runtimeMissing`
    case `updateRequired`
    case `keyMissing`
    case `toolNotFound`
    case `catalogueRetired`
    case `http401`
    case `savedKeyRefused`
    case `keySaveUnconfirmed`
    case `keyRemovalUnfinished`
    case `unsupportedLogin`
    case `notSignedIn`
    case `privacyBlocked`
    case `catalogueOff`
    case `notAdmitted`
    case `policyPending`
    case `codexbarNotAudited`
    case `codexbarNotRead`
    case `codexbarAccessUnknown`
    case `browserSessionConsentRequired`
    case `noReader`
    case `cleanupPending`
    case `fileMissing`
    case `fileUnreadable`
    case `savedKeyWaits`
    case `fileLinked`
    case `parseError`
    case `schemaChanged`
    case `http403`
    case `http429`
    case `http5xx`
    case `network`
    case `timeout`
    case `notFound`
    case `rpcError`
    case `closed`
    case `regionRefused`
    case `codexCustomProvider`
    case `teamUnsupported`
    case `noPlan`
    case `unsupportedClient`
    case `optionRejected`
    case `other`
    case `readersOff`
    case `noConsent`
    case `noDockRows`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "ok": self = .`ok`
        case "estimated": self = .`estimated`
        case "usage_not_reported": self = .`usageNotReported`
        case "stale_reading": self = .`staleReading`
        case "observation_time_unknown": self = .`observationTimeUnknown`
        case "not_read_yet": self = .`notReadYet`
        case "reader_busy": self = .`readerBusy`
        case "consent_changed": self = .`consentChanged`
        case "no_manual_reading": self = .`noManualReading`
        case "no_usage_windows": self = .`noUsageWindows`
        case "never_read": self = .`neverRead`
        case "consent_required": self = .`consentRequired`
        case "consent_denied": self = .`consentDenied`
        case "consent_outdated": self = .`consentOutdated`
        case "keychain_unset": self = .`keychainUnset`
        case "keychain_denied": self = .`keychainDenied`
        case "keychain_canceled": self = .`keychainCanceled`
        case "keychain_not_found": self = .`keychainNotFound`
        case "keychain_unavailable": self = .`keychainUnavailable`
        case "keychain_temporarily_unavailable": self = .`keychainTemporarilyUnavailable`
        case "keychain_confirmation_needed": self = .`keychainConfirmationNeeded`
        case "login_expired": self = .`loginExpired`
        case "runtime_missing": self = .`runtimeMissing`
        case "update_required": self = .`updateRequired`
        case "key_missing": self = .`keyMissing`
        case "tool_not_found": self = .`toolNotFound`
        case "catalogue_retired": self = .`catalogueRetired`
        case "http_401": self = .`http401`
        case "saved_key_refused": self = .`savedKeyRefused`
        case "key_save_unconfirmed": self = .`keySaveUnconfirmed`
        case "key_removal_unfinished": self = .`keyRemovalUnfinished`
        case "unsupported_login": self = .`unsupportedLogin`
        case "not_signed_in": self = .`notSignedIn`
        case "privacy_blocked": self = .`privacyBlocked`
        case "catalogue_off": self = .`catalogueOff`
        case "not_admitted": self = .`notAdmitted`
        case "policy_pending": self = .`policyPending`
        case "codexbar_not_audited": self = .`codexbarNotAudited`
        case "codexbar_not_read": self = .`codexbarNotRead`
        case "codexbar_access_unknown": self = .`codexbarAccessUnknown`
        case "browser_session_consent_required": self = .`browserSessionConsentRequired`
        case "no_reader": self = .`noReader`
        case "cleanup_pending": self = .`cleanupPending`
        case "file_missing": self = .`fileMissing`
        case "file_unreadable": self = .`fileUnreadable`
        case "saved_key_waits": self = .`savedKeyWaits`
        case "file_linked": self = .`fileLinked`
        case "parse_error": self = .`parseError`
        case "schema_changed": self = .`schemaChanged`
        case "http_403": self = .`http403`
        case "http_429": self = .`http429`
        case "http_5xx": self = .`http5xx`
        case "network": self = .`network`
        case "timeout": self = .`timeout`
        case "not_found": self = .`notFound`
        case "rpc_error": self = .`rpcError`
        case "closed": self = .`closed`
        case "region_refused": self = .`regionRefused`
        case "codex_custom_provider": self = .`codexCustomProvider`
        case "team_unsupported": self = .`teamUnsupported`
        case "no_plan": self = .`noPlan`
        case "unsupported_client": self = .`unsupportedClient`
        case "option_rejected": self = .`optionRejected`
        case "other": self = .`other`
        case "readers_off": self = .`readersOff`
        case "no_consent": self = .`noConsent`
        case "no_dock_rows": self = .`noDockRows`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`ok`: return "ok"
        case .`estimated`: return "estimated"
        case .`usageNotReported`: return "usage_not_reported"
        case .`staleReading`: return "stale_reading"
        case .`observationTimeUnknown`: return "observation_time_unknown"
        case .`notReadYet`: return "not_read_yet"
        case .`readerBusy`: return "reader_busy"
        case .`consentChanged`: return "consent_changed"
        case .`noManualReading`: return "no_manual_reading"
        case .`noUsageWindows`: return "no_usage_windows"
        case .`neverRead`: return "never_read"
        case .`consentRequired`: return "consent_required"
        case .`consentDenied`: return "consent_denied"
        case .`consentOutdated`: return "consent_outdated"
        case .`keychainUnset`: return "keychain_unset"
        case .`keychainDenied`: return "keychain_denied"
        case .`keychainCanceled`: return "keychain_canceled"
        case .`keychainNotFound`: return "keychain_not_found"
        case .`keychainUnavailable`: return "keychain_unavailable"
        case .`keychainTemporarilyUnavailable`: return "keychain_temporarily_unavailable"
        case .`keychainConfirmationNeeded`: return "keychain_confirmation_needed"
        case .`loginExpired`: return "login_expired"
        case .`runtimeMissing`: return "runtime_missing"
        case .`updateRequired`: return "update_required"
        case .`keyMissing`: return "key_missing"
        case .`toolNotFound`: return "tool_not_found"
        case .`catalogueRetired`: return "catalogue_retired"
        case .`http401`: return "http_401"
        case .`savedKeyRefused`: return "saved_key_refused"
        case .`keySaveUnconfirmed`: return "key_save_unconfirmed"
        case .`keyRemovalUnfinished`: return "key_removal_unfinished"
        case .`unsupportedLogin`: return "unsupported_login"
        case .`notSignedIn`: return "not_signed_in"
        case .`privacyBlocked`: return "privacy_blocked"
        case .`catalogueOff`: return "catalogue_off"
        case .`notAdmitted`: return "not_admitted"
        case .`policyPending`: return "policy_pending"
        case .`codexbarNotAudited`: return "codexbar_not_audited"
        case .`codexbarNotRead`: return "codexbar_not_read"
        case .`codexbarAccessUnknown`: return "codexbar_access_unknown"
        case .`browserSessionConsentRequired`: return "browser_session_consent_required"
        case .`noReader`: return "no_reader"
        case .`cleanupPending`: return "cleanup_pending"
        case .`fileMissing`: return "file_missing"
        case .`fileUnreadable`: return "file_unreadable"
        case .`savedKeyWaits`: return "saved_key_waits"
        case .`fileLinked`: return "file_linked"
        case .`parseError`: return "parse_error"
        case .`schemaChanged`: return "schema_changed"
        case .`http403`: return "http_403"
        case .`http429`: return "http_429"
        case .`http5xx`: return "http_5xx"
        case .`network`: return "network"
        case .`timeout`: return "timeout"
        case .`notFound`: return "not_found"
        case .`rpcError`: return "rpc_error"
        case .`closed`: return "closed"
        case .`regionRefused`: return "region_refused"
        case .`codexCustomProvider`: return "codex_custom_provider"
        case .`teamUnsupported`: return "team_unsupported"
        case .`noPlan`: return "no_plan"
        case .`unsupportedClient`: return "unsupported_client"
        case .`optionRejected`: return "option_rejected"
        case .`other`: return "other"
        case .`readersOff`: return "readers_off"
        case .`noConsent`: return "no_consent"
        case .`noDockRows`: return "no_dock_rows"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsConsent: Codable, Sendable, Equatable {
    case `allowed`
    case `implicit`
    case `denied`
    case `unset`
    case `notRequired`
    case `retired`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "allowed": self = .`allowed`
        case "implicit": self = .`implicit`
        case "denied": self = .`denied`
        case "unset": self = .`unset`
        case "not_required": self = .`notRequired`
        case "retired": self = .`retired`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`allowed`: return "allowed"
        case .`implicit`: return "implicit"
        case .`denied`: return "denied"
        case .`unset`: return "unset"
        case .`notRequired`: return "not_required"
        case .`retired`: return "retired"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsCredits: Codable, Sendable {
    public let `balance`: Double?
    public let `unit`: String
    public let `currency`: String?
    public let `baseline`: Double?
    public let `baselineSince`: WireTimestamp?
    public let `observedAt`: WireTimestamp?
    public let `displayUntil`: WireTimestamp?
    private enum CodingKeys: String, CodingKey {
        case `balance`
        case `unit`
        case `currency`
        case `baseline`
        case `baselineSince`
        case `observedAt`
        case `displayUntil`
    }
    public init(`balance`: Double? = nil, `unit`: String, `currency`: String? = nil, `baseline`: Double? = nil, `baselineSince`: WireTimestamp? = nil, `observedAt`: WireTimestamp? = nil, `displayUntil`: WireTimestamp? = nil) throws {
        self.`balance` = `balance`
        self.`unit` = `unit`
        self.`currency` = `currency`
        self.`baseline` = `baseline`
        self.`baselineSince` = `baselineSince`
        self.`observedAt` = `observedAt`
        self.`displayUntil` = `displayUntil`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`balance` = try? c.decodeIfPresent(Double.self, forKey: .`balance`)
        self.`unit` = try c.decode(String.self, forKey: .`unit`)
        if c.contains(.`currency`), try c.decodeNil(forKey: .`currency`) { throw WireDecodeError.invalidIdentity }
        self.`currency` = try? c.decodeIfPresent(String.self, forKey: .`currency`)
        if c.contains(.`baseline`), try c.decodeNil(forKey: .`baseline`) { throw WireDecodeError.invalidIdentity }
        self.`baseline` = try? c.decodeIfPresent(Double.self, forKey: .`baseline`)
        if c.contains(.`baselineSince`), try c.decodeNil(forKey: .`baselineSince`) { throw WireDecodeError.invalidIdentity }
        self.`baselineSince` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`baselineSince`)
        if c.contains(.`observedAt`), try c.decodeNil(forKey: .`observedAt`) { throw WireDecodeError.invalidIdentity }
        self.`observedAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`observedAt`)
        if c.contains(.`displayUntil`), try c.decodeNil(forKey: .`displayUntil`) { throw WireDecodeError.invalidIdentity }
        self.`displayUntil` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`displayUntil`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`balance`, forKey: .`balance`)
        try c.encode(`unit`, forKey: .`unit`)
        try c.encodeIfPresent(`currency`, forKey: .`currency`)
        try c.encodeIfPresent(`baseline`, forKey: .`baseline`)
        try c.encodeIfPresent(`baselineSince`, forKey: .`baselineSince`)
        try c.encodeIfPresent(`observedAt`, forKey: .`observedAt`)
        try c.encodeIfPresent(`displayUntil`, forKey: .`displayUntil`)
    }
    private func validate() throws {
    }
}

public enum RowsDisabledReason: Codable, Sendable, Equatable {
    case `cooldown`
    case `readOnly`
    case `offline`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "cooldown": self = .`cooldown`
        case "read_only": self = .`readOnly`
        case "offline": self = .`offline`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`cooldown`: return "cooldown"
        case .`readOnly`: return "read_only"
        case .`offline`: return "offline"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsDisplayEnd: Codable, Sendable, Equatable {
    case `reset`
    case `retention`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "reset": self = .`reset`
        case "retention": self = .`retention`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`reset`: return "reset"
        case .`retention`: return "retention"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsDisplayEventCandidate: Codable, Sendable {
    public let `kind`: RowsDisplayEventKind
    public let `status`: RowsDisplayEventStatus
    public let `priority`: Int
    public let `at`: WireTimestamp
    public let `expiresAt`: WireTimestamp
    public let `windowId`: String?
    public let `dateOnly`: Bool?
    private enum CodingKeys: String, CodingKey {
        case `kind`
        case `status`
        case `priority`
        case `at`
        case `expiresAt`
        case `windowId`
        case `dateOnly`
    }
    public init(`kind`: RowsDisplayEventKind, `status`: RowsDisplayEventStatus, `priority`: Int, `at`: WireTimestamp, `expiresAt`: WireTimestamp, `windowId`: String? = nil, `dateOnly`: Bool? = nil) throws {
        self.`kind` = `kind`
        self.`status` = `status`
        self.`priority` = `priority`
        self.`at` = `at`
        self.`expiresAt` = `expiresAt`
        self.`windowId` = `windowId`
        self.`dateOnly` = `dateOnly`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`kind` = try c.decode(RowsDisplayEventKind.self, forKey: .`kind`)
        self.`status` = try c.decode(RowsDisplayEventStatus.self, forKey: .`status`)
        self.`priority` = try c.decode(Int.self, forKey: .`priority`)
        self.`at` = try c.decode(WireTimestamp.self, forKey: .`at`)
        self.`expiresAt` = try c.decode(WireTimestamp.self, forKey: .`expiresAt`)
        if c.contains(.`windowId`), try c.decodeNil(forKey: .`windowId`) { throw WireDecodeError.invalidIdentity }
        self.`windowId` = try? c.decodeIfPresent(String.self, forKey: .`windowId`)
        if c.contains(.`dateOnly`), try c.decodeNil(forKey: .`dateOnly`) { throw WireDecodeError.invalidIdentity }
        self.`dateOnly` = try? c.decodeIfPresent(Bool.self, forKey: .`dateOnly`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`kind`, forKey: .`kind`)
        try c.encode(`status`, forKey: .`status`)
        try c.encode(`priority`, forKey: .`priority`)
        try c.encode(`at`, forKey: .`at`)
        try c.encode(`expiresAt`, forKey: .`expiresAt`)
        try c.encodeIfPresent(`windowId`, forKey: .`windowId`)
        try c.encodeIfPresent(`dateOnly`, forKey: .`dateOnly`)
    }
    private func validate() throws {
        guard `priority` >= 0 else { throw WireDecodeError.invalidBound }
        guard `priority` <= 2 else { throw WireDecodeError.invalidBound }
    }
}

public enum RowsDisplayEventKind: Codable, Sendable, Equatable {
    case `reset`
    case `restore`
    case `overage`
    case `forecast`
    case `announced`
    case `confirmed`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "reset": self = .`reset`
        case "restore": self = .`restore`
        case "overage": self = .`overage`
        case "forecast": self = .`forecast`
        case "announced": self = .`announced`
        case "confirmed": self = .`confirmed`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`reset`: return "reset"
        case .`restore`: return "restore"
        case .`overage`: return "overage"
        case .`forecast`: return "forecast"
        case .`announced`: return "announced"
        case .`confirmed`: return "confirmed"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsDisplayEventStatus: Codable, Sendable, Equatable {
    case `confirmed`
    case `estimated`
    case `announced`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "confirmed": self = .`confirmed`
        case "estimated": self = .`estimated`
        case "announced": self = .`announced`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`confirmed`: return "confirmed"
        case .`estimated`: return "estimated"
        case .`announced`: return "announced"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsExpiryState: Codable, Sendable {
    public let `state`: RowsState
    public let `reason`: RowsReason
    public let `nextStep`: RowsNextStep?
    private enum CodingKeys: String, CodingKey {
        case `state`
        case `reason`
        case `nextStep`
    }
    public init(`state`: RowsState, `reason`: RowsReason, `nextStep`: RowsNextStep? = nil) throws {
        self.`state` = `state`
        self.`reason` = `reason`
        self.`nextStep` = `nextStep`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`state` = try c.decode(RowsState.self, forKey: .`state`)
        self.`reason` = try c.decode(RowsReason.self, forKey: .`reason`)
        self.`nextStep` = try? c.decodeIfPresent(RowsNextStep.self, forKey: .`nextStep`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`reason`, forKey: .`reason`)
        try c.encode(`nextStep`, forKey: .`nextStep`)
    }
    private func validate() throws {
    }
}

public struct RowsFailure: Codable, Sendable {
    public let `code`: RowsCode
    public let `at`: WireTimestamp
    public let `class`: RowsClass?
    public let `text`: RowsText?
    public let `action`: RowsAction?
    public let `nextStep`: RowsText?
    private enum CodingKeys: String, CodingKey {
        case `code`
        case `at`
        case `class`
        case `text`
        case `action`
        case `nextStep`
    }
    public init(`code`: RowsCode, `at`: WireTimestamp, `class`: RowsClass? = nil, `text`: RowsText? = nil, `action`: RowsAction? = nil, `nextStep`: RowsText? = nil) throws {
        self.`code` = `code`
        self.`at` = `at`
        self.`class` = `class`
        self.`text` = `text`
        self.`action` = `action`
        self.`nextStep` = `nextStep`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`code` = try c.decode(RowsCode.self, forKey: .`code`)
        self.`at` = try c.decode(WireTimestamp.self, forKey: .`at`)
        if c.contains(.`class`), try c.decodeNil(forKey: .`class`) { throw WireDecodeError.invalidIdentity }
        self.`class` = try? c.decodeIfPresent(RowsClass.self, forKey: .`class`)
        if c.contains(.`text`), try c.decodeNil(forKey: .`text`) { throw WireDecodeError.invalidIdentity }
        self.`text` = try? c.decodeIfPresent(RowsText.self, forKey: .`text`)
        if c.contains(.`action`), try c.decodeNil(forKey: .`action`) { throw WireDecodeError.invalidIdentity }
        self.`action` = try? c.decodeIfPresent(RowsAction.self, forKey: .`action`)
        if c.contains(.`nextStep`), try c.decodeNil(forKey: .`nextStep`) { throw WireDecodeError.invalidIdentity }
        self.`nextStep` = try? c.decodeIfPresent(RowsText.self, forKey: .`nextStep`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`code`, forKey: .`code`)
        try c.encode(`at`, forKey: .`at`)
        try c.encodeIfPresent(`class`, forKey: .`class`)
        try c.encodeIfPresent(`text`, forKey: .`text`)
        try c.encodeIfPresent(`action`, forKey: .`action`)
        try c.encodeIfPresent(`nextStep`, forKey: .`nextStep`)
    }
    private func validate() throws {
    }
}

public struct RowsHint: Codable, Sendable {
    public let `signInCommand`: String?
    public let `installCommand`: String?
    public let `installUrl`: String?
    public let `text`: RowsText
    private enum CodingKeys: String, CodingKey {
        case `signInCommand`
        case `installCommand`
        case `installUrl`
        case `text`
    }
    public init(`signInCommand`: String? = nil, `installCommand`: String? = nil, `installUrl`: String? = nil, `text`: RowsText) throws {
        self.`signInCommand` = `signInCommand`
        self.`installCommand` = `installCommand`
        self.`installUrl` = `installUrl`
        self.`text` = `text`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`signInCommand`), try c.decodeNil(forKey: .`signInCommand`) { throw WireDecodeError.invalidIdentity }
        self.`signInCommand` = try? c.decodeIfPresent(String.self, forKey: .`signInCommand`)
        if c.contains(.`installCommand`), try c.decodeNil(forKey: .`installCommand`) { throw WireDecodeError.invalidIdentity }
        self.`installCommand` = try? c.decodeIfPresent(String.self, forKey: .`installCommand`)
        if c.contains(.`installUrl`), try c.decodeNil(forKey: .`installUrl`) { throw WireDecodeError.invalidIdentity }
        self.`installUrl` = try? c.decodeIfPresent(String.self, forKey: .`installUrl`)
        self.`text` = try c.decode(RowsText.self, forKey: .`text`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`signInCommand`, forKey: .`signInCommand`)
        try c.encodeIfPresent(`installCommand`, forKey: .`installCommand`)
        try c.encodeIfPresent(`installUrl`, forKey: .`installUrl`)
        try c.encode(`text`, forKey: .`text`)
    }
    private func validate() throws {
    }
}

public enum RowsKind: Codable, Sendable, Equatable {
    case `tool`
    case `declared`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "tool": self = .`tool`
        case "declared": self = .`declared`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`tool`: return "tool"
        case .`declared`: return "declared"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsLiveSpeed: Codable, Sendable {
    public let `state`: RowsLiveSpeedState
    public let `tokensPerSecond`: Double?
    public let `usualTokensPerSecond`: Double?
    public let `measuredAt`: WireTimestamp?
    public let `text`: RowsText?
    public let `short`: RowsText?
    public let `spoken`: RowsText?
    private enum CodingKeys: String, CodingKey {
        case `state`
        case `tokensPerSecond`
        case `usualTokensPerSecond`
        case `measuredAt`
        case `text`
        case `short`
        case `spoken`
    }
    public init(`state`: RowsLiveSpeedState, `tokensPerSecond`: Double? = nil, `usualTokensPerSecond`: Double? = nil, `measuredAt`: WireTimestamp? = nil, `text`: RowsText? = nil, `short`: RowsText? = nil, `spoken`: RowsText? = nil) throws {
        self.`state` = `state`
        self.`tokensPerSecond` = `tokensPerSecond`
        self.`usualTokensPerSecond` = `usualTokensPerSecond`
        self.`measuredAt` = `measuredAt`
        self.`text` = `text`
        self.`short` = `short`
        self.`spoken` = `spoken`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`state` = try c.decode(RowsLiveSpeedState.self, forKey: .`state`)
        if c.contains(.`tokensPerSecond`), try c.decodeNil(forKey: .`tokensPerSecond`) { throw WireDecodeError.invalidIdentity }
        self.`tokensPerSecond` = try c.decodeIfPresent(Double.self, forKey: .`tokensPerSecond`)
        if c.contains(.`usualTokensPerSecond`), try c.decodeNil(forKey: .`usualTokensPerSecond`) { throw WireDecodeError.invalidIdentity }
        self.`usualTokensPerSecond` = try c.decodeIfPresent(Double.self, forKey: .`usualTokensPerSecond`)
        if c.contains(.`measuredAt`), try c.decodeNil(forKey: .`measuredAt`) { throw WireDecodeError.invalidIdentity }
        self.`measuredAt` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`measuredAt`)
        if c.contains(.`text`), try c.decodeNil(forKey: .`text`) { throw WireDecodeError.invalidIdentity }
        self.`text` = try c.decodeIfPresent(RowsText.self, forKey: .`text`)
        if c.contains(.`short`), try c.decodeNil(forKey: .`short`) { throw WireDecodeError.invalidIdentity }
        self.`short` = try c.decodeIfPresent(RowsText.self, forKey: .`short`)
        if c.contains(.`spoken`), try c.decodeNil(forKey: .`spoken`) { throw WireDecodeError.invalidIdentity }
        self.`spoken` = try c.decodeIfPresent(RowsText.self, forKey: .`spoken`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`state`, forKey: .`state`)
        try c.encodeIfPresent(`tokensPerSecond`, forKey: .`tokensPerSecond`)
        try c.encodeIfPresent(`usualTokensPerSecond`, forKey: .`usualTokensPerSecond`)
        try c.encodeIfPresent(`measuredAt`, forKey: .`measuredAt`)
        try c.encodeIfPresent(`text`, forKey: .`text`)
        try c.encodeIfPresent(`short`, forKey: .`short`)
        try c.encodeIfPresent(`spoken`, forKey: .`spoken`)
    }
    private func validate() throws {
    }
}

public enum RowsLiveSpeedState: Codable, Sendable, Equatable {
    case `idle`
    case `missing`
    case `measured`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "idle": self = .`idle`
        case "missing": self = .`missing`
        case "measured": self = .`measured`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`idle`: return "idle"
        case .`missing`: return "missing"
        case .`measured`: return "measured"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsModelScope: Codable, Sendable {
    public let `models`: [String]
    private enum CodingKeys: String, CodingKey {
        case `models`
    }
    public init(`models`: [String]) throws {
        self.`models` = `models`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`models` = try c.decode([String].self, forKey: .`models`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`models`, forKey: .`models`)
    }
    private func validate() throws {
    }
}

public struct RowsName: Codable, Sendable {
    public let `en`: String
    public let `zh`: String
    public let `userAuthored`: Bool?
    private enum CodingKeys: String, CodingKey {
        case `en`
        case `zh`
        case `userAuthored`
    }
    public init(`en`: String, `zh`: String, `userAuthored`: Bool? = nil) throws {
        self.`en` = `en`
        self.`zh` = `zh`
        self.`userAuthored` = `userAuthored`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`en` = try c.decode(String.self, forKey: .`en`)
        self.`zh` = try c.decode(String.self, forKey: .`zh`)
        self.`userAuthored` = try? c.decodeIfPresent(Bool.self, forKey: .`userAuthored`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`en`, forKey: .`en`)
        try c.encode(`zh`, forKey: .`zh`)
        try c.encodeIfPresent(`userAuthored`, forKey: .`userAuthored`)
    }
    private func validate() throws {
    }
}

public struct RowsNextStep: Codable, Sendable {
    public let `action`: RowsAction
    public let `text`: RowsText
    public let `availableAt`: WireTimestamp?
    public let `disabledReason`: RowsDisabledReason?
    public let `hint`: RowsHint?
    private enum CodingKeys: String, CodingKey {
        case `action`
        case `text`
        case `availableAt`
        case `disabledReason`
        case `hint`
    }
    public init(`action`: RowsAction, `text`: RowsText, `availableAt`: WireTimestamp? = nil, `disabledReason`: RowsDisabledReason? = nil, `hint`: RowsHint? = nil) throws {
        self.`action` = `action`
        self.`text` = `text`
        self.`availableAt` = `availableAt`
        self.`disabledReason` = `disabledReason`
        self.`hint` = `hint`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`action` = try c.decode(RowsAction.self, forKey: .`action`)
        self.`text` = try c.decode(RowsText.self, forKey: .`text`)
        self.`availableAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`availableAt`)
        self.`disabledReason` = try? c.decodeIfPresent(RowsDisabledReason.self, forKey: .`disabledReason`)
        if c.contains(.`hint`), try c.decodeNil(forKey: .`hint`) { throw WireDecodeError.invalidIdentity }
        self.`hint` = try? c.decodeIfPresent(RowsHint.self, forKey: .`hint`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`action`, forKey: .`action`)
        try c.encode(`text`, forKey: .`text`)
        try c.encodeIfPresent(`availableAt`, forKey: .`availableAt`)
        try c.encodeIfPresent(`disabledReason`, forKey: .`disabledReason`)
        try c.encodeIfPresent(`hint`, forKey: .`hint`)
    }
    private func validate() throws {
    }
}

public struct RowsPlan: Codable, Sendable {
    public let `id`: String
    public let `name`: RowsName?
    private enum CodingKeys: String, CodingKey {
        case `id`
        case `name`
    }
    public init(`id`: String, `name`: RowsName? = nil) throws {
        self.`id` = `id`
        self.`name` = `name`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`id` = try c.decode(String.self, forKey: .`id`)
        self.`name` = try? c.decodeIfPresent(RowsName.self, forKey: .`name`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`id`, forKey: .`id`)
        try c.encodeIfPresent(`name`, forKey: .`name`)
    }
    private func validate() throws {
        try WireValidation.identity(`id`)
    }
}

public struct RowsQuotaAvailabilityNotice: Codable, Sendable {
    public let `priority`: Int
    public let `showWithAvailable`: Bool?
    public let `heading`: RowsText
    public let `detail`: RowsText?
    private enum CodingKeys: String, CodingKey {
        case `priority`
        case `showWithAvailable`
        case `heading`
        case `detail`
    }
    public init(`priority`: Int, `showWithAvailable`: Bool? = nil, `heading`: RowsText, `detail`: RowsText? = nil) throws {
        self.`priority` = `priority`
        self.`showWithAvailable` = `showWithAvailable`
        self.`heading` = `heading`
        self.`detail` = `detail`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`priority` = try c.decode(Int.self, forKey: .`priority`)
        if c.contains(.`showWithAvailable`), try c.decodeNil(forKey: .`showWithAvailable`) { throw WireDecodeError.invalidIdentity }
        self.`showWithAvailable` = try? c.decodeIfPresent(Bool.self, forKey: .`showWithAvailable`)
        self.`heading` = try c.decode(RowsText.self, forKey: .`heading`)
        if c.contains(.`detail`), try c.decodeNil(forKey: .`detail`) { throw WireDecodeError.invalidIdentity }
        self.`detail` = try? c.decodeIfPresent(RowsText.self, forKey: .`detail`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`priority`, forKey: .`priority`)
        try c.encodeIfPresent(`showWithAvailable`, forKey: .`showWithAvailable`)
        try c.encode(`heading`, forKey: .`heading`)
        try c.encodeIfPresent(`detail`, forKey: .`detail`)
    }
    private func validate() throws {
    }
}

public struct RowsQuotaBalance: Codable, Sendable {
    public let `label`: RowsText
    public let `amount`: RowsText
    public let `read`: RowsText
    private enum CodingKeys: String, CodingKey {
        case `label`
        case `amount`
        case `read`
    }
    public init(`label`: RowsText, `amount`: RowsText, `read`: RowsText) throws {
        self.`label` = `label`
        self.`amount` = `amount`
        self.`read` = `read`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`label` = try c.decode(RowsText.self, forKey: .`label`)
        self.`amount` = try c.decode(RowsText.self, forKey: .`amount`)
        self.`read` = try c.decode(RowsText.self, forKey: .`read`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`label`, forKey: .`label`)
        try c.encode(`amount`, forKey: .`amount`)
        try c.encode(`read`, forKey: .`read`)
    }
    private func validate() throws {
    }
}

public struct RowsQuotaCell: Codable, Sendable {
    public let `planWindowId`: String?
    public let `windowId`: String?
    public let `scoped`: Bool?
    private enum CodingKeys: String, CodingKey {
        case `planWindowId`
        case `windowId`
        case `scoped`
    }
    public init(`planWindowId`: String? = nil, `windowId`: String? = nil, `scoped`: Bool? = nil) throws {
        self.`planWindowId` = `planWindowId`
        self.`windowId` = `windowId`
        self.`scoped` = `scoped`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`planWindowId`), try c.decodeNil(forKey: .`planWindowId`) { throw WireDecodeError.invalidIdentity }
        self.`planWindowId` = try? c.decodeIfPresent(String.self, forKey: .`planWindowId`)
        if c.contains(.`windowId`), try c.decodeNil(forKey: .`windowId`) { throw WireDecodeError.invalidIdentity }
        self.`windowId` = try? c.decodeIfPresent(String.self, forKey: .`windowId`)
        if c.contains(.`scoped`), try c.decodeNil(forKey: .`scoped`) { throw WireDecodeError.invalidIdentity }
        self.`scoped` = try? c.decodeIfPresent(Bool.self, forKey: .`scoped`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`planWindowId`, forKey: .`planWindowId`)
        try c.encodeIfPresent(`windowId`, forKey: .`windowId`)
        try c.encodeIfPresent(`scoped`, forKey: .`scoped`)
    }
    private func validate() throws {
    }
}

public struct RowsQuotaConclusion: Codable, Sendable {
    public let `state`: RowsQuotaConclusionState
    public let `reason`: RowsQuotaConclusionReason?
    public let `modelCount`: Int?
    public let `payAsYouGo`: Bool?
    public let `windowId`: String?
    public let `returnsAt`: WireTimestamp?
    public let `runsOutAt`: WireTimestamp?
    public let `span`: RowsQuotaSpan?
    private enum CodingKeys: String, CodingKey {
        case `state`
        case `reason`
        case `modelCount`
        case `payAsYouGo`
        case `windowId`
        case `returnsAt`
        case `runsOutAt`
        case `span`
    }
    public init(`state`: RowsQuotaConclusionState, `reason`: RowsQuotaConclusionReason? = nil, `modelCount`: Int? = nil, `payAsYouGo`: Bool? = nil, `windowId`: String? = nil, `returnsAt`: WireTimestamp? = nil, `runsOutAt`: WireTimestamp? = nil, `span`: RowsQuotaSpan? = nil) throws {
        self.`state` = `state`
        self.`reason` = `reason`
        self.`modelCount` = `modelCount`
        self.`payAsYouGo` = `payAsYouGo`
        self.`windowId` = `windowId`
        self.`returnsAt` = `returnsAt`
        self.`runsOutAt` = `runsOutAt`
        self.`span` = `span`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`state` = try c.decode(RowsQuotaConclusionState.self, forKey: .`state`)
        if c.contains(.`reason`), try c.decodeNil(forKey: .`reason`) { throw WireDecodeError.invalidIdentity }
        self.`reason` = try? c.decodeIfPresent(RowsQuotaConclusionReason.self, forKey: .`reason`)
        if c.contains(.`modelCount`), try c.decodeNil(forKey: .`modelCount`) { throw WireDecodeError.invalidIdentity }
        self.`modelCount` = try? c.decodeIfPresent(Int.self, forKey: .`modelCount`)
        if c.contains(.`payAsYouGo`), try c.decodeNil(forKey: .`payAsYouGo`) { throw WireDecodeError.invalidIdentity }
        self.`payAsYouGo` = try? c.decodeIfPresent(Bool.self, forKey: .`payAsYouGo`)
        if c.contains(.`windowId`), try c.decodeNil(forKey: .`windowId`) { throw WireDecodeError.invalidIdentity }
        self.`windowId` = try? c.decodeIfPresent(String.self, forKey: .`windowId`)
        if c.contains(.`returnsAt`), try c.decodeNil(forKey: .`returnsAt`) { throw WireDecodeError.invalidIdentity }
        self.`returnsAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`returnsAt`)
        if c.contains(.`runsOutAt`), try c.decodeNil(forKey: .`runsOutAt`) { throw WireDecodeError.invalidIdentity }
        self.`runsOutAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`runsOutAt`)
        if c.contains(.`span`), try c.decodeNil(forKey: .`span`) { throw WireDecodeError.invalidIdentity }
        self.`span` = try? c.decodeIfPresent(RowsQuotaSpan.self, forKey: .`span`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`state`, forKey: .`state`)
        try c.encodeIfPresent(`reason`, forKey: .`reason`)
        try c.encodeIfPresent(`modelCount`, forKey: .`modelCount`)
        try c.encodeIfPresent(`payAsYouGo`, forKey: .`payAsYouGo`)
        try c.encodeIfPresent(`windowId`, forKey: .`windowId`)
        try c.encodeIfPresent(`returnsAt`, forKey: .`returnsAt`)
        try c.encodeIfPresent(`runsOutAt`, forKey: .`runsOutAt`)
        try c.encodeIfPresent(`span`, forKey: .`span`)
    }
    private func validate() throws {
    }
}

public struct RowsQuotaConclusionAt: Codable, Sendable {
    public let `from`: WireTimestamp
    public let `conclusion`: RowsQuotaConclusion
    private enum CodingKeys: String, CodingKey {
        case `from`
        case `conclusion`
    }
    public init(`from`: WireTimestamp, `conclusion`: RowsQuotaConclusion) throws {
        self.`from` = `from`
        self.`conclusion` = `conclusion`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`from` = try c.decode(WireTimestamp.self, forKey: .`from`)
        self.`conclusion` = try c.decode(RowsQuotaConclusion.self, forKey: .`conclusion`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`from`, forKey: .`from`)
        try c.encode(`conclusion`, forKey: .`conclusion`)
    }
    private func validate() throws {
    }
}

public enum RowsQuotaConclusionReason: Codable, Sendable, Equatable {
    case `justReset`
    case `tooFewReadings`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "just_reset": self = .`justReset`
        case "too_few_readings": self = .`tooFewReadings`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`justReset`: return "just_reset"
        case .`tooFewReadings`: return "too_few_readings"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsQuotaConclusionState: Codable, Sendable, Equatable {
    case `usedUp`
    case `modelUsedUp`
    case `runsOut`
    case `cannotTell`
    case `lasts`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "used_up": self = .`usedUp`
        case "model_used_up": self = .`modelUsedUp`
        case "runs_out": self = .`runsOut`
        case "cannot_tell": self = .`cannotTell`
        case "lasts": self = .`lasts`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`usedUp`: return "used_up"
        case .`modelUsedUp`: return "model_used_up"
        case .`runsOut`: return "runs_out"
        case .`cannotTell`: return "cannot_tell"
        case .`lasts`: return "lasts"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsQuotaDisplay: Codable, Sendable {
    public let `from`: WireTimestamp?
    public let `state`: RowsQuotaState
    public let `available`: Bool
    public let `payAsYouGo`: Bool
    public let `readingUsable`: Bool
    public let `order`: String
    public let `limitingWindowId`: String?
    public let `tightestWindowId`: String?
    public let `cells`: [RowsQuotaCell]
    public let `windows`: [RowsQuotaWindowDisplay]
    public let `availabilityNotice`: RowsQuotaAvailabilityNotice?
    public let `headline`: RowsQuotaHeadline?
    public let `balance`: RowsQuotaBalance?
    public let `conclusion`: RowsQuotaConclusion?
    public let `events`: [RowsDisplayEventCandidate]?
    private enum CodingKeys: String, CodingKey {
        case `from`
        case `state`
        case `available`
        case `payAsYouGo`
        case `readingUsable`
        case `order`
        case `limitingWindowId`
        case `tightestWindowId`
        case `cells`
        case `windows`
        case `availabilityNotice`
        case `headline`
        case `balance`
        case `conclusion`
        case `events`
    }
    public init(`from`: WireTimestamp? = nil, `state`: RowsQuotaState, `available`: Bool, `payAsYouGo`: Bool, `readingUsable`: Bool, `order`: String, `limitingWindowId`: String? = nil, `tightestWindowId`: String? = nil, `cells`: [RowsQuotaCell], `windows`: [RowsQuotaWindowDisplay], `availabilityNotice`: RowsQuotaAvailabilityNotice? = nil, `headline`: RowsQuotaHeadline? = nil, `balance`: RowsQuotaBalance? = nil, `conclusion`: RowsQuotaConclusion? = nil, `events`: [RowsDisplayEventCandidate]? = nil) throws {
        self.`from` = `from`
        self.`state` = `state`
        self.`available` = `available`
        self.`payAsYouGo` = `payAsYouGo`
        self.`readingUsable` = `readingUsable`
        self.`order` = `order`
        self.`limitingWindowId` = `limitingWindowId`
        self.`tightestWindowId` = `tightestWindowId`
        self.`cells` = `cells`
        self.`windows` = `windows`
        self.`availabilityNotice` = `availabilityNotice`
        self.`headline` = `headline`
        self.`balance` = `balance`
        self.`conclusion` = `conclusion`
        self.`events` = `events`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`from`), try c.decodeNil(forKey: .`from`) { throw WireDecodeError.invalidIdentity }
        self.`from` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`from`)
        self.`state` = try c.decode(RowsQuotaState.self, forKey: .`state`)
        self.`available` = try c.decode(Bool.self, forKey: .`available`)
        self.`payAsYouGo` = try c.decode(Bool.self, forKey: .`payAsYouGo`)
        self.`readingUsable` = try c.decode(Bool.self, forKey: .`readingUsable`)
        self.`order` = try c.decode(String.self, forKey: .`order`)
        if c.contains(.`limitingWindowId`), try c.decodeNil(forKey: .`limitingWindowId`) { throw WireDecodeError.invalidIdentity }
        self.`limitingWindowId` = try? c.decodeIfPresent(String.self, forKey: .`limitingWindowId`)
        if c.contains(.`tightestWindowId`), try c.decodeNil(forKey: .`tightestWindowId`) { throw WireDecodeError.invalidIdentity }
        self.`tightestWindowId` = try? c.decodeIfPresent(String.self, forKey: .`tightestWindowId`)
        self.`cells` = try c.decode([RowsQuotaCell].self, forKey: .`cells`)
        self.`windows` = try c.decode([RowsQuotaWindowDisplay].self, forKey: .`windows`)
        if c.contains(.`availabilityNotice`), try c.decodeNil(forKey: .`availabilityNotice`) { throw WireDecodeError.invalidIdentity }
        self.`availabilityNotice` = try? c.decodeIfPresent(RowsQuotaAvailabilityNotice.self, forKey: .`availabilityNotice`)
        if c.contains(.`headline`), try c.decodeNil(forKey: .`headline`) { throw WireDecodeError.invalidIdentity }
        self.`headline` = try? c.decodeIfPresent(RowsQuotaHeadline.self, forKey: .`headline`)
        if c.contains(.`balance`), try c.decodeNil(forKey: .`balance`) { throw WireDecodeError.invalidIdentity }
        self.`balance` = try? c.decodeIfPresent(RowsQuotaBalance.self, forKey: .`balance`)
        if c.contains(.`conclusion`), try c.decodeNil(forKey: .`conclusion`) { throw WireDecodeError.invalidIdentity }
        self.`conclusion` = try? c.decodeIfPresent(RowsQuotaConclusion.self, forKey: .`conclusion`)
        if c.contains(.`events`), try c.decodeNil(forKey: .`events`) { throw WireDecodeError.invalidIdentity }
        self.`events` = try? c.decodeIfPresent([RowsDisplayEventCandidate].self, forKey: .`events`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`from`, forKey: .`from`)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`available`, forKey: .`available`)
        try c.encode(`payAsYouGo`, forKey: .`payAsYouGo`)
        try c.encode(`readingUsable`, forKey: .`readingUsable`)
        try c.encode(`order`, forKey: .`order`)
        try c.encodeIfPresent(`limitingWindowId`, forKey: .`limitingWindowId`)
        try c.encodeIfPresent(`tightestWindowId`, forKey: .`tightestWindowId`)
        try c.encode(`cells`, forKey: .`cells`)
        try c.encode(`windows`, forKey: .`windows`)
        try c.encodeIfPresent(`availabilityNotice`, forKey: .`availabilityNotice`)
        try c.encodeIfPresent(`headline`, forKey: .`headline`)
        try c.encodeIfPresent(`balance`, forKey: .`balance`)
        try c.encodeIfPresent(`conclusion`, forKey: .`conclusion`)
        try c.encodeIfPresent(`events`, forKey: .`events`)
    }
    private func validate() throws {
    }
}

public struct RowsQuotaHeadline: Codable, Sendable {
    public let `windowId`: String
    public let `state`: RowsQuotaState
    public let `text`: RowsText
    private enum CodingKeys: String, CodingKey {
        case `windowId`
        case `state`
        case `text`
    }
    public init(`windowId`: String, `state`: RowsQuotaState, `text`: RowsText) throws {
        self.`windowId` = `windowId`
        self.`state` = `state`
        self.`text` = `text`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`windowId` = try c.decode(String.self, forKey: .`windowId`)
        self.`state` = try c.decode(RowsQuotaState.self, forKey: .`state`)
        self.`text` = try c.decode(RowsText.self, forKey: .`text`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`windowId`, forKey: .`windowId`)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`text`, forKey: .`text`)
    }
    private func validate() throws {
    }
}

public struct RowsQuotaSpan: Codable, Sendable {
    public let `count`: Int
    public let `unit`: RowsQuotaSpanUnit
    private enum CodingKeys: String, CodingKey {
        case `count`
        case `unit`
    }
    public init(`count`: Int, `unit`: RowsQuotaSpanUnit) throws {
        self.`count` = `count`
        self.`unit` = `unit`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`count` = try c.decode(Int.self, forKey: .`count`)
        self.`unit` = try c.decode(RowsQuotaSpanUnit.self, forKey: .`unit`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`count`, forKey: .`count`)
        try c.encode(`unit`, forKey: .`unit`)
    }
    private func validate() throws {
        guard `count` >= 1 else { throw WireDecodeError.invalidBound }
    }
}

public enum RowsQuotaSpanUnit: Codable, Sendable, Equatable {
    case `hours`
    case `days`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "hours": self = .`hours`
        case "days": self = .`days`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`hours`: return "hours"
        case .`days`: return "days"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsQuotaState: Codable, Sendable, Equatable {
    case `consent`
    case `failed`
    case `stale`
    case `usedUp`
    case `runsOut`
    case `normal`
    case `none`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "consent": self = .`consent`
        case "failed": self = .`failed`
        case "stale": self = .`stale`
        case "used_up": self = .`usedUp`
        case "runs_out": self = .`runsOut`
        case "normal": self = .`normal`
        case "none": self = .`none`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`consent`: return "consent"
        case .`failed`: return "failed"
        case .`stale`: return "stale"
        case .`usedUp`: return "used_up"
        case .`runsOut`: return "runs_out"
        case .`normal`: return "normal"
        case .`none`: return "none"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsQuotaWindowDisplay: Codable, Sendable {
    public let `id`: String
    public let `state`: RowsQuotaState
    public let `conclusion`: RowsQuotaConclusion?
    public let `runsOutAt`: WireTimestamp?
    private enum CodingKeys: String, CodingKey {
        case `id`
        case `state`
        case `conclusion`
        case `runsOutAt`
    }
    public init(`id`: String, `state`: RowsQuotaState, `conclusion`: RowsQuotaConclusion? = nil, `runsOutAt`: WireTimestamp? = nil) throws {
        self.`id` = `id`
        self.`state` = `state`
        self.`conclusion` = `conclusion`
        self.`runsOutAt` = `runsOutAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`id` = try c.decode(String.self, forKey: .`id`)
        self.`state` = try c.decode(RowsQuotaState.self, forKey: .`state`)
        if c.contains(.`conclusion`), try c.decodeNil(forKey: .`conclusion`) { throw WireDecodeError.invalidIdentity }
        self.`conclusion` = try? c.decodeIfPresent(RowsQuotaConclusion.self, forKey: .`conclusion`)
        if c.contains(.`runsOutAt`), try c.decodeNil(forKey: .`runsOutAt`) { throw WireDecodeError.invalidIdentity }
        self.`runsOutAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`runsOutAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`id`, forKey: .`id`)
        try c.encode(`state`, forKey: .`state`)
        try c.encodeIfPresent(`conclusion`, forKey: .`conclusion`)
        try c.encodeIfPresent(`runsOutAt`, forKey: .`runsOutAt`)
    }
    private func validate() throws {
        try WireValidation.identity(`id`)
    }
}

public struct RowsReason: Codable, Sendable {
    public let `code`: RowsCode
    public let `class`: RowsClass?
    public let `text`: RowsText
    public let `lastCause`: RowsCode?
    private enum CodingKeys: String, CodingKey {
        case `code`
        case `class`
        case `text`
        case `lastCause`
    }
    public init(`code`: RowsCode, `class`: RowsClass? = nil, `text`: RowsText, `lastCause`: RowsCode? = nil) throws {
        self.`code` = `code`
        self.`class` = `class`
        self.`text` = `text`
        self.`lastCause` = `lastCause`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`code` = try c.decode(RowsCode.self, forKey: .`code`)
        if c.contains(.`class`), try c.decodeNil(forKey: .`class`) { throw WireDecodeError.invalidIdentity }
        self.`class` = try? c.decodeIfPresent(RowsClass.self, forKey: .`class`)
        self.`text` = try c.decode(RowsText.self, forKey: .`text`)
        if c.contains(.`lastCause`), try c.decodeNil(forKey: .`lastCause`) { throw WireDecodeError.invalidIdentity }
        self.`lastCause` = try? c.decodeIfPresent(RowsCode.self, forKey: .`lastCause`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`code`, forKey: .`code`)
        try c.encodeIfPresent(`class`, forKey: .`class`)
        try c.encode(`text`, forKey: .`text`)
        try c.encodeIfPresent(`lastCause`, forKey: .`lastCause`)
    }
    private func validate() throws {
    }
}

public struct RowsResetArrival: Codable, Sendable {
    public let `subscriptionRef`: String
    public let `state`: RowsResetArrivalState
    public let `arrivedAt`: WireTimestamp?
    private enum CodingKeys: String, CodingKey {
        case `subscriptionRef`
        case `state`
        case `arrivedAt`
    }
    public init(`subscriptionRef`: String, `state`: RowsResetArrivalState, `arrivedAt`: WireTimestamp? = nil) throws {
        self.`subscriptionRef` = `subscriptionRef`
        self.`state` = `state`
        self.`arrivedAt` = `arrivedAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`subscriptionRef` = try c.decode(String.self, forKey: .`subscriptionRef`)
        self.`state` = try c.decode(RowsResetArrivalState.self, forKey: .`state`)
        if c.contains(.`arrivedAt`), try c.decodeNil(forKey: .`arrivedAt`) { throw WireDecodeError.invalidIdentity }
        self.`arrivedAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`arrivedAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`state`, forKey: .`state`)
        try c.encodeIfPresent(`arrivedAt`, forKey: .`arrivedAt`)
    }
    private func validate() throws {
        try WireValidation.reference(`subscriptionRef`)
    }
}

public enum RowsResetArrivalState: Codable, Sendable, Equatable {
    case `arrived`
    case `notArrived`
    case `cannotTell`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "arrived": self = .`arrived`
        case "not_arrived": self = .`notArrived`
        case "cannot_tell": self = .`cannotTell`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`arrived`: return "arrived"
        case .`notArrived`: return "not_arrived"
        case .`cannotTell`: return "cannot_tell"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsResetCardItem: Codable, Sendable {
    public let `id`: String
    public let `expiresAt`: WireTimestamp?
    private enum CodingKeys: String, CodingKey {
        case `id`
        case `expiresAt`
    }
    public init(`id`: String, `expiresAt`: WireTimestamp?) throws {
        self.`id` = `id`
        self.`expiresAt` = `expiresAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`id` = try c.decode(String.self, forKey: .`id`)
        guard c.contains(.`expiresAt`) else { throw WireDecodeError.invalidIdentity }
        self.`expiresAt` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`expiresAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`id`, forKey: .`id`)
        try c.encode(`expiresAt`, forKey: .`expiresAt`)
    }
    private func validate() throws {
        try WireValidation.identity(`id`)
        guard id.utf8.count == 64, id.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { throw WireDecodeError.invalidIdentity }
    }
}

public struct RowsResetCardSource: Codable, Sendable {
    public let `source`: RowsResetCardSourceKind
    public let `observedAt`: WireTimestamp
    private enum CodingKeys: String, CodingKey {
        case `source`
        case `observedAt`
    }
    public init(`source`: RowsResetCardSourceKind, `observedAt`: WireTimestamp) throws {
        self.`source` = `source`
        self.`observedAt` = `observedAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`source` = try c.decode(RowsResetCardSourceKind.self, forKey: .`source`)
        self.`observedAt` = try c.decode(WireTimestamp.self, forKey: .`observedAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`observedAt`, forKey: .`observedAt`)
    }
    private func validate() throws {
        guard `source`.isKnown else { throw WireDecodeError.invalidAuthorization }
    }
}

public enum RowsResetCardSourceKind: Codable, Sendable, Equatable {
    case `codexAccount`
    case `codexbar`
    case `claudeAccount`
    case `zcodeAccount`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "codex-account": self = .`codexAccount`
        case "codexbar": self = .`codexbar`
        case "claude-account": self = .`claudeAccount`
        case "zcode-account": self = .`zcodeAccount`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`codexAccount`: return "codex-account"
        case .`codexbar`: return "codexbar"
        case .`claudeAccount`: return "claude-account"
        case .`zcodeAccount`: return "zcode-account"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsResetCardState: Codable, Sendable, Equatable {
    case `knownUnknown`
    case `partial`
    case `complete`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "unknown": self = .`knownUnknown`
        case "partial": self = .`partial`
        case "complete": self = .`complete`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`knownUnknown`: return "unknown"
        case .`partial`: return "partial"
        case .`complete`: return "complete"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsResetCards: Codable, Sendable {
    public let `state`: RowsResetCardState
    public let `count`: Int?
    public let `earliestExpiresAt`: WireTimestamp?
    public let `items`: [RowsResetCardItem]?
    public let `truncated`: Bool
    public let `sources`: [RowsResetCardSource]
    private enum CodingKeys: String, CodingKey {
        case `state`
        case `count`
        case `earliestExpiresAt`
        case `items`
        case `truncated`
        case `sources`
    }
    public init(`state`: RowsResetCardState, `count`: Int?, `earliestExpiresAt`: WireTimestamp? = nil, `items`: [RowsResetCardItem]? = nil, `truncated`: Bool, `sources`: [RowsResetCardSource]) throws {
        self.`state` = `state`
        self.`count` = `count`
        self.`earliestExpiresAt` = `earliestExpiresAt`
        self.`items` = `items`
        self.`truncated` = `truncated`
        self.`sources` = `sources`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`state` = try c.decode(RowsResetCardState.self, forKey: .`state`)
        guard c.contains(.`count`) else { throw WireDecodeError.invalidIdentity }
        self.`count` = try c.decodeIfPresent(Int.self, forKey: .`count`)
        if c.contains(.`earliestExpiresAt`), try c.decodeNil(forKey: .`earliestExpiresAt`) { throw WireDecodeError.invalidIdentity }
        self.`earliestExpiresAt` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`earliestExpiresAt`)
        if c.contains(.`items`), try c.decodeNil(forKey: .`items`) { throw WireDecodeError.invalidIdentity }
        self.`items` = try c.decodeIfPresent([RowsResetCardItem].self, forKey: .`items`)
        self.`truncated` = try c.decode(Bool.self, forKey: .`truncated`)
        self.`sources` = try c.decode([RowsResetCardSource].self, forKey: .`sources`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`count`, forKey: .`count`)
        try c.encodeIfPresent(`earliestExpiresAt`, forKey: .`earliestExpiresAt`)
        try c.encodeIfPresent(`items`, forKey: .`items`)
        try c.encode(`truncated`, forKey: .`truncated`)
        try c.encode(`sources`, forKey: .`sources`)
    }
    private func validate() throws {
        guard `state`.isKnown else { throw WireDecodeError.invalidAuthorization }
        guard (items?.count ?? 0) <= 64, sources.count <= 16 else { throw WireDecodeError.invalidBound }
        if let count = count, !(0...10000).contains(count) { throw WireDecodeError.invalidBound }
    }
}

public struct RowsResetEvent: Codable, Sendable {
    public let `arrivals`: [RowsResetArrival]?
    public let `version`: Int
    public let `id`: String
    public let `provider`: String
    public let `rowId`: String
    public let `status`: RowsResetEventStatus
    public let `kind`: RowsResetEventKind?
    public let `confirmedAt`: WireTimestamp?
    public let `confirmedAtBasis`: RowsResetEventConfirmedAtBasis?
    public let `confirms`: String?
    public let `planIds`: [String]?
    public let `publishedAt`: WireTimestamp
    public let `schedule`: RowsResetSchedule?
    public let `expiresAt`: WireTimestamp
    public let `source`: RowsResetSource
    private enum CodingKeys: String, CodingKey {
        case `arrivals`
        case `version`
        case `id`
        case `provider`
        case `rowId`
        case `status`
        case `kind`
        case `confirmedAt`
        case `confirmedAtBasis`
        case `confirms`
        case `planIds`
        case `publishedAt`
        case `schedule`
        case `expiresAt`
        case `source`
    }
    public init(`arrivals`: [RowsResetArrival]? = nil, `version`: Int, `id`: String, `provider`: String, `rowId`: String, `status`: RowsResetEventStatus, `kind`: RowsResetEventKind? = nil, `confirmedAt`: WireTimestamp? = nil, `confirmedAtBasis`: RowsResetEventConfirmedAtBasis? = nil, `confirms`: String? = nil, `planIds`: [String]? = nil, `publishedAt`: WireTimestamp, `schedule`: RowsResetSchedule? = nil, `expiresAt`: WireTimestamp, `source`: RowsResetSource) throws {
        self.`arrivals` = `arrivals`
        self.`version` = `version`
        self.`id` = `id`
        self.`provider` = `provider`
        self.`rowId` = `rowId`
        self.`status` = `status`
        self.`kind` = `kind`
        self.`confirmedAt` = `confirmedAt`
        self.`confirmedAtBasis` = `confirmedAtBasis`
        self.`confirms` = `confirms`
        self.`planIds` = `planIds`
        self.`publishedAt` = `publishedAt`
        self.`schedule` = `schedule`
        self.`expiresAt` = `expiresAt`
        self.`source` = `source`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`arrivals`), try c.decodeNil(forKey: .`arrivals`) { throw WireDecodeError.invalidIdentity }
        self.`arrivals` = try? c.decodeIfPresent([RowsResetArrival].self, forKey: .`arrivals`)
        self.`version` = try c.decode(Int.self, forKey: .`version`)
        self.`id` = try c.decode(String.self, forKey: .`id`)
        self.`provider` = try c.decode(String.self, forKey: .`provider`)
        self.`rowId` = try c.decode(String.self, forKey: .`rowId`)
        self.`status` = try c.decode(RowsResetEventStatus.self, forKey: .`status`)
        self.`kind` = try? c.decodeIfPresent(RowsResetEventKind.self, forKey: .`kind`)
        self.`confirmedAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`confirmedAt`)
        self.`confirmedAtBasis` = try? c.decodeIfPresent(RowsResetEventConfirmedAtBasis.self, forKey: .`confirmedAtBasis`)
        self.`confirms` = try? c.decodeIfPresent(String.self, forKey: .`confirms`)
        self.`planIds` = try? c.decodeIfPresent([String].self, forKey: .`planIds`)
        self.`publishedAt` = try c.decode(WireTimestamp.self, forKey: .`publishedAt`)
        self.`schedule` = try? c.decodeIfPresent(RowsResetSchedule.self, forKey: .`schedule`)
        self.`expiresAt` = try c.decode(WireTimestamp.self, forKey: .`expiresAt`)
        self.`source` = try c.decode(RowsResetSource.self, forKey: .`source`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`arrivals`, forKey: .`arrivals`)
        try c.encode(`version`, forKey: .`version`)
        try c.encode(`id`, forKey: .`id`)
        try c.encode(`provider`, forKey: .`provider`)
        try c.encode(`rowId`, forKey: .`rowId`)
        try c.encode(`status`, forKey: .`status`)
        try c.encodeIfPresent(`kind`, forKey: .`kind`)
        try c.encodeIfPresent(`confirmedAt`, forKey: .`confirmedAt`)
        try c.encodeIfPresent(`confirmedAtBasis`, forKey: .`confirmedAtBasis`)
        try c.encodeIfPresent(`confirms`, forKey: .`confirms`)
        try c.encodeIfPresent(`planIds`, forKey: .`planIds`)
        try c.encode(`publishedAt`, forKey: .`publishedAt`)
        try c.encodeIfPresent(`schedule`, forKey: .`schedule`)
        try c.encode(`expiresAt`, forKey: .`expiresAt`)
        try c.encode(`source`, forKey: .`source`)
    }
    private func validate() throws {
        try WireValidation.identity(`id`)
        try WireValidation.identity(`provider`)
    }
}

public enum RowsResetEventConfirmedAtBasis: Codable, Sendable, Equatable {
    case `published`
    case `observed`
    case `firstSeen`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "published": self = .`published`
        case "observed": self = .`observed`
        case "firstSeen": self = .`firstSeen`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`published`: return "published"
        case .`observed`: return "observed"
        case .`firstSeen`: return "firstSeen"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsResetEventKind: Codable, Sendable, Equatable {
    case `resetCredit`
    case `directReset`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "reset_credit": self = .`resetCredit`
        case "direct_reset": self = .`directReset`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`resetCredit`: return "reset_credit"
        case .`directReset`: return "direct_reset"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsResetEventStatus: Codable, Sendable, Equatable {
    case `announced`
    case `confirmed`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "announced": self = .`announced`
        case "confirmed": self = .`confirmed`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`announced`: return "announced"
        case .`confirmed`: return "confirmed"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsResetLink: Codable, Sendable {
    public let `type`: String
    public let `url`: String
    private enum CodingKeys: String, CodingKey {
        case `type`
        case `url`
    }
    public init(`type`: String, `url`: String) throws {
        self.`type` = `type`
        self.`url` = `url`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`type` = try c.decode(String.self, forKey: .`type`)
        self.`url` = try c.decode(String.self, forKey: .`url`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`type`, forKey: .`type`)
        try c.encode(`url`, forKey: .`url`)
    }
    private func validate() throws {
    }
}

public enum RowsResetMode: Codable, Sendable, Equatable {
    case `fixed`
    case `rolling`
    case `knownUnknown`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "fixed": self = .`fixed`
        case "rolling": self = .`rolling`
        case "unknown": self = .`knownUnknown`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`fixed`: return "fixed"
        case .`rolling`: return "rolling"
        case .`knownUnknown`: return "unknown"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsResetSchedule: Codable, Sendable {
    public let `precision`: String
    public let `from`: WireTimestamp
    public let `through`: WireTimestamp
    private enum CodingKeys: String, CodingKey {
        case `precision`
        case `from`
        case `through`
    }
    public init(`precision`: String, `from`: WireTimestamp, `through`: WireTimestamp) throws {
        self.`precision` = `precision`
        self.`from` = `from`
        self.`through` = `through`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`precision` = try c.decode(String.self, forKey: .`precision`)
        self.`from` = try c.decode(WireTimestamp.self, forKey: .`from`)
        self.`through` = try c.decode(WireTimestamp.self, forKey: .`through`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`precision`, forKey: .`precision`)
        try c.encode(`from`, forKey: .`from`)
        try c.encode(`through`, forKey: .`through`)
    }
    private func validate() throws {
    }
}

public struct RowsResetSource: Codable, Sendable {
    public let `kind`: String
    public let `publicationId`: String
    public let `url`: String?
    public let `links`: [RowsResetLink]?
    private enum CodingKeys: String, CodingKey {
        case `kind`
        case `publicationId`
        case `url`
        case `links`
    }
    public init(`kind`: String, `publicationId`: String, `url`: String? = nil, `links`: [RowsResetLink]? = nil) throws {
        self.`kind` = `kind`
        self.`publicationId` = `publicationId`
        self.`url` = `url`
        self.`links` = `links`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`kind` = try c.decode(String.self, forKey: .`kind`)
        self.`publicationId` = try c.decode(String.self, forKey: .`publicationId`)
        self.`url` = try? c.decodeIfPresent(String.self, forKey: .`url`)
        self.`links` = try? c.decodeIfPresent([RowsResetLink].self, forKey: .`links`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`kind`, forKey: .`kind`)
        try c.encode(`publicationId`, forKey: .`publicationId`)
        try c.encodeIfPresent(`url`, forKey: .`url`)
        try c.encodeIfPresent(`links`, forKey: .`links`)
    }
    private func validate() throws {
        try WireValidation.identity(`publicationId`)
    }
}

public enum RowsRole: Codable, Sendable, Equatable {
    case `session`
    case `daily`
    case `weekly`
    case `monthly`
    case `other`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "session": self = .`session`
        case "daily": self = .`daily`
        case "weekly": self = .`weekly`
        case "monthly": self = .`monthly`
        case "other": self = .`other`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`session`: return "session"
        case .`daily`: return "daily"
        case .`weekly`: return "weekly"
        case .`monthly`: return "monthly"
        case .`other`: return "other"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsRoute: Codable, Sendable, Equatable {
    case `savedLoginApi`
    case `runtimeRpc`
    case `localLog`
    case `apiKeyApi`
    case `localSqlite`
    case `statusLine`
    case `browserSession`
    case `manual`
    case `knownUnknown`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "saved_login_api": self = .`savedLoginApi`
        case "runtime_rpc": self = .`runtimeRpc`
        case "local_log": self = .`localLog`
        case "api_key_api": self = .`apiKeyApi`
        case "local_sqlite": self = .`localSqlite`
        case "status_line": self = .`statusLine`
        case "browser_session": self = .`browserSession`
        case "manual": self = .`manual`
        case "unknown": self = .`knownUnknown`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`savedLoginApi`: return "saved_login_api"
        case .`runtimeRpc`: return "runtime_rpc"
        case .`localLog`: return "local_log"
        case .`apiKeyApi`: return "api_key_api"
        case .`localSqlite`: return "local_sqlite"
        case .`statusLine`: return "status_line"
        case .`browserSession`: return "browser_session"
        case .`manual`: return "manual"
        case .`knownUnknown`: return "unknown"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsRow: Codable, Sendable {
    public let `refreshNotBefore`: WireTimestamp?
    public let `id`: String
    public let `kind`: RowsKind
    public let `order`: Int
    public let `name`: RowsName
    public let `vendorKey`: String?
    public let `surfaces`: [RowsSurface]
    public let `consent`: RowsConsent
    public let `state`: RowsState
    public let `reason`: RowsReason
    public let `nextStep`: RowsNextStep?
    public let `accounts`: [RowsAccount]
    public let `expiresAt`: WireTimestamp?
    public let `stateAfterExpiry`: RowsExpiryState?
    public let `quotaDisplay`: [RowsQuotaDisplay]?
    public let `localUsage`: String?
    public let invalid: Bool
    private enum CodingKeys: String, CodingKey {
        case `refreshNotBefore`
        case `id`
        case `kind`
        case `order`
        case `name`
        case `vendorKey`
        case `surfaces`
        case `consent`
        case `state`
        case `reason`
        case `nextStep`
        case `accounts`
        case `expiresAt`
        case `stateAfterExpiry`
        case `quotaDisplay`
        case `localUsage`
    }
    public init(`refreshNotBefore`: WireTimestamp? = nil, `id`: String, `kind`: RowsKind, `order`: Int, `name`: RowsName, `vendorKey`: String? = nil, `surfaces`: [RowsSurface], `consent`: RowsConsent, `state`: RowsState, `reason`: RowsReason, `nextStep`: RowsNextStep? = nil, `accounts`: [RowsAccount], `expiresAt`: WireTimestamp? = nil, `stateAfterExpiry`: RowsExpiryState? = nil, `quotaDisplay`: [RowsQuotaDisplay]? = nil, `localUsage`: String? = nil) throws {
        self.`refreshNotBefore` = `refreshNotBefore`
        self.`id` = `id`
        self.`kind` = `kind`
        self.`order` = `order`
        self.`name` = `name`
        self.`vendorKey` = `vendorKey`
        self.`surfaces` = `surfaces`
        self.`consent` = `consent`
        self.`state` = `state`
        self.`reason` = `reason`
        self.`nextStep` = `nextStep`
        self.`accounts` = `accounts`
        self.`expiresAt` = `expiresAt`
        self.`stateAfterExpiry` = `stateAfterExpiry`
        self.`quotaDisplay` = `quotaDisplay`
        self.`localUsage` = `localUsage`
        self.invalid = false
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`refreshNotBefore` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`refreshNotBefore`)
        self.`id` = try c.decode(String.self, forKey: .`id`)
        self.`kind` = try c.decode(RowsKind.self, forKey: .`kind`)
        self.`order` = try c.decode(Int.self, forKey: .`order`)
        self.`name` = try c.decode(RowsName.self, forKey: .`name`)
        self.`vendorKey` = try? c.decodeIfPresent(String.self, forKey: .`vendorKey`)
        self.`surfaces` = try c.decode([RowsSurface].self, forKey: .`surfaces`)
        self.`consent` = try c.decode(RowsConsent.self, forKey: .`consent`)
        self.`state` = try c.decode(RowsState.self, forKey: .`state`)
        self.`reason` = try c.decode(RowsReason.self, forKey: .`reason`)
        self.`nextStep` = try? c.decodeIfPresent(RowsNextStep.self, forKey: .`nextStep`)
        self.`accounts` = try c.decode([RowsAccount].self, forKey: .`accounts`)
        self.`expiresAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`expiresAt`)
        self.`stateAfterExpiry` = try? c.decodeIfPresent(RowsExpiryState.self, forKey: .`stateAfterExpiry`)
        if c.contains(.`quotaDisplay`), try c.decodeNil(forKey: .`quotaDisplay`) { throw WireDecodeError.invalidIdentity }
        self.`quotaDisplay` = try? c.decodeIfPresent([RowsQuotaDisplay].self, forKey: .`quotaDisplay`)
        if c.contains(.`localUsage`), try c.decodeNil(forKey: .`localUsage`) { throw WireDecodeError.invalidIdentity }
        self.`localUsage` = try? c.decodeIfPresent(String.self, forKey: .`localUsage`)
        self.invalid = false
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`refreshNotBefore`, forKey: .`refreshNotBefore`)
        try c.encode(`id`, forKey: .`id`)
        try c.encode(`kind`, forKey: .`kind`)
        try c.encode(`order`, forKey: .`order`)
        try c.encode(`name`, forKey: .`name`)
        try c.encode(`vendorKey`, forKey: .`vendorKey`)
        try c.encode(`surfaces`, forKey: .`surfaces`)
        try c.encode(`consent`, forKey: .`consent`)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`reason`, forKey: .`reason`)
        try c.encode(`nextStep`, forKey: .`nextStep`)
        try c.encode(`accounts`, forKey: .`accounts`)
        try c.encode(`expiresAt`, forKey: .`expiresAt`)
        try c.encode(`stateAfterExpiry`, forKey: .`stateAfterExpiry`)
        try c.encodeIfPresent(`quotaDisplay`, forKey: .`quotaDisplay`)
        try c.encodeIfPresent(`localUsage`, forKey: .`localUsage`)
    }
    private func validate() throws {
        guard !invalid else { throw WireDecodeError.invalidRowEncoding }
        try WireValidation.identity(`id`)
        guard `kind`.isKnown else { throw WireDecodeError.invalidAuthorization }
        guard `consent`.isKnown else { throw WireDecodeError.invalidAuthorization }
        try WireValidation.identity(id)
        if kind.rawValue == "tool" { try WireValidation.toolID(id) }
        if kind.rawValue == "declared" && (!id.hasPrefix("declared:") || id.count <= 9) { throw WireDecodeError.invalidIdentity }
        if (["denied", "unset"].contains(consent.rawValue) || reason.code.rawValue == "cleanup_pending") && !accounts.isEmpty { throw WireDecodeError.invalidAuthorization }
    }
    fileprivate init(invalidID: String, invalidOrder: Int, invalidSurfaces: [RowsSurface]) throws {
        self.refreshNotBefore = nil
        self.id = invalidID
        self.kind = .unknown("invalid_row")
        self.order = invalidOrder
        self.name = try RowsName(en: "Unavailable reading", zh: "读数不可用")
        self.vendorKey = nil
        self.surfaces = invalidSurfaces
        self.consent = .unset
        self.state = .failed
        self.reason = try RowsReason(code: .unknown("invalid_row"), text: RowsText(en: "Reading unavailable", zh: "读数不可用"))
        self.nextStep = nil
        self.accounts = []
        self.expiresAt = nil
        self.stateAfterExpiry = nil
        self.quotaDisplay = nil
        self.localUsage = nil
        self.invalid = true
    }
}

public struct RowsRowsSummary: Codable, Sendable {
    public let `state`: RowsSummaryState
    public let `reason`: RowsReason
    public let `text`: RowsText
    public let `nextStep`: RowsNextStep?
    private enum CodingKeys: String, CodingKey {
        case `state`
        case `reason`
        case `text`
        case `nextStep`
    }
    public init(`state`: RowsSummaryState, `reason`: RowsReason, `text`: RowsText, `nextStep`: RowsNextStep? = nil) throws {
        self.`state` = `state`
        self.`reason` = `reason`
        self.`text` = `text`
        self.`nextStep` = `nextStep`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`state` = try c.decode(RowsSummaryState.self, forKey: .`state`)
        self.`reason` = try c.decode(RowsReason.self, forKey: .`reason`)
        self.`text` = try c.decode(RowsText.self, forKey: .`text`)
        self.`nextStep` = try? c.decodeIfPresent(RowsNextStep.self, forKey: .`nextStep`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`reason`, forKey: .`reason`)
        try c.encode(`text`, forKey: .`text`)
        try c.encode(`nextStep`, forKey: .`nextStep`)
    }
    private func validate() throws {
    }
}

public enum RowsSourceDetail: Codable, Sendable, Equatable {
    case `cli`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "cli": self = .`cli`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`cli`: return "cli"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsState: Codable, Sendable, Equatable {
    case `off`
    case `needsAction`
    case `needsConsent`
    case `pending`
    case `unsupported`
    case `needsKeychain`
    case `failed`
    case `empty`
    case `stale`
    case `fresh`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "off": self = .`off`
        case "needs_action": self = .`needsAction`
        case "needs_consent": self = .`needsConsent`
        case "pending": self = .`pending`
        case "unsupported": self = .`unsupported`
        case "needs_keychain": self = .`needsKeychain`
        case "failed": self = .`failed`
        case "empty": self = .`empty`
        case "stale": self = .`stale`
        case "fresh": self = .`fresh`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`off`: return "off"
        case .`needsAction`: return "needs_action"
        case .`needsConsent`: return "needs_consent"
        case .`pending`: return "pending"
        case .`unsupported`: return "unsupported"
        case .`needsKeychain`: return "needs_keychain"
        case .`failed`: return "failed"
        case .`empty`: return "empty"
        case .`stale`: return "stale"
        case .`fresh`: return "fresh"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsSummaryMessageKey: Codable, Sendable, Equatable {
    case `summaryReady`
    case `summaryConsentChanged`
    case `summaryReadersOff`
    case `summaryNoConsent`
    case `summaryNoQuota`
    case `summaryReading`
    case `summaryAction`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "summary.ready": self = .`summaryReady`
        case "summary.consentChanged": self = .`summaryConsentChanged`
        case "summary.readersOff": self = .`summaryReadersOff`
        case "summary.noConsent": self = .`summaryNoConsent`
        case "summary.noQuota": self = .`summaryNoQuota`
        case "summary.reading": self = .`summaryReading`
        case "summary.action": self = .`summaryAction`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`summaryReady`: return "summary.ready"
        case .`summaryConsentChanged`: return "summary.consentChanged"
        case .`summaryReadersOff`: return "summary.readersOff"
        case .`summaryNoConsent`: return "summary.noConsent"
        case .`summaryNoQuota`: return "summary.noQuota"
        case .`summaryReading`: return "summary.reading"
        case .`summaryAction`: return "summary.action"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsSummaryState: Codable, Sendable, Equatable {
    case `ok`
    case `readersOff`
    case `noConsent`
    case `empty`
    case `pending`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "ok": self = .`ok`
        case "readers_off": self = .`readersOff`
        case "no_consent": self = .`noConsent`
        case "empty": self = .`empty`
        case "pending": self = .`pending`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`ok`: return "ok"
        case .`readersOff`: return "readers_off"
        case .`noConsent`: return "no_consent"
        case .`empty`: return "empty"
        case .`pending`: return "pending"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsSurface: Codable, Sendable, Equatable {
    case `dock`
    case `menu`
    case `settings`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "dock": self = .`dock`
        case "menu": self = .`menu`
        case "settings": self = .`settings`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`dock`: return "dock"
        case .`menu`: return "menu"
        case .`settings`: return "settings"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsText: Codable, Sendable {
    public let `en`: String
    public let `zh`: String
    private enum CodingKeys: String, CodingKey {
        case `en`
        case `zh`
    }
    public init(`en`: String, `zh`: String) throws {
        self.`en` = `en`
        self.`zh` = `zh`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`en` = try c.decode(String.self, forKey: .`en`)
        self.`zh` = try c.decode(String.self, forKey: .`zh`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`en`, forKey: .`en`)
        try c.encode(`zh`, forKey: .`zh`)
    }
    private func validate() throws {
    }
}

public enum RowsTodayBindingBasis: Codable, Sendable, Equatable {
    case `sourceWideCurrentBinding`
    case `sessionBinding`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "source-wide-current-binding": self = .`sourceWideCurrentBinding`
        case "session-binding": self = .`sessionBinding`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`sourceWideCurrentBinding`: return "source-wide-current-binding"
        case .`sessionBinding`: return "session-binding"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum RowsValueState: Codable, Sendable, Equatable {
    case `current`
    case `retained`
    case `none`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "current": self = .`current`
        case "retained": self = .`retained`
        case "none": self = .`none`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`current`: return "current"
        case .`retained`: return "retained"
        case .`none`: return "none"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct RowsWidgetRefill: Codable, Sendable {
    public let `windowId`: String
    public let `at`: WireTimestamp
    public let `fromEmpty`: Bool?
    private enum CodingKeys: String, CodingKey {
        case `windowId`
        case `at`
        case `fromEmpty`
    }
    public init(`windowId`: String, `at`: WireTimestamp, `fromEmpty`: Bool? = nil) throws {
        self.`windowId` = `windowId`
        self.`at` = `at`
        self.`fromEmpty` = `fromEmpty`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`windowId` = try c.decode(String.self, forKey: .`windowId`)
        self.`at` = try c.decode(WireTimestamp.self, forKey: .`at`)
        if c.contains(.`fromEmpty`), try c.decodeNil(forKey: .`fromEmpty`) { throw WireDecodeError.invalidIdentity }
        self.`fromEmpty` = try? c.decodeIfPresent(Bool.self, forKey: .`fromEmpty`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`windowId`, forKey: .`windowId`)
        try c.encode(`at`, forKey: .`at`)
        try c.encodeIfPresent(`fromEmpty`, forKey: .`fromEmpty`)
    }
    private func validate() throws {
    }
}

public struct RowsWindow: Codable, Sendable {
    public let `source`: RowsWindowSource?
    public let `modelScope`: RowsModelScope?
    public let `id`: String
    public let `role`: RowsRole
    public let `durationSeconds`: Int64?
    public let `label`: RowsText
    public let `limitKey`: String
    public let `poolKey`: String
    public let `resetMode`: RowsResetMode
    public let `mcpRemaining`: Int64?
    public let `usedCredits`: Double?
    public let `remainingPercent`: Double?
    public let `resetsAt`: WireTimestamp?
    public let `expiresAt`: WireTimestamp?
    public let `observedAt`: WireTimestamp?
    public let `current`: Bool
    public let `validUntil`: WireTimestamp?
    public let `full`: Bool?
    public let `displayUntil`: WireTimestamp?
    public let `displayEnds`: RowsDisplayEnd?
    public let `nextChangeAt`: WireTimestamp?
    private enum CodingKeys: String, CodingKey {
        case `source`
        case `modelScope`
        case `id`
        case `role`
        case `durationSeconds`
        case `label`
        case `limitKey`
        case `poolKey`
        case `resetMode`
        case `mcpRemaining`
        case `usedCredits`
        case `remainingPercent`
        case `resetsAt`
        case `expiresAt`
        case `observedAt`
        case `current`
        case `validUntil`
        case `full`
        case `displayUntil`
        case `displayEnds`
        case `nextChangeAt`
    }
    public init(`source`: RowsWindowSource? = nil, `modelScope`: RowsModelScope? = nil, `id`: String, `role`: RowsRole, `durationSeconds`: Int64? = nil, `label`: RowsText, `limitKey`: String, `poolKey`: String, `resetMode`: RowsResetMode, `mcpRemaining`: Int64? = nil, `usedCredits`: Double? = nil, `remainingPercent`: Double? = nil, `resetsAt`: WireTimestamp? = nil, `expiresAt`: WireTimestamp? = nil, `observedAt`: WireTimestamp? = nil, `current`: Bool, `validUntil`: WireTimestamp? = nil, `full`: Bool? = nil, `displayUntil`: WireTimestamp? = nil, `displayEnds`: RowsDisplayEnd? = nil, `nextChangeAt`: WireTimestamp? = nil) throws {
        self.`source` = `source`
        self.`modelScope` = `modelScope`
        self.`id` = `id`
        self.`role` = `role`
        self.`durationSeconds` = `durationSeconds`
        self.`label` = `label`
        self.`limitKey` = `limitKey`
        self.`poolKey` = `poolKey`
        self.`resetMode` = `resetMode`
        self.`mcpRemaining` = `mcpRemaining`
        self.`usedCredits` = `usedCredits`
        self.`remainingPercent` = `remainingPercent`
        self.`resetsAt` = `resetsAt`
        self.`expiresAt` = `expiresAt`
        self.`observedAt` = `observedAt`
        self.`current` = `current`
        self.`validUntil` = `validUntil`
        self.`full` = `full`
        self.`displayUntil` = `displayUntil`
        self.`displayEnds` = `displayEnds`
        self.`nextChangeAt` = `nextChangeAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`source`), try c.decodeNil(forKey: .`source`) { throw WireDecodeError.invalidIdentity }
        self.`source` = try c.decodeIfPresent(RowsWindowSource.self, forKey: .`source`)
        if c.contains(.`modelScope`), try c.decodeNil(forKey: .`modelScope`) { throw WireDecodeError.invalidIdentity }
        self.`modelScope` = try c.decodeIfPresent(RowsModelScope.self, forKey: .`modelScope`)
        self.`id` = try c.decode(String.self, forKey: .`id`)
        self.`role` = try c.decode(RowsRole.self, forKey: .`role`)
        self.`durationSeconds` = try? c.decodeIfPresent(Int64.self, forKey: .`durationSeconds`)
        self.`label` = try c.decode(RowsText.self, forKey: .`label`)
        self.`limitKey` = try c.decode(String.self, forKey: .`limitKey`)
        self.`poolKey` = try c.decode(String.self, forKey: .`poolKey`)
        self.`resetMode` = try c.decode(RowsResetMode.self, forKey: .`resetMode`)
        self.`mcpRemaining` = try? c.decodeIfPresent(Int64.self, forKey: .`mcpRemaining`)
        self.`usedCredits` = try? c.decodeIfPresent(Double.self, forKey: .`usedCredits`)
        self.`remainingPercent` = try? c.decodeIfPresent(Double.self, forKey: .`remainingPercent`)
        do { self.`resetsAt` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`resetsAt`) }
        catch { throw WireDecodeError.invalidBound }
        if c.contains(.`expiresAt`), try c.decodeNil(forKey: .`expiresAt`) { throw WireDecodeError.invalidIdentity }
        self.`expiresAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`expiresAt`)
        self.`observedAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`observedAt`)
        self.`current` = try c.decode(Bool.self, forKey: .`current`)
        self.`validUntil` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`validUntil`)
        if c.contains(.`full`), try c.decodeNil(forKey: .`full`) { throw WireDecodeError.invalidIdentity }
        self.`full` = try? c.decodeIfPresent(Bool.self, forKey: .`full`)
        if c.contains(.`displayUntil`), try c.decodeNil(forKey: .`displayUntil`) { throw WireDecodeError.invalidIdentity }
        self.`displayUntil` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`displayUntil`)
        if c.contains(.`displayEnds`), try c.decodeNil(forKey: .`displayEnds`) { throw WireDecodeError.invalidIdentity }
        self.`displayEnds` = try? c.decodeIfPresent(RowsDisplayEnd.self, forKey: .`displayEnds`)
        if c.contains(.`nextChangeAt`), try c.decodeNil(forKey: .`nextChangeAt`) { throw WireDecodeError.invalidIdentity }
        self.`nextChangeAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`nextChangeAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`source`, forKey: .`source`)
        try c.encodeIfPresent(`modelScope`, forKey: .`modelScope`)
        try c.encode(`id`, forKey: .`id`)
        try c.encode(`role`, forKey: .`role`)
        try c.encode(`durationSeconds`, forKey: .`durationSeconds`)
        try c.encode(`label`, forKey: .`label`)
        try c.encode(`limitKey`, forKey: .`limitKey`)
        try c.encode(`poolKey`, forKey: .`poolKey`)
        try c.encode(`resetMode`, forKey: .`resetMode`)
        try c.encodeIfPresent(`mcpRemaining`, forKey: .`mcpRemaining`)
        try c.encodeIfPresent(`usedCredits`, forKey: .`usedCredits`)
        try c.encode(`remainingPercent`, forKey: .`remainingPercent`)
        try c.encode(`resetsAt`, forKey: .`resetsAt`)
        try c.encodeIfPresent(`expiresAt`, forKey: .`expiresAt`)
        try c.encode(`observedAt`, forKey: .`observedAt`)
        try c.encode(`current`, forKey: .`current`)
        try c.encode(`validUntil`, forKey: .`validUntil`)
        try c.encodeIfPresent(`full`, forKey: .`full`)
        try c.encodeIfPresent(`displayUntil`, forKey: .`displayUntil`)
        try c.encodeIfPresent(`displayEnds`, forKey: .`displayEnds`)
        try c.encodeIfPresent(`nextChangeAt`, forKey: .`nextChangeAt`)
    }
    private func validate() throws {
        try WireValidation.identity(`id`)
    }
}

public enum RowsWindowSource: Codable, Sendable, Equatable {
    case `localHistory`
    case `runtime`
    case `savedLogin`
    case `apiKey`
    case `other`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "local_history": self = .`localHistory`
        case "runtime": self = .`runtime`
        case "saved_login": self = .`savedLogin`
        case "api_key": self = .`apiKey`
        case "other": self = .`other`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`localHistory`: return "local_history"
        case .`runtime`: return "runtime"
        case .`savedLogin`: return "saved_login"
        case .`apiKey`: return "api_key"
        case .`other`: return "other"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireCancelParams: Codable, Sendable {
    public let `id`: WireRequestID
    private enum CodingKeys: String, CodingKey {
        case `id`
    }
    public init(`id`: WireRequestID) throws {
        self.`id` = `id`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`id` = try c.decode(WireRequestID.self, forKey: .`id`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`id`, forKey: .`id`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitAccount: Codable, Sendable {
    public let `tool`: String
    public let `account`: RowsAccount
    private enum CodingKeys: String, CodingKey {
        case `tool`
        case `account`
    }
    public init(`tool`: String, `account`: RowsAccount) throws {
        self.`tool` = `tool`
        self.`account` = `account`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`tool` = try c.decode(String.self, forKey: .`tool`)
        self.`account` = try c.decode(RowsAccount.self, forKey: .`account`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`tool`, forKey: .`tool`)
        try c.encode(`account`, forKey: .`account`)
    }
    private func validate() throws {
        try WireValidation.identity(`tool`)
    }
}

public struct WireCockpitAlert: Codable, Sendable {
    public let `source`: String
    public let `subscriptionRef`: String
    public let `windowId`: String
    public let `severity`: String
    public let `remainingPercent`: Double
    private enum CodingKeys: String, CodingKey {
        case `source`
        case `subscriptionRef`
        case `windowId`
        case `severity`
        case `remainingPercent`
    }
    public init(`source`: String, `subscriptionRef`: String, `windowId`: String, `severity`: String, `remainingPercent`: Double) throws {
        self.`source` = `source`
        self.`subscriptionRef` = `subscriptionRef`
        self.`windowId` = `windowId`
        self.`severity` = `severity`
        self.`remainingPercent` = `remainingPercent`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`subscriptionRef` = try c.decode(String.self, forKey: .`subscriptionRef`)
        self.`windowId` = try c.decode(String.self, forKey: .`windowId`)
        self.`severity` = try c.decode(String.self, forKey: .`severity`)
        self.`remainingPercent` = try c.decode(Double.self, forKey: .`remainingPercent`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`windowId`, forKey: .`windowId`)
        try c.encode(`severity`, forKey: .`severity`)
        try c.encode(`remainingPercent`, forKey: .`remainingPercent`)
    }
    private func validate() throws {
        try WireValidation.reference(`subscriptionRef`)
    }
}

public struct WireCockpitBackgroundReview: Codable, Sendable {
    public let `runs`: Int
    public let `tokens`: WireCockpitUsageTokens
    public let `share`: Double
    public let `costUsd`: Double?
    public let `costState`: WireCockpitCostState
    public let `model`: String?
    public let `modelApprox`: Bool
    public let `lastObservedAt`: WireTimestamp
    private enum CodingKeys: String, CodingKey {
        case `runs`
        case `tokens`
        case `share`
        case `costUsd`
        case `costState`
        case `model`
        case `modelApprox`
        case `lastObservedAt`
    }
    public init(`runs`: Int, `tokens`: WireCockpitUsageTokens, `share`: Double, `costUsd`: Double? = nil, `costState`: WireCockpitCostState, `model`: String? = nil, `modelApprox`: Bool, `lastObservedAt`: WireTimestamp) throws {
        self.`runs` = `runs`
        self.`tokens` = `tokens`
        self.`share` = `share`
        self.`costUsd` = `costUsd`
        self.`costState` = `costState`
        self.`model` = `model`
        self.`modelApprox` = `modelApprox`
        self.`lastObservedAt` = `lastObservedAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`runs` = try c.decode(Int.self, forKey: .`runs`)
        self.`tokens` = try c.decode(WireCockpitUsageTokens.self, forKey: .`tokens`)
        self.`share` = try c.decode(Double.self, forKey: .`share`)
        self.`costUsd` = try c.decodeIfPresent(Double.self, forKey: .`costUsd`)
        self.`costState` = try c.decode(WireCockpitCostState.self, forKey: .`costState`)
        self.`model` = try c.decodeIfPresent(String.self, forKey: .`model`)
        self.`modelApprox` = try c.decode(Bool.self, forKey: .`modelApprox`)
        self.`lastObservedAt` = try c.decode(WireTimestamp.self, forKey: .`lastObservedAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`runs`, forKey: .`runs`)
        try c.encode(`tokens`, forKey: .`tokens`)
        try c.encode(`share`, forKey: .`share`)
        try c.encode(`costUsd`, forKey: .`costUsd`)
        try c.encode(`costState`, forKey: .`costState`)
        try c.encode(`model`, forKey: .`model`)
        try c.encode(`modelApprox`, forKey: .`modelApprox`)
        try c.encode(`lastObservedAt`, forKey: .`lastObservedAt`)
    }
    private func validate() throws {
        guard `share` >= 0 else { throw WireDecodeError.invalidBound }
        guard `share` <= 1 else { throw WireDecodeError.invalidBound }
    }
}

public enum WireCockpitBindingReason: Codable, Sendable, Equatable {
    case `signedOutAtRead`
    case `twoAccounts`
    case `beforeCutoff`
    case `importedWithoutSession`
    case `appNotRunning`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "signed_out_at_read": self = .`signedOutAtRead`
        case "two_accounts": self = .`twoAccounts`
        case "before_cutoff": self = .`beforeCutoff`
        case "imported_without_session": self = .`importedWithoutSession`
        case "app_not_running": self = .`appNotRunning`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`signedOutAtRead`: return "signed_out_at_read"
        case .`twoAccounts`: return "two_accounts"
        case .`beforeCutoff`: return "before_cutoff"
        case .`importedWithoutSession`: return "imported_without_session"
        case .`appNotRunning`: return "app_not_running"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WireCockpitBindingState: Codable, Sendable, Equatable {
    case `bound`
    case `unbound`
    case `ambiguous`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "bound": self = .`bound`
        case "unbound": self = .`unbound`
        case "ambiguous": self = .`ambiguous`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`bound`: return "bound"
        case .`unbound`: return "unbound"
        case .`ambiguous`: return "ambiguous"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireCockpitComparisonModel: Codable, Sendable {
    public let `model`: String
    public let `modelDisplay`: String?
    public let `tokens`: Int64
    public let `current`: WireCockpitCurrentEffort?
    private enum CodingKeys: String, CodingKey {
        case `model`
        case `modelDisplay`
        case `tokens`
        case `current`
    }
    public init(`model`: String, `modelDisplay`: String? = nil, `tokens`: Int64, `current`: WireCockpitCurrentEffort? = nil) throws {
        self.`model` = `model`
        self.`modelDisplay` = `modelDisplay`
        self.`tokens` = `tokens`
        self.`current` = `current`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`model` = try c.decode(String.self, forKey: .`model`)
        if c.contains(.`modelDisplay`), try c.decodeNil(forKey: .`modelDisplay`) { throw WireDecodeError.invalidIdentity }
        self.`modelDisplay` = try c.decodeIfPresent(String.self, forKey: .`modelDisplay`)
        self.`tokens` = try c.decode(Int64.self, forKey: .`tokens`)
        self.`current` = try c.decodeIfPresent(WireCockpitCurrentEffort.self, forKey: .`current`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`model`, forKey: .`model`)
        try c.encodeIfPresent(`modelDisplay`, forKey: .`modelDisplay`)
        try c.encode(`tokens`, forKey: .`tokens`)
        try c.encode(`current`, forKey: .`current`)
    }
    private func validate() throws {
        guard `tokens` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitComparisonScope: Codable, Sendable {
    public let `scope`: String
    public let `models`: [WireCockpitComparisonModel]
    public let `otherModels`: Int
    public let `liveModels`: [WireCockpitComparisonModel]?
    private enum CodingKeys: String, CodingKey {
        case `scope`
        case `models`
        case `otherModels`
        case `liveModels`
    }
    public init(`scope`: String, `models`: [WireCockpitComparisonModel], `otherModels`: Int, `liveModels`: [WireCockpitComparisonModel]? = nil) throws {
        self.`scope` = `scope`
        self.`models` = `models`
        self.`otherModels` = `otherModels`
        self.`liveModels` = `liveModels`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`scope` = try c.decode(String.self, forKey: .`scope`)
        self.`models` = try c.decode([WireCockpitComparisonModel].self, forKey: .`models`)
        self.`otherModels` = try c.decode(Int.self, forKey: .`otherModels`)
        if c.contains(.`liveModels`), try c.decodeNil(forKey: .`liveModels`) { throw WireDecodeError.invalidIdentity }
        self.`liveModels` = try c.decodeIfPresent([WireCockpitComparisonModel].self, forKey: .`liveModels`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`scope`, forKey: .`scope`)
        try c.encode(`models`, forKey: .`models`)
        try c.encode(`otherModels`, forKey: .`otherModels`)
        try c.encodeIfPresent(`liveModels`, forKey: .`liveModels`)
    }
    private func validate() throws {
        try WireValidation.identity(`scope`)
        guard `otherModels` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitCost: Codable, Sendable {
    public let `basis`: String
    public let `currency`: String
    public let `pricesAsOf`: String?
    public let `publicationStale`: Bool?
    public let `daily`: [WireCockpitCostBucket]
    public let `hourly`: [WireCockpitCostBucket]
    public let `models`: WireCockpitCostModels
    private enum CodingKeys: String, CodingKey {
        case `basis`
        case `currency`
        case `pricesAsOf`
        case `publicationStale`
        case `daily`
        case `hourly`
        case `models`
    }
    public init(`basis`: String, `currency`: String, `pricesAsOf`: String? = nil, `publicationStale`: Bool? = nil, `daily`: [WireCockpitCostBucket], `hourly`: [WireCockpitCostBucket], `models`: WireCockpitCostModels) throws {
        self.`basis` = `basis`
        self.`currency` = `currency`
        self.`pricesAsOf` = `pricesAsOf`
        self.`publicationStale` = `publicationStale`
        self.`daily` = `daily`
        self.`hourly` = `hourly`
        self.`models` = `models`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`basis` = try c.decode(String.self, forKey: .`basis`)
        self.`currency` = try c.decode(String.self, forKey: .`currency`)
        self.`pricesAsOf` = try c.decodeIfPresent(String.self, forKey: .`pricesAsOf`)
        if c.contains(.`publicationStale`), try c.decodeNil(forKey: .`publicationStale`) { throw WireDecodeError.invalidIdentity }
        self.`publicationStale` = try c.decodeIfPresent(Bool.self, forKey: .`publicationStale`)
        self.`daily` = try c.decode([WireCockpitCostBucket].self, forKey: .`daily`)
        self.`hourly` = try c.decode([WireCockpitCostBucket].self, forKey: .`hourly`)
        self.`models` = try c.decode(WireCockpitCostModels.self, forKey: .`models`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`basis`, forKey: .`basis`)
        try c.encode(`currency`, forKey: .`currency`)
        try c.encode(`pricesAsOf`, forKey: .`pricesAsOf`)
        try c.encodeIfPresent(`publicationStale`, forKey: .`publicationStale`)
        try c.encode(`daily`, forKey: .`daily`)
        try c.encode(`hourly`, forKey: .`hourly`)
        try c.encode(`models`, forKey: .`models`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitCostBucket: Codable, Sendable {
    public let `at`: String
    public let `source`: String
    public let `estimatedUsd`: Double
    public let `pricedTokens`: Int64
    public let `unpricedTokens`: Int64
    public let `approximate`: Bool?
    private enum CodingKeys: String, CodingKey {
        case `at`
        case `source`
        case `estimatedUsd`
        case `pricedTokens`
        case `unpricedTokens`
        case `approximate`
    }
    public init(`at`: String, `source`: String, `estimatedUsd`: Double, `pricedTokens`: Int64, `unpricedTokens`: Int64, `approximate`: Bool? = nil) throws {
        self.`at` = `at`
        self.`source` = `source`
        self.`estimatedUsd` = `estimatedUsd`
        self.`pricedTokens` = `pricedTokens`
        self.`unpricedTokens` = `unpricedTokens`
        self.`approximate` = `approximate`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`at` = try c.decode(String.self, forKey: .`at`)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`estimatedUsd` = try c.decode(Double.self, forKey: .`estimatedUsd`)
        self.`pricedTokens` = try c.decode(Int64.self, forKey: .`pricedTokens`)
        self.`unpricedTokens` = try c.decode(Int64.self, forKey: .`unpricedTokens`)
        if c.contains(.`approximate`), try c.decodeNil(forKey: .`approximate`) { throw WireDecodeError.invalidIdentity }
        self.`approximate` = try c.decodeIfPresent(Bool.self, forKey: .`approximate`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`at`, forKey: .`at`)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`estimatedUsd`, forKey: .`estimatedUsd`)
        try c.encode(`pricedTokens`, forKey: .`pricedTokens`)
        try c.encode(`unpricedTokens`, forKey: .`unpricedTokens`)
        try c.encodeIfPresent(`approximate`, forKey: .`approximate`)
    }
    private func validate() throws {
        guard `estimatedUsd` >= 0 else { throw WireDecodeError.invalidBound }
        guard `pricedTokens` >= 0 else { throw WireDecodeError.invalidBound }
        guard `unpricedTokens` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitCostModels: Codable, Sendable {
    public let `today`: [WireCockpitModelCost]
    public let `recent7d`: [WireCockpitModelCost]
    public let `recent30d`: [WireCockpitModelCost]
    private enum CodingKeys: String, CodingKey {
        case `today`
        case `recent7d`
        case `recent30d`
    }
    public init(`today`: [WireCockpitModelCost], `recent7d`: [WireCockpitModelCost], `recent30d`: [WireCockpitModelCost]) throws {
        self.`today` = `today`
        self.`recent7d` = `recent7d`
        self.`recent30d` = `recent30d`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`today` = try c.decode([WireCockpitModelCost].self, forKey: .`today`)
        self.`recent7d` = try c.decode([WireCockpitModelCost].self, forKey: .`recent7d`)
        self.`recent30d` = try c.decode([WireCockpitModelCost].self, forKey: .`recent30d`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`today`, forKey: .`today`)
        try c.encode(`recent7d`, forKey: .`recent7d`)
        try c.encode(`recent30d`, forKey: .`recent30d`)
    }
    private func validate() throws {
    }
}

public enum WireCockpitCostState: Codable, Sendable, Equatable {
    case `priced`
    case `partial`
    case `unpriced`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "priced": self = .`priced`
        case "partial": self = .`partial`
        case "unpriced": self = .`unpriced`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`priced`: return "priced"
        case .`partial`: return "partial"
        case .`unpriced`: return "unpriced"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireCockpitCredits: Codable, Sendable {
    public let `balance`: Double?
    public let `observedAt`: WireTimestamp
    private enum CodingKeys: String, CodingKey {
        case `balance`
        case `observedAt`
    }
    public init(`balance`: Double? = nil, `observedAt`: WireTimestamp) throws {
        self.`balance` = `balance`
        self.`observedAt` = `observedAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`balance` = try c.decodeIfPresent(Double.self, forKey: .`balance`)
        self.`observedAt` = try c.decode(WireTimestamp.self, forKey: .`observedAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`balance`, forKey: .`balance`)
        try c.encode(`observedAt`, forKey: .`observedAt`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitCurrentEffort: Codable, Sendable {
    public let `effort`: String
    public let `basis`: String
    public let `source`: String
    public let `observedAt`: WireTimestamp
    private enum CodingKeys: String, CodingKey {
        case `effort`
        case `basis`
        case `source`
        case `observedAt`
    }
    public init(`effort`: String, `basis`: String, `source`: String, `observedAt`: WireTimestamp) throws {
        self.`effort` = `effort`
        self.`basis` = `basis`
        self.`source` = `source`
        self.`observedAt` = `observedAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`effort` = try c.decode(String.self, forKey: .`effort`)
        self.`basis` = try c.decode(String.self, forKey: .`basis`)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`observedAt` = try c.decode(WireTimestamp.self, forKey: .`observedAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`effort`, forKey: .`effort`)
        try c.encode(`basis`, forKey: .`basis`)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`observedAt`, forKey: .`observedAt`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitCycle: Codable, Sendable {
    public let `startedAt`: WireTimestamp
    public let `resetsAt`: WireTimestamp
    public let `points`: Double
    public let `hadDrop`: Bool
    public let `spent`: [WireCockpitCycleShare]
    private enum CodingKeys: String, CodingKey {
        case `startedAt`
        case `resetsAt`
        case `points`
        case `hadDrop`
        case `spent`
    }
    public init(`startedAt`: WireTimestamp, `resetsAt`: WireTimestamp, `points`: Double, `hadDrop`: Bool, `spent`: [WireCockpitCycleShare]) throws {
        self.`startedAt` = `startedAt`
        self.`resetsAt` = `resetsAt`
        self.`points` = `points`
        self.`hadDrop` = `hadDrop`
        self.`spent` = `spent`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`startedAt` = try c.decode(WireTimestamp.self, forKey: .`startedAt`)
        self.`resetsAt` = try c.decode(WireTimestamp.self, forKey: .`resetsAt`)
        self.`points` = try c.decode(Double.self, forKey: .`points`)
        self.`hadDrop` = try c.decode(Bool.self, forKey: .`hadDrop`)
        self.`spent` = try c.decode([WireCockpitCycleShare].self, forKey: .`spent`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`startedAt`, forKey: .`startedAt`)
        try c.encode(`resetsAt`, forKey: .`resetsAt`)
        try c.encode(`points`, forKey: .`points`)
        try c.encode(`hadDrop`, forKey: .`hadDrop`)
        try c.encode(`spent`, forKey: .`spent`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitCycleGroup: Codable, Sendable {
    public let `subscriptionRef`: String
    public let `kind`: String
    public let `attribution`: String
    public let `cycles`: [WireCockpitCycle]
    public let `pastQuotaWeeks`: WireCockpitPastQuotaWeeks?
    private enum CodingKeys: String, CodingKey {
        case `subscriptionRef`
        case `kind`
        case `attribution`
        case `cycles`
        case `pastQuotaWeeks`
    }
    public init(`subscriptionRef`: String, `kind`: String, `attribution`: String, `cycles`: [WireCockpitCycle], `pastQuotaWeeks`: WireCockpitPastQuotaWeeks? = nil) throws {
        self.`subscriptionRef` = `subscriptionRef`
        self.`kind` = `kind`
        self.`attribution` = `attribution`
        self.`cycles` = `cycles`
        self.`pastQuotaWeeks` = `pastQuotaWeeks`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`subscriptionRef` = try c.decode(String.self, forKey: .`subscriptionRef`)
        self.`kind` = try c.decode(String.self, forKey: .`kind`)
        self.`attribution` = try c.decode(String.self, forKey: .`attribution`)
        self.`cycles` = try c.decode([WireCockpitCycle].self, forKey: .`cycles`)
        if c.contains(.`pastQuotaWeeks`), try c.decodeNil(forKey: .`pastQuotaWeeks`) { throw WireDecodeError.invalidIdentity }
        self.`pastQuotaWeeks` = try c.decodeIfPresent(WireCockpitPastQuotaWeeks.self, forKey: .`pastQuotaWeeks`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`kind`, forKey: .`kind`)
        try c.encode(`attribution`, forKey: .`attribution`)
        try c.encode(`cycles`, forKey: .`cycles`)
        try c.encodeIfPresent(`pastQuotaWeeks`, forKey: .`pastQuotaWeeks`)
    }
    private func validate() throws {
        try WireValidation.reference(`subscriptionRef`)
    }
}

public struct WireCockpitCycleShare: Codable, Sendable {
    public let `model`: String?
    public let `effort`: String?
    public let `fast`: Bool
    public let `points`: Double
    private enum CodingKeys: String, CodingKey {
        case `model`
        case `effort`
        case `fast`
        case `points`
    }
    public init(`model`: String? = nil, `effort`: String? = nil, `fast`: Bool, `points`: Double) throws {
        self.`model` = `model`
        self.`effort` = `effort`
        self.`fast` = `fast`
        self.`points` = `points`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`model` = try c.decodeIfPresent(String.self, forKey: .`model`)
        self.`effort` = try c.decodeIfPresent(String.self, forKey: .`effort`)
        self.`fast` = try c.decode(Bool.self, forKey: .`fast`)
        self.`points` = try c.decode(Double.self, forKey: .`points`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`model`, forKey: .`model`)
        try c.encode(`effort`, forKey: .`effort`)
        try c.encode(`fast`, forKey: .`fast`)
        try c.encode(`points`, forKey: .`points`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitData: Codable, Sendable {
    public let `summaryMessage`: WireDisplayMessage?
    public let `calculatedOn`: String?
    public let `details`: WireCockpitDetails?
    public let `history`: WireCockpitHistory?
    public let `projection`: WireRowsProjection
    public let `subscriptions`: [WireCockpitSubscription]
    private enum CodingKeys: String, CodingKey {
        case `summaryMessage`
        case `calculatedOn`
        case `details`
        case `history`
        case `projection`
        case `subscriptions`
    }
    public init(`summaryMessage`: WireDisplayMessage? = nil, `calculatedOn`: String? = nil, `details`: WireCockpitDetails? = nil, `history`: WireCockpitHistory? = nil, `projection`: WireRowsProjection, `subscriptions`: [WireCockpitSubscription]) throws {
        self.`summaryMessage` = `summaryMessage`
        self.`calculatedOn` = `calculatedOn`
        self.`details` = `details`
        self.`history` = `history`
        self.`projection` = `projection`
        self.`subscriptions` = `subscriptions`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`summaryMessage`), try c.decodeNil(forKey: .`summaryMessage`) { throw WireDecodeError.invalidIdentity }
        self.`summaryMessage` = try c.decodeIfPresent(WireDisplayMessage.self, forKey: .`summaryMessage`)
        if c.contains(.`calculatedOn`), try c.decodeNil(forKey: .`calculatedOn`) { throw WireDecodeError.invalidIdentity }
        self.`calculatedOn` = try c.decodeIfPresent(String.self, forKey: .`calculatedOn`)
        self.`details` = try c.decodeIfPresent(WireCockpitDetails.self, forKey: .`details`)
        self.`history` = try c.decodeIfPresent(WireCockpitHistory.self, forKey: .`history`)
        self.`projection` = try c.decode(WireRowsProjection.self, forKey: .`projection`)
        self.`subscriptions` = try c.decode([WireCockpitSubscription].self, forKey: .`subscriptions`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`summaryMessage`, forKey: .`summaryMessage`)
        try c.encodeIfPresent(`calculatedOn`, forKey: .`calculatedOn`)
        try c.encodeIfPresent(`details`, forKey: .`details`)
        try c.encodeIfPresent(`history`, forKey: .`history`)
        try c.encode(`projection`, forKey: .`projection`)
        try c.encode(`subscriptions`, forKey: .`subscriptions`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitDetails: Codable, Sendable {
    public let `publicationState`: WirePublicationCacheState?
    public let `publication`: WireCockpitPublication?
    public let `version`: Int
    public let `sources`: [String]
    public let `subscriptions`: [WireCockpitSubscriptionDetails]
    public let `sessions`: [WireCockpitSession]
    public let `sessionCoverage`: String
    public let `resetEvents`: [RowsResetEvent]
    public let `alerts`: [WireCockpitAlert]
    public let `publishedModels`: [WireCockpitPublicationModel]?
    public let `planModels`: [WireCockpitPlanModels]?
    public let `forecasts`: [WireCockpitForecast]?
    public let `recentSessions`: [WireCockpitRecentSession]?
    public let `peaks`: [WireCockpitPeak]?
    public let `effortComparisons`: WireCockpitEffortComparisons?
    private enum CodingKeys: String, CodingKey {
        case `publicationState`
        case `publication`
        case `version`
        case `sources`
        case `subscriptions`
        case `sessions`
        case `sessionCoverage`
        case `resetEvents`
        case `alerts`
        case `publishedModels`
        case `planModels`
        case `forecasts`
        case `recentSessions`
        case `peaks`
        case `effortComparisons`
    }
    public init(`publicationState`: WirePublicationCacheState? = nil, `publication`: WireCockpitPublication? = nil, `version`: Int, `sources`: [String], `subscriptions`: [WireCockpitSubscriptionDetails], `sessions`: [WireCockpitSession], `sessionCoverage`: String, `resetEvents`: [RowsResetEvent], `alerts`: [WireCockpitAlert], `publishedModels`: [WireCockpitPublicationModel]? = nil, `planModels`: [WireCockpitPlanModels]? = nil, `forecasts`: [WireCockpitForecast]? = nil, `recentSessions`: [WireCockpitRecentSession]? = nil, `peaks`: [WireCockpitPeak]? = nil, `effortComparisons`: WireCockpitEffortComparisons? = nil) throws {
        self.`publicationState` = `publicationState`
        self.`publication` = `publication`
        self.`version` = `version`
        self.`sources` = `sources`
        self.`subscriptions` = `subscriptions`
        self.`sessions` = `sessions`
        self.`sessionCoverage` = `sessionCoverage`
        self.`resetEvents` = `resetEvents`
        self.`alerts` = `alerts`
        self.`publishedModels` = `publishedModels`
        self.`planModels` = `planModels`
        self.`forecasts` = `forecasts`
        self.`recentSessions` = `recentSessions`
        self.`peaks` = `peaks`
        self.`effortComparisons` = `effortComparisons`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`publicationState`), try c.decodeNil(forKey: .`publicationState`) { throw WireDecodeError.invalidIdentity }
        self.`publicationState` = try c.decodeIfPresent(WirePublicationCacheState.self, forKey: .`publicationState`)
        if c.contains(.`publication`), try c.decodeNil(forKey: .`publication`) { throw WireDecodeError.invalidIdentity }
        self.`publication` = try c.decodeIfPresent(WireCockpitPublication.self, forKey: .`publication`)
        self.`version` = try c.decode(Int.self, forKey: .`version`)
        self.`sources` = try c.decode([String].self, forKey: .`sources`)
        self.`subscriptions` = try c.decode([WireCockpitSubscriptionDetails].self, forKey: .`subscriptions`)
        self.`sessions` = try c.decode([WireCockpitSession].self, forKey: .`sessions`)
        self.`sessionCoverage` = try c.decode(String.self, forKey: .`sessionCoverage`)
        self.`resetEvents` = try c.decode([RowsResetEvent].self, forKey: .`resetEvents`)
        self.`alerts` = try c.decode([WireCockpitAlert].self, forKey: .`alerts`)
        if c.contains(.`publishedModels`), try c.decodeNil(forKey: .`publishedModels`) { throw WireDecodeError.invalidIdentity }
        self.`publishedModels` = try c.decodeIfPresent([WireCockpitPublicationModel].self, forKey: .`publishedModels`)
        if c.contains(.`planModels`), try c.decodeNil(forKey: .`planModels`) { throw WireDecodeError.invalidIdentity }
        self.`planModels` = try c.decodeIfPresent([WireCockpitPlanModels].self, forKey: .`planModels`)
        if c.contains(.`forecasts`), try c.decodeNil(forKey: .`forecasts`) { throw WireDecodeError.invalidIdentity }
        self.`forecasts` = try c.decodeIfPresent([WireCockpitForecast].self, forKey: .`forecasts`)
        if c.contains(.`recentSessions`), try c.decodeNil(forKey: .`recentSessions`) { throw WireDecodeError.invalidIdentity }
        self.`recentSessions` = try c.decodeIfPresent([WireCockpitRecentSession].self, forKey: .`recentSessions`)
        if c.contains(.`peaks`), try c.decodeNil(forKey: .`peaks`) { throw WireDecodeError.invalidIdentity }
        self.`peaks` = try c.decodeIfPresent([WireCockpitPeak].self, forKey: .`peaks`)
        if c.contains(.`effortComparisons`), try c.decodeNil(forKey: .`effortComparisons`) { throw WireDecodeError.invalidIdentity }
        self.`effortComparisons` = try c.decodeIfPresent(WireCockpitEffortComparisons.self, forKey: .`effortComparisons`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`publicationState`, forKey: .`publicationState`)
        try c.encodeIfPresent(`publication`, forKey: .`publication`)
        try c.encode(`version`, forKey: .`version`)
        try c.encode(`sources`, forKey: .`sources`)
        try c.encode(`subscriptions`, forKey: .`subscriptions`)
        try c.encode(`sessions`, forKey: .`sessions`)
        try c.encode(`sessionCoverage`, forKey: .`sessionCoverage`)
        try c.encode(`resetEvents`, forKey: .`resetEvents`)
        try c.encode(`alerts`, forKey: .`alerts`)
        try c.encodeIfPresent(`publishedModels`, forKey: .`publishedModels`)
        try c.encodeIfPresent(`planModels`, forKey: .`planModels`)
        try c.encodeIfPresent(`forecasts`, forKey: .`forecasts`)
        try c.encodeIfPresent(`recentSessions`, forKey: .`recentSessions`)
        try c.encodeIfPresent(`peaks`, forKey: .`peaks`)
        try c.encodeIfPresent(`effortComparisons`, forKey: .`effortComparisons`)
    }
    private func validate() throws {
        guard `version` >= 1 else { throw WireDecodeError.invalidBound }
        guard `version` <= 1 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitEarlierScore: Codable, Sendable {
    public let `version`: String
    public let `asOf`: String
    public let `ability`: Double
    public let `effort`: String?
    private enum CodingKeys: String, CodingKey {
        case `version`
        case `asOf`
        case `ability`
        case `effort`
    }
    public init(`version`: String, `asOf`: String, `ability`: Double, `effort`: String? = nil) throws {
        self.`version` = `version`
        self.`asOf` = `asOf`
        self.`ability` = `ability`
        self.`effort` = `effort`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`version` = try c.decode(String.self, forKey: .`version`)
        self.`asOf` = try c.decode(String.self, forKey: .`asOf`)
        self.`ability` = try c.decode(Double.self, forKey: .`ability`)
        self.`effort` = try c.decodeIfPresent(String.self, forKey: .`effort`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`version`, forKey: .`version`)
        try c.encode(`asOf`, forKey: .`asOf`)
        try c.encode(`ability`, forKey: .`ability`)
        try c.encode(`effort`, forKey: .`effort`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitEffortComparison: Codable, Sendable {
    public let `effort`: String
    public let `abilityBaseline`: Double?
    public let `abilityTarget`: Double?
    public let `abilityDelta`: Double?
    public let `abilityRelative`: Double?
    public let `abilityRatio`: Double?
    public let `abilityPercent`: Int?
    public let `costCurrent`: Double?
    public let `costTarget`: Double?
    public let `costRatio`: Double?
    public let `timeCurrent`: Double?
    public let `timeTarget`: Double?
    public let `speedRatio`: Double?
    private enum CodingKeys: String, CodingKey {
        case `effort`
        case `abilityBaseline`
        case `abilityTarget`
        case `abilityDelta`
        case `abilityRelative`
        case `abilityRatio`
        case `abilityPercent`
        case `costCurrent`
        case `costTarget`
        case `costRatio`
        case `timeCurrent`
        case `timeTarget`
        case `speedRatio`
    }
    public init(`effort`: String, `abilityBaseline`: Double? = nil, `abilityTarget`: Double? = nil, `abilityDelta`: Double? = nil, `abilityRelative`: Double? = nil, `abilityRatio`: Double? = nil, `abilityPercent`: Int? = nil, `costCurrent`: Double? = nil, `costTarget`: Double? = nil, `costRatio`: Double? = nil, `timeCurrent`: Double? = nil, `timeTarget`: Double? = nil, `speedRatio`: Double? = nil) throws {
        self.`effort` = `effort`
        self.`abilityBaseline` = `abilityBaseline`
        self.`abilityTarget` = `abilityTarget`
        self.`abilityDelta` = `abilityDelta`
        self.`abilityRelative` = `abilityRelative`
        self.`abilityRatio` = `abilityRatio`
        self.`abilityPercent` = `abilityPercent`
        self.`costCurrent` = `costCurrent`
        self.`costTarget` = `costTarget`
        self.`costRatio` = `costRatio`
        self.`timeCurrent` = `timeCurrent`
        self.`timeTarget` = `timeTarget`
        self.`speedRatio` = `speedRatio`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`effort` = try c.decode(String.self, forKey: .`effort`)
        self.`abilityBaseline` = try c.decodeIfPresent(Double.self, forKey: .`abilityBaseline`)
        self.`abilityTarget` = try c.decodeIfPresent(Double.self, forKey: .`abilityTarget`)
        self.`abilityDelta` = try c.decodeIfPresent(Double.self, forKey: .`abilityDelta`)
        self.`abilityRelative` = try c.decodeIfPresent(Double.self, forKey: .`abilityRelative`)
        if c.contains(.`abilityRatio`), try c.decodeNil(forKey: .`abilityRatio`) { throw WireDecodeError.invalidIdentity }
        self.`abilityRatio` = try c.decodeIfPresent(Double.self, forKey: .`abilityRatio`)
        self.`abilityPercent` = try c.decodeIfPresent(Int.self, forKey: .`abilityPercent`)
        self.`costCurrent` = try c.decodeIfPresent(Double.self, forKey: .`costCurrent`)
        self.`costTarget` = try c.decodeIfPresent(Double.self, forKey: .`costTarget`)
        self.`costRatio` = try c.decodeIfPresent(Double.self, forKey: .`costRatio`)
        self.`timeCurrent` = try c.decodeIfPresent(Double.self, forKey: .`timeCurrent`)
        self.`timeTarget` = try c.decodeIfPresent(Double.self, forKey: .`timeTarget`)
        self.`speedRatio` = try c.decodeIfPresent(Double.self, forKey: .`speedRatio`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`effort`, forKey: .`effort`)
        try c.encode(`abilityBaseline`, forKey: .`abilityBaseline`)
        try c.encode(`abilityTarget`, forKey: .`abilityTarget`)
        try c.encode(`abilityDelta`, forKey: .`abilityDelta`)
        try c.encode(`abilityRelative`, forKey: .`abilityRelative`)
        try c.encodeIfPresent(`abilityRatio`, forKey: .`abilityRatio`)
        try c.encode(`abilityPercent`, forKey: .`abilityPercent`)
        try c.encode(`costCurrent`, forKey: .`costCurrent`)
        try c.encode(`costTarget`, forKey: .`costTarget`)
        try c.encode(`costRatio`, forKey: .`costRatio`)
        try c.encode(`timeCurrent`, forKey: .`timeCurrent`)
        try c.encode(`timeTarget`, forKey: .`timeTarget`)
        try c.encode(`speedRatio`, forKey: .`speedRatio`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitEffortComparisons: Codable, Sendable {
    public let `publicationId`: String
    public let `today`: [WireCockpitComparisonScope]
    public let `recent7d`: [WireCockpitComparisonScope]
    public let `recent30d`: [WireCockpitComparisonScope]
    public let `ladders`: [WireCockpitEffortLadder]
    public let `fallbackLadders`: [WireCockpitEffortLadder]?
    public let `truncated`: Bool
    public let `hiddenSubscriptions`: [String]?
    private enum CodingKeys: String, CodingKey {
        case `publicationId`
        case `today`
        case `recent7d`
        case `recent30d`
        case `ladders`
        case `fallbackLadders`
        case `truncated`
        case `hiddenSubscriptions`
    }
    public init(`publicationId`: String, `today`: [WireCockpitComparisonScope], `recent7d`: [WireCockpitComparisonScope], `recent30d`: [WireCockpitComparisonScope], `ladders`: [WireCockpitEffortLadder], `fallbackLadders`: [WireCockpitEffortLadder]? = nil, `truncated`: Bool, `hiddenSubscriptions`: [String]? = nil) throws {
        self.`publicationId` = `publicationId`
        self.`today` = `today`
        self.`recent7d` = `recent7d`
        self.`recent30d` = `recent30d`
        self.`ladders` = `ladders`
        self.`fallbackLadders` = `fallbackLadders`
        self.`truncated` = `truncated`
        self.`hiddenSubscriptions` = `hiddenSubscriptions`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`publicationId` = try c.decode(String.self, forKey: .`publicationId`)
        self.`today` = try c.decode([WireCockpitComparisonScope].self, forKey: .`today`)
        self.`recent7d` = try c.decode([WireCockpitComparisonScope].self, forKey: .`recent7d`)
        self.`recent30d` = try c.decode([WireCockpitComparisonScope].self, forKey: .`recent30d`)
        self.`ladders` = try c.decode([WireCockpitEffortLadder].self, forKey: .`ladders`)
        if c.contains(.`fallbackLadders`), try c.decodeNil(forKey: .`fallbackLadders`) { throw WireDecodeError.invalidIdentity }
        self.`fallbackLadders` = try c.decodeIfPresent([WireCockpitEffortLadder].self, forKey: .`fallbackLadders`)
        self.`truncated` = try c.decode(Bool.self, forKey: .`truncated`)
        if c.contains(.`hiddenSubscriptions`), try c.decodeNil(forKey: .`hiddenSubscriptions`) { throw WireDecodeError.invalidIdentity }
        self.`hiddenSubscriptions` = try c.decodeIfPresent([String].self, forKey: .`hiddenSubscriptions`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`publicationId`, forKey: .`publicationId`)
        try c.encode(`today`, forKey: .`today`)
        try c.encode(`recent7d`, forKey: .`recent7d`)
        try c.encode(`recent30d`, forKey: .`recent30d`)
        try c.encode(`ladders`, forKey: .`ladders`)
        try c.encodeIfPresent(`fallbackLadders`, forKey: .`fallbackLadders`)
        try c.encode(`truncated`, forKey: .`truncated`)
        try c.encodeIfPresent(`hiddenSubscriptions`, forKey: .`hiddenSubscriptions`)
    }
    private func validate() throws {
        try WireValidation.identity(`publicationId`)
    }
}

public struct WireCockpitEffortLadder: Codable, Sendable {
    public let `model`: String
    public let `current`: String
    public let `baseline`: WireCockpitLadderBaseline?
    public let `efforts`: [String]
    public let `targets`: [WireCockpitEffortComparison]
    private enum CodingKeys: String, CodingKey {
        case `model`
        case `current`
        case `baseline`
        case `efforts`
        case `targets`
    }
    public init(`model`: String, `current`: String, `baseline`: WireCockpitLadderBaseline? = nil, `efforts`: [String], `targets`: [WireCockpitEffortComparison]) throws {
        self.`model` = `model`
        self.`current` = `current`
        self.`baseline` = `baseline`
        self.`efforts` = `efforts`
        self.`targets` = `targets`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`model` = try c.decode(String.self, forKey: .`model`)
        self.`current` = try c.decode(String.self, forKey: .`current`)
        if c.contains(.`baseline`), try c.decodeNil(forKey: .`baseline`) { throw WireDecodeError.invalidIdentity }
        self.`baseline` = try c.decodeIfPresent(WireCockpitLadderBaseline.self, forKey: .`baseline`)
        self.`efforts` = try c.decode([String].self, forKey: .`efforts`)
        self.`targets` = try c.decode([WireCockpitEffortComparison].self, forKey: .`targets`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`model`, forKey: .`model`)
        try c.encode(`current`, forKey: .`current`)
        try c.encodeIfPresent(`baseline`, forKey: .`baseline`)
        try c.encode(`efforts`, forKey: .`efforts`)
        try c.encode(`targets`, forKey: .`targets`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitEntityRanking: Codable, Sendable {
    public let `measure`: String
    public let `attribution`: String
    public let `recent7d`: WireCockpitEntityWindow
    public let `recent30d`: WireCockpitEntityWindow
    private enum CodingKeys: String, CodingKey {
        case `measure`
        case `attribution`
        case `recent7d`
        case `recent30d`
    }
    public init(`measure`: String, `attribution`: String, `recent7d`: WireCockpitEntityWindow, `recent30d`: WireCockpitEntityWindow) throws {
        self.`measure` = `measure`
        self.`attribution` = `attribution`
        self.`recent7d` = `recent7d`
        self.`recent30d` = `recent30d`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`measure` = try c.decode(String.self, forKey: .`measure`)
        self.`attribution` = try c.decode(String.self, forKey: .`attribution`)
        self.`recent7d` = try c.decode(WireCockpitEntityWindow.self, forKey: .`recent7d`)
        self.`recent30d` = try c.decode(WireCockpitEntityWindow.self, forKey: .`recent30d`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`measure`, forKey: .`measure`)
        try c.encode(`attribution`, forKey: .`attribution`)
        try c.encode(`recent7d`, forKey: .`recent7d`)
        try c.encode(`recent30d`, forKey: .`recent30d`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitEntityWindow: Codable, Sendable {
    public let `entities`: Int
    public let `totalObservedOutputTokens`: Int64
    public let `top`: [WireCockpitRankedEntity]
    private enum CodingKeys: String, CodingKey {
        case `entities`
        case `totalObservedOutputTokens`
        case `top`
    }
    public init(`entities`: Int, `totalObservedOutputTokens`: Int64, `top`: [WireCockpitRankedEntity]) throws {
        self.`entities` = `entities`
        self.`totalObservedOutputTokens` = `totalObservedOutputTokens`
        self.`top` = `top`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`entities` = try c.decode(Int.self, forKey: .`entities`)
        self.`totalObservedOutputTokens` = try c.decode(Int64.self, forKey: .`totalObservedOutputTokens`)
        self.`top` = try c.decode([WireCockpitRankedEntity].self, forKey: .`top`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`entities`, forKey: .`entities`)
        try c.encode(`totalObservedOutputTokens`, forKey: .`totalObservedOutputTokens`)
        try c.encode(`top`, forKey: .`top`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitForecast: Codable, Sendable {
    public let `source`: String
    public let `subscriptionRef`: String
    public let `windowId`: String
    public let `runsOutAt`: WireTimestamp?
    public let `pace`: WireForecastPace
    public let `basis`: WireForecastBasis
    public let `observedAt`: WireTimestamp
    private enum CodingKeys: String, CodingKey {
        case `source`
        case `subscriptionRef`
        case `windowId`
        case `runsOutAt`
        case `pace`
        case `basis`
        case `observedAt`
    }
    public init(`source`: String, `subscriptionRef`: String, `windowId`: String, `runsOutAt`: WireTimestamp? = nil, `pace`: WireForecastPace, `basis`: WireForecastBasis, `observedAt`: WireTimestamp) throws {
        self.`source` = `source`
        self.`subscriptionRef` = `subscriptionRef`
        self.`windowId` = `windowId`
        self.`runsOutAt` = `runsOutAt`
        self.`pace` = `pace`
        self.`basis` = `basis`
        self.`observedAt` = `observedAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`subscriptionRef` = try c.decode(String.self, forKey: .`subscriptionRef`)
        self.`windowId` = try c.decode(String.self, forKey: .`windowId`)
        self.`runsOutAt` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`runsOutAt`)
        self.`pace` = try c.decode(WireForecastPace.self, forKey: .`pace`)
        self.`basis` = try c.decode(WireForecastBasis.self, forKey: .`basis`)
        self.`observedAt` = try c.decode(WireTimestamp.self, forKey: .`observedAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`windowId`, forKey: .`windowId`)
        try c.encode(`runsOutAt`, forKey: .`runsOutAt`)
        try c.encode(`pace`, forKey: .`pace`)
        try c.encode(`basis`, forKey: .`basis`)
        try c.encode(`observedAt`, forKey: .`observedAt`)
    }
    private func validate() throws {
        try WireValidation.reference(`subscriptionRef`)
    }
}

public struct WireCockpitHistory: Codable, Sendable {
    public let `version`: Int
    public let `sources`: [String]
    public let `coverage`: String
    public let `recordingSince`: WireTimestamp?
    public let `subscriptions`: [WireCockpitSubscriptionHistory]
    public let `models`: WireCockpitEntityRanking
    public let `tools`: WireCockpitEntityRanking
    public let `dailyFrom`: String?
    public let `daily`: [WireCockpitSourceBucket]
    public let `hourly`: [WireCockpitSourceBucket]
    public let `projects`: WireCockpitProjectRanking
    public let `cycles`: [WireCockpitCycleGroup]
    public let `cost`: WireCockpitCost?
    public let `usage`: WireCockpitUsage?
    public let `providerHistory`: [WireCockpitProviderHistory]?
    public let `localCounts`: [WireCockpitLocalCountSource]?
    public let `quotaDays`: [WireCockpitQuotaDays]?
    private enum CodingKeys: String, CodingKey {
        case `version`
        case `sources`
        case `coverage`
        case `recordingSince`
        case `subscriptions`
        case `models`
        case `tools`
        case `dailyFrom`
        case `daily`
        case `hourly`
        case `projects`
        case `cycles`
        case `cost`
        case `usage`
        case `providerHistory`
        case `localCounts`
        case `quotaDays`
    }
    public init(`version`: Int, `sources`: [String], `coverage`: String, `recordingSince`: WireTimestamp? = nil, `subscriptions`: [WireCockpitSubscriptionHistory], `models`: WireCockpitEntityRanking, `tools`: WireCockpitEntityRanking, `dailyFrom`: String? = nil, `daily`: [WireCockpitSourceBucket], `hourly`: [WireCockpitSourceBucket], `projects`: WireCockpitProjectRanking, `cycles`: [WireCockpitCycleGroup], `cost`: WireCockpitCost? = nil, `usage`: WireCockpitUsage? = nil, `providerHistory`: [WireCockpitProviderHistory]? = nil, `localCounts`: [WireCockpitLocalCountSource]? = nil, `quotaDays`: [WireCockpitQuotaDays]? = nil) throws {
        self.`version` = `version`
        self.`sources` = `sources`
        self.`coverage` = `coverage`
        self.`recordingSince` = `recordingSince`
        self.`subscriptions` = `subscriptions`
        self.`models` = `models`
        self.`tools` = `tools`
        self.`dailyFrom` = `dailyFrom`
        self.`daily` = `daily`
        self.`hourly` = `hourly`
        self.`projects` = `projects`
        self.`cycles` = `cycles`
        self.`cost` = `cost`
        self.`usage` = `usage`
        self.`providerHistory` = `providerHistory`
        self.`localCounts` = `localCounts`
        self.`quotaDays` = `quotaDays`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`version` = try c.decode(Int.self, forKey: .`version`)
        self.`sources` = try c.decode([String].self, forKey: .`sources`)
        self.`coverage` = try c.decode(String.self, forKey: .`coverage`)
        self.`recordingSince` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`recordingSince`)
        self.`subscriptions` = try c.decode([WireCockpitSubscriptionHistory].self, forKey: .`subscriptions`)
        self.`models` = try c.decode(WireCockpitEntityRanking.self, forKey: .`models`)
        self.`tools` = try c.decode(WireCockpitEntityRanking.self, forKey: .`tools`)
        self.`dailyFrom` = try c.decodeIfPresent(String.self, forKey: .`dailyFrom`)
        self.`daily` = try c.decode([WireCockpitSourceBucket].self, forKey: .`daily`)
        self.`hourly` = try c.decode([WireCockpitSourceBucket].self, forKey: .`hourly`)
        self.`projects` = try c.decode(WireCockpitProjectRanking.self, forKey: .`projects`)
        self.`cycles` = try c.decode([WireCockpitCycleGroup].self, forKey: .`cycles`)
        if c.contains(.`cost`), try c.decodeNil(forKey: .`cost`) { throw WireDecodeError.invalidIdentity }
        self.`cost` = try c.decodeIfPresent(WireCockpitCost.self, forKey: .`cost`)
        if c.contains(.`usage`), try c.decodeNil(forKey: .`usage`) { throw WireDecodeError.invalidIdentity }
        self.`usage` = try c.decodeIfPresent(WireCockpitUsage.self, forKey: .`usage`)
        if c.contains(.`providerHistory`), try c.decodeNil(forKey: .`providerHistory`) { throw WireDecodeError.invalidIdentity }
        self.`providerHistory` = try c.decodeIfPresent([WireCockpitProviderHistory].self, forKey: .`providerHistory`)
        if c.contains(.`localCounts`), try c.decodeNil(forKey: .`localCounts`) { throw WireDecodeError.invalidIdentity }
        self.`localCounts` = try c.decodeIfPresent([WireCockpitLocalCountSource].self, forKey: .`localCounts`)
        if c.contains(.`quotaDays`), try c.decodeNil(forKey: .`quotaDays`) { throw WireDecodeError.invalidIdentity }
        self.`quotaDays` = try c.decodeIfPresent([WireCockpitQuotaDays].self, forKey: .`quotaDays`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`version`, forKey: .`version`)
        try c.encode(`sources`, forKey: .`sources`)
        try c.encode(`coverage`, forKey: .`coverage`)
        try c.encode(`recordingSince`, forKey: .`recordingSince`)
        try c.encode(`subscriptions`, forKey: .`subscriptions`)
        try c.encode(`models`, forKey: .`models`)
        try c.encode(`tools`, forKey: .`tools`)
        try c.encode(`dailyFrom`, forKey: .`dailyFrom`)
        try c.encode(`daily`, forKey: .`daily`)
        try c.encode(`hourly`, forKey: .`hourly`)
        try c.encode(`projects`, forKey: .`projects`)
        try c.encode(`cycles`, forKey: .`cycles`)
        try c.encodeIfPresent(`cost`, forKey: .`cost`)
        try c.encodeIfPresent(`usage`, forKey: .`usage`)
        try c.encodeIfPresent(`providerHistory`, forKey: .`providerHistory`)
        try c.encodeIfPresent(`localCounts`, forKey: .`localCounts`)
        try c.encodeIfPresent(`quotaDays`, forKey: .`quotaDays`)
    }
    private func validate() throws {
        guard `version` >= 1 else { throw WireDecodeError.invalidBound }
        guard `version` <= 1 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitHistorySums: Codable, Sendable {
    public let `totalTokens`: Int64?
    public let `reasoningTokens`: Int64?
    public let `inputTokens`: Int64?
    public let `outputTokens`: Int64
    public let `cacheReadTokens`: Int64?
    public let `cacheWriteTokens`: Int64?
    public let `cacheHitRatio`: Double?
    public let `generationTps`: Double?
    public let `observedRequests`: Int
    public let `eligibleRequests`: Int
    private enum CodingKeys: String, CodingKey {
        case `totalTokens`
        case `reasoningTokens`
        case `inputTokens`
        case `outputTokens`
        case `cacheReadTokens`
        case `cacheWriteTokens`
        case `cacheHitRatio`
        case `generationTps`
        case `observedRequests`
        case `eligibleRequests`
    }
    public init(`totalTokens`: Int64? = nil, `reasoningTokens`: Int64? = nil, `inputTokens`: Int64? = nil, `outputTokens`: Int64, `cacheReadTokens`: Int64? = nil, `cacheWriteTokens`: Int64? = nil, `cacheHitRatio`: Double? = nil, `generationTps`: Double? = nil, `observedRequests`: Int, `eligibleRequests`: Int) throws {
        self.`totalTokens` = `totalTokens`
        self.`reasoningTokens` = `reasoningTokens`
        self.`inputTokens` = `inputTokens`
        self.`outputTokens` = `outputTokens`
        self.`cacheReadTokens` = `cacheReadTokens`
        self.`cacheWriteTokens` = `cacheWriteTokens`
        self.`cacheHitRatio` = `cacheHitRatio`
        self.`generationTps` = `generationTps`
        self.`observedRequests` = `observedRequests`
        self.`eligibleRequests` = `eligibleRequests`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`totalTokens`), try c.decodeNil(forKey: .`totalTokens`) { throw WireDecodeError.invalidIdentity }
        self.`totalTokens` = try c.decodeIfPresent(Int64.self, forKey: .`totalTokens`)
        if c.contains(.`reasoningTokens`), try c.decodeNil(forKey: .`reasoningTokens`) { throw WireDecodeError.invalidIdentity }
        self.`reasoningTokens` = try c.decodeIfPresent(Int64.self, forKey: .`reasoningTokens`)
        self.`inputTokens` = try c.decodeIfPresent(Int64.self, forKey: .`inputTokens`)
        self.`outputTokens` = try c.decode(Int64.self, forKey: .`outputTokens`)
        self.`cacheReadTokens` = try c.decodeIfPresent(Int64.self, forKey: .`cacheReadTokens`)
        self.`cacheWriteTokens` = try c.decodeIfPresent(Int64.self, forKey: .`cacheWriteTokens`)
        self.`cacheHitRatio` = try c.decodeIfPresent(Double.self, forKey: .`cacheHitRatio`)
        self.`generationTps` = try c.decodeIfPresent(Double.self, forKey: .`generationTps`)
        self.`observedRequests` = try c.decode(Int.self, forKey: .`observedRequests`)
        self.`eligibleRequests` = try c.decode(Int.self, forKey: .`eligibleRequests`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`totalTokens`, forKey: .`totalTokens`)
        try c.encodeIfPresent(`reasoningTokens`, forKey: .`reasoningTokens`)
        try c.encode(`inputTokens`, forKey: .`inputTokens`)
        try c.encode(`outputTokens`, forKey: .`outputTokens`)
        try c.encode(`cacheReadTokens`, forKey: .`cacheReadTokens`)
        try c.encode(`cacheWriteTokens`, forKey: .`cacheWriteTokens`)
        try c.encode(`cacheHitRatio`, forKey: .`cacheHitRatio`)
        try c.encode(`generationTps`, forKey: .`generationTps`)
        try c.encode(`observedRequests`, forKey: .`observedRequests`)
        try c.encode(`eligibleRequests`, forKey: .`eligibleRequests`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitLadderBaseline: Codable, Sendable {
    public let `effort`: String
    public let `basis`: String
    private enum CodingKeys: String, CodingKey {
        case `effort`
        case `basis`
    }
    public init(`effort`: String, `basis`: String) throws {
        self.`effort` = `effort`
        self.`basis` = `basis`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`effort` = try c.decode(String.self, forKey: .`effort`)
        self.`basis` = try c.decode(String.self, forKey: .`basis`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`effort`, forKey: .`effort`)
        try c.encode(`basis`, forKey: .`basis`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitLastModel: Codable, Sendable {
    public let `model`: String?
    public let `modelDisplay`: String?
    public let `approx`: Bool?
    public let `effort`: String?
    public let `fast`: Bool?
    private enum CodingKeys: String, CodingKey {
        case `model`
        case `modelDisplay`
        case `approx`
        case `effort`
        case `fast`
    }
    public init(`model`: String? = nil, `modelDisplay`: String? = nil, `approx`: Bool? = nil, `effort`: String? = nil, `fast`: Bool? = nil) throws {
        self.`model` = `model`
        self.`modelDisplay` = `modelDisplay`
        self.`approx` = `approx`
        self.`effort` = `effort`
        self.`fast` = `fast`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`model`), try c.decodeNil(forKey: .`model`) { throw WireDecodeError.invalidIdentity }
        self.`model` = try c.decodeIfPresent(String.self, forKey: .`model`)
        if c.contains(.`modelDisplay`), try c.decodeNil(forKey: .`modelDisplay`) { throw WireDecodeError.invalidIdentity }
        self.`modelDisplay` = try c.decodeIfPresent(String.self, forKey: .`modelDisplay`)
        if c.contains(.`approx`), try c.decodeNil(forKey: .`approx`) { throw WireDecodeError.invalidIdentity }
        self.`approx` = try c.decodeIfPresent(Bool.self, forKey: .`approx`)
        if c.contains(.`effort`), try c.decodeNil(forKey: .`effort`) { throw WireDecodeError.invalidIdentity }
        self.`effort` = try c.decodeIfPresent(String.self, forKey: .`effort`)
        if c.contains(.`fast`), try c.decodeNil(forKey: .`fast`) { throw WireDecodeError.invalidIdentity }
        self.`fast` = try c.decodeIfPresent(Bool.self, forKey: .`fast`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`model`, forKey: .`model`)
        try c.encodeIfPresent(`modelDisplay`, forKey: .`modelDisplay`)
        try c.encodeIfPresent(`approx`, forKey: .`approx`)
        try c.encodeIfPresent(`effort`, forKey: .`effort`)
        try c.encodeIfPresent(`fast`, forKey: .`fast`)
    }
    private func validate() throws {
        guard model != nil || modelDisplay != nil else { throw WireDecodeError.invalidIdentity }
    }
}

public struct WireCockpitLocalCountModel: Codable, Sendable {
    public let `model`: String
    public let `tokens`: Int64
    private enum CodingKeys: String, CodingKey {
        case `model`
        case `tokens`
    }
    public init(`model`: String, `tokens`: Int64) throws {
        self.`model` = `model`
        self.`tokens` = `tokens`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`model` = try c.decode(String.self, forKey: .`model`)
        self.`tokens` = try c.decode(Int64.self, forKey: .`tokens`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`model`, forKey: .`model`)
        try c.encode(`tokens`, forKey: .`tokens`)
    }
    private func validate() throws {
        guard `tokens` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitLocalCountSource: Codable, Sendable {
    public let `source`: String
    public let `subscriptionRef`: String?
    public let `availability`: String
    public let `today`: WireCockpitLocalCountWindow
    public let `recent7d`: WireCockpitLocalCountWindow
    public let `recent30d`: WireCockpitLocalCountWindow
    private enum CodingKeys: String, CodingKey {
        case `source`
        case `subscriptionRef`
        case `availability`
        case `today`
        case `recent7d`
        case `recent30d`
    }
    public init(`source`: String, `subscriptionRef`: String? = nil, `availability`: String, `today`: WireCockpitLocalCountWindow, `recent7d`: WireCockpitLocalCountWindow, `recent30d`: WireCockpitLocalCountWindow) throws {
        self.`source` = `source`
        self.`subscriptionRef` = `subscriptionRef`
        self.`availability` = `availability`
        self.`today` = `today`
        self.`recent7d` = `recent7d`
        self.`recent30d` = `recent30d`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`subscriptionRef` = try c.decodeIfPresent(String.self, forKey: .`subscriptionRef`)
        self.`availability` = try c.decode(String.self, forKey: .`availability`)
        self.`today` = try c.decode(WireCockpitLocalCountWindow.self, forKey: .`today`)
        self.`recent7d` = try c.decode(WireCockpitLocalCountWindow.self, forKey: .`recent7d`)
        self.`recent30d` = try c.decode(WireCockpitLocalCountWindow.self, forKey: .`recent30d`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`availability`, forKey: .`availability`)
        try c.encode(`today`, forKey: .`today`)
        try c.encode(`recent7d`, forKey: .`recent7d`)
        try c.encode(`recent30d`, forKey: .`recent30d`)
    }
    private func validate() throws {
        if let value = `subscriptionRef` { try WireValidation.reference(value) }
    }
}

public struct WireCockpitLocalCountWindow: Codable, Sendable {
    public let `measure`: String
    public let `tokens`: Int64?
    public let `models`: [WireCockpitLocalCountModel]
    private enum CodingKeys: String, CodingKey {
        case `measure`
        case `tokens`
        case `models`
    }
    public init(`measure`: String, `tokens`: Int64? = nil, `models`: [WireCockpitLocalCountModel]) throws {
        self.`measure` = `measure`
        self.`tokens` = `tokens`
        self.`models` = `models`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`measure` = try c.decode(String.self, forKey: .`measure`)
        self.`tokens` = try c.decodeIfPresent(Int64.self, forKey: .`tokens`)
        self.`models` = try c.decode([WireCockpitLocalCountModel].self, forKey: .`models`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`measure`, forKey: .`measure`)
        try c.encode(`tokens`, forKey: .`tokens`)
        try c.encode(`models`, forKey: .`models`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitMainModel: Codable, Sendable {
    public let `model`: String
    public let `name`: String
    public let `effort`: String?
    public let `recommended`: Bool
    public let `sessionCount`: Int
    public let `totalTokens`: Int64
    public let `windowSessionCount`: Int
    public let `tokenSessionCount`: Int
    public let `basis`: String
    public let `coverage`: String
    public let `validUntil`: WireTimestamp
    private enum CodingKeys: String, CodingKey {
        case `model`
        case `name`
        case `effort`
        case `recommended`
        case `sessionCount`
        case `totalTokens`
        case `windowSessionCount`
        case `tokenSessionCount`
        case `basis`
        case `coverage`
        case `validUntil`
    }
    public init(`model`: String, `name`: String, `effort`: String? = nil, `recommended`: Bool, `sessionCount`: Int, `totalTokens`: Int64, `windowSessionCount`: Int, `tokenSessionCount`: Int, `basis`: String, `coverage`: String, `validUntil`: WireTimestamp) throws {
        self.`model` = `model`
        self.`name` = `name`
        self.`effort` = `effort`
        self.`recommended` = `recommended`
        self.`sessionCount` = `sessionCount`
        self.`totalTokens` = `totalTokens`
        self.`windowSessionCount` = `windowSessionCount`
        self.`tokenSessionCount` = `tokenSessionCount`
        self.`basis` = `basis`
        self.`coverage` = `coverage`
        self.`validUntil` = `validUntil`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`model` = try c.decode(String.self, forKey: .`model`)
        self.`name` = try c.decode(String.self, forKey: .`name`)
        self.`effort` = try c.decodeIfPresent(String.self, forKey: .`effort`)
        self.`recommended` = try c.decode(Bool.self, forKey: .`recommended`)
        self.`sessionCount` = try c.decode(Int.self, forKey: .`sessionCount`)
        self.`totalTokens` = try c.decode(Int64.self, forKey: .`totalTokens`)
        self.`windowSessionCount` = try c.decode(Int.self, forKey: .`windowSessionCount`)
        self.`tokenSessionCount` = try c.decode(Int.self, forKey: .`tokenSessionCount`)
        self.`basis` = try c.decode(String.self, forKey: .`basis`)
        self.`coverage` = try c.decode(String.self, forKey: .`coverage`)
        self.`validUntil` = try c.decode(WireTimestamp.self, forKey: .`validUntil`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`model`, forKey: .`model`)
        try c.encode(`name`, forKey: .`name`)
        try c.encode(`effort`, forKey: .`effort`)
        try c.encode(`recommended`, forKey: .`recommended`)
        try c.encode(`sessionCount`, forKey: .`sessionCount`)
        try c.encode(`totalTokens`, forKey: .`totalTokens`)
        try c.encode(`windowSessionCount`, forKey: .`windowSessionCount`)
        try c.encode(`tokenSessionCount`, forKey: .`tokenSessionCount`)
        try c.encode(`basis`, forKey: .`basis`)
        try c.encode(`coverage`, forKey: .`coverage`)
        try c.encode(`validUntil`, forKey: .`validUntil`)
    }
    private func validate() throws {
        guard `sessionCount` >= 1 else { throw WireDecodeError.invalidBound }
        guard `totalTokens` >= 1 else { throw WireDecodeError.invalidBound }
        guard `windowSessionCount` >= 1 else { throw WireDecodeError.invalidBound }
        guard `tokenSessionCount` >= 1 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitModelCost: Codable, Sendable {
    public let `trend`: [Int64]?
    public let `model`: String
    public let `source`: String
    public let `estimatedUsd`: Double?
    public let `pricedTokens`: Int64
    public let `unpricedTokens`: Int64
    public let `approximate`: Bool?
    private enum CodingKeys: String, CodingKey {
        case `trend`
        case `model`
        case `source`
        case `estimatedUsd`
        case `pricedTokens`
        case `unpricedTokens`
        case `approximate`
    }
    public init(`trend`: [Int64]? = nil, `model`: String, `source`: String, `estimatedUsd`: Double? = nil, `pricedTokens`: Int64, `unpricedTokens`: Int64, `approximate`: Bool? = nil) throws {
        self.`trend` = `trend`
        self.`model` = `model`
        self.`source` = `source`
        self.`estimatedUsd` = `estimatedUsd`
        self.`pricedTokens` = `pricedTokens`
        self.`unpricedTokens` = `unpricedTokens`
        self.`approximate` = `approximate`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`trend`), try c.decodeNil(forKey: .`trend`) { throw WireDecodeError.invalidIdentity }
        self.`trend` = try c.decodeIfPresent([Int64].self, forKey: .`trend`)
        self.`model` = try c.decode(String.self, forKey: .`model`)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`estimatedUsd` = try c.decodeIfPresent(Double.self, forKey: .`estimatedUsd`)
        self.`pricedTokens` = try c.decode(Int64.self, forKey: .`pricedTokens`)
        self.`unpricedTokens` = try c.decode(Int64.self, forKey: .`unpricedTokens`)
        if c.contains(.`approximate`), try c.decodeNil(forKey: .`approximate`) { throw WireDecodeError.invalidIdentity }
        self.`approximate` = try c.decodeIfPresent(Bool.self, forKey: .`approximate`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`trend`, forKey: .`trend`)
        try c.encode(`model`, forKey: .`model`)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`estimatedUsd`, forKey: .`estimatedUsd`)
        try c.encode(`pricedTokens`, forKey: .`pricedTokens`)
        try c.encode(`unpricedTokens`, forKey: .`unpricedTokens`)
        try c.encodeIfPresent(`approximate`, forKey: .`approximate`)
    }
    private func validate() throws {
        guard `pricedTokens` >= 0 else { throw WireDecodeError.invalidBound }
        guard `unpricedTokens` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitPastQuotaWeeks: Codable, Sendable {
    public let `state`: String
    public let `counted`: Int
    public let `ranOut`: Int
    public let `lasted`: Int
    public let `averageLeft`: Int?
    private enum CodingKeys: String, CodingKey {
        case `state`
        case `counted`
        case `ranOut`
        case `lasted`
        case `averageLeft`
    }
    public init(`state`: String, `counted`: Int, `ranOut`: Int, `lasted`: Int, `averageLeft`: Int? = nil) throws {
        self.`state` = `state`
        self.`counted` = `counted`
        self.`ranOut` = `ranOut`
        self.`lasted` = `lasted`
        self.`averageLeft` = `averageLeft`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`state` = try c.decode(String.self, forKey: .`state`)
        self.`counted` = try c.decode(Int.self, forKey: .`counted`)
        self.`ranOut` = try c.decode(Int.self, forKey: .`ranOut`)
        self.`lasted` = try c.decode(Int.self, forKey: .`lasted`)
        if c.contains(.`averageLeft`), try c.decodeNil(forKey: .`averageLeft`) { throw WireDecodeError.invalidIdentity }
        self.`averageLeft` = try c.decodeIfPresent(Int.self, forKey: .`averageLeft`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`counted`, forKey: .`counted`)
        try c.encode(`ranOut`, forKey: .`ranOut`)
        try c.encode(`lasted`, forKey: .`lasted`)
        try c.encodeIfPresent(`averageLeft`, forKey: .`averageLeft`)
    }
    private func validate() throws {
        guard `counted` >= 0 else { throw WireDecodeError.invalidBound }
        guard `counted` <= 10 else { throw WireDecodeError.invalidBound }
        guard `ranOut` >= 0 else { throw WireDecodeError.invalidBound }
        guard `ranOut` <= 10 else { throw WireDecodeError.invalidBound }
        guard `lasted` >= 0 else { throw WireDecodeError.invalidBound }
        guard `lasted` <= 10 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitPeak: Codable, Sendable {
    public let `rowId`: String
    public let `startsAt`: WireTimestamp
    public let `endsAt`: WireTimestamp?
    public let `status`: String
    private enum CodingKeys: String, CodingKey {
        case `rowId`
        case `startsAt`
        case `endsAt`
        case `status`
    }
    public init(`rowId`: String, `startsAt`: WireTimestamp, `endsAt`: WireTimestamp? = nil, `status`: String) throws {
        self.`rowId` = `rowId`
        self.`startsAt` = `startsAt`
        self.`endsAt` = `endsAt`
        self.`status` = `status`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`rowId` = try c.decode(String.self, forKey: .`rowId`)
        self.`startsAt` = try c.decode(WireTimestamp.self, forKey: .`startsAt`)
        self.`endsAt` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`endsAt`)
        self.`status` = try c.decode(String.self, forKey: .`status`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`rowId`, forKey: .`rowId`)
        try c.encode(`startsAt`, forKey: .`startsAt`)
        try c.encode(`endsAt`, forKey: .`endsAt`)
        try c.encode(`status`, forKey: .`status`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitPlanModels: Codable, Sendable {
    public let `planId`: String
    public let `generation`: String?
    public let `basis`: String
    public let `modelIds`: [String]
    private enum CodingKeys: String, CodingKey {
        case `planId`
        case `generation`
        case `basis`
        case `modelIds`
    }
    public init(`planId`: String, `generation`: String? = nil, `basis`: String, `modelIds`: [String]) throws {
        self.`planId` = `planId`
        self.`generation` = `generation`
        self.`basis` = `basis`
        self.`modelIds` = `modelIds`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`planId` = try c.decode(String.self, forKey: .`planId`)
        if c.contains(.`generation`), try c.decodeNil(forKey: .`generation`) { throw WireDecodeError.invalidIdentity }
        self.`generation` = try c.decodeIfPresent(String.self, forKey: .`generation`)
        self.`basis` = try c.decode(String.self, forKey: .`basis`)
        self.`modelIds` = try c.decode([String].self, forKey: .`modelIds`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`planId`, forKey: .`planId`)
        try c.encodeIfPresent(`generation`, forKey: .`generation`)
        try c.encode(`basis`, forKey: .`basis`)
        try c.encode(`modelIds`, forKey: .`modelIds`)
    }
    private func validate() throws {
    }
}

public enum WireCockpitProjectKind: Codable, Sendable, Equatable {
    case `repo`
    case `workspace`
    case `independent`
    case `home`
    case `none`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "repo": self = .`repo`
        case "workspace": self = .`workspace`
        case "independent": self = .`independent`
        case "home": self = .`home`
        case "none": self = .`none`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`repo`: return "repo"
        case .`workspace`: return "workspace"
        case .`independent`: return "independent"
        case .`home`: return "home"
        case .`none`: return "none"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireCockpitProjectRanking: Codable, Sendable {
    public let `recent7d`: [WireCockpitRankedProject]
    public let `recent30d`: [WireCockpitRankedProject]
    private enum CodingKeys: String, CodingKey {
        case `recent7d`
        case `recent30d`
    }
    public init(`recent7d`: [WireCockpitRankedProject], `recent30d`: [WireCockpitRankedProject]) throws {
        self.`recent7d` = `recent7d`
        self.`recent30d` = `recent30d`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`recent7d` = try c.decode([WireCockpitRankedProject].self, forKey: .`recent7d`)
        self.`recent30d` = try c.decode([WireCockpitRankedProject].self, forKey: .`recent30d`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`recent7d`, forKey: .`recent7d`)
        try c.encode(`recent30d`, forKey: .`recent30d`)
    }
    private func validate() throws {
    }
}

public enum WireCockpitProjectState: Codable, Sendable, Equatable {
    case `named`
    case `unnamed`
    case `hidden`
    case `none`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "named": self = .`named`
        case "unnamed": self = .`unnamed`
        case "hidden": self = .`hidden`
        case "none": self = .`none`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`named`: return "named"
        case .`unnamed`: return "unnamed"
        case .`hidden`: return "hidden"
        case .`none`: return "none"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireCockpitProviderHistory: Codable, Sendable {
    public let `tool`: String
    public let `availability`: String
    private enum CodingKeys: String, CodingKey {
        case `tool`
        case `availability`
    }
    public init(`tool`: String, `availability`: String) throws {
        self.`tool` = `tool`
        self.`availability` = `availability`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`tool` = try c.decode(String.self, forKey: .`tool`)
        self.`availability` = try c.decode(String.self, forKey: .`availability`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`tool`, forKey: .`tool`)
        try c.encode(`availability`, forKey: .`availability`)
    }
    private func validate() throws {
        try WireValidation.identity(`tool`)
    }
}

public struct WireCockpitPublication: Codable, Sendable {
    public let `contractVersion`: Int
    public let `publicationId`: String
    public let `publishedAt`: WireTimestamp
    public let `source`: String
    public let `models`: [WireCockpitPublicationModel]
    public let `speedTiers`: [WireCockpitSpeedTier]?
    public let `truncated`: Bool
    private enum CodingKeys: String, CodingKey {
        case `contractVersion`
        case `publicationId`
        case `publishedAt`
        case `source`
        case `models`
        case `speedTiers`
        case `truncated`
    }
    public init(`contractVersion`: Int, `publicationId`: String, `publishedAt`: WireTimestamp, `source`: String, `models`: [WireCockpitPublicationModel], `speedTiers`: [WireCockpitSpeedTier]? = nil, `truncated`: Bool) throws {
        self.`contractVersion` = `contractVersion`
        self.`publicationId` = `publicationId`
        self.`publishedAt` = `publishedAt`
        self.`source` = `source`
        self.`models` = `models`
        self.`speedTiers` = `speedTiers`
        self.`truncated` = `truncated`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`contractVersion` = try c.decode(Int.self, forKey: .`contractVersion`)
        self.`publicationId` = try c.decode(String.self, forKey: .`publicationId`)
        self.`publishedAt` = try c.decode(WireTimestamp.self, forKey: .`publishedAt`)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`models` = try c.decode([WireCockpitPublicationModel].self, forKey: .`models`)
        if c.contains(.`speedTiers`), try c.decodeNil(forKey: .`speedTiers`) { throw WireDecodeError.invalidIdentity }
        self.`speedTiers` = try c.decodeIfPresent([WireCockpitSpeedTier].self, forKey: .`speedTiers`)
        self.`truncated` = try c.decode(Bool.self, forKey: .`truncated`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`contractVersion`, forKey: .`contractVersion`)
        try c.encode(`publicationId`, forKey: .`publicationId`)
        try c.encode(`publishedAt`, forKey: .`publishedAt`)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`models`, forKey: .`models`)
        try c.encodeIfPresent(`speedTiers`, forKey: .`speedTiers`)
        try c.encode(`truncated`, forKey: .`truncated`)
    }
    private func validate() throws {
        guard `contractVersion` >= 1 else { throw WireDecodeError.invalidBound }
        guard `contractVersion` <= 1 else { throw WireDecodeError.invalidBound }
        try WireValidation.identity(`publicationId`)
    }
}

public struct WireCockpitPublicationEffort: Codable, Sendable {
    public let `effort`: String
    public let `label`: String
    public let `star`: Bool
    public let `multiplier`: Double?
    public let `ability`: Double?
    public let `cost`: Double?
    public let `time`: Double?
    public let `provisional`: Bool?
    public let `aaScore`: Double?
    private enum CodingKeys: String, CodingKey {
        case `effort`
        case `label`
        case `star`
        case `multiplier`
        case `ability`
        case `cost`
        case `time`
        case `provisional`
        case `aaScore`
    }
    public init(`effort`: String, `label`: String, `star`: Bool, `multiplier`: Double? = nil, `ability`: Double? = nil, `cost`: Double? = nil, `time`: Double? = nil, `provisional`: Bool? = nil, `aaScore`: Double? = nil) throws {
        self.`effort` = `effort`
        self.`label` = `label`
        self.`star` = `star`
        self.`multiplier` = `multiplier`
        self.`ability` = `ability`
        self.`cost` = `cost`
        self.`time` = `time`
        self.`provisional` = `provisional`
        self.`aaScore` = `aaScore`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`effort` = try c.decode(String.self, forKey: .`effort`)
        self.`label` = try c.decode(String.self, forKey: .`label`)
        self.`star` = try c.decode(Bool.self, forKey: .`star`)
        if c.contains(.`multiplier`), try c.decodeNil(forKey: .`multiplier`) { throw WireDecodeError.invalidIdentity }
        self.`multiplier` = try c.decodeIfPresent(Double.self, forKey: .`multiplier`)
        self.`ability` = try c.decodeIfPresent(Double.self, forKey: .`ability`)
        self.`cost` = try c.decodeIfPresent(Double.self, forKey: .`cost`)
        self.`time` = try c.decodeIfPresent(Double.self, forKey: .`time`)
        if c.contains(.`provisional`), try c.decodeNil(forKey: .`provisional`) { throw WireDecodeError.invalidIdentity }
        self.`provisional` = try c.decodeIfPresent(Bool.self, forKey: .`provisional`)
        if c.contains(.`aaScore`), try c.decodeNil(forKey: .`aaScore`) { throw WireDecodeError.invalidIdentity }
        self.`aaScore` = try c.decodeIfPresent(Double.self, forKey: .`aaScore`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`effort`, forKey: .`effort`)
        try c.encode(`label`, forKey: .`label`)
        try c.encode(`star`, forKey: .`star`)
        try c.encodeIfPresent(`multiplier`, forKey: .`multiplier`)
        try c.encode(`ability`, forKey: .`ability`)
        try c.encode(`cost`, forKey: .`cost`)
        try c.encode(`time`, forKey: .`time`)
        try c.encodeIfPresent(`provisional`, forKey: .`provisional`)
        try c.encodeIfPresent(`aaScore`, forKey: .`aaScore`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitPublicationModel: Codable, Sendable {
    public let `id`: String
    public let `name`: String
    public let `developerId`: String
    public let `recommended`: String
    public let `efforts`: [WireCockpitPublicationEffort]
    public let `lineageId`: String?
    public let `lineageStatus`: String?
    public let `defaultSelected`: Bool?
    public let `earlierScore`: WireCockpitEarlierScore?
    private enum CodingKeys: String, CodingKey {
        case `id`
        case `name`
        case `developerId`
        case `recommended`
        case `efforts`
        case `lineageId`
        case `lineageStatus`
        case `defaultSelected`
        case `earlierScore`
    }
    public init(`id`: String, `name`: String, `developerId`: String, `recommended`: String, `efforts`: [WireCockpitPublicationEffort], `lineageId`: String? = nil, `lineageStatus`: String? = nil, `defaultSelected`: Bool? = nil, `earlierScore`: WireCockpitEarlierScore? = nil) throws {
        self.`id` = `id`
        self.`name` = `name`
        self.`developerId` = `developerId`
        self.`recommended` = `recommended`
        self.`efforts` = `efforts`
        self.`lineageId` = `lineageId`
        self.`lineageStatus` = `lineageStatus`
        self.`defaultSelected` = `defaultSelected`
        self.`earlierScore` = `earlierScore`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`id` = try c.decode(String.self, forKey: .`id`)
        self.`name` = try c.decode(String.self, forKey: .`name`)
        self.`developerId` = try c.decode(String.self, forKey: .`developerId`)
        self.`recommended` = try c.decode(String.self, forKey: .`recommended`)
        self.`efforts` = try c.decode([WireCockpitPublicationEffort].self, forKey: .`efforts`)
        if c.contains(.`lineageId`), try c.decodeNil(forKey: .`lineageId`) { throw WireDecodeError.invalidIdentity }
        self.`lineageId` = try c.decodeIfPresent(String.self, forKey: .`lineageId`)
        if c.contains(.`lineageStatus`), try c.decodeNil(forKey: .`lineageStatus`) { throw WireDecodeError.invalidIdentity }
        self.`lineageStatus` = try c.decodeIfPresent(String.self, forKey: .`lineageStatus`)
        if c.contains(.`defaultSelected`), try c.decodeNil(forKey: .`defaultSelected`) { throw WireDecodeError.invalidIdentity }
        self.`defaultSelected` = try c.decodeIfPresent(Bool.self, forKey: .`defaultSelected`)
        if c.contains(.`earlierScore`), try c.decodeNil(forKey: .`earlierScore`) { throw WireDecodeError.invalidIdentity }
        self.`earlierScore` = try c.decodeIfPresent(WireCockpitEarlierScore.self, forKey: .`earlierScore`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`id`, forKey: .`id`)
        try c.encode(`name`, forKey: .`name`)
        try c.encode(`developerId`, forKey: .`developerId`)
        try c.encode(`recommended`, forKey: .`recommended`)
        try c.encode(`efforts`, forKey: .`efforts`)
        try c.encodeIfPresent(`lineageId`, forKey: .`lineageId`)
        try c.encodeIfPresent(`lineageStatus`, forKey: .`lineageStatus`)
        try c.encodeIfPresent(`defaultSelected`, forKey: .`defaultSelected`)
        try c.encodeIfPresent(`earlierScore`, forKey: .`earlierScore`)
    }
    private func validate() throws {
        try WireValidation.identity(`id`)
    }
}

public struct WireCockpitQueryParams: Codable, Sendable {
    public let `redBelow`: Int?
    public let `hiddenSubscriptions`: [String]?
    private enum CodingKeys: String, CodingKey {
        case `redBelow`
        case `hiddenSubscriptions`
    }
    public init(`redBelow`: Int? = nil, `hiddenSubscriptions`: [String]? = nil) throws {
        self.`redBelow` = `redBelow`
        self.`hiddenSubscriptions` = `hiddenSubscriptions`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`redBelow`), try c.decodeNil(forKey: .`redBelow`) { throw WireDecodeError.invalidIdentity }
        self.`redBelow` = try c.decodeIfPresent(Int.self, forKey: .`redBelow`)
        if c.contains(.`hiddenSubscriptions`), try c.decodeNil(forKey: .`hiddenSubscriptions`) { throw WireDecodeError.invalidIdentity }
        self.`hiddenSubscriptions` = try c.decodeIfPresent([String].self, forKey: .`hiddenSubscriptions`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`redBelow`, forKey: .`redBelow`)
        try c.encodeIfPresent(`hiddenSubscriptions`, forKey: .`hiddenSubscriptions`)
    }
    private func validate() throws {
        if let value = `redBelow`, ![10, 15, 20, 25, 30, 40].contains(value) { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitQuotaDay: Codable, Sendable {
    public let `day`: String
    public let `today`: Bool?
    public let `state`: WireCockpitQuotaDayState
    public let `usedPercent`: Double?
    public let `since`: WireTimestamp?
    private enum CodingKeys: String, CodingKey {
        case `day`
        case `today`
        case `state`
        case `usedPercent`
        case `since`
    }
    public init(`day`: String, `today`: Bool? = nil, `state`: WireCockpitQuotaDayState, `usedPercent`: Double? = nil, `since`: WireTimestamp? = nil) throws {
        self.`day` = `day`
        self.`today` = `today`
        self.`state` = `state`
        self.`usedPercent` = `usedPercent`
        self.`since` = `since`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`day` = try c.decode(String.self, forKey: .`day`)
        if c.contains(.`today`), try c.decodeNil(forKey: .`today`) { throw WireDecodeError.invalidIdentity }
        self.`today` = try c.decodeIfPresent(Bool.self, forKey: .`today`)
        self.`state` = try c.decode(WireCockpitQuotaDayState.self, forKey: .`state`)
        if c.contains(.`usedPercent`), try c.decodeNil(forKey: .`usedPercent`) { throw WireDecodeError.invalidIdentity }
        self.`usedPercent` = try c.decodeIfPresent(Double.self, forKey: .`usedPercent`)
        if c.contains(.`since`), try c.decodeNil(forKey: .`since`) { throw WireDecodeError.invalidIdentity }
        self.`since` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`since`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`day`, forKey: .`day`)
        try c.encodeIfPresent(`today`, forKey: .`today`)
        try c.encode(`state`, forKey: .`state`)
        try c.encodeIfPresent(`usedPercent`, forKey: .`usedPercent`)
        try c.encodeIfPresent(`since`, forKey: .`since`)
    }
    private func validate() throws {
    }
}

public enum WireCockpitQuotaDayState: Codable, Sendable, Equatable {
    case `complete`
    case `since`
    case `nothingUsed`
    case `noReading`
    case `notEnoughReadings`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "complete": self = .`complete`
        case "since": self = .`since`
        case "nothing_used": self = .`nothingUsed`
        case "no_reading": self = .`noReading`
        case "not_enough_readings": self = .`notEnoughReadings`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`complete`: return "complete"
        case .`since`: return "since"
        case .`nothingUsed`: return "nothing_used"
        case .`noReading`: return "no_reading"
        case .`notEnoughReadings`: return "not_enough_readings"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireCockpitQuotaDays: Codable, Sendable {
    public let `subscriptionRef`: String
    public let `kind`: WireCockpitQuotaKind
    public let `windowId`: String
    public let `usedPercent`: Double
    public let `days`: [WireCockpitQuotaDay]
    private enum CodingKeys: String, CodingKey {
        case `subscriptionRef`
        case `kind`
        case `windowId`
        case `usedPercent`
        case `days`
    }
    public init(`subscriptionRef`: String, `kind`: WireCockpitQuotaKind, `windowId`: String, `usedPercent`: Double, `days`: [WireCockpitQuotaDay]) throws {
        self.`subscriptionRef` = `subscriptionRef`
        self.`kind` = `kind`
        self.`windowId` = `windowId`
        self.`usedPercent` = `usedPercent`
        self.`days` = `days`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`subscriptionRef` = try c.decode(String.self, forKey: .`subscriptionRef`)
        self.`kind` = try c.decode(WireCockpitQuotaKind.self, forKey: .`kind`)
        self.`windowId` = try c.decode(String.self, forKey: .`windowId`)
        self.`usedPercent` = try c.decode(Double.self, forKey: .`usedPercent`)
        self.`days` = try c.decode([WireCockpitQuotaDay].self, forKey: .`days`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`kind`, forKey: .`kind`)
        try c.encode(`windowId`, forKey: .`windowId`)
        try c.encode(`usedPercent`, forKey: .`usedPercent`)
        try c.encode(`days`, forKey: .`days`)
    }
    private func validate() throws {
        try WireValidation.reference(`subscriptionRef`)
        guard `usedPercent` >= 0 else { throw WireDecodeError.invalidBound }
        guard `usedPercent` <= 100 else { throw WireDecodeError.invalidBound }
    }
}

public enum WireCockpitQuotaKind: Codable, Sendable, Equatable {
    case `weekly`
    case `monthly`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "weekly": self = .`weekly`
        case "monthly": self = .`monthly`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`weekly`: return "weekly"
        case .`monthly`: return "monthly"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireCockpitRangeUsage: Codable, Sendable {
    public let `state`: String
    public let `tokens`: Int64
    public let `unit`: String
    public let `estimatedUsd`: Double?
    private enum CodingKeys: String, CodingKey {
        case `state`
        case `tokens`
        case `unit`
        case `estimatedUsd`
    }
    public init(`state`: String, `tokens`: Int64, `unit`: String, `estimatedUsd`: Double? = nil) throws {
        self.`state` = `state`
        self.`tokens` = `tokens`
        self.`unit` = `unit`
        self.`estimatedUsd` = `estimatedUsd`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`state` = try c.decode(String.self, forKey: .`state`)
        self.`tokens` = try c.decode(Int64.self, forKey: .`tokens`)
        self.`unit` = try c.decode(String.self, forKey: .`unit`)
        if c.contains(.`estimatedUsd`), try c.decodeNil(forKey: .`estimatedUsd`) { throw WireDecodeError.invalidIdentity }
        self.`estimatedUsd` = try c.decodeIfPresent(Double.self, forKey: .`estimatedUsd`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`tokens`, forKey: .`tokens`)
        try c.encode(`unit`, forKey: .`unit`)
        try c.encodeIfPresent(`estimatedUsd`, forKey: .`estimatedUsd`)
    }
    private func validate() throws {
        guard `tokens` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitRankedEntity: Codable, Sendable {
    public let `name`: String
    public let `observedRequests`: Int
    public let `observedOutputTokens`: Int64
    public let `share`: Double
    private enum CodingKeys: String, CodingKey {
        case `name`
        case `observedRequests`
        case `observedOutputTokens`
        case `share`
    }
    public init(`name`: String, `observedRequests`: Int, `observedOutputTokens`: Int64, `share`: Double) throws {
        self.`name` = `name`
        self.`observedRequests` = `observedRequests`
        self.`observedOutputTokens` = `observedOutputTokens`
        self.`share` = `share`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`name` = try c.decode(String.self, forKey: .`name`)
        self.`observedRequests` = try c.decode(Int.self, forKey: .`observedRequests`)
        self.`observedOutputTokens` = try c.decode(Int64.self, forKey: .`observedOutputTokens`)
        self.`share` = try c.decode(Double.self, forKey: .`share`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`name`, forKey: .`name`)
        try c.encode(`observedRequests`, forKey: .`observedRequests`)
        try c.encode(`observedOutputTokens`, forKey: .`observedOutputTokens`)
        try c.encode(`share`, forKey: .`share`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitRankedProject: Codable, Sendable {
    public let `ref`: String
    public let `label`: String?
    public let `model`: String?
    public let `effort`: String?
    public let `observedOutputTokens`: Int64
    public let `share`: Double
    private enum CodingKeys: String, CodingKey {
        case `ref`
        case `label`
        case `model`
        case `effort`
        case `observedOutputTokens`
        case `share`
    }
    public init(`ref`: String, `label`: String? = nil, `model`: String? = nil, `effort`: String? = nil, `observedOutputTokens`: Int64, `share`: Double) throws {
        self.`ref` = `ref`
        self.`label` = `label`
        self.`model` = `model`
        self.`effort` = `effort`
        self.`observedOutputTokens` = `observedOutputTokens`
        self.`share` = `share`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`ref` = try c.decode(String.self, forKey: .`ref`)
        self.`label` = try c.decodeIfPresent(String.self, forKey: .`label`)
        self.`model` = try c.decodeIfPresent(String.self, forKey: .`model`)
        self.`effort` = try c.decodeIfPresent(String.self, forKey: .`effort`)
        self.`observedOutputTokens` = try c.decode(Int64.self, forKey: .`observedOutputTokens`)
        self.`share` = try c.decode(Double.self, forKey: .`share`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`ref`, forKey: .`ref`)
        try c.encode(`label`, forKey: .`label`)
        try c.encode(`model`, forKey: .`model`)
        try c.encode(`effort`, forKey: .`effort`)
        try c.encode(`observedOutputTokens`, forKey: .`observedOutputTokens`)
        try c.encode(`share`, forKey: .`share`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitRecentSession: Codable, Sendable {
    public let `sessionRef`: String
    public let `source`: String
    public let `subscriptionRef`: String?
    public let `model`: String
    public let `effort`: String?
    public let `projectLabel`: String?
    public let `projectState`: WireCockpitProjectState?
    public let `lastObservedAt`: WireTimestamp
    public let `projectKind`: WireCockpitProjectKind?
    public let `title`: String?
    public let `totalTokens`: Int64?
    public let `costUsd`: Double?
    public let `modelApprox`: Bool?
    public let `modelDisplay`: String?
    private enum CodingKeys: String, CodingKey {
        case `sessionRef`
        case `source`
        case `subscriptionRef`
        case `model`
        case `effort`
        case `projectLabel`
        case `projectState`
        case `lastObservedAt`
        case `projectKind`
        case `title`
        case `totalTokens`
        case `costUsd`
        case `modelApprox`
        case `modelDisplay`
    }
    public init(`sessionRef`: String, `source`: String, `subscriptionRef`: String? = nil, `model`: String, `effort`: String? = nil, `projectLabel`: String? = nil, `projectState`: WireCockpitProjectState? = nil, `lastObservedAt`: WireTimestamp, `projectKind`: WireCockpitProjectKind? = nil, `title`: String? = nil, `totalTokens`: Int64? = nil, `costUsd`: Double? = nil, `modelApprox`: Bool? = nil, `modelDisplay`: String? = nil) throws {
        self.`sessionRef` = `sessionRef`
        self.`source` = `source`
        self.`subscriptionRef` = `subscriptionRef`
        self.`model` = `model`
        self.`effort` = `effort`
        self.`projectLabel` = `projectLabel`
        self.`projectState` = `projectState`
        self.`lastObservedAt` = `lastObservedAt`
        self.`projectKind` = `projectKind`
        self.`title` = `title`
        self.`totalTokens` = `totalTokens`
        self.`costUsd` = `costUsd`
        self.`modelApprox` = `modelApprox`
        self.`modelDisplay` = `modelDisplay`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`sessionRef` = try c.decode(String.self, forKey: .`sessionRef`)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`subscriptionRef` = try c.decodeIfPresent(String.self, forKey: .`subscriptionRef`)
        self.`model` = try c.decode(String.self, forKey: .`model`)
        self.`effort` = try c.decodeIfPresent(String.self, forKey: .`effort`)
        self.`projectLabel` = try c.decodeIfPresent(String.self, forKey: .`projectLabel`)
        if c.contains(.`projectState`), try c.decodeNil(forKey: .`projectState`) { throw WireDecodeError.invalidIdentity }
        self.`projectState` = try c.decodeIfPresent(WireCockpitProjectState.self, forKey: .`projectState`)
        self.`lastObservedAt` = try c.decode(WireTimestamp.self, forKey: .`lastObservedAt`)
        if c.contains(.`projectKind`), try c.decodeNil(forKey: .`projectKind`) { throw WireDecodeError.invalidIdentity }
        self.`projectKind` = try c.decodeIfPresent(WireCockpitProjectKind.self, forKey: .`projectKind`)
        if c.contains(.`title`), try c.decodeNil(forKey: .`title`) { throw WireDecodeError.invalidIdentity }
        self.`title` = try c.decodeIfPresent(String.self, forKey: .`title`)
        if c.contains(.`totalTokens`), try c.decodeNil(forKey: .`totalTokens`) { throw WireDecodeError.invalidIdentity }
        self.`totalTokens` = try c.decodeIfPresent(Int64.self, forKey: .`totalTokens`)
        if c.contains(.`costUsd`), try c.decodeNil(forKey: .`costUsd`) { throw WireDecodeError.invalidIdentity }
        self.`costUsd` = try c.decodeIfPresent(Double.self, forKey: .`costUsd`)
        if c.contains(.`modelApprox`), try c.decodeNil(forKey: .`modelApprox`) { throw WireDecodeError.invalidIdentity }
        self.`modelApprox` = try c.decodeIfPresent(Bool.self, forKey: .`modelApprox`)
        if c.contains(.`modelDisplay`), try c.decodeNil(forKey: .`modelDisplay`) { throw WireDecodeError.invalidIdentity }
        self.`modelDisplay` = try c.decodeIfPresent(String.self, forKey: .`modelDisplay`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`sessionRef`, forKey: .`sessionRef`)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`model`, forKey: .`model`)
        try c.encode(`effort`, forKey: .`effort`)
        try c.encode(`projectLabel`, forKey: .`projectLabel`)
        try c.encodeIfPresent(`projectState`, forKey: .`projectState`)
        try c.encode(`lastObservedAt`, forKey: .`lastObservedAt`)
        try c.encodeIfPresent(`projectKind`, forKey: .`projectKind`)
        try c.encodeIfPresent(`title`, forKey: .`title`)
        try c.encodeIfPresent(`totalTokens`, forKey: .`totalTokens`)
        try c.encodeIfPresent(`costUsd`, forKey: .`costUsd`)
        try c.encodeIfPresent(`modelApprox`, forKey: .`modelApprox`)
        try c.encodeIfPresent(`modelDisplay`, forKey: .`modelDisplay`)
    }
    private func validate() throws {
        try WireValidation.reference(`sessionRef`)
        if let value = `subscriptionRef` { try WireValidation.reference(value) }
    }
}

public struct WireCockpitResetCount: Codable, Sendable {
    public let `kind`: String
    public let `count`: Int?
    public let `expiresAt`: WireTimestamp?
    private enum CodingKeys: String, CodingKey {
        case `kind`
        case `count`
        case `expiresAt`
    }
    public init(`kind`: String, `count`: Int? = nil, `expiresAt`: WireTimestamp? = nil) throws {
        self.`kind` = `kind`
        self.`count` = `count`
        self.`expiresAt` = `expiresAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`kind` = try c.decode(String.self, forKey: .`kind`)
        self.`count` = try c.decodeIfPresent(Int.self, forKey: .`count`)
        self.`expiresAt` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`expiresAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`kind`, forKey: .`kind`)
        try c.encode(`count`, forKey: .`count`)
        try c.encode(`expiresAt`, forKey: .`expiresAt`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitSession: Codable, Sendable {
    public let `sessionRef`: String
    public let `source`: String
    public let `subscriptionRef`: String?
    public let `model`: String
    public let `effort`: String?
    public let `projectLabel`: String?
    public let `projectState`: WireCockpitProjectState?
    public let `lastObservedAt`: WireTimestamp
    public let `state`: String
    public let `rate`: Double?
    public let `liveSpeed`: RowsLiveSpeed?
    public let `fast`: Bool?
    public let `startedAt`: WireTimestamp?
    public let `title`: String?
    public let `projectKind`: WireCockpitProjectKind?
    public let `observedTotalTokens`: Int64?
    public let `modelDisplay`: String?
    private enum CodingKeys: String, CodingKey {
        case `sessionRef`
        case `source`
        case `subscriptionRef`
        case `model`
        case `effort`
        case `projectLabel`
        case `projectState`
        case `lastObservedAt`
        case `state`
        case `rate`
        case `liveSpeed`
        case `fast`
        case `startedAt`
        case `title`
        case `projectKind`
        case `observedTotalTokens`
        case `modelDisplay`
    }
    public init(`sessionRef`: String, `source`: String, `subscriptionRef`: String? = nil, `model`: String, `effort`: String? = nil, `projectLabel`: String? = nil, `projectState`: WireCockpitProjectState? = nil, `lastObservedAt`: WireTimestamp, `state`: String, `rate`: Double? = nil, `liveSpeed`: RowsLiveSpeed? = nil, `fast`: Bool? = nil, `startedAt`: WireTimestamp? = nil, `title`: String? = nil, `projectKind`: WireCockpitProjectKind? = nil, `observedTotalTokens`: Int64? = nil, `modelDisplay`: String? = nil) throws {
        self.`sessionRef` = `sessionRef`
        self.`source` = `source`
        self.`subscriptionRef` = `subscriptionRef`
        self.`model` = `model`
        self.`effort` = `effort`
        self.`projectLabel` = `projectLabel`
        self.`projectState` = `projectState`
        self.`lastObservedAt` = `lastObservedAt`
        self.`state` = `state`
        self.`rate` = `rate`
        self.`liveSpeed` = `liveSpeed`
        self.`fast` = `fast`
        self.`startedAt` = `startedAt`
        self.`title` = `title`
        self.`projectKind` = `projectKind`
        self.`observedTotalTokens` = `observedTotalTokens`
        self.`modelDisplay` = `modelDisplay`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`sessionRef` = try c.decode(String.self, forKey: .`sessionRef`)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`subscriptionRef` = try c.decodeIfPresent(String.self, forKey: .`subscriptionRef`)
        self.`model` = try c.decode(String.self, forKey: .`model`)
        self.`effort` = try c.decodeIfPresent(String.self, forKey: .`effort`)
        self.`projectLabel` = try c.decodeIfPresent(String.self, forKey: .`projectLabel`)
        if c.contains(.`projectState`), try c.decodeNil(forKey: .`projectState`) { throw WireDecodeError.invalidIdentity }
        self.`projectState` = try c.decodeIfPresent(WireCockpitProjectState.self, forKey: .`projectState`)
        self.`lastObservedAt` = try c.decode(WireTimestamp.self, forKey: .`lastObservedAt`)
        self.`state` = try c.decode(String.self, forKey: .`state`)
        self.`rate` = try c.decodeIfPresent(Double.self, forKey: .`rate`)
        if c.contains(.`liveSpeed`), try c.decodeNil(forKey: .`liveSpeed`) { throw WireDecodeError.invalidIdentity }
        self.`liveSpeed` = try c.decodeIfPresent(RowsLiveSpeed.self, forKey: .`liveSpeed`)
        if c.contains(.`fast`), try c.decodeNil(forKey: .`fast`) { throw WireDecodeError.invalidIdentity }
        self.`fast` = try c.decodeIfPresent(Bool.self, forKey: .`fast`)
        if c.contains(.`startedAt`), try c.decodeNil(forKey: .`startedAt`) { throw WireDecodeError.invalidIdentity }
        self.`startedAt` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`startedAt`)
        if c.contains(.`title`), try c.decodeNil(forKey: .`title`) { throw WireDecodeError.invalidIdentity }
        self.`title` = try c.decodeIfPresent(String.self, forKey: .`title`)
        if c.contains(.`projectKind`), try c.decodeNil(forKey: .`projectKind`) { throw WireDecodeError.invalidIdentity }
        self.`projectKind` = try c.decodeIfPresent(WireCockpitProjectKind.self, forKey: .`projectKind`)
        if c.contains(.`observedTotalTokens`), try c.decodeNil(forKey: .`observedTotalTokens`) { throw WireDecodeError.invalidIdentity }
        self.`observedTotalTokens` = try c.decodeIfPresent(Int64.self, forKey: .`observedTotalTokens`)
        if c.contains(.`modelDisplay`), try c.decodeNil(forKey: .`modelDisplay`) { throw WireDecodeError.invalidIdentity }
        self.`modelDisplay` = try c.decodeIfPresent(String.self, forKey: .`modelDisplay`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`sessionRef`, forKey: .`sessionRef`)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`model`, forKey: .`model`)
        try c.encode(`effort`, forKey: .`effort`)
        try c.encode(`projectLabel`, forKey: .`projectLabel`)
        try c.encodeIfPresent(`projectState`, forKey: .`projectState`)
        try c.encode(`lastObservedAt`, forKey: .`lastObservedAt`)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`rate`, forKey: .`rate`)
        try c.encodeIfPresent(`liveSpeed`, forKey: .`liveSpeed`)
        try c.encodeIfPresent(`fast`, forKey: .`fast`)
        try c.encodeIfPresent(`startedAt`, forKey: .`startedAt`)
        try c.encodeIfPresent(`title`, forKey: .`title`)
        try c.encodeIfPresent(`projectKind`, forKey: .`projectKind`)
        try c.encodeIfPresent(`observedTotalTokens`, forKey: .`observedTotalTokens`)
        try c.encodeIfPresent(`modelDisplay`, forKey: .`modelDisplay`)
    }
    private func validate() throws {
        try WireValidation.reference(`sessionRef`)
        if let value = `subscriptionRef` { try WireValidation.reference(value) }
    }
}

public enum WireCockpitShareBase: Codable, Sendable, Equatable {
    case `all`
    case `subscription`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "all": self = .`all`
        case "subscription": self = .`subscription`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`all`: return "all"
        case .`subscription`: return "subscription"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WireCockpitShareState: Codable, Sendable, Equatable {
    case `known`
    case `underOnePercent`
    case `totalIncomplete`
    case `accountUnknown`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "known": self = .`known`
        case "under-one-percent": self = .`underOnePercent`
        case "total-incomplete": self = .`totalIncomplete`
        case "account-unknown": self = .`accountUnknown`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`known`: return "known"
        case .`underOnePercent`: return "under-one-percent"
        case .`totalIncomplete`: return "total-incomplete"
        case .`accountUnknown`: return "account-unknown"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireCockpitSourceBucket: Codable, Sendable {
    public let `at`: String
    public let `source`: String
    public let `origin`: String
    public let `observedOutputTokens`: Int64
    private enum CodingKeys: String, CodingKey {
        case `at`
        case `source`
        case `origin`
        case `observedOutputTokens`
    }
    public init(`at`: String, `source`: String, `origin`: String, `observedOutputTokens`: Int64) throws {
        self.`at` = `at`
        self.`source` = `source`
        self.`origin` = `origin`
        self.`observedOutputTokens` = `observedOutputTokens`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`at` = try c.decode(String.self, forKey: .`at`)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`origin` = try c.decode(String.self, forKey: .`origin`)
        self.`observedOutputTokens` = try c.decode(Int64.self, forKey: .`observedOutputTokens`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`at`, forKey: .`at`)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`origin`, forKey: .`origin`)
        try c.encode(`observedOutputTokens`, forKey: .`observedOutputTokens`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitSourceHistory: Codable, Sendable {
    public let `source`: String
    public let `bindingBasis`: String
    public let `recent7d`: WireCockpitHistorySums
    public let `recent30d`: WireCockpitHistorySums
    private enum CodingKeys: String, CodingKey {
        case `source`
        case `bindingBasis`
        case `recent7d`
        case `recent30d`
    }
    public init(`source`: String, `bindingBasis`: String, `recent7d`: WireCockpitHistorySums, `recent30d`: WireCockpitHistorySums) throws {
        self.`source` = `source`
        self.`bindingBasis` = `bindingBasis`
        self.`recent7d` = `recent7d`
        self.`recent30d` = `recent30d`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`bindingBasis` = try c.decode(String.self, forKey: .`bindingBasis`)
        self.`recent7d` = try c.decode(WireCockpitHistorySums.self, forKey: .`recent7d`)
        self.`recent30d` = try c.decode(WireCockpitHistorySums.self, forKey: .`recent30d`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`bindingBasis`, forKey: .`bindingBasis`)
        try c.encode(`recent7d`, forKey: .`recent7d`)
        try c.encode(`recent30d`, forKey: .`recent30d`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitSpeedBilling: Codable, Sendable {
    public let `account`: String
    public let `billsTo`: String
    public let `basis`: String
    public let `ratio`: Double
    private enum CodingKeys: String, CodingKey {
        case `account`
        case `billsTo`
        case `basis`
        case `ratio`
    }
    public init(`account`: String, `billsTo`: String, `basis`: String, `ratio`: Double) throws {
        self.`account` = `account`
        self.`billsTo` = `billsTo`
        self.`basis` = `basis`
        self.`ratio` = `ratio`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`account` = try c.decode(String.self, forKey: .`account`)
        self.`billsTo` = try c.decode(String.self, forKey: .`billsTo`)
        self.`basis` = try c.decode(String.self, forKey: .`basis`)
        self.`ratio` = try c.decode(Double.self, forKey: .`ratio`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`account`, forKey: .`account`)
        try c.encode(`billsTo`, forKey: .`billsTo`)
        try c.encode(`basis`, forKey: .`basis`)
        try c.encode(`ratio`, forKey: .`ratio`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitSpeedEligibility: Codable, Sendable {
    public let `plans`: [String]
    public let `note`: String
    private enum CodingKeys: String, CodingKey {
        case `plans`
        case `note`
    }
    public init(`plans`: [String], `note`: String) throws {
        self.`plans` = `plans`
        self.`note` = `note`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`plans` = try c.decode([String].self, forKey: .`plans`)
        self.`note` = try c.decode(String.self, forKey: .`note`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`plans`, forKey: .`plans`)
        try c.encode(`note`, forKey: .`note`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitSpeedRatio: Codable, Sendable {
    public let `ratio`: Double?
    public let `qualifier`: String
    private enum CodingKeys: String, CodingKey {
        case `ratio`
        case `qualifier`
    }
    public init(`ratio`: Double? = nil, `qualifier`: String) throws {
        self.`ratio` = `ratio`
        self.`qualifier` = `qualifier`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`ratio` = try c.decodeIfPresent(Double.self, forKey: .`ratio`)
        self.`qualifier` = try c.decode(String.self, forKey: .`qualifier`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`ratio`, forKey: .`ratio`)
        try c.encode(`qualifier`, forKey: .`qualifier`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitSpeedTier: Codable, Sendable {
    public let `id`: String
    public let `harness`: String
    public let `tier`: String
    public let `label`: String
    public let `toggle`: String
    public let `eligibility`: WireCockpitSpeedEligibility
    public let `models`: [WireCockpitSpeedTierModel]
    public let `billing`: [WireCockpitSpeedBilling]
    public let `caveats`: [String]
    public let `sources`: [String]
    private enum CodingKeys: String, CodingKey {
        case `id`
        case `harness`
        case `tier`
        case `label`
        case `toggle`
        case `eligibility`
        case `models`
        case `billing`
        case `caveats`
        case `sources`
    }
    public init(`id`: String, `harness`: String, `tier`: String, `label`: String, `toggle`: String, `eligibility`: WireCockpitSpeedEligibility, `models`: [WireCockpitSpeedTierModel], `billing`: [WireCockpitSpeedBilling], `caveats`: [String], `sources`: [String]) throws {
        self.`id` = `id`
        self.`harness` = `harness`
        self.`tier` = `tier`
        self.`label` = `label`
        self.`toggle` = `toggle`
        self.`eligibility` = `eligibility`
        self.`models` = `models`
        self.`billing` = `billing`
        self.`caveats` = `caveats`
        self.`sources` = `sources`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`id` = try c.decode(String.self, forKey: .`id`)
        self.`harness` = try c.decode(String.self, forKey: .`harness`)
        self.`tier` = try c.decode(String.self, forKey: .`tier`)
        self.`label` = try c.decode(String.self, forKey: .`label`)
        self.`toggle` = try c.decode(String.self, forKey: .`toggle`)
        self.`eligibility` = try c.decode(WireCockpitSpeedEligibility.self, forKey: .`eligibility`)
        self.`models` = try c.decode([WireCockpitSpeedTierModel].self, forKey: .`models`)
        self.`billing` = try c.decode([WireCockpitSpeedBilling].self, forKey: .`billing`)
        self.`caveats` = try c.decode([String].self, forKey: .`caveats`)
        self.`sources` = try c.decode([String].self, forKey: .`sources`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`id`, forKey: .`id`)
        try c.encode(`harness`, forKey: .`harness`)
        try c.encode(`tier`, forKey: .`tier`)
        try c.encode(`label`, forKey: .`label`)
        try c.encode(`toggle`, forKey: .`toggle`)
        try c.encode(`eligibility`, forKey: .`eligibility`)
        try c.encode(`models`, forKey: .`models`)
        try c.encode(`billing`, forKey: .`billing`)
        try c.encode(`caveats`, forKey: .`caveats`)
        try c.encode(`sources`, forKey: .`sources`)
    }
    private func validate() throws {
        try WireValidation.identity(`id`)
    }
}

public struct WireCockpitSpeedTierModel: Codable, Sendable {
    public let `vendorModelId`: String
    public let `modelId`: String?
    public let `speed`: WireCockpitSpeedRatio
    private enum CodingKeys: String, CodingKey {
        case `vendorModelId`
        case `modelId`
        case `speed`
    }
    public init(`vendorModelId`: String, `modelId`: String? = nil, `speed`: WireCockpitSpeedRatio) throws {
        self.`vendorModelId` = `vendorModelId`
        self.`modelId` = `modelId`
        self.`speed` = `speed`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`vendorModelId` = try c.decode(String.self, forKey: .`vendorModelId`)
        self.`modelId` = try c.decodeIfPresent(String.self, forKey: .`modelId`)
        self.`speed` = try c.decode(WireCockpitSpeedRatio.self, forKey: .`speed`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`vendorModelId`, forKey: .`vendorModelId`)
        try c.encode(`modelId`, forKey: .`modelId`)
        try c.encode(`speed`, forKey: .`speed`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitSubscription: Codable, Sendable {
    public let `subscriptionRef`: String
    public let `accounts`: [WireCockpitAccount]
    private enum CodingKeys: String, CodingKey {
        case `subscriptionRef`
        case `accounts`
    }
    public init(`subscriptionRef`: String, `accounts`: [WireCockpitAccount]) throws {
        self.`subscriptionRef` = `subscriptionRef`
        self.`accounts` = `accounts`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`subscriptionRef` = try c.decode(String.self, forKey: .`subscriptionRef`)
        self.`accounts` = try c.decode([WireCockpitAccount].self, forKey: .`accounts`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`accounts`, forKey: .`accounts`)
    }
    private func validate() throws {
        try WireValidation.reference(`subscriptionRef`)
    }
}

public struct WireCockpitSubscriptionDetails: Codable, Sendable {
    public let `mainModel`: WireCockpitMainModel?
    public let `resetCountsTruncated`: Bool?
    public let `resetCards`: RowsResetCards?
    public let `subscriptionRef`: String
    public let `resetCounts`: [WireCockpitResetCount]
    public let `credits`: WireCockpitCredits?
    public let `today`: [WireCockpitToday]
    public let `reportedModels`: [String]?
    private enum CodingKeys: String, CodingKey {
        case `mainModel`
        case `resetCountsTruncated`
        case `resetCards`
        case `subscriptionRef`
        case `resetCounts`
        case `credits`
        case `today`
        case `reportedModels`
    }
    public init(`mainModel`: WireCockpitMainModel? = nil, `resetCountsTruncated`: Bool? = nil, `resetCards`: RowsResetCards? = nil, `subscriptionRef`: String, `resetCounts`: [WireCockpitResetCount], `credits`: WireCockpitCredits? = nil, `today`: [WireCockpitToday], `reportedModels`: [String]? = nil) throws {
        self.`mainModel` = `mainModel`
        self.`resetCountsTruncated` = `resetCountsTruncated`
        self.`resetCards` = `resetCards`
        self.`subscriptionRef` = `subscriptionRef`
        self.`resetCounts` = `resetCounts`
        self.`credits` = `credits`
        self.`today` = `today`
        self.`reportedModels` = `reportedModels`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`mainModel`), try c.decodeNil(forKey: .`mainModel`) { throw WireDecodeError.invalidIdentity }
        self.`mainModel` = try c.decodeIfPresent(WireCockpitMainModel.self, forKey: .`mainModel`)
        if c.contains(.`resetCountsTruncated`), try c.decodeNil(forKey: .`resetCountsTruncated`) { throw WireDecodeError.invalidIdentity }
        self.`resetCountsTruncated` = try c.decodeIfPresent(Bool.self, forKey: .`resetCountsTruncated`)
        if c.contains(.`resetCards`), try c.decodeNil(forKey: .`resetCards`) { throw WireDecodeError.invalidIdentity }
        self.`resetCards` = try c.decodeIfPresent(RowsResetCards.self, forKey: .`resetCards`)
        self.`subscriptionRef` = try c.decode(String.self, forKey: .`subscriptionRef`)
        self.`resetCounts` = try c.decode([WireCockpitResetCount].self, forKey: .`resetCounts`)
        self.`credits` = try c.decodeIfPresent(WireCockpitCredits.self, forKey: .`credits`)
        self.`today` = try c.decode([WireCockpitToday].self, forKey: .`today`)
        if c.contains(.`reportedModels`), try c.decodeNil(forKey: .`reportedModels`) { throw WireDecodeError.invalidIdentity }
        self.`reportedModels` = try c.decodeIfPresent([String].self, forKey: .`reportedModels`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`mainModel`, forKey: .`mainModel`)
        try c.encodeIfPresent(`resetCountsTruncated`, forKey: .`resetCountsTruncated`)
        try c.encodeIfPresent(`resetCards`, forKey: .`resetCards`)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`resetCounts`, forKey: .`resetCounts`)
        try c.encode(`credits`, forKey: .`credits`)
        try c.encode(`today`, forKey: .`today`)
        try c.encodeIfPresent(`reportedModels`, forKey: .`reportedModels`)
    }
    private func validate() throws {
        try WireValidation.reference(`subscriptionRef`)
    }
}

public struct WireCockpitSubscriptionHistory: Codable, Sendable {
    public let `subscriptionRef`: String
    public let `sources`: [WireCockpitSourceHistory]
    public let `usage`: WireCockpitSubscriptionUsage?
    private enum CodingKeys: String, CodingKey {
        case `subscriptionRef`
        case `sources`
        case `usage`
    }
    public init(`subscriptionRef`: String, `sources`: [WireCockpitSourceHistory], `usage`: WireCockpitSubscriptionUsage? = nil) throws {
        self.`subscriptionRef` = `subscriptionRef`
        self.`sources` = `sources`
        self.`usage` = `usage`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`subscriptionRef` = try c.decode(String.self, forKey: .`subscriptionRef`)
        self.`sources` = try c.decode([WireCockpitSourceHistory].self, forKey: .`sources`)
        if c.contains(.`usage`), try c.decodeNil(forKey: .`usage`) { throw WireDecodeError.invalidIdentity }
        self.`usage` = try c.decodeIfPresent(WireCockpitSubscriptionUsage.self, forKey: .`usage`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`sources`, forKey: .`sources`)
        try c.encodeIfPresent(`usage`, forKey: .`usage`)
    }
    private func validate() throws {
        try WireValidation.reference(`subscriptionRef`)
    }
}

public struct WireCockpitSubscriptionUsage: Codable, Sendable {
    public let `today`: WireCockpitRangeUsage
    public let `recent7d`: WireCockpitRangeUsage
    public let `recent30d`: WireCockpitRangeUsage
    private enum CodingKeys: String, CodingKey {
        case `today`
        case `recent7d`
        case `recent30d`
    }
    public init(`today`: WireCockpitRangeUsage, `recent7d`: WireCockpitRangeUsage, `recent30d`: WireCockpitRangeUsage) throws {
        self.`today` = `today`
        self.`recent7d` = `recent7d`
        self.`recent30d` = `recent30d`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`today` = try c.decode(WireCockpitRangeUsage.self, forKey: .`today`)
        self.`recent7d` = try c.decode(WireCockpitRangeUsage.self, forKey: .`recent7d`)
        self.`recent30d` = try c.decode(WireCockpitRangeUsage.self, forKey: .`recent30d`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`today`, forKey: .`today`)
        try c.encode(`recent7d`, forKey: .`recent7d`)
        try c.encode(`recent30d`, forKey: .`recent30d`)
    }
    private func validate() throws {
    }
}

public enum WireCockpitTitleOrigin: Codable, Sendable, Equatable {
    case `named`
    case `firstMessage`
    case `knownUnknown`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "named": self = .`named`
        case "first-message": self = .`firstMessage`
        case "unknown": self = .`knownUnknown`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`named`: return "named"
        case .`firstMessage`: return "first-message"
        case .`knownUnknown`: return "unknown"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireCockpitToday: Codable, Sendable {
    public let `observedTotalTokens`: Int64?
    public let `source`: String
    public let `observedOutputTokens`: Int64
    public let `generationTps`: Double?
    public let `bindingBasis`: String
    private enum CodingKeys: String, CodingKey {
        case `observedTotalTokens`
        case `source`
        case `observedOutputTokens`
        case `generationTps`
        case `bindingBasis`
    }
    public init(`observedTotalTokens`: Int64? = nil, `source`: String, `observedOutputTokens`: Int64, `generationTps`: Double? = nil, `bindingBasis`: String) throws {
        self.`observedTotalTokens` = `observedTotalTokens`
        self.`source` = `source`
        self.`observedOutputTokens` = `observedOutputTokens`
        self.`generationTps` = `generationTps`
        self.`bindingBasis` = `bindingBasis`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`observedTotalTokens`), try c.decodeNil(forKey: .`observedTotalTokens`) { throw WireDecodeError.invalidIdentity }
        self.`observedTotalTokens` = try c.decodeIfPresent(Int64.self, forKey: .`observedTotalTokens`)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`observedOutputTokens` = try c.decode(Int64.self, forKey: .`observedOutputTokens`)
        self.`generationTps` = try c.decodeIfPresent(Double.self, forKey: .`generationTps`)
        self.`bindingBasis` = try c.decode(String.self, forKey: .`bindingBasis`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`observedTotalTokens`, forKey: .`observedTotalTokens`)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`observedOutputTokens`, forKey: .`observedOutputTokens`)
        try c.encode(`generationTps`, forKey: .`generationTps`)
        try c.encode(`bindingBasis`, forKey: .`bindingBasis`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitTokenShare: Codable, Sendable {
    public let `base`: WireCockpitShareBase
    public let `state`: WireCockpitShareState
    public let `percent`: Int?
    private enum CodingKeys: String, CodingKey {
        case `base`
        case `state`
        case `percent`
    }
    public init(`base`: WireCockpitShareBase, `state`: WireCockpitShareState, `percent`: Int? = nil) throws {
        self.`base` = `base`
        self.`state` = `state`
        self.`percent` = `percent`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`base` = try c.decode(WireCockpitShareBase.self, forKey: .`base`)
        self.`state` = try c.decode(WireCockpitShareState.self, forKey: .`state`)
        if c.contains(.`percent`), try c.decodeNil(forKey: .`percent`) { throw WireDecodeError.invalidIdentity }
        self.`percent` = try c.decodeIfPresent(Int.self, forKey: .`percent`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`base`, forKey: .`base`)
        try c.encode(`state`, forKey: .`state`)
        try c.encodeIfPresent(`percent`, forKey: .`percent`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitUsage: Codable, Sendable {
    public let `accountingVersion`: Int?
    public let `pricingPublicationId`: String?
    public let `measure`: String
    public let `today`: WireCockpitUsageWindow
    public let `recent7d`: WireCockpitUsageWindow
    public let `recent30d`: WireCockpitUsageWindow
    private enum CodingKeys: String, CodingKey {
        case `accountingVersion`
        case `pricingPublicationId`
        case `measure`
        case `today`
        case `recent7d`
        case `recent30d`
    }
    public init(`accountingVersion`: Int? = nil, `pricingPublicationId`: String? = nil, `measure`: String, `today`: WireCockpitUsageWindow, `recent7d`: WireCockpitUsageWindow, `recent30d`: WireCockpitUsageWindow) throws {
        self.`accountingVersion` = `accountingVersion`
        self.`pricingPublicationId` = `pricingPublicationId`
        self.`measure` = `measure`
        self.`today` = `today`
        self.`recent7d` = `recent7d`
        self.`recent30d` = `recent30d`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`accountingVersion`), try c.decodeNil(forKey: .`accountingVersion`) { throw WireDecodeError.invalidIdentity }
        self.`accountingVersion` = try c.decodeIfPresent(Int.self, forKey: .`accountingVersion`)
        if c.contains(.`pricingPublicationId`), try c.decodeNil(forKey: .`pricingPublicationId`) { throw WireDecodeError.invalidIdentity }
        self.`pricingPublicationId` = try c.decodeIfPresent(String.self, forKey: .`pricingPublicationId`)
        self.`measure` = try c.decode(String.self, forKey: .`measure`)
        self.`today` = try c.decode(WireCockpitUsageWindow.self, forKey: .`today`)
        self.`recent7d` = try c.decode(WireCockpitUsageWindow.self, forKey: .`recent7d`)
        self.`recent30d` = try c.decode(WireCockpitUsageWindow.self, forKey: .`recent30d`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`accountingVersion`, forKey: .`accountingVersion`)
        try c.encodeIfPresent(`pricingPublicationId`, forKey: .`pricingPublicationId`)
        try c.encode(`measure`, forKey: .`measure`)
        try c.encode(`today`, forKey: .`today`)
        try c.encode(`recent7d`, forKey: .`recent7d`)
        try c.encode(`recent30d`, forKey: .`recent30d`)
    }
    private func validate() throws {
    }
}

public struct WireCockpitUsageBinding: Codable, Sendable {
    public let `slots`: [Int64]?
    public let `source`: String
    public let `subscriptionRef`: String?
    public let `state`: WireCockpitBindingState
    public let `reason`: WireCockpitBindingReason?
    public let `sessions`: Int
    public let `tokens`: WireCockpitUsageTokens
    public let `costUsd`: Double?
    public let `pricedTokens`: Int64
    public let `approximate`: Bool?
    private enum CodingKeys: String, CodingKey {
        case `slots`
        case `source`
        case `subscriptionRef`
        case `state`
        case `reason`
        case `sessions`
        case `tokens`
        case `costUsd`
        case `pricedTokens`
        case `approximate`
    }
    public init(`slots`: [Int64]? = nil, `source`: String, `subscriptionRef`: String? = nil, `state`: WireCockpitBindingState, `reason`: WireCockpitBindingReason? = nil, `sessions`: Int, `tokens`: WireCockpitUsageTokens, `costUsd`: Double? = nil, `pricedTokens`: Int64, `approximate`: Bool? = nil) throws {
        self.`slots` = `slots`
        self.`source` = `source`
        self.`subscriptionRef` = `subscriptionRef`
        self.`state` = `state`
        self.`reason` = `reason`
        self.`sessions` = `sessions`
        self.`tokens` = `tokens`
        self.`costUsd` = `costUsd`
        self.`pricedTokens` = `pricedTokens`
        self.`approximate` = `approximate`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`slots`), try c.decodeNil(forKey: .`slots`) { throw WireDecodeError.invalidIdentity }
        self.`slots` = try c.decodeIfPresent([Int64].self, forKey: .`slots`)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`subscriptionRef` = try c.decodeIfPresent(String.self, forKey: .`subscriptionRef`)
        self.`state` = try c.decode(WireCockpitBindingState.self, forKey: .`state`)
        if c.contains(.`reason`), try c.decodeNil(forKey: .`reason`) { throw WireDecodeError.invalidIdentity }
        self.`reason` = try c.decodeIfPresent(WireCockpitBindingReason.self, forKey: .`reason`)
        self.`sessions` = try c.decode(Int.self, forKey: .`sessions`)
        self.`tokens` = try c.decode(WireCockpitUsageTokens.self, forKey: .`tokens`)
        self.`costUsd` = try c.decodeIfPresent(Double.self, forKey: .`costUsd`)
        self.`pricedTokens` = try c.decode(Int64.self, forKey: .`pricedTokens`)
        if c.contains(.`approximate`), try c.decodeNil(forKey: .`approximate`) { throw WireDecodeError.invalidIdentity }
        self.`approximate` = try c.decodeIfPresent(Bool.self, forKey: .`approximate`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`slots`, forKey: .`slots`)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`state`, forKey: .`state`)
        try c.encodeIfPresent(`reason`, forKey: .`reason`)
        try c.encode(`sessions`, forKey: .`sessions`)
        try c.encode(`tokens`, forKey: .`tokens`)
        try c.encode(`costUsd`, forKey: .`costUsd`)
        try c.encode(`pricedTokens`, forKey: .`pricedTokens`)
        try c.encodeIfPresent(`approximate`, forKey: .`approximate`)
    }
    private func validate() throws {
        if let value = `subscriptionRef` { try WireValidation.reference(value) }
        guard `sessions` >= 0 else { throw WireDecodeError.invalidBound }
        guard `pricedTokens` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitUsageOther: Codable, Sendable {
    public let `count`: Int
    public let `tokens`: WireCockpitUsageTokens
    public let `share`: Double
    public let `costUsd`: Double?
    public let `costState`: WireCockpitCostState
    private enum CodingKeys: String, CodingKey {
        case `count`
        case `tokens`
        case `share`
        case `costUsd`
        case `costState`
    }
    public init(`count`: Int, `tokens`: WireCockpitUsageTokens, `share`: Double, `costUsd`: Double? = nil, `costState`: WireCockpitCostState) throws {
        self.`count` = `count`
        self.`tokens` = `tokens`
        self.`share` = `share`
        self.`costUsd` = `costUsd`
        self.`costState` = `costState`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`count` = try c.decode(Int.self, forKey: .`count`)
        self.`tokens` = try c.decode(WireCockpitUsageTokens.self, forKey: .`tokens`)
        self.`share` = try c.decode(Double.self, forKey: .`share`)
        self.`costUsd` = try c.decodeIfPresent(Double.self, forKey: .`costUsd`)
        self.`costState` = try c.decode(WireCockpitCostState.self, forKey: .`costState`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`count`, forKey: .`count`)
        try c.encode(`tokens`, forKey: .`tokens`)
        try c.encode(`share`, forKey: .`share`)
        try c.encode(`costUsd`, forKey: .`costUsd`)
        try c.encode(`costState`, forKey: .`costState`)
    }
    private func validate() throws {
        guard `share` >= 0 else { throw WireDecodeError.invalidBound }
        guard `share` <= 1 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitUsageProject: Codable, Sendable {
    public let `ref`: String
    public let `kind`: WireCockpitProjectKind
    public let `label`: String?
    public let `sessions`: Int
    public let `sources`: [String]
    public let `subscriptionRefs`: [String]
    public let `firstObservedAt`: WireTimestamp
    public let `lastObservedAt`: WireTimestamp
    public let `running`: Bool
    public let `tokens`: WireCockpitUsageTokens
    public let `share`: Double
    public let `costUsd`: Double?
    public let `costState`: WireCockpitCostState
    public let `model`: String?
    public let `modelApprox`: Bool
    public let `effort`: String?
    private enum CodingKeys: String, CodingKey {
        case `ref`
        case `kind`
        case `label`
        case `sessions`
        case `sources`
        case `subscriptionRefs`
        case `firstObservedAt`
        case `lastObservedAt`
        case `running`
        case `tokens`
        case `share`
        case `costUsd`
        case `costState`
        case `model`
        case `modelApprox`
        case `effort`
    }
    public init(`ref`: String, `kind`: WireCockpitProjectKind, `label`: String? = nil, `sessions`: Int, `sources`: [String], `subscriptionRefs`: [String], `firstObservedAt`: WireTimestamp, `lastObservedAt`: WireTimestamp, `running`: Bool, `tokens`: WireCockpitUsageTokens, `share`: Double, `costUsd`: Double? = nil, `costState`: WireCockpitCostState, `model`: String? = nil, `modelApprox`: Bool, `effort`: String? = nil) throws {
        self.`ref` = `ref`
        self.`kind` = `kind`
        self.`label` = `label`
        self.`sessions` = `sessions`
        self.`sources` = `sources`
        self.`subscriptionRefs` = `subscriptionRefs`
        self.`firstObservedAt` = `firstObservedAt`
        self.`lastObservedAt` = `lastObservedAt`
        self.`running` = `running`
        self.`tokens` = `tokens`
        self.`share` = `share`
        self.`costUsd` = `costUsd`
        self.`costState` = `costState`
        self.`model` = `model`
        self.`modelApprox` = `modelApprox`
        self.`effort` = `effort`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`ref` = try c.decode(String.self, forKey: .`ref`)
        self.`kind` = try c.decode(WireCockpitProjectKind.self, forKey: .`kind`)
        self.`label` = try c.decodeIfPresent(String.self, forKey: .`label`)
        self.`sessions` = try c.decode(Int.self, forKey: .`sessions`)
        self.`sources` = try c.decode([String].self, forKey: .`sources`)
        self.`subscriptionRefs` = try c.decode([String].self, forKey: .`subscriptionRefs`)
        self.`firstObservedAt` = try c.decode(WireTimestamp.self, forKey: .`firstObservedAt`)
        self.`lastObservedAt` = try c.decode(WireTimestamp.self, forKey: .`lastObservedAt`)
        self.`running` = try c.decode(Bool.self, forKey: .`running`)
        self.`tokens` = try c.decode(WireCockpitUsageTokens.self, forKey: .`tokens`)
        self.`share` = try c.decode(Double.self, forKey: .`share`)
        self.`costUsd` = try c.decodeIfPresent(Double.self, forKey: .`costUsd`)
        self.`costState` = try c.decode(WireCockpitCostState.self, forKey: .`costState`)
        self.`model` = try c.decodeIfPresent(String.self, forKey: .`model`)
        self.`modelApprox` = try c.decode(Bool.self, forKey: .`modelApprox`)
        self.`effort` = try c.decodeIfPresent(String.self, forKey: .`effort`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`ref`, forKey: .`ref`)
        try c.encode(`kind`, forKey: .`kind`)
        try c.encode(`label`, forKey: .`label`)
        try c.encode(`sessions`, forKey: .`sessions`)
        try c.encode(`sources`, forKey: .`sources`)
        try c.encode(`subscriptionRefs`, forKey: .`subscriptionRefs`)
        try c.encode(`firstObservedAt`, forKey: .`firstObservedAt`)
        try c.encode(`lastObservedAt`, forKey: .`lastObservedAt`)
        try c.encode(`running`, forKey: .`running`)
        try c.encode(`tokens`, forKey: .`tokens`)
        try c.encode(`share`, forKey: .`share`)
        try c.encode(`costUsd`, forKey: .`costUsd`)
        try c.encode(`costState`, forKey: .`costState`)
        try c.encode(`model`, forKey: .`model`)
        try c.encode(`modelApprox`, forKey: .`modelApprox`)
        try c.encode(`effort`, forKey: .`effort`)
    }
    private func validate() throws {
        guard `share` >= 0 else { throw WireDecodeError.invalidBound }
        guard `share` <= 1 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitUsageProjectScope: Codable, Sendable {
    public let `subscriptionRef`: String
    public let `sessionCount`: Int
    public let `projects`: [WireCockpitUsageScopedProject]
    public let `otherProjects`: Int
    public let `models`: [WireCockpitUsageScopedModel]?
    public let `otherModels`: Int?
    private enum CodingKeys: String, CodingKey {
        case `subscriptionRef`
        case `sessionCount`
        case `projects`
        case `otherProjects`
        case `models`
        case `otherModels`
    }
    public init(`subscriptionRef`: String, `sessionCount`: Int, `projects`: [WireCockpitUsageScopedProject], `otherProjects`: Int, `models`: [WireCockpitUsageScopedModel]? = nil, `otherModels`: Int? = nil) throws {
        self.`subscriptionRef` = `subscriptionRef`
        self.`sessionCount` = `sessionCount`
        self.`projects` = `projects`
        self.`otherProjects` = `otherProjects`
        self.`models` = `models`
        self.`otherModels` = `otherModels`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`subscriptionRef` = try c.decode(String.self, forKey: .`subscriptionRef`)
        self.`sessionCount` = try c.decode(Int.self, forKey: .`sessionCount`)
        self.`projects` = try c.decode([WireCockpitUsageScopedProject].self, forKey: .`projects`)
        self.`otherProjects` = try c.decode(Int.self, forKey: .`otherProjects`)
        if c.contains(.`models`), try c.decodeNil(forKey: .`models`) { throw WireDecodeError.invalidIdentity }
        self.`models` = try c.decodeIfPresent([WireCockpitUsageScopedModel].self, forKey: .`models`)
        if c.contains(.`otherModels`), try c.decodeNil(forKey: .`otherModels`) { throw WireDecodeError.invalidIdentity }
        self.`otherModels` = try c.decodeIfPresent(Int.self, forKey: .`otherModels`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`sessionCount`, forKey: .`sessionCount`)
        try c.encode(`projects`, forKey: .`projects`)
        try c.encode(`otherProjects`, forKey: .`otherProjects`)
        try c.encodeIfPresent(`models`, forKey: .`models`)
        try c.encodeIfPresent(`otherModels`, forKey: .`otherModels`)
    }
    private func validate() throws {
        try WireValidation.reference(`subscriptionRef`)
        guard `sessionCount` >= 0 else { throw WireDecodeError.invalidBound }
        guard `otherProjects` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitUsageScopedModel: Codable, Sendable {
    public let `model`: String
    public let `modelDisplay`: String?
    public let `tokens`: Int64
    public let `effort`: String?
    public let `lastObservedAt`: WireTimestamp
    private enum CodingKeys: String, CodingKey {
        case `model`
        case `modelDisplay`
        case `tokens`
        case `effort`
        case `lastObservedAt`
    }
    public init(`model`: String, `modelDisplay`: String? = nil, `tokens`: Int64, `effort`: String? = nil, `lastObservedAt`: WireTimestamp) throws {
        self.`model` = `model`
        self.`modelDisplay` = `modelDisplay`
        self.`tokens` = `tokens`
        self.`effort` = `effort`
        self.`lastObservedAt` = `lastObservedAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`model` = try c.decode(String.self, forKey: .`model`)
        if c.contains(.`modelDisplay`), try c.decodeNil(forKey: .`modelDisplay`) { throw WireDecodeError.invalidIdentity }
        self.`modelDisplay` = try c.decodeIfPresent(String.self, forKey: .`modelDisplay`)
        self.`tokens` = try c.decode(Int64.self, forKey: .`tokens`)
        self.`effort` = try c.decodeIfPresent(String.self, forKey: .`effort`)
        self.`lastObservedAt` = try c.decode(WireTimestamp.self, forKey: .`lastObservedAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`model`, forKey: .`model`)
        try c.encodeIfPresent(`modelDisplay`, forKey: .`modelDisplay`)
        try c.encode(`tokens`, forKey: .`tokens`)
        try c.encode(`effort`, forKey: .`effort`)
        try c.encode(`lastObservedAt`, forKey: .`lastObservedAt`)
    }
    private func validate() throws {
        guard `tokens` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitUsageScopedProject: Codable, Sendable {
    public let `kind`: WireCockpitProjectKind
    public let `label`: String?
    public let `tokens`: Int64
    public let `sessions`: Int
    private enum CodingKeys: String, CodingKey {
        case `kind`
        case `label`
        case `tokens`
        case `sessions`
    }
    public init(`kind`: WireCockpitProjectKind, `label`: String? = nil, `tokens`: Int64, `sessions`: Int) throws {
        self.`kind` = `kind`
        self.`label` = `label`
        self.`tokens` = `tokens`
        self.`sessions` = `sessions`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`kind` = try c.decode(WireCockpitProjectKind.self, forKey: .`kind`)
        self.`label` = try c.decodeIfPresent(String.self, forKey: .`label`)
        self.`tokens` = try c.decode(Int64.self, forKey: .`tokens`)
        self.`sessions` = try c.decode(Int.self, forKey: .`sessions`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`kind`, forKey: .`kind`)
        try c.encode(`label`, forKey: .`label`)
        try c.encode(`tokens`, forKey: .`tokens`)
        try c.encode(`sessions`, forKey: .`sessions`)
    }
    private func validate() throws {
        guard `tokens` >= 0 else { throw WireDecodeError.invalidBound }
        guard `sessions` >= 1 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitUsageSession: Codable, Sendable {
    public let `sessionRef`: String
    public let `source`: String
    public let `subscriptionRef`: String?
    public let `projectRef`: String?
    public let `projectKind`: WireCockpitProjectKind
    public let `projectLabel`: String?
    public let `projectState`: WireCockpitProjectState
    public let `title`: String?
    public let `firstObservedAt`: WireTimestamp
    public let `lastObservedAt`: WireTimestamp
    public let `running`: Bool
    public let `tokens`: WireCockpitUsageTokens
    public let `share`: Double
    public let `costUsd`: Double?
    public let `costState`: WireCockpitCostState
    public let `model`: String?
    public let `modelDisplay`: String?
    public let `modelApprox`: Bool
    public let `effort`: String?
    public let `titleOrigin`: WireCockpitTitleOrigin?
    public let `tokenShares`: [WireCockpitTokenShare]?
    public let `lastModel`: WireCockpitLastModel?
    public let `sameMinuteNumber`: Int?
    private enum CodingKeys: String, CodingKey {
        case `sessionRef`
        case `source`
        case `subscriptionRef`
        case `projectRef`
        case `projectKind`
        case `projectLabel`
        case `projectState`
        case `title`
        case `firstObservedAt`
        case `lastObservedAt`
        case `running`
        case `tokens`
        case `share`
        case `costUsd`
        case `costState`
        case `model`
        case `modelDisplay`
        case `modelApprox`
        case `effort`
        case `titleOrigin`
        case `tokenShares`
        case `lastModel`
        case `sameMinuteNumber`
    }
    public init(`sessionRef`: String, `source`: String, `subscriptionRef`: String? = nil, `projectRef`: String? = nil, `projectKind`: WireCockpitProjectKind, `projectLabel`: String? = nil, `projectState`: WireCockpitProjectState, `title`: String? = nil, `firstObservedAt`: WireTimestamp, `lastObservedAt`: WireTimestamp, `running`: Bool, `tokens`: WireCockpitUsageTokens, `share`: Double, `costUsd`: Double? = nil, `costState`: WireCockpitCostState, `model`: String? = nil, `modelDisplay`: String? = nil, `modelApprox`: Bool, `effort`: String? = nil, `titleOrigin`: WireCockpitTitleOrigin? = nil, `tokenShares`: [WireCockpitTokenShare]? = nil, `lastModel`: WireCockpitLastModel? = nil, `sameMinuteNumber`: Int? = nil) throws {
        self.`sessionRef` = `sessionRef`
        self.`source` = `source`
        self.`subscriptionRef` = `subscriptionRef`
        self.`projectRef` = `projectRef`
        self.`projectKind` = `projectKind`
        self.`projectLabel` = `projectLabel`
        self.`projectState` = `projectState`
        self.`title` = `title`
        self.`firstObservedAt` = `firstObservedAt`
        self.`lastObservedAt` = `lastObservedAt`
        self.`running` = `running`
        self.`tokens` = `tokens`
        self.`share` = `share`
        self.`costUsd` = `costUsd`
        self.`costState` = `costState`
        self.`model` = `model`
        self.`modelDisplay` = `modelDisplay`
        self.`modelApprox` = `modelApprox`
        self.`effort` = `effort`
        self.`titleOrigin` = `titleOrigin`
        self.`tokenShares` = `tokenShares`
        self.`lastModel` = `lastModel`
        self.`sameMinuteNumber` = `sameMinuteNumber`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`sessionRef` = try c.decode(String.self, forKey: .`sessionRef`)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`subscriptionRef` = try c.decodeIfPresent(String.self, forKey: .`subscriptionRef`)
        self.`projectRef` = try c.decodeIfPresent(String.self, forKey: .`projectRef`)
        self.`projectKind` = try c.decode(WireCockpitProjectKind.self, forKey: .`projectKind`)
        self.`projectLabel` = try c.decodeIfPresent(String.self, forKey: .`projectLabel`)
        self.`projectState` = try c.decode(WireCockpitProjectState.self, forKey: .`projectState`)
        self.`title` = try c.decodeIfPresent(String.self, forKey: .`title`)
        self.`firstObservedAt` = try c.decode(WireTimestamp.self, forKey: .`firstObservedAt`)
        self.`lastObservedAt` = try c.decode(WireTimestamp.self, forKey: .`lastObservedAt`)
        self.`running` = try c.decode(Bool.self, forKey: .`running`)
        self.`tokens` = try c.decode(WireCockpitUsageTokens.self, forKey: .`tokens`)
        self.`share` = try c.decode(Double.self, forKey: .`share`)
        self.`costUsd` = try c.decodeIfPresent(Double.self, forKey: .`costUsd`)
        self.`costState` = try c.decode(WireCockpitCostState.self, forKey: .`costState`)
        self.`model` = try c.decodeIfPresent(String.self, forKey: .`model`)
        if c.contains(.`modelDisplay`), try c.decodeNil(forKey: .`modelDisplay`) { throw WireDecodeError.invalidIdentity }
        self.`modelDisplay` = try c.decodeIfPresent(String.self, forKey: .`modelDisplay`)
        self.`modelApprox` = try c.decode(Bool.self, forKey: .`modelApprox`)
        self.`effort` = try c.decodeIfPresent(String.self, forKey: .`effort`)
        if c.contains(.`titleOrigin`), try c.decodeNil(forKey: .`titleOrigin`) { throw WireDecodeError.invalidIdentity }
        self.`titleOrigin` = try c.decodeIfPresent(WireCockpitTitleOrigin.self, forKey: .`titleOrigin`)
        if c.contains(.`tokenShares`), try c.decodeNil(forKey: .`tokenShares`) { throw WireDecodeError.invalidIdentity }
        self.`tokenShares` = try c.decodeIfPresent([WireCockpitTokenShare].self, forKey: .`tokenShares`)
        if c.contains(.`lastModel`), try c.decodeNil(forKey: .`lastModel`) { throw WireDecodeError.invalidIdentity }
        self.`lastModel` = try c.decodeIfPresent(WireCockpitLastModel.self, forKey: .`lastModel`)
        if c.contains(.`sameMinuteNumber`), try c.decodeNil(forKey: .`sameMinuteNumber`) { throw WireDecodeError.invalidIdentity }
        self.`sameMinuteNumber` = try c.decodeIfPresent(Int.self, forKey: .`sameMinuteNumber`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`sessionRef`, forKey: .`sessionRef`)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`projectRef`, forKey: .`projectRef`)
        try c.encode(`projectKind`, forKey: .`projectKind`)
        try c.encode(`projectLabel`, forKey: .`projectLabel`)
        try c.encode(`projectState`, forKey: .`projectState`)
        try c.encode(`title`, forKey: .`title`)
        try c.encode(`firstObservedAt`, forKey: .`firstObservedAt`)
        try c.encode(`lastObservedAt`, forKey: .`lastObservedAt`)
        try c.encode(`running`, forKey: .`running`)
        try c.encode(`tokens`, forKey: .`tokens`)
        try c.encode(`share`, forKey: .`share`)
        try c.encode(`costUsd`, forKey: .`costUsd`)
        try c.encode(`costState`, forKey: .`costState`)
        try c.encode(`model`, forKey: .`model`)
        try c.encodeIfPresent(`modelDisplay`, forKey: .`modelDisplay`)
        try c.encode(`modelApprox`, forKey: .`modelApprox`)
        try c.encode(`effort`, forKey: .`effort`)
        try c.encodeIfPresent(`titleOrigin`, forKey: .`titleOrigin`)
        try c.encodeIfPresent(`tokenShares`, forKey: .`tokenShares`)
        try c.encodeIfPresent(`lastModel`, forKey: .`lastModel`)
        try c.encodeIfPresent(`sameMinuteNumber`, forKey: .`sameMinuteNumber`)
    }
    private func validate() throws {
        try WireValidation.reference(`sessionRef`)
        if let value = `subscriptionRef` { try WireValidation.reference(value) }
        guard `share` >= 0 else { throw WireDecodeError.invalidBound }
        guard `share` <= 1 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitUsageTokens: Codable, Sendable {
    public let `total`: Int64
    public let `input`: Int64
    public let `output`: Int64
    public let `cacheRead`: Int64
    public let `cacheWrite`: Int64
    public let `complete`: Bool
    private enum CodingKeys: String, CodingKey {
        case `total`
        case `input`
        case `output`
        case `cacheRead`
        case `cacheWrite`
        case `complete`
    }
    public init(`total`: Int64, `input`: Int64, `output`: Int64, `cacheRead`: Int64, `cacheWrite`: Int64, `complete`: Bool) throws {
        self.`total` = `total`
        self.`input` = `input`
        self.`output` = `output`
        self.`cacheRead` = `cacheRead`
        self.`cacheWrite` = `cacheWrite`
        self.`complete` = `complete`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`total` = try c.decode(Int64.self, forKey: .`total`)
        self.`input` = try c.decode(Int64.self, forKey: .`input`)
        self.`output` = try c.decode(Int64.self, forKey: .`output`)
        self.`cacheRead` = try c.decode(Int64.self, forKey: .`cacheRead`)
        self.`cacheWrite` = try c.decode(Int64.self, forKey: .`cacheWrite`)
        self.`complete` = try c.decode(Bool.self, forKey: .`complete`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`total`, forKey: .`total`)
        try c.encode(`input`, forKey: .`input`)
        try c.encode(`output`, forKey: .`output`)
        try c.encode(`cacheRead`, forKey: .`cacheRead`)
        try c.encode(`cacheWrite`, forKey: .`cacheWrite`)
        try c.encode(`complete`, forKey: .`complete`)
    }
    private func validate() throws {
        guard `total` >= 0 else { throw WireDecodeError.invalidBound }
        guard `input` >= 0 else { throw WireDecodeError.invalidBound }
        guard `output` >= 0 else { throw WireDecodeError.invalidBound }
        guard `cacheRead` >= 0 else { throw WireDecodeError.invalidBound }
        guard `cacheWrite` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireCockpitUsageWindow: Codable, Sendable {
    public let `bindings`: [WireCockpitUsageBinding]?
    public let `tokens`: WireCockpitUsageTokens
    public let `costUsd`: Double?
    public let `costState`: WireCockpitCostState
    public let `sessionCount`: Int
    public let `projectCount`: Int
    public let `projects`: [WireCockpitUsageProject]
    public let `sessions`: [WireCockpitUsageSession]
    public let `otherProjects`: WireCockpitUsageOther
    public let `otherSessions`: WireCockpitUsageOther
    public let `backgroundReview`: WireCockpitBackgroundReview?
    public let `subscriptionProjects`: [WireCockpitUsageProjectScope]?
    public let `unboundModels`: [WireCockpitUsageScopedModel]?
    public let `otherSubscriptionProjects`: Int?
    public let `otherUnboundModels`: Int?
    private enum CodingKeys: String, CodingKey {
        case `bindings`
        case `tokens`
        case `costUsd`
        case `costState`
        case `sessionCount`
        case `projectCount`
        case `projects`
        case `sessions`
        case `otherProjects`
        case `otherSessions`
        case `backgroundReview`
        case `subscriptionProjects`
        case `unboundModels`
        case `otherSubscriptionProjects`
        case `otherUnboundModels`
    }
    public init(`bindings`: [WireCockpitUsageBinding]? = nil, `tokens`: WireCockpitUsageTokens, `costUsd`: Double? = nil, `costState`: WireCockpitCostState, `sessionCount`: Int, `projectCount`: Int, `projects`: [WireCockpitUsageProject], `sessions`: [WireCockpitUsageSession], `otherProjects`: WireCockpitUsageOther, `otherSessions`: WireCockpitUsageOther, `backgroundReview`: WireCockpitBackgroundReview? = nil, `subscriptionProjects`: [WireCockpitUsageProjectScope]? = nil, `unboundModels`: [WireCockpitUsageScopedModel]? = nil, `otherSubscriptionProjects`: Int? = nil, `otherUnboundModels`: Int? = nil) throws {
        self.`bindings` = `bindings`
        self.`tokens` = `tokens`
        self.`costUsd` = `costUsd`
        self.`costState` = `costState`
        self.`sessionCount` = `sessionCount`
        self.`projectCount` = `projectCount`
        self.`projects` = `projects`
        self.`sessions` = `sessions`
        self.`otherProjects` = `otherProjects`
        self.`otherSessions` = `otherSessions`
        self.`backgroundReview` = `backgroundReview`
        self.`subscriptionProjects` = `subscriptionProjects`
        self.`unboundModels` = `unboundModels`
        self.`otherSubscriptionProjects` = `otherSubscriptionProjects`
        self.`otherUnboundModels` = `otherUnboundModels`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`bindings`), try c.decodeNil(forKey: .`bindings`) { throw WireDecodeError.invalidIdentity }
        self.`bindings` = try c.decodeIfPresent([WireCockpitUsageBinding].self, forKey: .`bindings`)
        self.`tokens` = try c.decode(WireCockpitUsageTokens.self, forKey: .`tokens`)
        self.`costUsd` = try c.decodeIfPresent(Double.self, forKey: .`costUsd`)
        self.`costState` = try c.decode(WireCockpitCostState.self, forKey: .`costState`)
        self.`sessionCount` = try c.decode(Int.self, forKey: .`sessionCount`)
        self.`projectCount` = try c.decode(Int.self, forKey: .`projectCount`)
        self.`projects` = try c.decode([WireCockpitUsageProject].self, forKey: .`projects`)
        self.`sessions` = try c.decode([WireCockpitUsageSession].self, forKey: .`sessions`)
        self.`otherProjects` = try c.decode(WireCockpitUsageOther.self, forKey: .`otherProjects`)
        self.`otherSessions` = try c.decode(WireCockpitUsageOther.self, forKey: .`otherSessions`)
        self.`backgroundReview` = try c.decodeIfPresent(WireCockpitBackgroundReview.self, forKey: .`backgroundReview`)
        if c.contains(.`subscriptionProjects`), try c.decodeNil(forKey: .`subscriptionProjects`) { throw WireDecodeError.invalidIdentity }
        self.`subscriptionProjects` = try c.decodeIfPresent([WireCockpitUsageProjectScope].self, forKey: .`subscriptionProjects`)
        if c.contains(.`unboundModels`), try c.decodeNil(forKey: .`unboundModels`) { throw WireDecodeError.invalidIdentity }
        self.`unboundModels` = try c.decodeIfPresent([WireCockpitUsageScopedModel].self, forKey: .`unboundModels`)
        if c.contains(.`otherSubscriptionProjects`), try c.decodeNil(forKey: .`otherSubscriptionProjects`) { throw WireDecodeError.invalidIdentity }
        self.`otherSubscriptionProjects` = try c.decodeIfPresent(Int.self, forKey: .`otherSubscriptionProjects`)
        if c.contains(.`otherUnboundModels`), try c.decodeNil(forKey: .`otherUnboundModels`) { throw WireDecodeError.invalidIdentity }
        self.`otherUnboundModels` = try c.decodeIfPresent(Int.self, forKey: .`otherUnboundModels`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`bindings`, forKey: .`bindings`)
        try c.encode(`tokens`, forKey: .`tokens`)
        try c.encode(`costUsd`, forKey: .`costUsd`)
        try c.encode(`costState`, forKey: .`costState`)
        try c.encode(`sessionCount`, forKey: .`sessionCount`)
        try c.encode(`projectCount`, forKey: .`projectCount`)
        try c.encode(`projects`, forKey: .`projects`)
        try c.encode(`sessions`, forKey: .`sessions`)
        try c.encode(`otherProjects`, forKey: .`otherProjects`)
        try c.encode(`otherSessions`, forKey: .`otherSessions`)
        try c.encode(`backgroundReview`, forKey: .`backgroundReview`)
        try c.encodeIfPresent(`subscriptionProjects`, forKey: .`subscriptionProjects`)
        try c.encodeIfPresent(`unboundModels`, forKey: .`unboundModels`)
        try c.encodeIfPresent(`otherSubscriptionProjects`, forKey: .`otherSubscriptionProjects`)
        try c.encodeIfPresent(`otherUnboundModels`, forKey: .`otherUnboundModels`)
    }
    private func validate() throws {
    }
}

public struct WireConsentFacts: Codable, Sendable {
    public let `readerRoutes`: [WireReaderRouteFact]?
    public let `consentTextVersion`: Int
    public let `scopes`: [WireConsentScope]
    public let `firstRunUsage`: WireFirstRunUsage?
    private enum CodingKeys: String, CodingKey {
        case `readerRoutes`
        case `consentTextVersion`
        case `scopes`
        case `firstRunUsage`
    }
    public init(`readerRoutes`: [WireReaderRouteFact]? = nil, `consentTextVersion`: Int, `scopes`: [WireConsentScope], `firstRunUsage`: WireFirstRunUsage? = nil) throws {
        self.`readerRoutes` = `readerRoutes`
        self.`consentTextVersion` = `consentTextVersion`
        self.`scopes` = `scopes`
        self.`firstRunUsage` = `firstRunUsage`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`readerRoutes` = try? c.decodeIfPresent([WireReaderRouteFact].self, forKey: .`readerRoutes`)
        self.`consentTextVersion` = try c.decode(Int.self, forKey: .`consentTextVersion`)
        self.`scopes` = try c.decode([WireConsentScope].self, forKey: .`scopes`)
        self.`firstRunUsage` = try? c.decodeIfPresent(WireFirstRunUsage.self, forKey: .`firstRunUsage`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`readerRoutes`, forKey: .`readerRoutes`)
        try c.encode(`consentTextVersion`, forKey: .`consentTextVersion`)
        try c.encode(`scopes`, forKey: .`scopes`)
        try c.encodeIfPresent(`firstRunUsage`, forKey: .`firstRunUsage`)
    }
    private func validate() throws {
    }
}

public struct WireConsentGrantParams: Codable, Sendable {
    public let `requestId`: String
    public let `expectStoreEpoch`: String
    public let `expectGeneration`: UInt64
    public let `consentTextVersion`: Int
    public let `allow`: [String]
    public let `deny`: [String]
    public let `stopHistory`: [String]?
    public let `forget`: [String]?
    public let `keychain`: [String: WireKeychainChoice]?
    public let `partial`: Bool?
    private enum CodingKeys: String, CodingKey {
        case `requestId`
        case `expectStoreEpoch`
        case `expectGeneration`
        case `consentTextVersion`
        case `allow`
        case `deny`
        case `stopHistory`
        case `forget`
        case `keychain`
        case `partial`
    }
    public init(`requestId`: String, `expectStoreEpoch`: String, `expectGeneration`: UInt64, `consentTextVersion`: Int, `allow`: [String], `deny`: [String], `stopHistory`: [String]? = nil, `forget`: [String]? = nil, `keychain`: [String: WireKeychainChoice]? = nil, `partial`: Bool? = nil) throws {
        self.`requestId` = `requestId`
        self.`expectStoreEpoch` = `expectStoreEpoch`
        self.`expectGeneration` = `expectGeneration`
        self.`consentTextVersion` = `consentTextVersion`
        self.`allow` = `allow`
        self.`deny` = `deny`
        self.`stopHistory` = `stopHistory`
        self.`forget` = `forget`
        self.`keychain` = `keychain`
        self.`partial` = `partial`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`requestId` = try c.decode(String.self, forKey: .`requestId`)
        self.`expectStoreEpoch` = try c.decode(String.self, forKey: .`expectStoreEpoch`)
        self.`expectGeneration` = try c.decode(UInt64.self, forKey: .`expectGeneration`)
        self.`consentTextVersion` = try c.decode(Int.self, forKey: .`consentTextVersion`)
        self.`allow` = try c.decode([String].self, forKey: .`allow`)
        self.`deny` = try c.decode([String].self, forKey: .`deny`)
        self.`stopHistory` = try c.decodeIfPresent([String].self, forKey: .`stopHistory`)
        self.`forget` = try c.decodeIfPresent([String].self, forKey: .`forget`)
        self.`keychain` = try c.decodeIfPresent([String: WireKeychainChoice].self, forKey: .`keychain`)
        self.`partial` = try c.decodeIfPresent(Bool.self, forKey: .`partial`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`requestId`, forKey: .`requestId`)
        try c.encode(`expectStoreEpoch`, forKey: .`expectStoreEpoch`)
        try c.encode(`expectGeneration`, forKey: .`expectGeneration`)
        try c.encode(`consentTextVersion`, forKey: .`consentTextVersion`)
        try c.encode(`allow`, forKey: .`allow`)
        try c.encode(`deny`, forKey: .`deny`)
        try c.encodeIfPresent(`stopHistory`, forKey: .`stopHistory`)
        try c.encodeIfPresent(`forget`, forKey: .`forget`)
        try c.encodeIfPresent(`keychain`, forKey: .`keychain`)
        try c.encodeIfPresent(`partial`, forKey: .`partial`)
    }
    private func validate() throws {
        try WireValidation.identity(`requestId`)
        try WireValidation.identity(`expectStoreEpoch`)
        guard `expectGeneration` >= 0 else { throw WireDecodeError.invalidBound }
        for scope in allow + deny + (forget ?? []) { try WireValidation.identity(scope) }
        for (scope, choice) in keychain ?? [:] {
            try WireValidation.identity(scope)
            guard ["allow", "deny"].contains(choice.rawValue) else { throw WireDecodeError.invalidAuthorization }
        }
    }
}

public struct WireConsentReceipt: Codable, Sendable {
    public let `requestId`: String
    public let `committed`: Bool
    public let `committedGeneration`: UInt64?
    public let `cleanupPending`: [String]?
    public let `code`: WireReceiptCode
    public let `refused`: [WireConsentRefusal]?
    private enum CodingKeys: String, CodingKey {
        case `requestId`
        case `committed`
        case `committedGeneration`
        case `cleanupPending`
        case `code`
        case `refused`
    }
    public init(`requestId`: String, `committed`: Bool, `committedGeneration`: UInt64? = nil, `cleanupPending`: [String]? = nil, `code`: WireReceiptCode, `refused`: [WireConsentRefusal]? = nil) throws {
        self.`requestId` = `requestId`
        self.`committed` = `committed`
        self.`committedGeneration` = `committedGeneration`
        self.`cleanupPending` = `cleanupPending`
        self.`code` = `code`
        self.`refused` = `refused`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`requestId` = try c.decode(String.self, forKey: .`requestId`)
        self.`committed` = try c.decode(Bool.self, forKey: .`committed`)
        self.`committedGeneration` = try c.decodeIfPresent(UInt64.self, forKey: .`committedGeneration`)
        self.`cleanupPending` = try c.decodeIfPresent([String].self, forKey: .`cleanupPending`)
        self.`code` = try c.decode(WireReceiptCode.self, forKey: .`code`)
        self.`refused` = try c.decodeIfPresent([WireConsentRefusal].self, forKey: .`refused`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`requestId`, forKey: .`requestId`)
        try c.encode(`committed`, forKey: .`committed`)
        try c.encode(`committedGeneration`, forKey: .`committedGeneration`)
        try c.encodeIfPresent(`cleanupPending`, forKey: .`cleanupPending`)
        try c.encode(`code`, forKey: .`code`)
        try c.encodeIfPresent(`refused`, forKey: .`refused`)
    }
    private func validate() throws {
        try WireValidation.identity(`requestId`)
        if committed && committedGeneration == nil { throw WireDecodeError.invalidAuthorization }
        guard code.isKnown else { throw WireDecodeError.invalidAuthorization }
    }
}

public struct WireConsentRefusal: Codable, Sendable {
    public let `tool`: String
    public let `reason`: String
    private enum CodingKeys: String, CodingKey {
        case `tool`
        case `reason`
    }
    public init(`tool`: String, `reason`: String) throws {
        self.`tool` = `tool`
        self.`reason` = `reason`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`tool` = try c.decode(String.self, forKey: .`tool`)
        self.`reason` = try c.decode(String.self, forKey: .`reason`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`tool`, forKey: .`tool`)
        try c.encode(`reason`, forKey: .`reason`)
    }
    private func validate() throws {
        try WireValidation.identity(`tool`)
    }
}

public struct WireConsentScope: Codable, Sendable {
    public let `scope`: String
    public let `tool`: String
    public let `route`: RowsRoute
    public let `detected`: Bool
    public let `retired`: Bool
    public let `state`: WireConsentState
    public let `defaultCheck`: Bool
    public let `keychain`: WireKeychainChoice?
    public let `cleanupPending`: Bool
    public let `disabledReason`: WireScopeDisabledReason?
    public let `historyKept`: Bool?
    private enum CodingKeys: String, CodingKey {
        case `scope`
        case `tool`
        case `route`
        case `detected`
        case `retired`
        case `state`
        case `defaultCheck`
        case `keychain`
        case `cleanupPending`
        case `disabledReason`
        case `historyKept`
    }
    public init(`scope`: String, `tool`: String, `route`: RowsRoute, `detected`: Bool, `retired`: Bool, `state`: WireConsentState, `defaultCheck`: Bool, `keychain`: WireKeychainChoice? = nil, `cleanupPending`: Bool, `disabledReason`: WireScopeDisabledReason? = nil, `historyKept`: Bool? = nil) throws {
        self.`scope` = `scope`
        self.`tool` = `tool`
        self.`route` = `route`
        self.`detected` = `detected`
        self.`retired` = `retired`
        self.`state` = `state`
        self.`defaultCheck` = `defaultCheck`
        self.`keychain` = `keychain`
        self.`cleanupPending` = `cleanupPending`
        self.`disabledReason` = `disabledReason`
        self.`historyKept` = `historyKept`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`scope` = try c.decode(String.self, forKey: .`scope`)
        self.`tool` = try c.decode(String.self, forKey: .`tool`)
        self.`route` = try c.decode(RowsRoute.self, forKey: .`route`)
        self.`detected` = try c.decode(Bool.self, forKey: .`detected`)
        self.`retired` = try c.decode(Bool.self, forKey: .`retired`)
        self.`state` = try c.decode(WireConsentState.self, forKey: .`state`)
        self.`defaultCheck` = try c.decode(Bool.self, forKey: .`defaultCheck`)
        self.`keychain` = try c.decodeIfPresent(WireKeychainChoice.self, forKey: .`keychain`)
        self.`cleanupPending` = try c.decode(Bool.self, forKey: .`cleanupPending`)
        self.`disabledReason` = try? c.decodeIfPresent(WireScopeDisabledReason.self, forKey: .`disabledReason`)
        self.`historyKept` = try? c.decodeIfPresent(Bool.self, forKey: .`historyKept`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`scope`, forKey: .`scope`)
        try c.encode(`tool`, forKey: .`tool`)
        try c.encode(`route`, forKey: .`route`)
        try c.encode(`detected`, forKey: .`detected`)
        try c.encode(`retired`, forKey: .`retired`)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`defaultCheck`, forKey: .`defaultCheck`)
        try c.encode(`keychain`, forKey: .`keychain`)
        try c.encode(`cleanupPending`, forKey: .`cleanupPending`)
        try c.encodeIfPresent(`disabledReason`, forKey: .`disabledReason`)
        try c.encodeIfPresent(`historyKept`, forKey: .`historyKept`)
    }
    private func validate() throws {
        try WireValidation.identity(`scope`)
        try WireValidation.identity(`tool`)
        guard `state`.isKnown else { throw WireDecodeError.invalidAuthorization }
        if let value = `keychain`, !value.isKnown { throw WireDecodeError.invalidAuthorization }
    }
}

public enum WireConsentState: Codable, Sendable, Equatable {
    case `allowed`
    case `denied`
    case `unset`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "allowed": self = .`allowed`
        case "denied": self = .`denied`
        case "unset": self = .`unset`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`allowed`: return "allowed"
        case .`denied`: return "denied"
        case .`unset`: return "unset"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WireCredentialOutcome: Codable, Sendable, Equatable {
    case `ok`
    case `canceled`
    case `denied`
    case `notFound`
    case `interactionRequired`
    case `timeout`
    case `error`
    case `loginExpired`
    case `temporarilyUnavailable`
    case `saveUnconfirmed`
    case `removalUnfinished`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "ok": self = .`ok`
        case "canceled": self = .`canceled`
        case "denied": self = .`denied`
        case "not_found": self = .`notFound`
        case "interaction_required": self = .`interactionRequired`
        case "timeout": self = .`timeout`
        case "error": self = .`error`
        case "login_expired": self = .`loginExpired`
        case "temporarily_unavailable": self = .`temporarilyUnavailable`
        case "save_unconfirmed": self = .`saveUnconfirmed`
        case "removal_unfinished": self = .`removalUnfinished`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`ok`: return "ok"
        case .`canceled`: return "canceled"
        case .`denied`: return "denied"
        case .`notFound`: return "not_found"
        case .`interactionRequired`: return "interaction_required"
        case .`timeout`: return "timeout"
        case .`error`: return "error"
        case .`loginExpired`: return "login_expired"
        case .`temporarilyUnavailable`: return "temporarily_unavailable"
        case .`saveUnconfirmed`: return "save_unconfirmed"
        case .`removalUnfinished`: return "removal_unfinished"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireCredentialRequest: Codable, Sendable {
    public let `operationId`: String
    public let `provider`: String
    public let `scope`: String
    public let `interactive`: Bool
    private enum CodingKeys: String, CodingKey {
        case `operationId`
        case `provider`
        case `scope`
        case `interactive`
    }
    public init(`operationId`: String, `provider`: String, `scope`: String, `interactive`: Bool) throws {
        self.`operationId` = `operationId`
        self.`provider` = `provider`
        self.`scope` = `scope`
        self.`interactive` = `interactive`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`operationId` = try c.decode(String.self, forKey: .`operationId`)
        self.`provider` = try c.decode(String.self, forKey: .`provider`)
        self.`scope` = try c.decode(String.self, forKey: .`scope`)
        self.`interactive` = try c.decode(Bool.self, forKey: .`interactive`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`operationId`, forKey: .`operationId`)
        try c.encode(`provider`, forKey: .`provider`)
        try c.encode(`scope`, forKey: .`scope`)
        try c.encode(`interactive`, forKey: .`interactive`)
    }
    private func validate() throws {
        try WireValidation.identity(`operationId`)
        try WireValidation.identity(`provider`)
        try WireValidation.identity(`scope`)
    }
}

public struct WireCredentialResult: Codable, Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    public let `operationId`: String
    public let `outcome`: WireCredentialOutcome
    public let `accessToken`: String?
    public let `expiresAt`: WireTimestamp?
    private enum CodingKeys: String, CodingKey {
        case `operationId`
        case `outcome`
        case `accessToken`
        case `expiresAt`
    }
    public init(`operationId`: String, `outcome`: WireCredentialOutcome, `accessToken`: String? = nil, `expiresAt`: WireTimestamp? = nil) throws {
        self.`operationId` = `operationId`
        self.`outcome` = `outcome`
        self.`accessToken` = `accessToken`
        self.`expiresAt` = `expiresAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // Non-success credentials may not carry a token or expiry, even explicit null.
        let outcome = try c.decode(WireCredentialOutcome.self, forKey: .outcome)
        if outcome.rawValue != "ok" && (c.contains(.accessToken) || c.contains(.expiresAt)) { throw WireDecodeError.invalidAuthorization }
        self.`operationId` = try c.decode(String.self, forKey: .`operationId`)
        self.`outcome` = try c.decode(WireCredentialOutcome.self, forKey: .`outcome`)
        if c.contains(.`accessToken`), try c.decodeNil(forKey: .`accessToken`) { throw WireDecodeError.invalidIdentity }
        self.`accessToken` = try c.decodeIfPresent(String.self, forKey: .`accessToken`)
        self.`expiresAt` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`expiresAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`operationId`, forKey: .`operationId`)
        try c.encode(`outcome`, forKey: .`outcome`)
        try c.encodeIfPresent(`accessToken`, forKey: .`accessToken`)
        try c.encodeIfPresent(`expiresAt`, forKey: .`expiresAt`)
    }
    private func validate() throws {
        try WireValidation.identity(`operationId`)
        guard `outcome`.isKnown else { throw WireDecodeError.invalidAuthorization }
        if outcome.rawValue == "ok" {
            guard let token = accessToken, !token.isEmpty else { throw WireDecodeError.invalidAuthorization }
        } else if accessToken != nil || expiresAt != nil { throw WireDecodeError.invalidAuthorization }
    }
    public var description: String { "WireCredentialResult([redacted])" }
    public var debugDescription: String { description }
}

public struct WireDesktopNotice: Codable, Sendable {
    public let `id`: String
    public let `kind`: WireDesktopNoticeKind
    public let `subscriptionRef`: String
    public let `windowId`: String?
    public let `textKey`: WireDesktopNoticeKey
    public let `text`: RowsText
    public let `form`: WireDesktopNoticeForm
    public let `expiresAt`: WireTimestamp?
    public let `usedPercent`: Double?
    public let `daysBegun`: Int?
    public let `runsOutAt`: WireTimestamp?
    private enum CodingKeys: String, CodingKey {
        case `id`
        case `kind`
        case `subscriptionRef`
        case `windowId`
        case `textKey`
        case `text`
        case `form`
        case `expiresAt`
        case `usedPercent`
        case `daysBegun`
        case `runsOutAt`
    }
    public init(`id`: String, `kind`: WireDesktopNoticeKind, `subscriptionRef`: String, `windowId`: String? = nil, `textKey`: WireDesktopNoticeKey, `text`: RowsText, `form`: WireDesktopNoticeForm, `expiresAt`: WireTimestamp? = nil, `usedPercent`: Double? = nil, `daysBegun`: Int? = nil, `runsOutAt`: WireTimestamp? = nil) throws {
        self.`id` = `id`
        self.`kind` = `kind`
        self.`subscriptionRef` = `subscriptionRef`
        self.`windowId` = `windowId`
        self.`textKey` = `textKey`
        self.`text` = `text`
        self.`form` = `form`
        self.`expiresAt` = `expiresAt`
        self.`usedPercent` = `usedPercent`
        self.`daysBegun` = `daysBegun`
        self.`runsOutAt` = `runsOutAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`id` = try c.decode(String.self, forKey: .`id`)
        self.`kind` = try c.decode(WireDesktopNoticeKind.self, forKey: .`kind`)
        self.`subscriptionRef` = try c.decode(String.self, forKey: .`subscriptionRef`)
        if c.contains(.`windowId`), try c.decodeNil(forKey: .`windowId`) { throw WireDecodeError.invalidIdentity }
        self.`windowId` = try? c.decodeIfPresent(String.self, forKey: .`windowId`)
        self.`textKey` = try c.decode(WireDesktopNoticeKey.self, forKey: .`textKey`)
        self.`text` = try c.decode(RowsText.self, forKey: .`text`)
        self.`form` = try c.decode(WireDesktopNoticeForm.self, forKey: .`form`)
        if c.contains(.`expiresAt`), try c.decodeNil(forKey: .`expiresAt`) { throw WireDecodeError.invalidIdentity }
        self.`expiresAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`expiresAt`)
        if c.contains(.`usedPercent`), try c.decodeNil(forKey: .`usedPercent`) { throw WireDecodeError.invalidIdentity }
        self.`usedPercent` = try? c.decodeIfPresent(Double.self, forKey: .`usedPercent`)
        if c.contains(.`daysBegun`), try c.decodeNil(forKey: .`daysBegun`) { throw WireDecodeError.invalidIdentity }
        self.`daysBegun` = try? c.decodeIfPresent(Int.self, forKey: .`daysBegun`)
        if c.contains(.`runsOutAt`), try c.decodeNil(forKey: .`runsOutAt`) { throw WireDecodeError.invalidIdentity }
        self.`runsOutAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`runsOutAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`id`, forKey: .`id`)
        try c.encode(`kind`, forKey: .`kind`)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encodeIfPresent(`windowId`, forKey: .`windowId`)
        try c.encode(`textKey`, forKey: .`textKey`)
        try c.encode(`text`, forKey: .`text`)
        try c.encode(`form`, forKey: .`form`)
        try c.encodeIfPresent(`expiresAt`, forKey: .`expiresAt`)
        try c.encodeIfPresent(`usedPercent`, forKey: .`usedPercent`)
        try c.encodeIfPresent(`daysBegun`, forKey: .`daysBegun`)
        try c.encodeIfPresent(`runsOutAt`, forKey: .`runsOutAt`)
    }
    private func validate() throws {
        try WireValidation.identity(`id`)
        try WireValidation.reference(`subscriptionRef`)
    }
}

public enum WireDesktopNoticeForm: Codable, Sendable, Equatable {
    case `deck`
    case `glance`
    case `diagnostics`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "deck": self = .`deck`
        case "glance": self = .`glance`
        case "diagnostics": self = .`diagnostics`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`deck`: return "deck"
        case .`glance`: return "glance"
        case .`diagnostics`: return "diagnostics"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WireDesktopNoticeKey: Codable, Sendable, Equatable {
    case `quotaTooFast`
    case `quotaNearlyOut`
    case `quotaFiveHourRunOut`
    case `extraResetExpiring`
    case `dataStale`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "quotaTooFast": self = .`quotaTooFast`
        case "quotaNearlyOut": self = .`quotaNearlyOut`
        case "quotaFiveHourRunOut": self = .`quotaFiveHourRunOut`
        case "extraResetExpiring": self = .`extraResetExpiring`
        case "dataStale": self = .`dataStale`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`quotaTooFast`: return "quotaTooFast"
        case .`quotaNearlyOut`: return "quotaNearlyOut"
        case .`quotaFiveHourRunOut`: return "quotaFiveHourRunOut"
        case .`extraResetExpiring`: return "extraResetExpiring"
        case .`dataStale`: return "dataStale"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WireDesktopNoticeKind: Codable, Sendable, Equatable {
    case `forecast`
    case `expiring`
    case `stale`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "forecast": self = .`forecast`
        case "expiring": self = .`expiring`
        case "stale": self = .`stale`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`forecast`: return "forecast"
        case .`expiring`: return "expiring"
        case .`stale`: return "stale"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireDesktopNoticeSettings: Codable, Sendable {
    public let `enabled`: Bool
    public let `forecast`: Bool
    public let `expiring`: Bool
    public let `stale`: Bool
    public let `hiddenSubscriptions`: [String]
    private enum CodingKeys: String, CodingKey {
        case `enabled`
        case `forecast`
        case `expiring`
        case `stale`
        case `hiddenSubscriptions`
    }
    public init(`enabled`: Bool, `forecast`: Bool, `expiring`: Bool, `stale`: Bool, `hiddenSubscriptions`: [String]) throws {
        self.`enabled` = `enabled`
        self.`forecast` = `forecast`
        self.`expiring` = `expiring`
        self.`stale` = `stale`
        self.`hiddenSubscriptions` = `hiddenSubscriptions`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`enabled` = try c.decode(Bool.self, forKey: .`enabled`)
        self.`forecast` = try c.decode(Bool.self, forKey: .`forecast`)
        self.`expiring` = try c.decode(Bool.self, forKey: .`expiring`)
        self.`stale` = try c.decode(Bool.self, forKey: .`stale`)
        self.`hiddenSubscriptions` = try c.decode([String].self, forKey: .`hiddenSubscriptions`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`enabled`, forKey: .`enabled`)
        try c.encode(`forecast`, forKey: .`forecast`)
        try c.encode(`expiring`, forKey: .`expiring`)
        try c.encode(`stale`, forKey: .`stale`)
        try c.encode(`hiddenSubscriptions`, forKey: .`hiddenSubscriptions`)
    }
    private func validate() throws {
    }
}

public struct WireDiagnostics: Codable, Sendable {
    public let `refreshDecisions`: [WireRefreshDecision]?
    public let `protocolVersion`: String
    public let `serverVersion`: String
    public let `uptimeSeconds`: Int64
    public let `scopes`: [WireScopeDiag]
    public let `lastErrorClass`: String?
    private enum CodingKeys: String, CodingKey {
        case `refreshDecisions`
        case `protocolVersion`
        case `serverVersion`
        case `uptimeSeconds`
        case `scopes`
        case `lastErrorClass`
    }
    public init(`refreshDecisions`: [WireRefreshDecision]? = nil, `protocolVersion`: String, `serverVersion`: String, `uptimeSeconds`: Int64, `scopes`: [WireScopeDiag], `lastErrorClass`: String? = nil) throws {
        self.`refreshDecisions` = `refreshDecisions`
        self.`protocolVersion` = `protocolVersion`
        self.`serverVersion` = `serverVersion`
        self.`uptimeSeconds` = `uptimeSeconds`
        self.`scopes` = `scopes`
        self.`lastErrorClass` = `lastErrorClass`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`refreshDecisions`), try c.decodeNil(forKey: .`refreshDecisions`) { throw WireDecodeError.invalidIdentity }
        self.`refreshDecisions` = try c.decodeIfPresent([WireRefreshDecision].self, forKey: .`refreshDecisions`)
        self.`protocolVersion` = try c.decode(String.self, forKey: .`protocolVersion`)
        self.`serverVersion` = try c.decode(String.self, forKey: .`serverVersion`)
        self.`uptimeSeconds` = try c.decode(Int64.self, forKey: .`uptimeSeconds`)
        self.`scopes` = try c.decode([WireScopeDiag].self, forKey: .`scopes`)
        self.`lastErrorClass` = try? c.decodeIfPresent(String.self, forKey: .`lastErrorClass`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`refreshDecisions`, forKey: .`refreshDecisions`)
        try c.encode(`protocolVersion`, forKey: .`protocolVersion`)
        try c.encode(`serverVersion`, forKey: .`serverVersion`)
        try c.encode(`uptimeSeconds`, forKey: .`uptimeSeconds`)
        try c.encode(`scopes`, forKey: .`scopes`)
        try c.encodeIfPresent(`lastErrorClass`, forKey: .`lastErrorClass`)
    }
    private func validate() throws {
    }
}

public struct WireDisplayMessage: Codable, Sendable {
    public let `key`: RowsSummaryMessageKey
    public let `args`: WireDisplayMessageArgs
    private enum CodingKeys: String, CodingKey {
        case `key`
        case `args`
    }
    public init(`key`: RowsSummaryMessageKey, `args`: WireDisplayMessageArgs) throws {
        self.`key` = `key`
        self.`args` = `args`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`key` = try c.decode(RowsSummaryMessageKey.self, forKey: .`key`)
        self.`args` = try c.decode(WireDisplayMessageArgs.self, forKey: .`args`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`key`, forKey: .`key`)
        try c.encode(`args`, forKey: .`args`)
    }
    private func validate() throws {
    }
}

public struct WireDisplayMessageArgs: Codable, Sendable {
    public let `tools`: RowsText?
    public let `action`: RowsText?
    private enum CodingKeys: String, CodingKey {
        case `tools`
        case `action`
    }
    public init(`tools`: RowsText? = nil, `action`: RowsText? = nil) throws {
        self.`tools` = `tools`
        self.`action` = `action`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`tools`), try c.decodeNil(forKey: .`tools`) { throw WireDecodeError.invalidIdentity }
        self.`tools` = try? c.decodeIfPresent(RowsText.self, forKey: .`tools`)
        if c.contains(.`action`), try c.decodeNil(forKey: .`action`) { throw WireDecodeError.invalidIdentity }
        self.`action` = try? c.decodeIfPresent(RowsText.self, forKey: .`action`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`tools`, forKey: .`tools`)
        try c.encodeIfPresent(`action`, forKey: .`action`)
    }
    private func validate() throws {
    }
}

public struct WireEmpty: Codable, Sendable {
    public init() throws {
        try validate()
    }
    public init(from decoder: Decoder) throws {
        _ = try decoder.container(keyedBy: WireCodingKey.self)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        _ = encoder.container(keyedBy: WireCodingKey.self)
    }
    private func validate() throws {
    }
}

public struct WireEnvelope<T: Codable & Sendable>: Codable, Sendable {
    public let `sessionId`: String
    public let `storeEpoch`: String
    public let `consentGeneration`: UInt64
    public let `scopes`: [String]?
    public let `data`: T
    private enum CodingKeys: String, CodingKey {
        case `sessionId`
        case `storeEpoch`
        case `consentGeneration`
        case `scopes`
        case `data`
    }
    public init(`sessionId`: String, `storeEpoch`: String, `consentGeneration`: UInt64, `scopes`: [String]? = nil, `data`: T) throws {
        self.`sessionId` = `sessionId`
        self.`storeEpoch` = `storeEpoch`
        self.`consentGeneration` = `consentGeneration`
        self.`scopes` = `scopes`
        self.`data` = `data`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`sessionId` = try c.decode(String.self, forKey: .`sessionId`)
        self.`storeEpoch` = try c.decode(String.self, forKey: .`storeEpoch`)
        self.`consentGeneration` = try c.decode(UInt64.self, forKey: .`consentGeneration`)
        self.`scopes` = try c.decodeIfPresent([String].self, forKey: .`scopes`)
        self.`data` = try c.decode(T.self, forKey: .`data`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`sessionId`, forKey: .`sessionId`)
        try c.encode(`storeEpoch`, forKey: .`storeEpoch`)
        try c.encode(`consentGeneration`, forKey: .`consentGeneration`)
        try c.encodeIfPresent(`scopes`, forKey: .`scopes`)
        try c.encode(`data`, forKey: .`data`)
    }
    private func validate() throws {
        try WireValidation.identity(`sessionId`)
        try WireValidation.identity(`storeEpoch`)
        for scope in (scopes ?? []) { try WireValidation.identity(scope) }
    }
}

public struct WireErrorContext: Codable, Sendable {
    public let `sessionId`: String
    public let `storeEpoch`: String?
    public let `consentGeneration`: UInt64?
    private enum CodingKeys: String, CodingKey {
        case `sessionId`
        case `storeEpoch`
        case `consentGeneration`
    }
    public init(`sessionId`: String, `storeEpoch`: String? = nil, `consentGeneration`: UInt64? = nil) throws {
        self.`sessionId` = `sessionId`
        self.`storeEpoch` = `storeEpoch`
        self.`consentGeneration` = `consentGeneration`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`sessionId` = try c.decode(String.self, forKey: .`sessionId`)
        self.`storeEpoch` = try c.decodeIfPresent(String.self, forKey: .`storeEpoch`)
        self.`consentGeneration` = try c.decodeIfPresent(UInt64.self, forKey: .`consentGeneration`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`sessionId`, forKey: .`sessionId`)
        try c.encodeIfPresent(`storeEpoch`, forKey: .`storeEpoch`)
        try c.encodeIfPresent(`consentGeneration`, forKey: .`consentGeneration`)
    }
    private func validate() throws {
        try WireValidation.identity(`sessionId`)
        if let value = `storeEpoch` { try WireValidation.identity(value) }
    }
}

public struct WireFailure: Codable, Sendable {
    public let `jsonrpc`: String
    public let `id`: WireRequestID?
    public let `error`: WireRPCError
    private enum CodingKeys: String, CodingKey {
        case `jsonrpc`
        case `id`
        case `error`
    }
    public init(`jsonrpc`: String, `id`: WireRequestID?, `error`: WireRPCError) throws {
        self.`jsonrpc` = `jsonrpc`
        self.`id` = `id`
        self.`error` = `error`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let extra = try decoder.container(keyedBy: WireCodingKey.self)
        if extra.allKeys.contains(where: { $0.stringValue == "result" }) { throw WireDecodeError.invalidFrame }
        self.`jsonrpc` = try c.decode(String.self, forKey: .`jsonrpc`)
        guard c.contains(.`id`) else { throw WireDecodeError.invalidIdentity }
        self.`id` = try c.decodeIfPresent(WireRequestID.self, forKey: .`id`)
        self.`error` = try c.decode(WireRPCError.self, forKey: .`error`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`jsonrpc`, forKey: .`jsonrpc`)
        try c.encode(`id`, forKey: .`id`)
        try c.encode(`error`, forKey: .`error`)
    }
    private func validate() throws {
        guard jsonrpc == WireProtocol.jsonrpc else { throw WireDecodeError.invalidVersion }
    }
}

public struct WireFirstRunUsage: Codable, Sendable {
    public let `title`: RowsText
    public let `quota`: RowsText
    public let `usage`: RowsText
    public let `toolHistory`: [String: RowsText]
    public let `afterDone`: RowsText?
    private enum CodingKeys: String, CodingKey {
        case `title`
        case `quota`
        case `usage`
        case `toolHistory`
        case `afterDone`
    }
    public init(`title`: RowsText, `quota`: RowsText, `usage`: RowsText, `toolHistory`: [String: RowsText], `afterDone`: RowsText? = nil) throws {
        self.`title` = `title`
        self.`quota` = `quota`
        self.`usage` = `usage`
        self.`toolHistory` = `toolHistory`
        self.`afterDone` = `afterDone`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`title` = try c.decode(RowsText.self, forKey: .`title`)
        self.`quota` = try c.decode(RowsText.self, forKey: .`quota`)
        self.`usage` = try c.decode(RowsText.self, forKey: .`usage`)
        self.`toolHistory` = try c.decode([String: RowsText].self, forKey: .`toolHistory`)
        self.`afterDone` = try? c.decodeIfPresent(RowsText.self, forKey: .`afterDone`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`title`, forKey: .`title`)
        try c.encode(`quota`, forKey: .`quota`)
        try c.encode(`usage`, forKey: .`usage`)
        try c.encode(`toolHistory`, forKey: .`toolHistory`)
        try c.encodeIfPresent(`afterDone`, forKey: .`afterDone`)
    }
    private func validate() throws {
    }
}

public enum WireForecastBasis: Codable, Sendable, Equatable {
    case `recentRate`
    case `cycleAverage`
    case `none`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "recent-rate": self = .`recentRate`
        case "cycle-average": self = .`cycleAverage`
        case "none": self = .`none`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`recentRate`: return "recent-rate"
        case .`cycleAverage`: return "cycle-average"
        case .`none`: return "none"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WireForecastPace: Codable, Sendable, Equatable {
    case `tight`
    case `onTrack`
    case `surplus`
    case `exhausted`
    case `full`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "tight": self = .`tight`
        case "on_track": self = .`onTrack`
        case "surplus": self = .`surplus`
        case "exhausted": self = .`exhausted`
        case "full": self = .`full`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`tight`: return "tight"
        case .`onTrack`: return "on_track"
        case .`surplus`: return "surplus"
        case .`exhausted`: return "exhausted"
        case .`full`: return "full"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireHealth: Codable, Sendable {
    public let `state`: WireHealthState
    public let `code`: String
    private enum CodingKeys: String, CodingKey {
        case `state`
        case `code`
    }
    public init(`state`: WireHealthState, `code`: String) throws {
        self.`state` = `state`
        self.`code` = `code`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`state` = try c.decode(WireHealthState.self, forKey: .`state`)
        self.`code` = try c.decode(String.self, forKey: .`code`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`code`, forKey: .`code`)
    }
    private func validate() throws {
    }
}

public enum WireHealthState: Codable, Sendable, Equatable {
    case `ready`
    case `degraded`
    case `stopping`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "ready": self = .`ready`
        case "degraded": self = .`degraded`
        case "stopping": self = .`stopping`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`ready`: return "ready"
        case .`degraded`: return "degraded"
        case .`stopping`: return "stopping"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireHistoryImportCoverage: Codable, Sendable {
    public let `source`: String
    public let `from`: String
    public let `through`: String
    public let `rows`: Int
    private enum CodingKeys: String, CodingKey {
        case `source`
        case `from`
        case `through`
        case `rows`
    }
    public init(`source`: String, `from`: String, `through`: String, `rows`: Int) throws {
        self.`source` = `source`
        self.`from` = `from`
        self.`through` = `through`
        self.`rows` = `rows`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`from` = try c.decode(String.self, forKey: .`from`)
        self.`through` = try c.decode(String.self, forKey: .`through`)
        self.`rows` = try c.decode(Int.self, forKey: .`rows`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`from`, forKey: .`from`)
        try c.encode(`through`, forKey: .`through`)
        try c.encode(`rows`, forKey: .`rows`)
    }
    private func validate() throws {
        guard `rows` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public enum WireHistoryImportPhase: Codable, Sendable, Equatable {
    case `idle`
    case `running`
    case `done`
    case `cancelled`
    case `failed`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "idle": self = .`idle`
        case "running": self = .`running`
        case "done": self = .`done`
        case "cancelled": self = .`cancelled`
        case "failed": self = .`failed`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`idle`: return "idle"
        case .`running`: return "running"
        case .`done`: return "done"
        case .`cancelled`: return "cancelled"
        case .`failed`: return "failed"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireHistoryImportSource: Codable, Sendable {
    public let `source`: String
    public let `status`: WireHistoryImportSourceStatus
    public let `reason`: String?
    public let `turns`: Int
    private enum CodingKeys: String, CodingKey {
        case `source`
        case `status`
        case `reason`
        case `turns`
    }
    public init(`source`: String, `status`: WireHistoryImportSourceStatus, `reason`: String? = nil, `turns`: Int) throws {
        self.`source` = `source`
        self.`status` = `status`
        self.`reason` = `reason`
        self.`turns` = `turns`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`status` = try c.decode(WireHistoryImportSourceStatus.self, forKey: .`status`)
        if c.contains(.`reason`), try c.decodeNil(forKey: .`reason`) { throw WireDecodeError.invalidIdentity }
        self.`reason` = try? c.decodeIfPresent(String.self, forKey: .`reason`)
        self.`turns` = try c.decode(Int.self, forKey: .`turns`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`status`, forKey: .`status`)
        try c.encodeIfPresent(`reason`, forKey: .`reason`)
        try c.encode(`turns`, forKey: .`turns`)
    }
    private func validate() throws {
        guard `turns` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public enum WireHistoryImportSourceStatus: Codable, Sendable, Equatable {
    case `imported`
    case `skippedNoConsent`
    case `nothingFound`
    case `incomplete`
    case `off`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "imported": self = .`imported`
        case "skipped_no_consent": self = .`skippedNoConsent`
        case "nothing_found": self = .`nothingFound`
        case "incomplete": self = .`incomplete`
        case "off": self = .`off`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`imported`: return "imported"
        case .`skippedNoConsent`: return "skipped_no_consent"
        case .`nothingFound`: return "nothing_found"
        case .`incomplete`: return "incomplete"
        case .`off`: return "off"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireHistoryImportStartParams: Codable, Sendable {
    public let `days`: Int
    public let `firstRun`: Bool
    private enum CodingKeys: String, CodingKey {
        case `days`
        case `firstRun`
    }
    public init(`days`: Int, `firstRun`: Bool) throws {
        self.`days` = `days`
        self.`firstRun` = `firstRun`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`days` = try c.decode(Int.self, forKey: .`days`)
        self.`firstRun` = try c.decode(Bool.self, forKey: .`firstRun`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`days`, forKey: .`days`)
        try c.encode(`firstRun`, forKey: .`firstRun`)
    }
    private func validate() throws {
        guard `days` >= 1 else { throw WireDecodeError.invalidBound }
        guard `days` <= 371 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireHistoryImportStatus: Codable, Sendable {
    public let `schemaVersion`: Int
    public let `phase`: WireHistoryImportPhase
    public let `days`: Int
    public let `filesDone`: Int
    public let `filesTotal`: Int
    public let `firstRunDone`: Bool
    public let `importedRows`: Int
    public let `coverage`: [WireHistoryImportCoverage]
    public let `sources`: [WireHistoryImportSource]
    public let `revision`: Int?
    private enum CodingKeys: String, CodingKey {
        case `schemaVersion`
        case `phase`
        case `days`
        case `filesDone`
        case `filesTotal`
        case `firstRunDone`
        case `importedRows`
        case `coverage`
        case `sources`
        case `revision`
    }
    public init(`schemaVersion`: Int, `phase`: WireHistoryImportPhase, `days`: Int, `filesDone`: Int, `filesTotal`: Int, `firstRunDone`: Bool, `importedRows`: Int, `coverage`: [WireHistoryImportCoverage], `sources`: [WireHistoryImportSource], `revision`: Int? = nil) throws {
        self.`schemaVersion` = `schemaVersion`
        self.`phase` = `phase`
        self.`days` = `days`
        self.`filesDone` = `filesDone`
        self.`filesTotal` = `filesTotal`
        self.`firstRunDone` = `firstRunDone`
        self.`importedRows` = `importedRows`
        self.`coverage` = `coverage`
        self.`sources` = `sources`
        self.`revision` = `revision`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`schemaVersion` = try c.decode(Int.self, forKey: .`schemaVersion`)
        self.`phase` = try c.decode(WireHistoryImportPhase.self, forKey: .`phase`)
        self.`days` = try c.decode(Int.self, forKey: .`days`)
        self.`filesDone` = try c.decode(Int.self, forKey: .`filesDone`)
        self.`filesTotal` = try c.decode(Int.self, forKey: .`filesTotal`)
        self.`firstRunDone` = try c.decode(Bool.self, forKey: .`firstRunDone`)
        self.`importedRows` = try c.decode(Int.self, forKey: .`importedRows`)
        self.`coverage` = try c.decode([WireHistoryImportCoverage].self, forKey: .`coverage`)
        self.`sources` = try c.decode([WireHistoryImportSource].self, forKey: .`sources`)
        self.`revision` = try? c.decodeIfPresent(Int.self, forKey: .`revision`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`schemaVersion`, forKey: .`schemaVersion`)
        try c.encode(`phase`, forKey: .`phase`)
        try c.encode(`days`, forKey: .`days`)
        try c.encode(`filesDone`, forKey: .`filesDone`)
        try c.encode(`filesTotal`, forKey: .`filesTotal`)
        try c.encode(`firstRunDone`, forKey: .`firstRunDone`)
        try c.encode(`importedRows`, forKey: .`importedRows`)
        try c.encode(`coverage`, forKey: .`coverage`)
        try c.encode(`sources`, forKey: .`sources`)
        try c.encodeIfPresent(`revision`, forKey: .`revision`)
    }
    private func validate() throws {
        guard `schemaVersion` >= 1 else { throw WireDecodeError.invalidBound }
        guard `schemaVersion` <= 1 else { throw WireDecodeError.invalidBound }
        guard `days` >= 0 else { throw WireDecodeError.invalidBound }
        guard `days` <= 371 else { throw WireDecodeError.invalidBound }
        guard `filesDone` >= 0 else { throw WireDecodeError.invalidBound }
        guard `filesTotal` >= 0 else { throw WireDecodeError.invalidBound }
        guard `importedRows` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireHistoryItem: Codable, Sendable {
    public let `at`: WireTimestamp
    public let `model`: String?
    public let `tokens`: Int64?
    public let `window`: String?
    public let `value`: Double?
    private enum CodingKeys: String, CodingKey {
        case `at`
        case `model`
        case `tokens`
        case `window`
        case `value`
    }
    public init(`at`: WireTimestamp, `model`: String? = nil, `tokens`: Int64? = nil, `window`: String? = nil, `value`: Double? = nil) throws {
        self.`at` = `at`
        self.`model` = `model`
        self.`tokens` = `tokens`
        self.`window` = `window`
        self.`value` = `value`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`at` = try c.decode(WireTimestamp.self, forKey: .`at`)
        self.`model` = try? c.decodeIfPresent(String.self, forKey: .`model`)
        self.`tokens` = try? c.decodeIfPresent(Int64.self, forKey: .`tokens`)
        self.`window` = try? c.decodeIfPresent(String.self, forKey: .`window`)
        self.`value` = try? c.decodeIfPresent(Double.self, forKey: .`value`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`at`, forKey: .`at`)
        try c.encode(`model`, forKey: .`model`)
        try c.encode(`tokens`, forKey: .`tokens`)
        try c.encode(`window`, forKey: .`window`)
        try c.encode(`value`, forKey: .`value`)
    }
    private func validate() throws {
    }
}

public enum WireHistoryKind: Codable, Sendable, Equatable {
    case `tokens`
    case `quotaCycles`
    case `sessions`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "tokens": self = .`tokens`
        case "quota_cycles": self = .`quotaCycles`
        case "sessions": self = .`sessions`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`tokens`: return "tokens"
        case .`quotaCycles`: return "quota_cycles"
        case .`sessions`: return "sessions"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireHistoryPage: Codable, Sendable {
    public let `items`: [WireHistoryItem]
    public let `nextCursor`: String?
    private enum CodingKeys: String, CodingKey {
        case `items`
        case `nextCursor`
    }
    public init(`items`: [WireHistoryItem], `nextCursor`: String? = nil) throws {
        self.`items` = `items`
        self.`nextCursor` = `nextCursor`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`items` = try c.decode([WireHistoryItem].self, forKey: .`items`)
        self.`nextCursor` = try? c.decodeIfPresent(String.self, forKey: .`nextCursor`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`items`, forKey: .`items`)
        try c.encodeIfPresent(`nextCursor`, forKey: .`nextCursor`)
    }
    private func validate() throws {
    }
}

public struct WireHistoryQueryParams: Codable, Sendable {
    public let `kind`: WireHistoryKind
    public let `tool`: String
    public let `ref`: String?
    public let `cursor`: String?
    public let `limit`: Int
    private enum CodingKeys: String, CodingKey {
        case `kind`
        case `tool`
        case `ref`
        case `cursor`
        case `limit`
    }
    public init(`kind`: WireHistoryKind, `tool`: String, `ref`: String? = nil, `cursor`: String? = nil, `limit`: Int) throws {
        self.`kind` = `kind`
        self.`tool` = `tool`
        self.`ref` = `ref`
        self.`cursor` = `cursor`
        self.`limit` = `limit`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`kind` = try c.decode(WireHistoryKind.self, forKey: .`kind`)
        self.`tool` = try c.decode(String.self, forKey: .`tool`)
        if c.contains(.`ref`), try c.decodeNil(forKey: .`ref`) { throw WireDecodeError.invalidIdentity }
        self.`ref` = try c.decodeIfPresent(String.self, forKey: .`ref`)
        if c.contains(.`cursor`), try c.decodeNil(forKey: .`cursor`) { throw WireDecodeError.invalidIdentity }
        self.`cursor` = try c.decodeIfPresent(String.self, forKey: .`cursor`)
        self.`limit` = try c.decode(Int.self, forKey: .`limit`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`kind`, forKey: .`kind`)
        try c.encode(`tool`, forKey: .`tool`)
        try c.encodeIfPresent(`ref`, forKey: .`ref`)
        try c.encodeIfPresent(`cursor`, forKey: .`cursor`)
        try c.encode(`limit`, forKey: .`limit`)
    }
    private func validate() throws {
        try WireValidation.identity(`tool`)
        guard `limit` >= 1 else { throw WireDecodeError.invalidBound }
        guard `limit` <= 500 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireInitializeParams: Codable, Sendable {
    public let `sessionId`: String
    public let `protocolVersion`: String
    public let `appVersion`: String
    public let `capabilities`: [String]
    public let `signals`: [WireSystemSignal]?
    public let `doNotRead`: WireReadExclusions?
    private enum CodingKeys: String, CodingKey {
        case `sessionId`
        case `protocolVersion`
        case `appVersion`
        case `capabilities`
        case `signals`
        case `doNotRead`
    }
    public init(`sessionId`: String, `protocolVersion`: String, `appVersion`: String, `capabilities`: [String], `signals`: [WireSystemSignal]? = nil, `doNotRead`: WireReadExclusions? = nil) throws {
        self.`sessionId` = `sessionId`
        self.`protocolVersion` = `protocolVersion`
        self.`appVersion` = `appVersion`
        self.`capabilities` = `capabilities`
        self.`signals` = `signals`
        self.`doNotRead` = `doNotRead`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`sessionId` = try c.decode(String.self, forKey: .`sessionId`)
        self.`protocolVersion` = try c.decode(String.self, forKey: .`protocolVersion`)
        self.`appVersion` = try c.decode(String.self, forKey: .`appVersion`)
        self.`capabilities` = try c.decode([String].self, forKey: .`capabilities`)
        if c.contains(.`signals`), try c.decodeNil(forKey: .`signals`) { throw WireDecodeError.invalidIdentity }
        self.`signals` = try? c.decodeIfPresent([WireSystemSignal].self, forKey: .`signals`)
        if c.contains(.`doNotRead`), try c.decodeNil(forKey: .`doNotRead`) { throw WireDecodeError.invalidIdentity }
        self.`doNotRead` = try? c.decodeIfPresent(WireReadExclusions.self, forKey: .`doNotRead`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`sessionId`, forKey: .`sessionId`)
        try c.encode(`protocolVersion`, forKey: .`protocolVersion`)
        try c.encode(`appVersion`, forKey: .`appVersion`)
        try c.encode(`capabilities`, forKey: .`capabilities`)
        try c.encodeIfPresent(`signals`, forKey: .`signals`)
        try c.encodeIfPresent(`doNotRead`, forKey: .`doNotRead`)
    }
    private func validate() throws {
        try WireValidation.identity(`sessionId`)
        try WireValidation.protocolVersion(protocolVersion)
    }
}

public struct WireInitializeResult: Codable, Sendable {
    public let `protocolVersion`: String
    public let `serverVersion`: String
    public let `capabilities`: [String]
    private enum CodingKeys: String, CodingKey {
        case `protocolVersion`
        case `serverVersion`
        case `capabilities`
    }
    public init(`protocolVersion`: String, `serverVersion`: String, `capabilities`: [String]) throws {
        self.`protocolVersion` = `protocolVersion`
        self.`serverVersion` = `serverVersion`
        self.`capabilities` = `capabilities`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`protocolVersion` = try c.decode(String.self, forKey: .`protocolVersion`)
        self.`serverVersion` = try c.decode(String.self, forKey: .`serverVersion`)
        self.`capabilities` = try c.decode([String].self, forKey: .`capabilities`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`protocolVersion`, forKey: .`protocolVersion`)
        try c.encode(`serverVersion`, forKey: .`serverVersion`)
        try c.encode(`capabilities`, forKey: .`capabilities`)
    }
    private func validate() throws {
        try WireValidation.protocolVersion(protocolVersion)
    }
}

public enum WireKeychainChoice: Codable, Sendable, Equatable {
    case `allow`
    case `deny`
    case `unset`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "allow": self = .`allow`
        case "deny": self = .`deny`
        case "unset": self = .`unset`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`allow`: return "allow"
        case .`deny`: return "deny"
        case .`unset`: return "unset"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WireMemberRefreshOutcome: Codable, Sendable, Equatable {
    case `started`
    case `deferred`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "started": self = .`started`
        case "deferred": self = .`deferred`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`started`: return "started"
        case .`deferred`: return "deferred"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WireMemberRefreshReason: Codable, Sendable, Equatable {
    case `floor`
    case `backoff`
    case `budget`
    case `notGranted`
    case `offline`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "floor": self = .`floor`
        case "backoff": self = .`backoff`
        case "budget": self = .`budget`
        case "not_granted": self = .`notGranted`
        case "offline": self = .`offline`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`floor`: return "floor"
        case .`backoff`: return "backoff"
        case .`budget`: return "budget"
        case .`notGranted`: return "not_granted"
        case .`offline`: return "offline"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireMemberRefreshResult: Codable, Sendable {
    public let `outcome`: WireMemberRefreshOutcome
    public let `notBefore`: WireTimestamp?
    public let `reason`: WireMemberRefreshReason?
    private enum CodingKeys: String, CodingKey {
        case `outcome`
        case `notBefore`
        case `reason`
    }
    public init(`outcome`: WireMemberRefreshOutcome, `notBefore`: WireTimestamp? = nil, `reason`: WireMemberRefreshReason? = nil) throws {
        self.`outcome` = `outcome`
        self.`notBefore` = `notBefore`
        self.`reason` = `reason`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`outcome` = try c.decode(WireMemberRefreshOutcome.self, forKey: .`outcome`)
        if c.contains(.`notBefore`), try c.decodeNil(forKey: .`notBefore`) { throw WireDecodeError.invalidIdentity }
        self.`notBefore` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`notBefore`)
        if c.contains(.`reason`), try c.decodeNil(forKey: .`reason`) { throw WireDecodeError.invalidIdentity }
        self.`reason` = try c.decodeIfPresent(WireMemberRefreshReason.self, forKey: .`reason`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`outcome`, forKey: .`outcome`)
        try c.encodeIfPresent(`notBefore`, forKey: .`notBefore`)
        try c.encodeIfPresent(`reason`, forKey: .`reason`)
    }
    private func validate() throws {
    }
}

public struct WireNotification<T: Codable & Sendable>: Codable, Sendable {
    public let `jsonrpc`: String
    public let `method`: String
    public let `params`: WireEnvelope<T>
    private enum CodingKeys: String, CodingKey {
        case `jsonrpc`
        case `method`
        case `params`
    }
    public init(`jsonrpc`: String, `method`: String, `params`: WireEnvelope<T>) throws {
        self.`jsonrpc` = `jsonrpc`
        self.`method` = `method`
        self.`params` = `params`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`jsonrpc` = try c.decode(String.self, forKey: .`jsonrpc`)
        self.`method` = try c.decode(String.self, forKey: .`method`)
        self.`params` = try c.decode(WireEnvelope<T>.self, forKey: .`params`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`jsonrpc`, forKey: .`jsonrpc`)
        try c.encode(`method`, forKey: .`method`)
        try c.encode(`params`, forKey: .`params`)
    }
    private func validate() throws {
        guard jsonrpc == WireProtocol.jsonrpc else { throw WireDecodeError.invalidVersion }
    }
}

public struct WirePluginInstallParams: Codable, Sendable {
    public let `tool`: WirePluginTool
    public let `offline`: Bool?
    private enum CodingKeys: String, CodingKey {
        case `tool`
        case `offline`
    }
    public init(`tool`: WirePluginTool, `offline`: Bool? = nil) throws {
        self.`tool` = `tool`
        self.`offline` = `offline`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`tool` = try c.decode(WirePluginTool.self, forKey: .`tool`)
        self.`offline` = try? c.decodeIfPresent(Bool.self, forKey: .`offline`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`tool`, forKey: .`tool`)
        try c.encodeIfPresent(`offline`, forKey: .`offline`)
    }
    private func validate() throws {
    }
}

public struct WirePluginInstallResult: Codable, Sendable {
    public let `schemaVersion`: Int
    public let `tool`: WirePluginTool
    public let `status`: WirePluginInstallStatus
    public let `commands`: [[String]]
    public let `completed`: Int
    public let `docs`: String
    private enum CodingKeys: String, CodingKey {
        case `schemaVersion`
        case `tool`
        case `status`
        case `commands`
        case `completed`
        case `docs`
    }
    public init(`schemaVersion`: Int, `tool`: WirePluginTool, `status`: WirePluginInstallStatus, `commands`: [[String]], `completed`: Int, `docs`: String) throws {
        self.`schemaVersion` = `schemaVersion`
        self.`tool` = `tool`
        self.`status` = `status`
        self.`commands` = `commands`
        self.`completed` = `completed`
        self.`docs` = `docs`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`schemaVersion` = try c.decode(Int.self, forKey: .`schemaVersion`)
        self.`tool` = try c.decode(WirePluginTool.self, forKey: .`tool`)
        self.`status` = try c.decode(WirePluginInstallStatus.self, forKey: .`status`)
        self.`commands` = try c.decode([[String]].self, forKey: .`commands`)
        self.`completed` = try c.decode(Int.self, forKey: .`completed`)
        self.`docs` = try c.decode(String.self, forKey: .`docs`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`schemaVersion`, forKey: .`schemaVersion`)
        try c.encode(`tool`, forKey: .`tool`)
        try c.encode(`status`, forKey: .`status`)
        try c.encode(`commands`, forKey: .`commands`)
        try c.encode(`completed`, forKey: .`completed`)
        try c.encode(`docs`, forKey: .`docs`)
    }
    private func validate() throws {
        guard `schemaVersion` >= 1 else { throw WireDecodeError.invalidBound }
        guard `schemaVersion` <= 1 else { throw WireDecodeError.invalidBound }
        guard `completed` >= 0 else { throw WireDecodeError.invalidBound }
        guard `completed` <= 2 else { throw WireDecodeError.invalidBound }
        guard tool.isKnown, status.isKnown, commands.count == 2,
              commands.allSatisfy({ !$0.isEmpty && $0.allSatisfy { !$0.isEmpty } }) else { throw WireDecodeError.invalidFrame }
        switch status {
        case .installed: guard completed == commands.count else { throw WireDecodeError.invalidFrame }
        case .instructions, .planned: guard completed == 0 else { throw WireDecodeError.invalidFrame }
        case .failed: guard completed < commands.count else { throw WireDecodeError.invalidFrame }
        default: throw WireDecodeError.invalidFrame
        }
    }
}

public enum WirePluginInstallStatus: Codable, Sendable, Equatable {
    case `installed`
    case `instructions`
    case `planned`
    case `failed`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "installed": self = .`installed`
        case "instructions": self = .`instructions`
        case "planned": self = .`planned`
        case "failed": self = .`failed`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`installed`: return "installed"
        case .`instructions`: return "instructions"
        case .`planned`: return "planned"
        case .`failed`: return "failed"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WirePluginTool: Codable, Sendable, Equatable {
    case `claudeCode`
    case `codex`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "claude-code": self = .`claudeCode`
        case "codex": self = .`codex`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`claudeCode`: return "claude-code"
        case .`codex`: return "codex"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WirePublicationCacheState: Codable, Sendable, Equatable {
    case `absent`
    case `stale`
    case `rejected`
    case `current`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "absent": self = .`absent`
        case "stale": self = .`stale`
        case "rejected": self = .`rejected`
        case "current": self = .`current`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`absent`: return "absent"
        case .`stale`: return "stale"
        case .`rejected`: return "rejected"
        case .`current`: return "current"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WirePublicationCapability: Codable, Sendable {
    public let `status`: String
    public let `reason`: String?
    private enum CodingKeys: String, CodingKey {
        case `status`
        case `reason`
    }
    public init(`status`: String, `reason`: String? = nil) throws {
        self.`status` = `status`
        self.`reason` = `reason`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`status` = try c.decode(String.self, forKey: .`status`)
        self.`reason` = try? c.decodeIfPresent(String.self, forKey: .`reason`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`status`, forKey: .`status`)
        try c.encodeIfPresent(`reason`, forKey: .`reason`)
    }
    private func validate() throws {
    }
}

public struct WirePublicationResult: Codable, Sendable {
    public let `contractVersion`: Int
    public let `capabilities`: [String: WirePublicationCapability]
    public let `schemaVersion`: Int
    public let `publicationId`: String
    public let `publishedAt`: String?
    public let `units`: WirePublicationUnits
    public let `selectionRevision`: WireJSONValue?
    public let `models`: [WireJSONValue]
    public let `lineups`: [WireJSONValue]
    public let `speedTiers`: [WireJSONValue]
    public let `resets`: [WireJSONValue]
    public let `windows`: [WireJSONValue]
    public let `multipliers`: [WireJSONValue]?
    public let `multiplierHorizon`: WireJSONValue?
    public let `planMetering`: WireJSONValue?
    private enum CodingKeys: String, CodingKey {
        case `contractVersion`
        case `capabilities`
        case `schemaVersion`
        case `publicationId`
        case `publishedAt`
        case `units`
        case `selectionRevision`
        case `models`
        case `lineups`
        case `speedTiers`
        case `resets`
        case `windows`
        case `multipliers`
        case `multiplierHorizon`
        case `planMetering`
    }
    public init(`contractVersion`: Int, `capabilities`: [String: WirePublicationCapability], `schemaVersion`: Int, `publicationId`: String, `publishedAt`: String?, `units`: WirePublicationUnits, `selectionRevision`: WireJSONValue? = nil, `models`: [WireJSONValue], `lineups`: [WireJSONValue], `speedTiers`: [WireJSONValue], `resets`: [WireJSONValue], `windows`: [WireJSONValue], `multipliers`: [WireJSONValue]?, `multiplierHorizon`: WireJSONValue?, `planMetering`: WireJSONValue?) throws {
        self.`contractVersion` = `contractVersion`
        self.`capabilities` = `capabilities`
        self.`schemaVersion` = `schemaVersion`
        self.`publicationId` = `publicationId`
        self.`publishedAt` = `publishedAt`
        self.`units` = `units`
        self.`selectionRevision` = `selectionRevision`
        self.`models` = `models`
        self.`lineups` = `lineups`
        self.`speedTiers` = `speedTiers`
        self.`resets` = `resets`
        self.`windows` = `windows`
        self.`multipliers` = `multipliers`
        self.`multiplierHorizon` = `multiplierHorizon`
        self.`planMetering` = `planMetering`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`contractVersion` = try c.decode(Int.self, forKey: .`contractVersion`)
        self.`capabilities` = try c.decode([String: WirePublicationCapability].self, forKey: .`capabilities`)
        self.`schemaVersion` = try c.decode(Int.self, forKey: .`schemaVersion`)
        self.`publicationId` = try c.decode(String.self, forKey: .`publicationId`)
        guard c.contains(.`publishedAt`) else { throw WireDecodeError.invalidIdentity }
        self.`publishedAt` = try c.decodeIfPresent(String.self, forKey: .`publishedAt`)
        self.`units` = try c.decode(WirePublicationUnits.self, forKey: .`units`)
        self.`selectionRevision` = c.contains(.`selectionRevision`) ? try c.decode(WireJSONValue.self, forKey: .`selectionRevision`) : nil
        self.`models` = try c.decode([WireJSONValue].self, forKey: .`models`)
        self.`lineups` = try c.decode([WireJSONValue].self, forKey: .`lineups`)
        self.`speedTiers` = try c.decode([WireJSONValue].self, forKey: .`speedTiers`)
        self.`resets` = try c.decode([WireJSONValue].self, forKey: .`resets`)
        self.`windows` = try c.decode([WireJSONValue].self, forKey: .`windows`)
        guard c.contains(.`multipliers`) else { throw WireDecodeError.invalidIdentity }
        self.`multipliers` = try c.decodeIfPresent([WireJSONValue].self, forKey: .`multipliers`)
        guard c.contains(.`multiplierHorizon`) else { throw WireDecodeError.invalidIdentity }
        self.`multiplierHorizon` = try c.decodeIfPresent(WireJSONValue.self, forKey: .`multiplierHorizon`)
        guard c.contains(.`planMetering`) else { throw WireDecodeError.invalidIdentity }
        self.`planMetering` = try c.decodeIfPresent(WireJSONValue.self, forKey: .`planMetering`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`contractVersion`, forKey: .`contractVersion`)
        try c.encode(`capabilities`, forKey: .`capabilities`)
        try c.encode(`schemaVersion`, forKey: .`schemaVersion`)
        try c.encode(`publicationId`, forKey: .`publicationId`)
        try c.encode(`publishedAt`, forKey: .`publishedAt`)
        try c.encode(`units`, forKey: .`units`)
        try c.encodeIfPresent(`selectionRevision`, forKey: .`selectionRevision`)
        try c.encode(`models`, forKey: .`models`)
        try c.encode(`lineups`, forKey: .`lineups`)
        try c.encode(`speedTiers`, forKey: .`speedTiers`)
        try c.encode(`resets`, forKey: .`resets`)
        try c.encode(`windows`, forKey: .`windows`)
        try c.encode(`multipliers`, forKey: .`multipliers`)
        try c.encode(`multiplierHorizon`, forKey: .`multiplierHorizon`)
        try c.encode(`planMetering`, forKey: .`planMetering`)
    }
    private func validate() throws {
        guard `contractVersion` >= 1 else { throw WireDecodeError.invalidBound }
        guard `contractVersion` <= 1 else { throw WireDecodeError.invalidBound }
        guard `schemaVersion` >= 1 else { throw WireDecodeError.invalidBound }
        guard `schemaVersion` <= 1 else { throw WireDecodeError.invalidBound }
        try WireValidation.identity(`publicationId`)
    }
}

public struct WirePublicationUnits: Codable, Sendable {
    public let `ability`: String
    public let `cost`: String
    public let `time`: String
    private enum CodingKeys: String, CodingKey {
        case `ability`
        case `cost`
        case `time`
    }
    public init(`ability`: String, `cost`: String, `time`: String) throws {
        self.`ability` = `ability`
        self.`cost` = `cost`
        self.`time` = `time`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`ability` = try c.decode(String.self, forKey: .`ability`)
        self.`cost` = try c.decode(String.self, forKey: .`cost`)
        self.`time` = try c.decode(String.self, forKey: .`time`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`ability`, forKey: .`ability`)
        try c.encode(`cost`, forKey: .`cost`)
        try c.encode(`time`, forKey: .`time`)
    }
    private func validate() throws {
    }
}

public struct WireRPCError: Codable, Sendable {
    public let `code`: Int
    public let `message`: String
    public let `data`: WireErrorContext
    private enum CodingKeys: String, CodingKey {
        case `code`
        case `message`
        case `data`
    }
    public init(`code`: Int, `message`: String, `data`: WireErrorContext) throws {
        self.`code` = `code`
        self.`message` = `message`
        self.`data` = `data`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`code` = try c.decode(Int.self, forKey: .`code`)
        self.`message` = try c.decode(String.self, forKey: .`message`)
        self.`data` = try c.decode(WireErrorContext.self, forKey: .`data`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`code`, forKey: .`code`)
        try c.encode(`message`, forKey: .`message`)
        try c.encode(`data`, forKey: .`data`)
    }
    private func validate() throws {
    }
}

public struct WireReadExclusions: Codable, Sendable {
    public let `members`: [String]
    private enum CodingKeys: String, CodingKey {
        case `members`
    }
    public init(`members`: [String]) throws {
        self.`members` = `members`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`members` = try c.decode([String].self, forKey: .`members`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`members`, forKey: .`members`)
    }
    private func validate() throws {
    }
}

public struct WireReaderKeyHandoff: Codable, Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    public let `schemaVersion`: Int
    public let `provider`: WireReaderKeyProvider
    public let `region`: WireReaderKeyRegion
    public let `key`: String
    private enum CodingKeys: String, CodingKey {
        case `schemaVersion`
        case `provider`
        case `region`
        case `key`
    }
    public init(`schemaVersion`: Int, `provider`: WireReaderKeyProvider, `region`: WireReaderKeyRegion, `key`: String) throws {
        self.`schemaVersion` = `schemaVersion`
        self.`provider` = `provider`
        self.`region` = `region`
        self.`key` = `key`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`schemaVersion` = try c.decode(Int.self, forKey: .`schemaVersion`)
        self.`provider` = try c.decode(WireReaderKeyProvider.self, forKey: .`provider`)
        self.`region` = try c.decode(WireReaderKeyRegion.self, forKey: .`region`)
        self.`key` = try c.decode(String.self, forKey: .`key`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`schemaVersion`, forKey: .`schemaVersion`)
        try c.encode(`provider`, forKey: .`provider`)
        try c.encode(`region`, forKey: .`region`)
        try c.encode(`key`, forKey: .`key`)
    }
    private func validate() throws {
        guard `schemaVersion` >= 1 else { throw WireDecodeError.invalidBound }
        guard `schemaVersion` <= 1 else { throw WireDecodeError.invalidBound }
    }
    public var description: String { "WireReaderKeyHandoff([redacted])" }
    public var debugDescription: String { description }
}

public enum WireReaderKeyOutcome: Codable, Sendable, Equatable {
    case `saved`
    case `removed`
    case `ok`
    case `keyRefused`
    case `planLapsed`
    case `noKey`
    case `unreachable`
    case `failed`
    case `notAccepted`
    case `fileUnsafe`
    case `notAllowed`
    case `keychainUnavailable`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "saved": self = .`saved`
        case "removed": self = .`removed`
        case "ok": self = .`ok`
        case "key_refused": self = .`keyRefused`
        case "plan_lapsed": self = .`planLapsed`
        case "no_key": self = .`noKey`
        case "unreachable": self = .`unreachable`
        case "failed": self = .`failed`
        case "not_accepted": self = .`notAccepted`
        case "file_unsafe": self = .`fileUnsafe`
        case "not_allowed": self = .`notAllowed`
        case "keychain_unavailable": self = .`keychainUnavailable`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`saved`: return "saved"
        case .`removed`: return "removed"
        case .`ok`: return "ok"
        case .`keyRefused`: return "key_refused"
        case .`planLapsed`: return "plan_lapsed"
        case .`noKey`: return "no_key"
        case .`unreachable`: return "unreachable"
        case .`failed`: return "failed"
        case .`notAccepted`: return "not_accepted"
        case .`fileUnsafe`: return "file_unsafe"
        case .`notAllowed`: return "not_allowed"
        case .`keychainUnavailable`: return "keychain_unavailable"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireReaderKeyParams: Codable, Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    public let `provider`: WireReaderKeyProvider
    public let `region`: WireReaderKeyRegion
    public let `key`: String
    private enum CodingKeys: String, CodingKey {
        case `provider`
        case `region`
        case `key`
    }
    public init(`provider`: WireReaderKeyProvider, `region`: WireReaderKeyRegion, `key`: String) throws {
        self.`provider` = `provider`
        self.`region` = `region`
        self.`key` = `key`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`provider` = try c.decode(WireReaderKeyProvider.self, forKey: .`provider`)
        self.`region` = try c.decode(WireReaderKeyRegion.self, forKey: .`region`)
        self.`key` = try c.decode(String.self, forKey: .`key`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`provider`, forKey: .`provider`)
        try c.encode(`region`, forKey: .`region`)
        try c.encode(`key`, forKey: .`key`)
    }
    private func validate() throws {
    }
    public var description: String { "WireReaderKeyParams([redacted])" }
    public var debugDescription: String { description }
}

public enum WireReaderKeyProvider: Codable, Sendable, Equatable {
    case `zai`
    case `opencodego`
    case `deepseek`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "zai": self = .`zai`
        case "opencodego": self = .`opencodego`
        case "deepseek": self = .`deepseek`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`zai`: return "zai"
        case .`opencodego`: return "opencodego"
        case .`deepseek`: return "deepseek"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WireReaderKeyRegion: Codable, Sendable, Equatable {
    case `none`
    case `global`
    case `china`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "none": self = .`none`
        case "global": self = .`global`
        case "china": self = .`china`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`none`: return "none"
        case .`global`: return "global"
        case .`china`: return "china"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireReaderKeyResult: Codable, Sendable {
    public let `schemaVersion`: Int
    public let `provider`: WireReaderKeyProvider
    public let `region`: WireReaderKeyRegion
    public let `present`: Bool
    public let `inKeychain`: Bool
    public let `otherKeyFound`: Bool
    public let `refused`: Bool?
    public let `unusable`: Bool?
    public let `savedGeneration`: UInt64?
    public let `outcome`: WireReaderKeyOutcome
    private enum CodingKeys: String, CodingKey {
        case `schemaVersion`
        case `provider`
        case `region`
        case `present`
        case `inKeychain`
        case `otherKeyFound`
        case `refused`
        case `unusable`
        case `savedGeneration`
        case `outcome`
    }
    public init(`schemaVersion`: Int, `provider`: WireReaderKeyProvider, `region`: WireReaderKeyRegion, `present`: Bool, `inKeychain`: Bool, `otherKeyFound`: Bool, `refused`: Bool? = nil, `unusable`: Bool? = nil, `savedGeneration`: UInt64? = nil, `outcome`: WireReaderKeyOutcome) throws {
        self.`schemaVersion` = `schemaVersion`
        self.`provider` = `provider`
        self.`region` = `region`
        self.`present` = `present`
        self.`inKeychain` = `inKeychain`
        self.`otherKeyFound` = `otherKeyFound`
        self.`refused` = `refused`
        self.`unusable` = `unusable`
        self.`savedGeneration` = `savedGeneration`
        self.`outcome` = `outcome`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`schemaVersion` = try c.decode(Int.self, forKey: .`schemaVersion`)
        self.`provider` = try c.decode(WireReaderKeyProvider.self, forKey: .`provider`)
        self.`region` = try c.decode(WireReaderKeyRegion.self, forKey: .`region`)
        self.`present` = try c.decode(Bool.self, forKey: .`present`)
        self.`inKeychain` = try c.decode(Bool.self, forKey: .`inKeychain`)
        self.`otherKeyFound` = try c.decode(Bool.self, forKey: .`otherKeyFound`)
        if c.contains(.`refused`), try c.decodeNil(forKey: .`refused`) { throw WireDecodeError.invalidIdentity }
        self.`refused` = try? c.decodeIfPresent(Bool.self, forKey: .`refused`)
        if c.contains(.`unusable`), try c.decodeNil(forKey: .`unusable`) { throw WireDecodeError.invalidIdentity }
        self.`unusable` = try? c.decodeIfPresent(Bool.self, forKey: .`unusable`)
        if c.contains(.`savedGeneration`), try c.decodeNil(forKey: .`savedGeneration`) { throw WireDecodeError.invalidIdentity }
        self.`savedGeneration` = try? c.decodeIfPresent(UInt64.self, forKey: .`savedGeneration`)
        self.`outcome` = try c.decode(WireReaderKeyOutcome.self, forKey: .`outcome`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`schemaVersion`, forKey: .`schemaVersion`)
        try c.encode(`provider`, forKey: .`provider`)
        try c.encode(`region`, forKey: .`region`)
        try c.encode(`present`, forKey: .`present`)
        try c.encode(`inKeychain`, forKey: .`inKeychain`)
        try c.encode(`otherKeyFound`, forKey: .`otherKeyFound`)
        try c.encodeIfPresent(`refused`, forKey: .`refused`)
        try c.encodeIfPresent(`unusable`, forKey: .`unusable`)
        try c.encodeIfPresent(`savedGeneration`, forKey: .`savedGeneration`)
        try c.encode(`outcome`, forKey: .`outcome`)
    }
    private func validate() throws {
        guard `schemaVersion` >= 1 else { throw WireDecodeError.invalidBound }
        guard `schemaVersion` <= 1 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireReaderRouteFact: Codable, Sendable {
    public let `route`: String
    public let `scope`: String
    public let `consent`: String
    public let `presence`: String
    public let `admitted`: Bool
    public let `reason`: String
    private enum CodingKeys: String, CodingKey {
        case `route`
        case `scope`
        case `consent`
        case `presence`
        case `admitted`
        case `reason`
    }
    public init(`route`: String, `scope`: String, `consent`: String, `presence`: String, `admitted`: Bool, `reason`: String) throws {
        self.`route` = `route`
        self.`scope` = `scope`
        self.`consent` = `consent`
        self.`presence` = `presence`
        self.`admitted` = `admitted`
        self.`reason` = `reason`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`route` = try c.decode(String.self, forKey: .`route`)
        self.`scope` = try c.decode(String.self, forKey: .`scope`)
        self.`consent` = try c.decode(String.self, forKey: .`consent`)
        self.`presence` = try c.decode(String.self, forKey: .`presence`)
        self.`admitted` = try c.decode(Bool.self, forKey: .`admitted`)
        self.`reason` = try c.decode(String.self, forKey: .`reason`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`route`, forKey: .`route`)
        try c.encode(`scope`, forKey: .`scope`)
        try c.encode(`consent`, forKey: .`consent`)
        try c.encode(`presence`, forKey: .`presence`)
        try c.encode(`admitted`, forKey: .`admitted`)
        try c.encode(`reason`, forKey: .`reason`)
    }
    private func validate() throws {
        try WireValidation.identity(`scope`)
    }
}

public enum WireReceiptCode: Codable, Sendable, Equatable {
    case `ok`
    case `cleanupPending`
    case `staleGeneration`
    case `staleConsentText`
    case `rejected`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "ok": self = .`ok`
        case "cleanup_pending": self = .`cleanupPending`
        case "stale_generation": self = .`staleGeneration`
        case "stale_consent_text": self = .`staleConsentText`
        case "rejected": self = .`rejected`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`ok`: return "ok"
        case .`cleanupPending`: return "cleanup_pending"
        case .`staleGeneration`: return "stale_generation"
        case .`staleConsentText`: return "stale_consent_text"
        case .`rejected`: return "rejected"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireRefreshDecision: Codable, Sendable {
    public let `agoSeconds`: Int64
    public let `scope`: WireRefreshDecisionScope
    public let `outcome`: WireRefreshDecisionOutcome
    public let `reason`: WireRefreshDecisionReason
    private enum CodingKeys: String, CodingKey {
        case `agoSeconds`
        case `scope`
        case `outcome`
        case `reason`
    }
    public init(`agoSeconds`: Int64, `scope`: WireRefreshDecisionScope, `outcome`: WireRefreshDecisionOutcome, `reason`: WireRefreshDecisionReason) throws {
        self.`agoSeconds` = `agoSeconds`
        self.`scope` = `scope`
        self.`outcome` = `outcome`
        self.`reason` = `reason`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`agoSeconds` = try c.decode(Int64.self, forKey: .`agoSeconds`)
        self.`scope` = try c.decode(WireRefreshDecisionScope.self, forKey: .`scope`)
        self.`outcome` = try c.decode(WireRefreshDecisionOutcome.self, forKey: .`outcome`)
        self.`reason` = try c.decode(WireRefreshDecisionReason.self, forKey: .`reason`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`agoSeconds`, forKey: .`agoSeconds`)
        try c.encode(`scope`, forKey: .`scope`)
        try c.encode(`outcome`, forKey: .`outcome`)
        try c.encode(`reason`, forKey: .`reason`)
    }
    private func validate() throws {
        guard `agoSeconds` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public enum WireRefreshDecisionOutcome: Codable, Sendable, Equatable {
    case `notAttempted`
    case `deferred`
    case `failed`
    case `succeeded`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "not_attempted": self = .`notAttempted`
        case "deferred": self = .`deferred`
        case "failed": self = .`failed`
        case "succeeded": self = .`succeeded`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`notAttempted`: return "not_attempted"
        case .`deferred`: return "deferred"
        case .`failed`: return "failed"
        case .`succeeded`: return "succeeded"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WireRefreshDecisionReason: Codable, Sendable, Equatable {
    case `startup`
    case `wake`
    case `due`
    case `notGranted`
    case `offline`
    case `readOnly`
    case `budget`
    case `inFlight`
    case `unavailable`
    case `completed`
    case `withheld`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "startup": self = .`startup`
        case "wake": self = .`wake`
        case "due": self = .`due`
        case "not_granted": self = .`notGranted`
        case "offline": self = .`offline`
        case "read_only": self = .`readOnly`
        case "budget": self = .`budget`
        case "in_flight": self = .`inFlight`
        case "unavailable": self = .`unavailable`
        case "completed": self = .`completed`
        case "withheld": self = .`withheld`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`startup`: return "startup"
        case .`wake`: return "wake"
        case .`due`: return "due"
        case .`notGranted`: return "not_granted"
        case .`offline`: return "offline"
        case .`readOnly`: return "read_only"
        case .`budget`: return "budget"
        case .`inFlight`: return "in_flight"
        case .`unavailable`: return "unavailable"
        case .`completed`: return "completed"
        case .`withheld`: return "withheld"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WireRefreshDecisionScope: Codable, Sendable, Equatable {
    case `codexRuntimeUsage`
    case `codexLocalHistory`
    case `claudeAccountUsageSavedLogin`
    case `geminiAccountUsageSavedLogin`
    case `cursorAccountUsageSavedLogin`
    case `copilotRuntimeUsage`
    case `kimiAccountUsageSavedLogin`
    case `kimiAccountUsageApiKey`
    case `grokAccountUsageSavedLogin`
    case `kiroRuntimeUsage`
    case `antigravityRuntimeUsage`
    case `zaiAccountUsageApiKey`
    case `minimaxAccountUsageApiKey`
    case `deepseekAccountUsageApiKey`
    case `opencodegoAccountUsageApiKey`
    case `zaiAccountUsageSavedLogin`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "codex.runtime_usage": self = .`codexRuntimeUsage`
        case "codex.local_history": self = .`codexLocalHistory`
        case "claude.account_usage.saved_login": self = .`claudeAccountUsageSavedLogin`
        case "gemini.account_usage.saved_login": self = .`geminiAccountUsageSavedLogin`
        case "cursor.account_usage.saved_login": self = .`cursorAccountUsageSavedLogin`
        case "copilot.runtime_usage": self = .`copilotRuntimeUsage`
        case "kimi.account_usage.saved_login": self = .`kimiAccountUsageSavedLogin`
        case "kimi.account_usage.api_key": self = .`kimiAccountUsageApiKey`
        case "grok.account_usage.saved_login": self = .`grokAccountUsageSavedLogin`
        case "kiro.runtime_usage": self = .`kiroRuntimeUsage`
        case "antigravity.runtime_usage": self = .`antigravityRuntimeUsage`
        case "zai.account_usage.api_key": self = .`zaiAccountUsageApiKey`
        case "minimax.account_usage.api_key": self = .`minimaxAccountUsageApiKey`
        case "deepseek.account_usage.api_key": self = .`deepseekAccountUsageApiKey`
        case "opencodego.account_usage.api_key": self = .`opencodegoAccountUsageApiKey`
        case "zai.account_usage.saved_login": self = .`zaiAccountUsageSavedLogin`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`codexRuntimeUsage`: return "codex.runtime_usage"
        case .`codexLocalHistory`: return "codex.local_history"
        case .`claudeAccountUsageSavedLogin`: return "claude.account_usage.saved_login"
        case .`geminiAccountUsageSavedLogin`: return "gemini.account_usage.saved_login"
        case .`cursorAccountUsageSavedLogin`: return "cursor.account_usage.saved_login"
        case .`copilotRuntimeUsage`: return "copilot.runtime_usage"
        case .`kimiAccountUsageSavedLogin`: return "kimi.account_usage.saved_login"
        case .`kimiAccountUsageApiKey`: return "kimi.account_usage.api_key"
        case .`grokAccountUsageSavedLogin`: return "grok.account_usage.saved_login"
        case .`kiroRuntimeUsage`: return "kiro.runtime_usage"
        case .`antigravityRuntimeUsage`: return "antigravity.runtime_usage"
        case .`zaiAccountUsageApiKey`: return "zai.account_usage.api_key"
        case .`minimaxAccountUsageApiKey`: return "minimax.account_usage.api_key"
        case .`deepseekAccountUsageApiKey`: return "deepseek.account_usage.api_key"
        case .`opencodegoAccountUsageApiKey`: return "opencodego.account_usage.api_key"
        case .`zaiAccountUsageSavedLogin`: return "zai.account_usage.saved_login"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public enum WireRefreshDisabledReason: Codable, Sendable, Equatable {
    case `cooldown`
    case `readOnly`
    case `offline`
    case `policyPending`
    case `withheld`
    case `budgetUnknown`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "cooldown": self = .`cooldown`
        case "read_only": self = .`readOnly`
        case "offline": self = .`offline`
        case "policy_pending": self = .`policyPending`
        case "withheld": self = .`withheld`
        case "budget_unknown": self = .`budgetUnknown`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`cooldown`: return "cooldown"
        case .`readOnly`: return "read_only"
        case .`offline`: return "offline"
        case .`policyPending`: return "policy_pending"
        case .`withheld`: return "withheld"
        case .`budgetUnknown`: return "budget_unknown"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireRefreshMember: Codable, Sendable {
    public let `rowId`: String
    public let `route`: RowsRoute
    public let `subscriptionRef`: String?
    public let `accountLocator`: String?
    private enum CodingKeys: String, CodingKey {
        case `rowId`
        case `route`
        case `subscriptionRef`
        case `accountLocator`
    }
    public init(`rowId`: String, `route`: RowsRoute, `subscriptionRef`: String? = nil, `accountLocator`: String? = nil) throws {
        self.`rowId` = `rowId`
        self.`route` = `route`
        self.`subscriptionRef` = `subscriptionRef`
        self.`accountLocator` = `accountLocator`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`rowId` = try c.decode(String.self, forKey: .`rowId`)
        self.`route` = try c.decode(RowsRoute.self, forKey: .`route`)
        if c.contains(.`subscriptionRef`), try c.decodeNil(forKey: .`subscriptionRef`) { throw WireDecodeError.invalidIdentity }
        self.`subscriptionRef` = try c.decodeIfPresent(String.self, forKey: .`subscriptionRef`)
        if c.contains(.`accountLocator`), try c.decodeNil(forKey: .`accountLocator`) { throw WireDecodeError.invalidIdentity }
        self.`accountLocator` = try c.decodeIfPresent(String.self, forKey: .`accountLocator`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`rowId`, forKey: .`rowId`)
        try c.encode(`route`, forKey: .`route`)
        try c.encodeIfPresent(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encodeIfPresent(`accountLocator`, forKey: .`accountLocator`)
    }
    private func validate() throws {
        if let value = `subscriptionRef` { try WireValidation.reference(value) }
        if let value = `accountLocator` { try WireValidation.reference(value) }
    }
}

public struct WireRefreshRequestParams: Codable, Sendable {
    public let `member`: WireRefreshMember?
    public let `scopes`: [String]?
    private enum CodingKeys: String, CodingKey {
        case `member`
        case `scopes`
    }
    public init(`member`: WireRefreshMember? = nil, `scopes`: [String]? = nil) throws {
        self.`member` = `member`
        self.`scopes` = `scopes`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`member`), try c.decodeNil(forKey: .`member`) { throw WireDecodeError.invalidIdentity }
        self.`member` = try c.decodeIfPresent(WireRefreshMember.self, forKey: .`member`)
        self.`scopes` = try c.decodeIfPresent([String].self, forKey: .`scopes`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`member`, forKey: .`member`)
        try c.encodeIfPresent(`scopes`, forKey: .`scopes`)
    }
    private func validate() throws {
        for scope in (scopes ?? []) { try WireValidation.identity(scope) }
    }
}

public struct WireRefreshScheduled: Codable, Sendable {
    public let `scope`: String
    public let `at`: WireTimestamp
    public let `disabledReason`: WireRefreshDisabledReason?
    private enum CodingKeys: String, CodingKey {
        case `scope`
        case `at`
        case `disabledReason`
    }
    public init(`scope`: String, `at`: WireTimestamp, `disabledReason`: WireRefreshDisabledReason? = nil) throws {
        self.`scope` = `scope`
        self.`at` = `at`
        self.`disabledReason` = `disabledReason`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`scope` = try c.decode(String.self, forKey: .`scope`)
        self.`at` = try c.decode(WireTimestamp.self, forKey: .`at`)
        self.`disabledReason` = try? c.decodeIfPresent(WireRefreshDisabledReason.self, forKey: .`disabledReason`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`scope`, forKey: .`scope`)
        try c.encode(`at`, forKey: .`at`)
        try c.encodeIfPresent(`disabledReason`, forKey: .`disabledReason`)
    }
    private func validate() throws {
        try WireValidation.identity(`scope`)
    }
}

public struct WireRequest: Codable, Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    public let `jsonrpc`: String
    public let `id`: WireRequestID?
    public let `method`: String
    public let `params`: WireJSONValue?
    private enum CodingKeys: String, CodingKey {
        case `jsonrpc`
        case `id`
        case `method`
        case `params`
    }
    public init(`jsonrpc`: String, `id`: WireRequestID? = nil, `method`: String, `params`: WireJSONValue? = nil) throws {
        self.`jsonrpc` = `jsonrpc`
        self.`id` = `id`
        self.`method` = `method`
        self.`params` = `params`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`jsonrpc` = try c.decode(String.self, forKey: .`jsonrpc`)
        if c.contains(.`id`), try c.decodeNil(forKey: .`id`) { throw WireDecodeError.invalidIdentity }
        self.`id` = try c.decodeIfPresent(WireRequestID.self, forKey: .`id`)
        self.`method` = try c.decode(String.self, forKey: .`method`)
        self.`params` = c.contains(.`params`) ? try c.decode(WireJSONValue.self, forKey: .`params`) : nil
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`jsonrpc`, forKey: .`jsonrpc`)
        try c.encodeIfPresent(`id`, forKey: .`id`)
        try c.encode(`method`, forKey: .`method`)
        try c.encodeIfPresent(`params`, forKey: .`params`)
    }
    private func validate() throws {
        guard jsonrpc == WireProtocol.jsonrpc else { throw WireDecodeError.invalidVersion }
        try WireValidation.identity(method)
        if method == "credentials/result" {
            guard let params = params else { throw WireDecodeError.invalidAuthorization }
            _ = try WireDecoder.decode(WireCredentialResult.self, from: JSONEncoder().encode(params))
        }
    }
    public var description: String { "WireRequest([redacted params])" }
    public var debugDescription: String { description }
}

public struct WireRowsProjection: Codable, Sendable {
    public let `desktopNotices`: [WireDesktopNotice]?
    public let `publicationState`: WirePublicationCacheState?
    public let `resetEvents`: [RowsResetEvent]?
    public let `unread`: WireUnreadState?
    public let `forecasts`: [WireCockpitForecast]?
    public let `rowsVersion`: Int
    public let `rows`: [RowsRow]
    public let `rowsSummary`: RowsRowsSummary
    public var invalidRowCount: Int { `rows`.filter { $0.invalid }.count }
    private enum CodingKeys: String, CodingKey {
        case `desktopNotices`
        case `publicationState`
        case `resetEvents`
        case `unread`
        case `forecasts`
        case `rowsVersion`
        case `rows`
        case `rowsSummary`
    }
    public init(`desktopNotices`: [WireDesktopNotice]? = nil, `publicationState`: WirePublicationCacheState? = nil, `resetEvents`: [RowsResetEvent]? = nil, `unread`: WireUnreadState? = nil, `forecasts`: [WireCockpitForecast]? = nil, `rowsVersion`: Int, `rows`: [RowsRow], `rowsSummary`: RowsRowsSummary) throws {
        self.`desktopNotices` = `desktopNotices`
        self.`publicationState` = `publicationState`
        self.`resetEvents` = `resetEvents`
        self.`unread` = `unread`
        self.`forecasts` = `forecasts`
        self.`rowsVersion` = `rowsVersion`
        self.`rows` = `rows`
        self.`rowsSummary` = `rowsSummary`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`desktopNotices`), try c.decodeNil(forKey: .`desktopNotices`) { throw WireDecodeError.invalidIdentity }
        self.`desktopNotices` = try? c.decodeIfPresent([WireDesktopNotice].self, forKey: .`desktopNotices`)
        if c.contains(.`publicationState`), try c.decodeNil(forKey: .`publicationState`) { throw WireDecodeError.invalidIdentity }
        self.`publicationState` = try? c.decodeIfPresent(WirePublicationCacheState.self, forKey: .`publicationState`)
        if c.contains(.`resetEvents`), try c.decodeNil(forKey: .`resetEvents`) { throw WireDecodeError.invalidIdentity }
        self.`resetEvents` = try c.decodeIfPresent([RowsResetEvent].self, forKey: .`resetEvents`)
        if c.contains(.`unread`), try c.decodeNil(forKey: .`unread`) { throw WireDecodeError.invalidIdentity }
        self.`unread` = try? c.decodeIfPresent(WireUnreadState.self, forKey: .`unread`)
        if c.contains(.`forecasts`), try c.decodeNil(forKey: .`forecasts`) { throw WireDecodeError.invalidIdentity }
        self.`forecasts` = try? c.decodeIfPresent([WireCockpitForecast].self, forKey: .`forecasts`)
        self.`rowsVersion` = try c.decode(Int.self, forKey: .`rowsVersion`)
        var rowElements = try c.nestedUnkeyedContainer(forKey: .`rows`)
        var decodedRows: [RowsRow] = []
        while !rowElements.isAtEnd {
            let rowDecoder = try rowElements.superDecoder()
            decodedRows.append(try WireRowDecoding.decode(from: rowDecoder))
        }
        self.`rows` = decodedRows
        self.`rowsSummary` = try c.decode(RowsRowsSummary.self, forKey: .`rowsSummary`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`desktopNotices`, forKey: .`desktopNotices`)
        try c.encodeIfPresent(`publicationState`, forKey: .`publicationState`)
        try c.encodeIfPresent(`resetEvents`, forKey: .`resetEvents`)
        try c.encodeIfPresent(`unread`, forKey: .`unread`)
        try c.encodeIfPresent(`forecasts`, forKey: .`forecasts`)
        try c.encode(`rowsVersion`, forKey: .`rowsVersion`)
        try c.encode(`rows`, forKey: .`rows`)
        try c.encode(`rowsSummary`, forKey: .`rowsSummary`)
    }
    private func validate() throws {
        guard rowsVersion == WireProtocol.rowsVersion else { throw WireDecodeError.invalidVersion }
        guard Set(rows.map { $0.id }).count == rows.count else { throw WireDecodeError.invalidIdentity }
    }
}

public struct WireRowsSnapshot: Codable, Sendable {
    public let `sequence`: UInt64
    public let `projection`: WireRowsProjection
    private enum CodingKeys: String, CodingKey {
        case `sequence`
        case `projection`
    }
    public init(`sequence`: UInt64, `projection`: WireRowsProjection) throws {
        self.`sequence` = `sequence`
        self.`projection` = `projection`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`sequence` = try c.decode(UInt64.self, forKey: .`sequence`)
        self.`projection` = try c.decode(WireRowsProjection.self, forKey: .`projection`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`sequence`, forKey: .`sequence`)
        try c.encode(`projection`, forKey: .`projection`)
    }
    private func validate() throws {
        guard `sequence` >= 0 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireScopeDiag: Codable, Sendable {
    public let `scope`: String
    public let `state`: RowsState
    public let `code`: RowsCode
    public let `lastRead`: WireTimestamp?
    public let `nextDueAt`: WireTimestamp?
    private enum CodingKeys: String, CodingKey {
        case `scope`
        case `state`
        case `code`
        case `lastRead`
        case `nextDueAt`
    }
    public init(`scope`: String, `state`: RowsState, `code`: RowsCode, `lastRead`: WireTimestamp? = nil, `nextDueAt`: WireTimestamp? = nil) throws {
        self.`scope` = `scope`
        self.`state` = `state`
        self.`code` = `code`
        self.`lastRead` = `lastRead`
        self.`nextDueAt` = `nextDueAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`scope` = try c.decode(String.self, forKey: .`scope`)
        self.`state` = try c.decode(RowsState.self, forKey: .`state`)
        self.`code` = try c.decode(RowsCode.self, forKey: .`code`)
        self.`lastRead` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`lastRead`)
        self.`nextDueAt` = try? c.decodeIfPresent(WireTimestamp.self, forKey: .`nextDueAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`scope`, forKey: .`scope`)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`code`, forKey: .`code`)
        try c.encode(`lastRead`, forKey: .`lastRead`)
        try c.encode(`nextDueAt`, forKey: .`nextDueAt`)
    }
    private func validate() throws {
        try WireValidation.identity(`scope`)
    }
}

public enum WireScopeDisabledReason: Codable, Sendable, Equatable {
    case `policyPending`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "policy_pending": self = .`policyPending`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`policyPending`: return "policy_pending"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireSuccess<T: Codable & Sendable>: Codable, Sendable {
    public let `jsonrpc`: String
    public let `id`: WireRequestID
    public let `result`: WireEnvelope<T>
    private enum CodingKeys: String, CodingKey {
        case `jsonrpc`
        case `id`
        case `result`
    }
    public init(`jsonrpc`: String, `id`: WireRequestID, `result`: WireEnvelope<T>) throws {
        self.`jsonrpc` = `jsonrpc`
        self.`id` = `id`
        self.`result` = `result`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let extra = try decoder.container(keyedBy: WireCodingKey.self)
        if extra.allKeys.contains(where: { $0.stringValue == "error" }) { throw WireDecodeError.invalidFrame }
        self.`jsonrpc` = try c.decode(String.self, forKey: .`jsonrpc`)
        self.`id` = try c.decode(WireRequestID.self, forKey: .`id`)
        self.`result` = try c.decode(WireEnvelope<T>.self, forKey: .`result`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`jsonrpc`, forKey: .`jsonrpc`)
        try c.encode(`id`, forKey: .`id`)
        try c.encode(`result`, forKey: .`result`)
    }
    private func validate() throws {
        guard jsonrpc == WireProtocol.jsonrpc else { throw WireDecodeError.invalidVersion }
    }
}

public struct WireSurface: Codable, Sendable {
    public let `unread`: Int?
    public let `state`: WireSurfaceState
    public let `title`: RowsText
    public let `range`: RowsText
    public let `rangeDays`: Int?
    public let `columns`: WireSurfaceColumns?
    public let `sentence`: RowsText
    public let `note`: RowsText
    public let `noteDrops`: Bool?
    public let `subject`: WireSurfaceSubject?
    public let `rows`: [WireSurfaceRow]
    public let `restRows`: [WireSurfaceRow]
    public let `days`: [WireSurfaceDay]
    public let `single`: WireSurfaceSingle?
    public let `lanes`: [WireSurfaceStripLane]?
    public let `lanesRest`: RowsText?
    public let `peakLegend`: RowsText?
    private enum CodingKeys: String, CodingKey {
        case `unread`
        case `state`
        case `title`
        case `range`
        case `rangeDays`
        case `columns`
        case `sentence`
        case `note`
        case `noteDrops`
        case `subject`
        case `rows`
        case `restRows`
        case `days`
        case `single`
        case `lanes`
        case `lanesRest`
        case `peakLegend`
    }
    public init(`unread`: Int? = nil, `state`: WireSurfaceState, `title`: RowsText, `range`: RowsText, `rangeDays`: Int? = nil, `columns`: WireSurfaceColumns? = nil, `sentence`: RowsText, `note`: RowsText, `noteDrops`: Bool? = nil, `subject`: WireSurfaceSubject? = nil, `rows`: [WireSurfaceRow], `restRows`: [WireSurfaceRow], `days`: [WireSurfaceDay], `single`: WireSurfaceSingle? = nil, `lanes`: [WireSurfaceStripLane]? = nil, `lanesRest`: RowsText? = nil, `peakLegend`: RowsText? = nil) throws {
        self.`unread` = `unread`
        self.`state` = `state`
        self.`title` = `title`
        self.`range` = `range`
        self.`rangeDays` = `rangeDays`
        self.`columns` = `columns`
        self.`sentence` = `sentence`
        self.`note` = `note`
        self.`noteDrops` = `noteDrops`
        self.`subject` = `subject`
        self.`rows` = `rows`
        self.`restRows` = `restRows`
        self.`days` = `days`
        self.`single` = `single`
        self.`lanes` = `lanes`
        self.`lanesRest` = `lanesRest`
        self.`peakLegend` = `peakLegend`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`unread`), try c.decodeNil(forKey: .`unread`) { throw WireDecodeError.invalidIdentity }
        self.`unread` = try c.decodeIfPresent(Int.self, forKey: .`unread`)
        self.`state` = try c.decode(WireSurfaceState.self, forKey: .`state`)
        self.`title` = try c.decode(RowsText.self, forKey: .`title`)
        self.`range` = try c.decode(RowsText.self, forKey: .`range`)
        if c.contains(.`rangeDays`), try c.decodeNil(forKey: .`rangeDays`) { throw WireDecodeError.invalidIdentity }
        self.`rangeDays` = try c.decodeIfPresent(Int.self, forKey: .`rangeDays`)
        if c.contains(.`columns`), try c.decodeNil(forKey: .`columns`) { throw WireDecodeError.invalidIdentity }
        self.`columns` = try c.decodeIfPresent(WireSurfaceColumns.self, forKey: .`columns`)
        self.`sentence` = try c.decode(RowsText.self, forKey: .`sentence`)
        self.`note` = try c.decode(RowsText.self, forKey: .`note`)
        if c.contains(.`noteDrops`), try c.decodeNil(forKey: .`noteDrops`) { throw WireDecodeError.invalidIdentity }
        self.`noteDrops` = try c.decodeIfPresent(Bool.self, forKey: .`noteDrops`)
        if c.contains(.`subject`), try c.decodeNil(forKey: .`subject`) { throw WireDecodeError.invalidIdentity }
        self.`subject` = try c.decodeIfPresent(WireSurfaceSubject.self, forKey: .`subject`)
        self.`rows` = try c.decode([WireSurfaceRow].self, forKey: .`rows`)
        self.`restRows` = try c.decode([WireSurfaceRow].self, forKey: .`restRows`)
        self.`days` = try c.decode([WireSurfaceDay].self, forKey: .`days`)
        if c.contains(.`single`), try c.decodeNil(forKey: .`single`) { throw WireDecodeError.invalidIdentity }
        self.`single` = try c.decodeIfPresent(WireSurfaceSingle.self, forKey: .`single`)
        if c.contains(.`lanes`), try c.decodeNil(forKey: .`lanes`) { throw WireDecodeError.invalidIdentity }
        self.`lanes` = try c.decodeIfPresent([WireSurfaceStripLane].self, forKey: .`lanes`)
        if c.contains(.`lanesRest`), try c.decodeNil(forKey: .`lanesRest`) { throw WireDecodeError.invalidIdentity }
        self.`lanesRest` = try c.decodeIfPresent(RowsText.self, forKey: .`lanesRest`)
        if c.contains(.`peakLegend`), try c.decodeNil(forKey: .`peakLegend`) { throw WireDecodeError.invalidIdentity }
        self.`peakLegend` = try c.decodeIfPresent(RowsText.self, forKey: .`peakLegend`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`unread`, forKey: .`unread`)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`title`, forKey: .`title`)
        try c.encode(`range`, forKey: .`range`)
        try c.encodeIfPresent(`rangeDays`, forKey: .`rangeDays`)
        try c.encodeIfPresent(`columns`, forKey: .`columns`)
        try c.encode(`sentence`, forKey: .`sentence`)
        try c.encode(`note`, forKey: .`note`)
        try c.encodeIfPresent(`noteDrops`, forKey: .`noteDrops`)
        try c.encodeIfPresent(`subject`, forKey: .`subject`)
        try c.encode(`rows`, forKey: .`rows`)
        try c.encode(`restRows`, forKey: .`restRows`)
        try c.encode(`days`, forKey: .`days`)
        try c.encodeIfPresent(`single`, forKey: .`single`)
        try c.encodeIfPresent(`lanes`, forKey: .`lanes`)
        try c.encodeIfPresent(`lanesRest`, forKey: .`lanesRest`)
        try c.encodeIfPresent(`peakLegend`, forKey: .`peakLegend`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceAlias: Codable, Sendable {
    public let `memberId`: String
    public let `alias`: String
    private enum CodingKeys: String, CodingKey {
        case `memberId`
        case `alias`
    }
    public init(`memberId`: String, `alias`: String) throws {
        self.`memberId` = `memberId`
        self.`alias` = `alias`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`memberId` = try c.decode(String.self, forKey: .`memberId`)
        self.`alias` = try c.decode(String.self, forKey: .`alias`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`memberId`, forKey: .`memberId`)
        try c.encode(`alias`, forKey: .`alias`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceBand: Codable, Sendable {
    public let `usable`: Bool
    public let `until`: WireTimestamp?
    public let `time`: RowsText?
    public let `timeShort`: RowsText?
    private enum CodingKeys: String, CodingKey {
        case `usable`
        case `until`
        case `time`
        case `timeShort`
    }
    public init(`usable`: Bool, `until`: WireTimestamp? = nil, `time`: RowsText? = nil, `timeShort`: RowsText? = nil) throws {
        self.`usable` = `usable`
        self.`until` = `until`
        self.`time` = `time`
        self.`timeShort` = `timeShort`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`usable` = try c.decode(Bool.self, forKey: .`usable`)
        if c.contains(.`until`), try c.decodeNil(forKey: .`until`) { throw WireDecodeError.invalidIdentity }
        self.`until` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`until`)
        if c.contains(.`time`), try c.decodeNil(forKey: .`time`) { throw WireDecodeError.invalidIdentity }
        self.`time` = try c.decodeIfPresent(RowsText.self, forKey: .`time`)
        if c.contains(.`timeShort`), try c.decodeNil(forKey: .`timeShort`) { throw WireDecodeError.invalidIdentity }
        self.`timeShort` = try c.decodeIfPresent(RowsText.self, forKey: .`timeShort`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`usable`, forKey: .`usable`)
        try c.encodeIfPresent(`until`, forKey: .`until`)
        try c.encodeIfPresent(`time`, forKey: .`time`)
        try c.encodeIfPresent(`timeShort`, forKey: .`timeShort`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceBar: Codable, Sendable {
    public let `lit`: Int
    public let `needle`: Double?
    private enum CodingKeys: String, CodingKey {
        case `lit`
        case `needle`
    }
    public init(`lit`: Int, `needle`: Double? = nil) throws {
        self.`lit` = `lit`
        self.`needle` = `needle`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`lit` = try c.decode(Int.self, forKey: .`lit`)
        if c.contains(.`needle`), try c.decodeNil(forKey: .`needle`) { throw WireDecodeError.invalidIdentity }
        self.`needle` = try c.decodeIfPresent(Double.self, forKey: .`needle`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`lit`, forKey: .`lit`)
        try c.encodeIfPresent(`needle`, forKey: .`needle`)
    }
    private func validate() throws {
        guard `lit` >= 0 else { throw WireDecodeError.invalidBound }
        guard `lit` <= 12 else { throw WireDecodeError.invalidBound }
    }
}

public enum WireSurfaceBasis: Codable, Sendable, Equatable {
    case `remaining`
    case `used`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "remaining": self = .`remaining`
        case "used": self = .`used`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`remaining`: return "remaining"
        case .`used`: return "used"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireSurfaceCard: Codable, Sendable {
    public let `headerAge`: RowsText
    public let `hoverReserve`: WireSurfaceReserve?
    public let `oldMonthly`: WireSurfaceOldAmount?
    public let `heldNote`: RowsText
    public let `readingState`: String
    public let `reason`: RowsText
    public let `guidance`: RowsText
    public let `cooldownGuidance`: RowsText?
    public let `actionLabel`: RowsText
    public let `keptReason`: RowsText
    public let `legendQuota`: RowsText
    public let `legendTime`: RowsText
    public let `stateLabel`: RowsText
    public let `dimmed`: Bool
    public let `dimmedHeadline`: Bool
    public let `wrapBasis`: Bool
    public let `heldMenuLine`: RowsText
    public let `usedMenuLine`: RowsText
    public let `heldUsedMenuLine`: RowsText
    public let `conclusion`: RowsText
    public let `basis`: RowsText
    public let `menuLine`: RowsText
    public let `walletMenu`: WireSurfaceWalletMenu?
    public let `mainWindowId`: String?
    public let `name`: RowsText
    public let `plan`: RowsText
    public let `windows`: [WireSurfaceWindow]
    public let `reserve`: WireSurfaceReserve?
    public let `peakUntil`: WireTimestamp?
    public let `lastOk`: RowsText
    public let `cause`: RowsText
    public let `nextStep`: RowsText
    public let `today`: RowsText
    public let `sevenDays`: RowsText
    public let `balance`: RowsText
    public let `resetEvent`: RowsText
    private enum CodingKeys: String, CodingKey {
        case `headerAge`
        case `hoverReserve`
        case `oldMonthly`
        case `heldNote`
        case `readingState`
        case `reason`
        case `guidance`
        case `cooldownGuidance`
        case `actionLabel`
        case `keptReason`
        case `legendQuota`
        case `legendTime`
        case `stateLabel`
        case `dimmed`
        case `dimmedHeadline`
        case `wrapBasis`
        case `heldMenuLine`
        case `usedMenuLine`
        case `heldUsedMenuLine`
        case `conclusion`
        case `basis`
        case `menuLine`
        case `walletMenu`
        case `mainWindowId`
        case `name`
        case `plan`
        case `windows`
        case `reserve`
        case `peakUntil`
        case `lastOk`
        case `cause`
        case `nextStep`
        case `today`
        case `sevenDays`
        case `balance`
        case `resetEvent`
    }
    public init(`headerAge`: RowsText, `hoverReserve`: WireSurfaceReserve? = nil, `oldMonthly`: WireSurfaceOldAmount? = nil, `heldNote`: RowsText, `readingState`: String, `reason`: RowsText, `guidance`: RowsText, `cooldownGuidance`: RowsText? = nil, `actionLabel`: RowsText, `keptReason`: RowsText, `legendQuota`: RowsText, `legendTime`: RowsText, `stateLabel`: RowsText, `dimmed`: Bool, `dimmedHeadline`: Bool, `wrapBasis`: Bool, `heldMenuLine`: RowsText, `usedMenuLine`: RowsText, `heldUsedMenuLine`: RowsText, `conclusion`: RowsText, `basis`: RowsText, `menuLine`: RowsText, `walletMenu`: WireSurfaceWalletMenu? = nil, `mainWindowId`: String? = nil, `name`: RowsText, `plan`: RowsText, `windows`: [WireSurfaceWindow], `reserve`: WireSurfaceReserve? = nil, `peakUntil`: WireTimestamp? = nil, `lastOk`: RowsText, `cause`: RowsText, `nextStep`: RowsText, `today`: RowsText, `sevenDays`: RowsText, `balance`: RowsText, `resetEvent`: RowsText) throws {
        self.`headerAge` = `headerAge`
        self.`hoverReserve` = `hoverReserve`
        self.`oldMonthly` = `oldMonthly`
        self.`heldNote` = `heldNote`
        self.`readingState` = `readingState`
        self.`reason` = `reason`
        self.`guidance` = `guidance`
        self.`cooldownGuidance` = `cooldownGuidance`
        self.`actionLabel` = `actionLabel`
        self.`keptReason` = `keptReason`
        self.`legendQuota` = `legendQuota`
        self.`legendTime` = `legendTime`
        self.`stateLabel` = `stateLabel`
        self.`dimmed` = `dimmed`
        self.`dimmedHeadline` = `dimmedHeadline`
        self.`wrapBasis` = `wrapBasis`
        self.`heldMenuLine` = `heldMenuLine`
        self.`usedMenuLine` = `usedMenuLine`
        self.`heldUsedMenuLine` = `heldUsedMenuLine`
        self.`conclusion` = `conclusion`
        self.`basis` = `basis`
        self.`menuLine` = `menuLine`
        self.`walletMenu` = `walletMenu`
        self.`mainWindowId` = `mainWindowId`
        self.`name` = `name`
        self.`plan` = `plan`
        self.`windows` = `windows`
        self.`reserve` = `reserve`
        self.`peakUntil` = `peakUntil`
        self.`lastOk` = `lastOk`
        self.`cause` = `cause`
        self.`nextStep` = `nextStep`
        self.`today` = `today`
        self.`sevenDays` = `sevenDays`
        self.`balance` = `balance`
        self.`resetEvent` = `resetEvent`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`headerAge` = try c.decode(RowsText.self, forKey: .`headerAge`)
        if c.contains(.`hoverReserve`), try c.decodeNil(forKey: .`hoverReserve`) { throw WireDecodeError.invalidIdentity }
        self.`hoverReserve` = try c.decodeIfPresent(WireSurfaceReserve.self, forKey: .`hoverReserve`)
        if c.contains(.`oldMonthly`), try c.decodeNil(forKey: .`oldMonthly`) { throw WireDecodeError.invalidIdentity }
        self.`oldMonthly` = try c.decodeIfPresent(WireSurfaceOldAmount.self, forKey: .`oldMonthly`)
        self.`heldNote` = try c.decode(RowsText.self, forKey: .`heldNote`)
        self.`readingState` = try c.decode(String.self, forKey: .`readingState`)
        self.`reason` = try c.decode(RowsText.self, forKey: .`reason`)
        self.`guidance` = try c.decode(RowsText.self, forKey: .`guidance`)
        if c.contains(.`cooldownGuidance`), try c.decodeNil(forKey: .`cooldownGuidance`) { throw WireDecodeError.invalidIdentity }
        self.`cooldownGuidance` = try c.decodeIfPresent(RowsText.self, forKey: .`cooldownGuidance`)
        self.`actionLabel` = try c.decode(RowsText.self, forKey: .`actionLabel`)
        self.`keptReason` = try c.decode(RowsText.self, forKey: .`keptReason`)
        self.`legendQuota` = try c.decode(RowsText.self, forKey: .`legendQuota`)
        self.`legendTime` = try c.decode(RowsText.self, forKey: .`legendTime`)
        self.`stateLabel` = try c.decode(RowsText.self, forKey: .`stateLabel`)
        self.`dimmed` = try c.decode(Bool.self, forKey: .`dimmed`)
        self.`dimmedHeadline` = try c.decode(Bool.self, forKey: .`dimmedHeadline`)
        self.`wrapBasis` = try c.decode(Bool.self, forKey: .`wrapBasis`)
        self.`heldMenuLine` = try c.decode(RowsText.self, forKey: .`heldMenuLine`)
        self.`usedMenuLine` = try c.decode(RowsText.self, forKey: .`usedMenuLine`)
        self.`heldUsedMenuLine` = try c.decode(RowsText.self, forKey: .`heldUsedMenuLine`)
        self.`conclusion` = try c.decode(RowsText.self, forKey: .`conclusion`)
        self.`basis` = try c.decode(RowsText.self, forKey: .`basis`)
        self.`menuLine` = try c.decode(RowsText.self, forKey: .`menuLine`)
        if c.contains(.`walletMenu`), try c.decodeNil(forKey: .`walletMenu`) { throw WireDecodeError.invalidIdentity }
        self.`walletMenu` = try c.decodeIfPresent(WireSurfaceWalletMenu.self, forKey: .`walletMenu`)
        if c.contains(.`mainWindowId`), try c.decodeNil(forKey: .`mainWindowId`) { throw WireDecodeError.invalidIdentity }
        self.`mainWindowId` = try c.decodeIfPresent(String.self, forKey: .`mainWindowId`)
        self.`name` = try c.decode(RowsText.self, forKey: .`name`)
        self.`plan` = try c.decode(RowsText.self, forKey: .`plan`)
        self.`windows` = try c.decode([WireSurfaceWindow].self, forKey: .`windows`)
        if c.contains(.`reserve`), try c.decodeNil(forKey: .`reserve`) { throw WireDecodeError.invalidIdentity }
        self.`reserve` = try c.decodeIfPresent(WireSurfaceReserve.self, forKey: .`reserve`)
        if c.contains(.`peakUntil`), try c.decodeNil(forKey: .`peakUntil`) { throw WireDecodeError.invalidIdentity }
        self.`peakUntil` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`peakUntil`)
        self.`lastOk` = try c.decode(RowsText.self, forKey: .`lastOk`)
        self.`cause` = try c.decode(RowsText.self, forKey: .`cause`)
        self.`nextStep` = try c.decode(RowsText.self, forKey: .`nextStep`)
        self.`today` = try c.decode(RowsText.self, forKey: .`today`)
        self.`sevenDays` = try c.decode(RowsText.self, forKey: .`sevenDays`)
        self.`balance` = try c.decode(RowsText.self, forKey: .`balance`)
        self.`resetEvent` = try c.decode(RowsText.self, forKey: .`resetEvent`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`headerAge`, forKey: .`headerAge`)
        try c.encodeIfPresent(`hoverReserve`, forKey: .`hoverReserve`)
        try c.encodeIfPresent(`oldMonthly`, forKey: .`oldMonthly`)
        try c.encode(`heldNote`, forKey: .`heldNote`)
        try c.encode(`readingState`, forKey: .`readingState`)
        try c.encode(`reason`, forKey: .`reason`)
        try c.encode(`guidance`, forKey: .`guidance`)
        try c.encodeIfPresent(`cooldownGuidance`, forKey: .`cooldownGuidance`)
        try c.encode(`actionLabel`, forKey: .`actionLabel`)
        try c.encode(`keptReason`, forKey: .`keptReason`)
        try c.encode(`legendQuota`, forKey: .`legendQuota`)
        try c.encode(`legendTime`, forKey: .`legendTime`)
        try c.encode(`stateLabel`, forKey: .`stateLabel`)
        try c.encode(`dimmed`, forKey: .`dimmed`)
        try c.encode(`dimmedHeadline`, forKey: .`dimmedHeadline`)
        try c.encode(`wrapBasis`, forKey: .`wrapBasis`)
        try c.encode(`heldMenuLine`, forKey: .`heldMenuLine`)
        try c.encode(`usedMenuLine`, forKey: .`usedMenuLine`)
        try c.encode(`heldUsedMenuLine`, forKey: .`heldUsedMenuLine`)
        try c.encode(`conclusion`, forKey: .`conclusion`)
        try c.encode(`basis`, forKey: .`basis`)
        try c.encode(`menuLine`, forKey: .`menuLine`)
        try c.encodeIfPresent(`walletMenu`, forKey: .`walletMenu`)
        try c.encodeIfPresent(`mainWindowId`, forKey: .`mainWindowId`)
        try c.encode(`name`, forKey: .`name`)
        try c.encode(`plan`, forKey: .`plan`)
        try c.encode(`windows`, forKey: .`windows`)
        try c.encodeIfPresent(`reserve`, forKey: .`reserve`)
        try c.encodeIfPresent(`peakUntil`, forKey: .`peakUntil`)
        try c.encode(`lastOk`, forKey: .`lastOk`)
        try c.encode(`cause`, forKey: .`cause`)
        try c.encode(`nextStep`, forKey: .`nextStep`)
        try c.encode(`today`, forKey: .`today`)
        try c.encode(`sevenDays`, forKey: .`sevenDays`)
        try c.encode(`balance`, forKey: .`balance`)
        try c.encode(`resetEvent`, forKey: .`resetEvent`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceCell: Codable, Sendable {
    public let `value`: RowsText
    public let `unit`: RowsText
    public let `detail`: RowsText
    public let `detailShort`: RowsText
    public let `mark`: WireSurfaceMark
    public let `emphasis`: WireSurfaceEmphasis
    public let `bar`: WireSurfaceBar?
    private enum CodingKeys: String, CodingKey {
        case `value`
        case `unit`
        case `detail`
        case `detailShort`
        case `mark`
        case `emphasis`
        case `bar`
    }
    public init(`value`: RowsText, `unit`: RowsText, `detail`: RowsText, `detailShort`: RowsText, `mark`: WireSurfaceMark, `emphasis`: WireSurfaceEmphasis, `bar`: WireSurfaceBar? = nil) throws {
        self.`value` = `value`
        self.`unit` = `unit`
        self.`detail` = `detail`
        self.`detailShort` = `detailShort`
        self.`mark` = `mark`
        self.`emphasis` = `emphasis`
        self.`bar` = `bar`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`value` = try c.decode(RowsText.self, forKey: .`value`)
        self.`unit` = try c.decode(RowsText.self, forKey: .`unit`)
        self.`detail` = try c.decode(RowsText.self, forKey: .`detail`)
        self.`detailShort` = try c.decode(RowsText.self, forKey: .`detailShort`)
        self.`mark` = try c.decode(WireSurfaceMark.self, forKey: .`mark`)
        self.`emphasis` = try c.decode(WireSurfaceEmphasis.self, forKey: .`emphasis`)
        if c.contains(.`bar`), try c.decodeNil(forKey: .`bar`) { throw WireDecodeError.invalidIdentity }
        self.`bar` = try c.decodeIfPresent(WireSurfaceBar.self, forKey: .`bar`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`value`, forKey: .`value`)
        try c.encode(`unit`, forKey: .`unit`)
        try c.encode(`detail`, forKey: .`detail`)
        try c.encode(`detailShort`, forKey: .`detailShort`)
        try c.encode(`mark`, forKey: .`mark`)
        try c.encode(`emphasis`, forKey: .`emphasis`)
        try c.encodeIfPresent(`bar`, forKey: .`bar`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceColumns: Codable, Sendable {
    public let `short`: RowsText
    public let `long`: RowsText
    private enum CodingKeys: String, CodingKey {
        case `short`
        case `long`
    }
    public init(`short`: RowsText, `long`: RowsText) throws {
        self.`short` = `short`
        self.`long` = `long`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`short` = try c.decode(RowsText.self, forKey: .`short`)
        self.`long` = try c.decode(RowsText.self, forKey: .`long`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`short`, forKey: .`short`)
        try c.encode(`long`, forKey: .`long`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceDay: Codable, Sendable {
    public let `at`: WireTimestamp?
    public let `label`: RowsText
    private enum CodingKeys: String, CodingKey {
        case `at`
        case `label`
    }
    public init(`at`: WireTimestamp? = nil, `label`: RowsText) throws {
        self.`at` = `at`
        self.`label` = `label`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`at`), try c.decodeNil(forKey: .`at`) { throw WireDecodeError.invalidIdentity }
        self.`at` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`at`)
        self.`label` = try c.decode(RowsText.self, forKey: .`label`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`at`, forKey: .`at`)
        try c.encode(`label`, forKey: .`label`)
    }
    private func validate() throws {
    }
}

public enum WireSurfaceEmphasis: Codable, Sendable, Equatable {
    case `value`
    case `detail`
    case `plan`
    case `none`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "value": self = .`value`
        case "detail": self = .`detail`
        case "plan": self = .`plan`
        case "none": self = .`none`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`value`: return "value"
        case .`detail`: return "detail"
        case .`plan`: return "plan"
        case .`none`: return "none"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireSurfaceGlanceExpiry: Codable, Sendable {
    public let `at`: WireTimestamp
    public let `glance`: WireSurface
    private enum CodingKeys: String, CodingKey {
        case `at`
        case `glance`
    }
    public init(`at`: WireTimestamp, `glance`: WireSurface) throws {
        self.`at` = `at`
        self.`glance` = `glance`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`at` = try c.decode(WireTimestamp.self, forKey: .`at`)
        self.`glance` = try c.decode(WireSurface.self, forKey: .`glance`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`at`, forKey: .`at`)
        try c.encode(`glance`, forKey: .`glance`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceHoverLine: Codable, Sendable {
    public let `age`: RowsText?
    public let `name`: RowsText
    public let `value`: RowsText
    public let `detail`: RowsText
    private enum CodingKeys: String, CodingKey {
        case `age`
        case `name`
        case `value`
        case `detail`
    }
    public init(`age`: RowsText? = nil, `name`: RowsText, `value`: RowsText, `detail`: RowsText) throws {
        self.`age` = `age`
        self.`name` = `name`
        self.`value` = `value`
        self.`detail` = `detail`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`age`), try c.decodeNil(forKey: .`age`) { throw WireDecodeError.invalidIdentity }
        self.`age` = try c.decodeIfPresent(RowsText.self, forKey: .`age`)
        self.`name` = try c.decode(RowsText.self, forKey: .`name`)
        self.`value` = try c.decode(RowsText.self, forKey: .`value`)
        self.`detail` = try c.decode(RowsText.self, forKey: .`detail`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`age`, forKey: .`age`)
        try c.encode(`name`, forKey: .`name`)
        try c.encode(`value`, forKey: .`value`)
        try c.encode(`detail`, forKey: .`detail`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceLane: Codable, Sendable {
    public let `bands`: [WireSurfaceBand]
    public let `resets`: [WireTimestamp]
    public let `announced`: [WireTimestamp]?
    public let `peaks`: [WireSurfacePeak]?
    private enum CodingKeys: String, CodingKey {
        case `bands`
        case `resets`
        case `announced`
        case `peaks`
    }
    public init(`bands`: [WireSurfaceBand], `resets`: [WireTimestamp], `announced`: [WireTimestamp]? = nil, `peaks`: [WireSurfacePeak]? = nil) throws {
        self.`bands` = `bands`
        self.`resets` = `resets`
        self.`announced` = `announced`
        self.`peaks` = `peaks`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`bands` = try c.decode([WireSurfaceBand].self, forKey: .`bands`)
        self.`resets` = try c.decode([WireTimestamp].self, forKey: .`resets`)
        if c.contains(.`announced`), try c.decodeNil(forKey: .`announced`) { throw WireDecodeError.invalidIdentity }
        self.`announced` = try c.decodeIfPresent([WireTimestamp].self, forKey: .`announced`)
        if c.contains(.`peaks`), try c.decodeNil(forKey: .`peaks`) { throw WireDecodeError.invalidIdentity }
        self.`peaks` = try c.decodeIfPresent([WireSurfacePeak].self, forKey: .`peaks`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`bands`, forKey: .`bands`)
        try c.encode(`resets`, forKey: .`resets`)
        try c.encodeIfPresent(`announced`, forKey: .`announced`)
        try c.encodeIfPresent(`peaks`, forKey: .`peaks`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceLastRead: Codable, Sendable {
    public let `memberId`: String
    public let `at`: WireTimestamp
    private enum CodingKeys: String, CodingKey {
        case `memberId`
        case `at`
    }
    public init(`memberId`: String, `at`: WireTimestamp) throws {
        self.`memberId` = `memberId`
        self.`at` = `at`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`memberId` = try c.decode(String.self, forKey: .`memberId`)
        self.`at` = try c.decode(WireTimestamp.self, forKey: .`at`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`memberId`, forKey: .`memberId`)
        try c.encode(`at`, forKey: .`at`)
    }
    private func validate() throws {
    }
}

public enum WireSurfaceMark: Codable, Sendable, Equatable {
    case `none`
    case `question`
    case `warning`
    case `inverted`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "none": self = .`none`
        case "question": self = .`question`
        case "warning": self = .`warning`
        case "inverted": self = .`inverted`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`none`: return "none"
        case .`question`: return "question"
        case .`warning`: return "warning"
        case .`inverted`: return "inverted"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireSurfaceOldAmount: Codable, Sendable {
    public let `text`: RowsText
    public let `read`: RowsText
    private enum CodingKeys: String, CodingKey {
        case `text`
        case `read`
    }
    public init(`text`: RowsText, `read`: RowsText) throws {
        self.`text` = `text`
        self.`read` = `read`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`text` = try c.decode(RowsText.self, forKey: .`text`)
        self.`read` = try c.decode(RowsText.self, forKey: .`read`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`text`, forKey: .`text`)
        try c.encode(`read`, forKey: .`read`)
    }
    private func validate() throws {
    }
}

public struct WireSurfacePeak: Codable, Sendable {
    public let `from`: WireTimestamp
    public let `until`: WireTimestamp?
    public let `tentative`: Bool
    private enum CodingKeys: String, CodingKey {
        case `from`
        case `until`
        case `tentative`
    }
    public init(`from`: WireTimestamp, `until`: WireTimestamp? = nil, `tentative`: Bool) throws {
        self.`from` = `from`
        self.`until` = `until`
        self.`tentative` = `tentative`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`from` = try c.decode(WireTimestamp.self, forKey: .`from`)
        if c.contains(.`until`), try c.decodeNil(forKey: .`until`) { throw WireDecodeError.invalidIdentity }
        self.`until` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`until`)
        self.`tentative` = try c.decode(Bool.self, forKey: .`tentative`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`from`, forKey: .`from`)
        try c.encodeIfPresent(`until`, forKey: .`until`)
        try c.encode(`tentative`, forKey: .`tentative`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceReserve: Codable, Sendable {
    public let `name`: RowsText
    public let `value`: RowsText
    public let `expiry`: RowsText
    private enum CodingKeys: String, CodingKey {
        case `name`
        case `value`
        case `expiry`
    }
    public init(`name`: RowsText, `value`: RowsText, `expiry`: RowsText) throws {
        self.`name` = `name`
        self.`value` = `value`
        self.`expiry` = `expiry`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`name` = try c.decode(RowsText.self, forKey: .`name`)
        self.`value` = try c.decode(RowsText.self, forKey: .`value`)
        self.`expiry` = try c.decode(RowsText.self, forKey: .`expiry`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`name`, forKey: .`name`)
        try c.encode(`value`, forKey: .`value`)
        try c.encode(`expiry`, forKey: .`expiry`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceRow: Codable, Sendable {
    public let `reason`: RowsText?
    public let `card`: WireSurfaceCard?
    public let `speech`: WireSurfaceSpeech?
    public let `refill`: RowsWidgetRefill?
    public let `kind`: WireSurfaceRowKind
    public let `memberId`: String
    public let `rowId`: String
    public let `vendorKey`: String?
    public let `markDimmed`: Bool
    public let `name`: RowsText
    public let `plan`: RowsText
    public let `planIsAge`: Bool?
    public let `label`: RowsText
    public let `labelLong`: RowsText
    public let `counted`: RowsText?
    public let `value`: RowsText
    public let `unit`: RowsText
    public let `detail`: RowsText
    public let `recovery`: RowsText?
    public let `mark`: WireSurfaceMark
    public let `emphasis`: WireSurfaceEmphasis
    public let `bar`: WireSurfaceBar?
    public let `short`: WireSurfaceCell?
    public let `long`: WireSurfaceCell?
    public let `tile`: WireSurfaceTile?
    public let `reset`: RowsText?
    public let `needsUser`: Bool?
    public let `spokenPlain`: RowsText?
    public let `runningUntil`: WireTimestamp?
    public let `peak`: Bool
    public let `spoken`: RowsText
    public let `lane`: WireSurfaceLane?
    public let `tooltip`: RowsText?
    private enum CodingKeys: String, CodingKey {
        case `reason`
        case `card`
        case `speech`
        case `refill`
        case `kind`
        case `memberId`
        case `rowId`
        case `vendorKey`
        case `markDimmed`
        case `name`
        case `plan`
        case `planIsAge`
        case `label`
        case `labelLong`
        case `counted`
        case `value`
        case `unit`
        case `detail`
        case `recovery`
        case `mark`
        case `emphasis`
        case `bar`
        case `short`
        case `long`
        case `tile`
        case `reset`
        case `needsUser`
        case `spokenPlain`
        case `runningUntil`
        case `peak`
        case `spoken`
        case `lane`
        case `tooltip`
    }
    public init(`reason`: RowsText? = nil, `card`: WireSurfaceCard? = nil, `speech`: WireSurfaceSpeech? = nil, `refill`: RowsWidgetRefill? = nil, `kind`: WireSurfaceRowKind, `memberId`: String, `rowId`: String, `vendorKey`: String? = nil, `markDimmed`: Bool, `name`: RowsText, `plan`: RowsText, `planIsAge`: Bool? = nil, `label`: RowsText, `labelLong`: RowsText, `counted`: RowsText? = nil, `value`: RowsText, `unit`: RowsText, `detail`: RowsText, `recovery`: RowsText? = nil, `mark`: WireSurfaceMark, `emphasis`: WireSurfaceEmphasis, `bar`: WireSurfaceBar? = nil, `short`: WireSurfaceCell? = nil, `long`: WireSurfaceCell? = nil, `tile`: WireSurfaceTile? = nil, `reset`: RowsText? = nil, `needsUser`: Bool? = nil, `spokenPlain`: RowsText? = nil, `runningUntil`: WireTimestamp? = nil, `peak`: Bool, `spoken`: RowsText, `lane`: WireSurfaceLane? = nil, `tooltip`: RowsText? = nil) throws {
        self.`reason` = `reason`
        self.`card` = `card`
        self.`speech` = `speech`
        self.`refill` = `refill`
        self.`kind` = `kind`
        self.`memberId` = `memberId`
        self.`rowId` = `rowId`
        self.`vendorKey` = `vendorKey`
        self.`markDimmed` = `markDimmed`
        self.`name` = `name`
        self.`plan` = `plan`
        self.`planIsAge` = `planIsAge`
        self.`label` = `label`
        self.`labelLong` = `labelLong`
        self.`counted` = `counted`
        self.`value` = `value`
        self.`unit` = `unit`
        self.`detail` = `detail`
        self.`recovery` = `recovery`
        self.`mark` = `mark`
        self.`emphasis` = `emphasis`
        self.`bar` = `bar`
        self.`short` = `short`
        self.`long` = `long`
        self.`tile` = `tile`
        self.`reset` = `reset`
        self.`needsUser` = `needsUser`
        self.`spokenPlain` = `spokenPlain`
        self.`runningUntil` = `runningUntil`
        self.`peak` = `peak`
        self.`spoken` = `spoken`
        self.`lane` = `lane`
        self.`tooltip` = `tooltip`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`reason`), try c.decodeNil(forKey: .`reason`) { throw WireDecodeError.invalidIdentity }
        self.`reason` = try c.decodeIfPresent(RowsText.self, forKey: .`reason`)
        if c.contains(.`card`), try c.decodeNil(forKey: .`card`) { throw WireDecodeError.invalidIdentity }
        self.`card` = try c.decodeIfPresent(WireSurfaceCard.self, forKey: .`card`)
        if c.contains(.`speech`), try c.decodeNil(forKey: .`speech`) { throw WireDecodeError.invalidIdentity }
        self.`speech` = try c.decodeIfPresent(WireSurfaceSpeech.self, forKey: .`speech`)
        if c.contains(.`refill`), try c.decodeNil(forKey: .`refill`) { throw WireDecodeError.invalidIdentity }
        self.`refill` = try c.decodeIfPresent(RowsWidgetRefill.self, forKey: .`refill`)
        self.`kind` = try c.decode(WireSurfaceRowKind.self, forKey: .`kind`)
        self.`memberId` = try c.decode(String.self, forKey: .`memberId`)
        self.`rowId` = try c.decode(String.self, forKey: .`rowId`)
        if c.contains(.`vendorKey`), try c.decodeNil(forKey: .`vendorKey`) { throw WireDecodeError.invalidIdentity }
        self.`vendorKey` = try c.decodeIfPresent(String.self, forKey: .`vendorKey`)
        self.`markDimmed` = try c.decode(Bool.self, forKey: .`markDimmed`)
        self.`name` = try c.decode(RowsText.self, forKey: .`name`)
        self.`plan` = try c.decode(RowsText.self, forKey: .`plan`)
        if c.contains(.`planIsAge`), try c.decodeNil(forKey: .`planIsAge`) { throw WireDecodeError.invalidIdentity }
        self.`planIsAge` = try c.decodeIfPresent(Bool.self, forKey: .`planIsAge`)
        self.`label` = try c.decode(RowsText.self, forKey: .`label`)
        self.`labelLong` = try c.decode(RowsText.self, forKey: .`labelLong`)
        if c.contains(.`counted`), try c.decodeNil(forKey: .`counted`) { throw WireDecodeError.invalidIdentity }
        self.`counted` = try c.decodeIfPresent(RowsText.self, forKey: .`counted`)
        self.`value` = try c.decode(RowsText.self, forKey: .`value`)
        self.`unit` = try c.decode(RowsText.self, forKey: .`unit`)
        self.`detail` = try c.decode(RowsText.self, forKey: .`detail`)
        if c.contains(.`recovery`), try c.decodeNil(forKey: .`recovery`) { throw WireDecodeError.invalidIdentity }
        self.`recovery` = try c.decodeIfPresent(RowsText.self, forKey: .`recovery`)
        self.`mark` = try c.decode(WireSurfaceMark.self, forKey: .`mark`)
        self.`emphasis` = try c.decode(WireSurfaceEmphasis.self, forKey: .`emphasis`)
        if c.contains(.`bar`), try c.decodeNil(forKey: .`bar`) { throw WireDecodeError.invalidIdentity }
        self.`bar` = try c.decodeIfPresent(WireSurfaceBar.self, forKey: .`bar`)
        if c.contains(.`short`), try c.decodeNil(forKey: .`short`) { throw WireDecodeError.invalidIdentity }
        self.`short` = try c.decodeIfPresent(WireSurfaceCell.self, forKey: .`short`)
        if c.contains(.`long`), try c.decodeNil(forKey: .`long`) { throw WireDecodeError.invalidIdentity }
        self.`long` = try c.decodeIfPresent(WireSurfaceCell.self, forKey: .`long`)
        if c.contains(.`tile`), try c.decodeNil(forKey: .`tile`) { throw WireDecodeError.invalidIdentity }
        self.`tile` = try c.decodeIfPresent(WireSurfaceTile.self, forKey: .`tile`)
        if c.contains(.`reset`), try c.decodeNil(forKey: .`reset`) { throw WireDecodeError.invalidIdentity }
        self.`reset` = try c.decodeIfPresent(RowsText.self, forKey: .`reset`)
        if c.contains(.`needsUser`), try c.decodeNil(forKey: .`needsUser`) { throw WireDecodeError.invalidIdentity }
        self.`needsUser` = try c.decodeIfPresent(Bool.self, forKey: .`needsUser`)
        if c.contains(.`spokenPlain`), try c.decodeNil(forKey: .`spokenPlain`) { throw WireDecodeError.invalidIdentity }
        self.`spokenPlain` = try c.decodeIfPresent(RowsText.self, forKey: .`spokenPlain`)
        if c.contains(.`runningUntil`), try c.decodeNil(forKey: .`runningUntil`) { throw WireDecodeError.invalidIdentity }
        self.`runningUntil` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`runningUntil`)
        self.`peak` = try c.decode(Bool.self, forKey: .`peak`)
        self.`spoken` = try c.decode(RowsText.self, forKey: .`spoken`)
        if c.contains(.`lane`), try c.decodeNil(forKey: .`lane`) { throw WireDecodeError.invalidIdentity }
        self.`lane` = try c.decodeIfPresent(WireSurfaceLane.self, forKey: .`lane`)
        if c.contains(.`tooltip`), try c.decodeNil(forKey: .`tooltip`) { throw WireDecodeError.invalidIdentity }
        self.`tooltip` = try c.decodeIfPresent(RowsText.self, forKey: .`tooltip`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`reason`, forKey: .`reason`)
        try c.encodeIfPresent(`card`, forKey: .`card`)
        try c.encodeIfPresent(`speech`, forKey: .`speech`)
        try c.encodeIfPresent(`refill`, forKey: .`refill`)
        try c.encode(`kind`, forKey: .`kind`)
        try c.encode(`memberId`, forKey: .`memberId`)
        try c.encode(`rowId`, forKey: .`rowId`)
        try c.encodeIfPresent(`vendorKey`, forKey: .`vendorKey`)
        try c.encode(`markDimmed`, forKey: .`markDimmed`)
        try c.encode(`name`, forKey: .`name`)
        try c.encode(`plan`, forKey: .`plan`)
        try c.encodeIfPresent(`planIsAge`, forKey: .`planIsAge`)
        try c.encode(`label`, forKey: .`label`)
        try c.encode(`labelLong`, forKey: .`labelLong`)
        try c.encodeIfPresent(`counted`, forKey: .`counted`)
        try c.encode(`value`, forKey: .`value`)
        try c.encode(`unit`, forKey: .`unit`)
        try c.encode(`detail`, forKey: .`detail`)
        try c.encodeIfPresent(`recovery`, forKey: .`recovery`)
        try c.encode(`mark`, forKey: .`mark`)
        try c.encode(`emphasis`, forKey: .`emphasis`)
        try c.encodeIfPresent(`bar`, forKey: .`bar`)
        try c.encodeIfPresent(`short`, forKey: .`short`)
        try c.encodeIfPresent(`long`, forKey: .`long`)
        try c.encodeIfPresent(`tile`, forKey: .`tile`)
        try c.encodeIfPresent(`reset`, forKey: .`reset`)
        try c.encodeIfPresent(`needsUser`, forKey: .`needsUser`)
        try c.encodeIfPresent(`spokenPlain`, forKey: .`spokenPlain`)
        try c.encodeIfPresent(`runningUntil`, forKey: .`runningUntil`)
        try c.encode(`peak`, forKey: .`peak`)
        try c.encode(`spoken`, forKey: .`spoken`)
        try c.encodeIfPresent(`lane`, forKey: .`lane`)
        try c.encodeIfPresent(`tooltip`, forKey: .`tooltip`)
    }
    private func validate() throws {
    }
}

public enum WireSurfaceRowKind: Codable, Sendable, Equatable {
    case `subscription`
    case `reading`
    case `rest`
    case `front`
    case `add`
    case `subscriptions`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "subscription": self = .`subscription`
        case "reading": self = .`reading`
        case "rest": self = .`rest`
        case "front": self = .`front`
        case "add": self = .`add`
        case "subscriptions": self = .`subscriptions`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`subscription`: return "subscription"
        case .`reading`: return "reading"
        case .`rest`: return "rest"
        case .`front`: return "front"
        case .`add`: return "add"
        case .`subscriptions`: return "subscriptions"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireSurfaceSecondLine: Codable, Sendable {
    public let `kind`: String
    public let `text`: RowsText
    private enum CodingKeys: String, CodingKey {
        case `kind`
        case `text`
    }
    public init(`kind`: String, `text`: RowsText) throws {
        self.`kind` = `kind`
        self.`text` = `text`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`kind` = try c.decode(String.self, forKey: .`kind`)
        self.`text` = try c.decode(RowsText.self, forKey: .`text`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`kind`, forKey: .`kind`)
        try c.encode(`text`, forKey: .`text`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceSingle: Codable, Sendable {
    public let `memberId`: String
    public let `plan`: RowsText
    public let `spokenRead`: RowsText?
    public let `windows`: [WireSurfaceWindow]
    public let `reserve`: WireSurfaceReserve?
    private enum CodingKeys: String, CodingKey {
        case `memberId`
        case `plan`
        case `spokenRead`
        case `windows`
        case `reserve`
    }
    public init(`memberId`: String, `plan`: RowsText, `spokenRead`: RowsText? = nil, `windows`: [WireSurfaceWindow], `reserve`: WireSurfaceReserve? = nil) throws {
        self.`memberId` = `memberId`
        self.`plan` = `plan`
        self.`spokenRead` = `spokenRead`
        self.`windows` = `windows`
        self.`reserve` = `reserve`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`memberId` = try c.decode(String.self, forKey: .`memberId`)
        self.`plan` = try c.decode(RowsText.self, forKey: .`plan`)
        if c.contains(.`spokenRead`), try c.decodeNil(forKey: .`spokenRead`) { throw WireDecodeError.invalidIdentity }
        self.`spokenRead` = try c.decodeIfPresent(RowsText.self, forKey: .`spokenRead`)
        self.`windows` = try c.decode([WireSurfaceWindow].self, forKey: .`windows`)
        if c.contains(.`reserve`), try c.decodeNil(forKey: .`reserve`) { throw WireDecodeError.invalidIdentity }
        self.`reserve` = try c.decodeIfPresent(WireSurfaceReserve.self, forKey: .`reserve`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`memberId`, forKey: .`memberId`)
        try c.encode(`plan`, forKey: .`plan`)
        try c.encodeIfPresent(`spokenRead`, forKey: .`spokenRead`)
        try c.encode(`windows`, forKey: .`windows`)
        try c.encodeIfPresent(`reserve`, forKey: .`reserve`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceSpeech: Codable, Sendable {
    public let `name`: RowsText
    public let `tag`: RowsText
    public let `window`: RowsText
    public let `value`: RowsText
    public let `state`: RowsText
    public let `timing`: RowsText
    public let `running`: RowsText
    public let `lastRead`: RowsText
    public let `nextStep`: RowsText
    private enum CodingKeys: String, CodingKey {
        case `name`
        case `tag`
        case `window`
        case `value`
        case `state`
        case `timing`
        case `running`
        case `lastRead`
        case `nextStep`
    }
    public init(`name`: RowsText, `tag`: RowsText, `window`: RowsText, `value`: RowsText, `state`: RowsText, `timing`: RowsText, `running`: RowsText, `lastRead`: RowsText, `nextStep`: RowsText) throws {
        self.`name` = `name`
        self.`tag` = `tag`
        self.`window` = `window`
        self.`value` = `value`
        self.`state` = `state`
        self.`timing` = `timing`
        self.`running` = `running`
        self.`lastRead` = `lastRead`
        self.`nextStep` = `nextStep`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`name` = try c.decode(RowsText.self, forKey: .`name`)
        self.`tag` = try c.decode(RowsText.self, forKey: .`tag`)
        self.`window` = try c.decode(RowsText.self, forKey: .`window`)
        self.`value` = try c.decode(RowsText.self, forKey: .`value`)
        self.`state` = try c.decode(RowsText.self, forKey: .`state`)
        self.`timing` = try c.decode(RowsText.self, forKey: .`timing`)
        self.`running` = try c.decode(RowsText.self, forKey: .`running`)
        self.`lastRead` = try c.decode(RowsText.self, forKey: .`lastRead`)
        self.`nextStep` = try c.decode(RowsText.self, forKey: .`nextStep`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`name`, forKey: .`name`)
        try c.encode(`tag`, forKey: .`tag`)
        try c.encode(`window`, forKey: .`window`)
        try c.encode(`value`, forKey: .`value`)
        try c.encode(`state`, forKey: .`state`)
        try c.encode(`timing`, forKey: .`timing`)
        try c.encode(`running`, forKey: .`running`)
        try c.encode(`lastRead`, forKey: .`lastRead`)
        try c.encode(`nextStep`, forKey: .`nextStep`)
    }
    private func validate() throws {
    }
}

public enum WireSurfaceState: Codable, Sendable, Equatable {
    case `ready`
    case `loading`
    case `unreadable`
    case `consent`
    case `empty`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "ready": self = .`ready`
        case "loading": self = .`loading`
        case "unreadable": self = .`unreadable`
        case "consent": self = .`consent`
        case "empty": self = .`empty`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`ready`: return "ready"
        case .`loading`: return "loading"
        case .`unreadable`: return "unreadable"
        case .`consent`: return "consent"
        case .`empty`: return "empty"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireSurfaceStripLane: Codable, Sendable {
    public let `memberId`: String
    public let `rowId`: String
    public let `vendorKey`: String?
    public let `name`: RowsText
    public let `lane`: WireSurfaceLane
    private enum CodingKeys: String, CodingKey {
        case `memberId`
        case `rowId`
        case `vendorKey`
        case `name`
        case `lane`
    }
    public init(`memberId`: String, `rowId`: String, `vendorKey`: String? = nil, `name`: RowsText, `lane`: WireSurfaceLane) throws {
        self.`memberId` = `memberId`
        self.`rowId` = `rowId`
        self.`vendorKey` = `vendorKey`
        self.`name` = `name`
        self.`lane` = `lane`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`memberId` = try c.decode(String.self, forKey: .`memberId`)
        self.`rowId` = try c.decode(String.self, forKey: .`rowId`)
        if c.contains(.`vendorKey`), try c.decodeNil(forKey: .`vendorKey`) { throw WireDecodeError.invalidIdentity }
        self.`vendorKey` = try c.decodeIfPresent(String.self, forKey: .`vendorKey`)
        self.`name` = try c.decode(RowsText.self, forKey: .`name`)
        self.`lane` = try c.decode(WireSurfaceLane.self, forKey: .`lane`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`memberId`, forKey: .`memberId`)
        try c.encode(`rowId`, forKey: .`rowId`)
        try c.encodeIfPresent(`vendorKey`, forKey: .`vendorKey`)
        try c.encode(`name`, forKey: .`name`)
        try c.encode(`lane`, forKey: .`lane`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaceSubject: Codable, Sendable {
    public let `memberId`: String
    public let `resetEventId`: String?
    public let `name`: RowsText
    public let `rest`: RowsText
    public let `mark`: WireSurfaceMark
    public let `spoken`: RowsText
    private enum CodingKeys: String, CodingKey {
        case `memberId`
        case `resetEventId`
        case `name`
        case `rest`
        case `mark`
        case `spoken`
    }
    public init(`memberId`: String, `resetEventId`: String? = nil, `name`: RowsText, `rest`: RowsText, `mark`: WireSurfaceMark, `spoken`: RowsText) throws {
        self.`memberId` = `memberId`
        self.`resetEventId` = `resetEventId`
        self.`name` = `name`
        self.`rest` = `rest`
        self.`mark` = `mark`
        self.`spoken` = `spoken`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`memberId` = try c.decode(String.self, forKey: .`memberId`)
        if c.contains(.`resetEventId`), try c.decodeNil(forKey: .`resetEventId`) { throw WireDecodeError.invalidIdentity }
        self.`resetEventId` = try c.decodeIfPresent(String.self, forKey: .`resetEventId`)
        self.`name` = try c.decode(RowsText.self, forKey: .`name`)
        self.`rest` = try c.decode(RowsText.self, forKey: .`rest`)
        self.`mark` = try c.decode(WireSurfaceMark.self, forKey: .`mark`)
        self.`spoken` = try c.decode(RowsText.self, forKey: .`spoken`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`memberId`, forKey: .`memberId`)
        try c.encodeIfPresent(`resetEventId`, forKey: .`resetEventId`)
        try c.encode(`name`, forKey: .`name`)
        try c.encode(`rest`, forKey: .`rest`)
        try c.encode(`mark`, forKey: .`mark`)
        try c.encode(`spoken`, forKey: .`spoken`)
    }
    private func validate() throws {
    }
}

public enum WireSurfaceTile: Codable, Sendable, Equatable {
    case `reading`
    case `normal`
    case `usedUp`
    case `paidUse`
    case `amount`
    case `kept`
    case `unreadable`
    case `nothing`
    case `rest`
    case `add`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "reading": self = .`reading`
        case "normal": self = .`normal`
        case "used_up": self = .`usedUp`
        case "paid_use": self = .`paidUse`
        case "amount": self = .`amount`
        case "kept": self = .`kept`
        case "unreadable": self = .`unreadable`
        case "nothing": self = .`nothing`
        case "rest": self = .`rest`
        case "add": self = .`add`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`reading`: return "reading"
        case .`normal`: return "normal"
        case .`usedUp`: return "used_up"
        case .`paidUse`: return "paid_use"
        case .`amount`: return "amount"
        case .`kept`: return "kept"
        case .`unreadable`: return "unreadable"
        case .`nothing`: return "nothing"
        case .`rest`: return "rest"
        case .`add`: return "add"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireSurfaceWalletMenu: Codable, Sendable {
    public let `startingBalance`: String
    public let `percent`: Int
    public let `remaining`: RowsText
    public let `used`: RowsText
    private enum CodingKeys: String, CodingKey {
        case `startingBalance`
        case `percent`
        case `remaining`
        case `used`
    }
    public init(`startingBalance`: String, `percent`: Int, `remaining`: RowsText, `used`: RowsText) throws {
        self.`startingBalance` = `startingBalance`
        self.`percent` = `percent`
        self.`remaining` = `remaining`
        self.`used` = `used`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`startingBalance` = try c.decode(String.self, forKey: .`startingBalance`)
        self.`percent` = try c.decode(Int.self, forKey: .`percent`)
        self.`remaining` = try c.decode(RowsText.self, forKey: .`remaining`)
        self.`used` = try c.decode(RowsText.self, forKey: .`used`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`startingBalance`, forKey: .`startingBalance`)
        try c.encode(`percent`, forKey: .`percent`)
        try c.encode(`remaining`, forKey: .`remaining`)
        try c.encode(`used`, forKey: .`used`)
    }
    private func validate() throws {
        guard `percent` >= 0 else { throw WireDecodeError.invalidBound }
        guard `percent` <= 100 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireSurfaceWindow: Codable, Sendable {
    public let `hover`: WireSurfaceHoverLine?
    public let `second`: WireSurfaceSecondLine?
    public let `remainingFraction`: Double?
    public let `detailOnly`: Bool?
    public let `windowId`: String?
    public let `name`: RowsText
    public let `value`: RowsText
    public let `unit`: RowsText
    public let `detail`: RowsText
    public let `period`: RowsText
    public let `pace`: RowsText
    public let `paceBasis`: RowsText
    public let `mark`: WireSurfaceMark
    public let `emphasis`: WireSurfaceEmphasis
    public let `bar`: WireSurfaceBar?
    public let `tooltip`: RowsText?
    private enum CodingKeys: String, CodingKey {
        case `hover`
        case `second`
        case `remainingFraction`
        case `detailOnly`
        case `windowId`
        case `name`
        case `value`
        case `unit`
        case `detail`
        case `period`
        case `pace`
        case `paceBasis`
        case `mark`
        case `emphasis`
        case `bar`
        case `tooltip`
    }
    public init(`hover`: WireSurfaceHoverLine? = nil, `second`: WireSurfaceSecondLine? = nil, `remainingFraction`: Double? = nil, `detailOnly`: Bool? = nil, `windowId`: String? = nil, `name`: RowsText, `value`: RowsText, `unit`: RowsText, `detail`: RowsText, `period`: RowsText, `pace`: RowsText, `paceBasis`: RowsText, `mark`: WireSurfaceMark, `emphasis`: WireSurfaceEmphasis, `bar`: WireSurfaceBar? = nil, `tooltip`: RowsText? = nil) throws {
        self.`hover` = `hover`
        self.`second` = `second`
        self.`remainingFraction` = `remainingFraction`
        self.`detailOnly` = `detailOnly`
        self.`windowId` = `windowId`
        self.`name` = `name`
        self.`value` = `value`
        self.`unit` = `unit`
        self.`detail` = `detail`
        self.`period` = `period`
        self.`pace` = `pace`
        self.`paceBasis` = `paceBasis`
        self.`mark` = `mark`
        self.`emphasis` = `emphasis`
        self.`bar` = `bar`
        self.`tooltip` = `tooltip`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.`hover`), try c.decodeNil(forKey: .`hover`) { throw WireDecodeError.invalidIdentity }
        self.`hover` = try c.decodeIfPresent(WireSurfaceHoverLine.self, forKey: .`hover`)
        if c.contains(.`second`), try c.decodeNil(forKey: .`second`) { throw WireDecodeError.invalidIdentity }
        self.`second` = try c.decodeIfPresent(WireSurfaceSecondLine.self, forKey: .`second`)
        if c.contains(.`remainingFraction`), try c.decodeNil(forKey: .`remainingFraction`) { throw WireDecodeError.invalidIdentity }
        self.`remainingFraction` = try c.decodeIfPresent(Double.self, forKey: .`remainingFraction`)
        if c.contains(.`detailOnly`), try c.decodeNil(forKey: .`detailOnly`) { throw WireDecodeError.invalidIdentity }
        self.`detailOnly` = try c.decodeIfPresent(Bool.self, forKey: .`detailOnly`)
        if c.contains(.`windowId`), try c.decodeNil(forKey: .`windowId`) { throw WireDecodeError.invalidIdentity }
        self.`windowId` = try c.decodeIfPresent(String.self, forKey: .`windowId`)
        self.`name` = try c.decode(RowsText.self, forKey: .`name`)
        self.`value` = try c.decode(RowsText.self, forKey: .`value`)
        self.`unit` = try c.decode(RowsText.self, forKey: .`unit`)
        self.`detail` = try c.decode(RowsText.self, forKey: .`detail`)
        self.`period` = try c.decode(RowsText.self, forKey: .`period`)
        self.`pace` = try c.decode(RowsText.self, forKey: .`pace`)
        self.`paceBasis` = try c.decode(RowsText.self, forKey: .`paceBasis`)
        self.`mark` = try c.decode(WireSurfaceMark.self, forKey: .`mark`)
        self.`emphasis` = try c.decode(WireSurfaceEmphasis.self, forKey: .`emphasis`)
        if c.contains(.`bar`), try c.decodeNil(forKey: .`bar`) { throw WireDecodeError.invalidIdentity }
        self.`bar` = try c.decodeIfPresent(WireSurfaceBar.self, forKey: .`bar`)
        if c.contains(.`tooltip`), try c.decodeNil(forKey: .`tooltip`) { throw WireDecodeError.invalidIdentity }
        self.`tooltip` = try c.decodeIfPresent(RowsText.self, forKey: .`tooltip`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(`hover`, forKey: .`hover`)
        try c.encodeIfPresent(`second`, forKey: .`second`)
        try c.encodeIfPresent(`remainingFraction`, forKey: .`remainingFraction`)
        try c.encodeIfPresent(`detailOnly`, forKey: .`detailOnly`)
        try c.encodeIfPresent(`windowId`, forKey: .`windowId`)
        try c.encode(`name`, forKey: .`name`)
        try c.encode(`value`, forKey: .`value`)
        try c.encode(`unit`, forKey: .`unit`)
        try c.encode(`detail`, forKey: .`detail`)
        try c.encode(`period`, forKey: .`period`)
        try c.encode(`pace`, forKey: .`pace`)
        try c.encode(`paceBasis`, forKey: .`paceBasis`)
        try c.encode(`mark`, forKey: .`mark`)
        try c.encode(`emphasis`, forKey: .`emphasis`)
        try c.encodeIfPresent(`bar`, forKey: .`bar`)
        try c.encodeIfPresent(`tooltip`, forKey: .`tooltip`)
    }
    private func validate() throws {
    }
}

public struct WireSurfaces: Codable, Sendable {
    public let `glance`: WireSurface
    public let `widget`: WireSurface
    public let `nextChangeAt`: WireTimestamp?
    public let `glanceExpiries`: [WireSurfaceGlanceExpiry]?
    public let `at`: WireTimestamp?
    private enum CodingKeys: String, CodingKey {
        case `glance`
        case `widget`
        case `nextChangeAt`
        case `glanceExpiries`
        case `at`
    }
    public init(`glance`: WireSurface, `widget`: WireSurface, `nextChangeAt`: WireTimestamp? = nil, `glanceExpiries`: [WireSurfaceGlanceExpiry]? = nil, `at`: WireTimestamp? = nil) throws {
        self.`glance` = `glance`
        self.`widget` = `widget`
        self.`nextChangeAt` = `nextChangeAt`
        self.`glanceExpiries` = `glanceExpiries`
        self.`at` = `at`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`glance` = try c.decode(WireSurface.self, forKey: .`glance`)
        self.`widget` = try c.decode(WireSurface.self, forKey: .`widget`)
        if c.contains(.`nextChangeAt`), try c.decodeNil(forKey: .`nextChangeAt`) { throw WireDecodeError.invalidIdentity }
        self.`nextChangeAt` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`nextChangeAt`)
        if c.contains(.`glanceExpiries`), try c.decodeNil(forKey: .`glanceExpiries`) { throw WireDecodeError.invalidIdentity }
        self.`glanceExpiries` = try c.decodeIfPresent([WireSurfaceGlanceExpiry].self, forKey: .`glanceExpiries`)
        if c.contains(.`at`), try c.decodeNil(forKey: .`at`) { throw WireDecodeError.invalidIdentity }
        self.`at` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`at`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`glance`, forKey: .`glance`)
        try c.encode(`widget`, forKey: .`widget`)
        try c.encodeIfPresent(`nextChangeAt`, forKey: .`nextChangeAt`)
        try c.encodeIfPresent(`glanceExpiries`, forKey: .`glanceExpiries`)
        try c.encodeIfPresent(`at`, forKey: .`at`)
    }
    private func validate() throws {
    }
}

public struct WireSurfacesQueryParams: Codable, Sendable {
    public let `order`: [String]
    public let `hidden`: [String]
    public let `seen`: [String]?
    public let `lastReads`: [WireSurfaceLastRead]?
    public let `aliases`: [WireSurfaceAlias]
    public let `basis`: WireSurfaceBasis
    public let `timeZone`: String
    public let `glanceSlots`: Int
    public let `glanceOpened`: Bool?
    public let `at`: WireTimestamp?
    private enum CodingKeys: String, CodingKey {
        case `order`
        case `hidden`
        case `seen`
        case `lastReads`
        case `aliases`
        case `basis`
        case `timeZone`
        case `glanceSlots`
        case `glanceOpened`
        case `at`
    }
    public init(`order`: [String], `hidden`: [String], `seen`: [String]? = nil, `lastReads`: [WireSurfaceLastRead]? = nil, `aliases`: [WireSurfaceAlias], `basis`: WireSurfaceBasis, `timeZone`: String, `glanceSlots`: Int, `glanceOpened`: Bool? = nil, `at`: WireTimestamp? = nil) throws {
        self.`order` = `order`
        self.`hidden` = `hidden`
        self.`seen` = `seen`
        self.`lastReads` = `lastReads`
        self.`aliases` = `aliases`
        self.`basis` = `basis`
        self.`timeZone` = `timeZone`
        self.`glanceSlots` = `glanceSlots`
        self.`glanceOpened` = `glanceOpened`
        self.`at` = `at`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`order` = try c.decode([String].self, forKey: .`order`)
        self.`hidden` = try c.decode([String].self, forKey: .`hidden`)
        if c.contains(.`seen`), try c.decodeNil(forKey: .`seen`) { throw WireDecodeError.invalidIdentity }
        self.`seen` = try c.decodeIfPresent([String].self, forKey: .`seen`)
        if c.contains(.`lastReads`), try c.decodeNil(forKey: .`lastReads`) { throw WireDecodeError.invalidIdentity }
        self.`lastReads` = try c.decodeIfPresent([WireSurfaceLastRead].self, forKey: .`lastReads`)
        self.`aliases` = try c.decode([WireSurfaceAlias].self, forKey: .`aliases`)
        self.`basis` = try c.decode(WireSurfaceBasis.self, forKey: .`basis`)
        self.`timeZone` = try c.decode(String.self, forKey: .`timeZone`)
        self.`glanceSlots` = try c.decode(Int.self, forKey: .`glanceSlots`)
        if c.contains(.`glanceOpened`), try c.decodeNil(forKey: .`glanceOpened`) { throw WireDecodeError.invalidIdentity }
        self.`glanceOpened` = try c.decodeIfPresent(Bool.self, forKey: .`glanceOpened`)
        if c.contains(.`at`), try c.decodeNil(forKey: .`at`) { throw WireDecodeError.invalidIdentity }
        self.`at` = try c.decodeIfPresent(WireTimestamp.self, forKey: .`at`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`order`, forKey: .`order`)
        try c.encode(`hidden`, forKey: .`hidden`)
        try c.encodeIfPresent(`seen`, forKey: .`seen`)
        try c.encodeIfPresent(`lastReads`, forKey: .`lastReads`)
        try c.encode(`aliases`, forKey: .`aliases`)
        try c.encode(`basis`, forKey: .`basis`)
        try c.encode(`timeZone`, forKey: .`timeZone`)
        try c.encode(`glanceSlots`, forKey: .`glanceSlots`)
        try c.encodeIfPresent(`glanceOpened`, forKey: .`glanceOpened`)
        try c.encodeIfPresent(`at`, forKey: .`at`)
    }
    private func validate() throws {
        guard `glanceSlots` >= 4 else { throw WireDecodeError.invalidBound }
        guard `glanceSlots` <= 8 else { throw WireDecodeError.invalidBound }
    }
}

public struct WireSystemSignal: Codable, Sendable {
    public let `kind`: WireSystemSignalKind
    public let `agoMs`: Int64
    private enum CodingKeys: String, CodingKey {
        case `kind`
        case `agoMs`
    }
    public init(`kind`: WireSystemSignalKind, `agoMs`: Int64) throws {
        self.`kind` = `kind`
        self.`agoMs` = `agoMs`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`kind` = try c.decode(WireSystemSignalKind.self, forKey: .`kind`)
        self.`agoMs` = try c.decode(Int64.self, forKey: .`agoMs`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`kind`, forKey: .`kind`)
        try c.encode(`agoMs`, forKey: .`agoMs`)
    }
    private func validate() throws {
    }
}

public enum WireSystemSignalKind: Codable, Sendable, Equatable {
    case `wake`
    case `networkLost`
    case `networkReturned`
    case `unlock`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "wake": self = .`wake`
        case "network_lost": self = .`networkLost`
        case "network_returned": self = .`networkReturned`
        case "unlock": self = .`unlock`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`wake`: return "wake"
        case .`networkLost`: return "network_lost"
        case .`networkReturned`: return "network_returned"
        case .`unlock`: return "unlock"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireUnreadAcknowledgeParams: Codable, Sendable {
    public let `ids`: [String]
    private enum CodingKeys: String, CodingKey {
        case `ids`
    }
    public init(`ids`: [String]) throws {
        self.`ids` = `ids`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`ids` = try c.decode([String].self, forKey: .`ids`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`ids`, forKey: .`ids`)
    }
    private func validate() throws {
    }
}

public struct WireUnreadRecord: Codable, Sendable {
    public let `id`: String
    public let `source`: String
    public let `subscriptionRef`: String
    public let `windowId`: String
    public let `severity`: WireUnreadSeverity
    public let `expiresAt`: WireTimestamp
    private enum CodingKeys: String, CodingKey {
        case `id`
        case `source`
        case `subscriptionRef`
        case `windowId`
        case `severity`
        case `expiresAt`
    }
    public init(`id`: String, `source`: String, `subscriptionRef`: String, `windowId`: String, `severity`: WireUnreadSeverity, `expiresAt`: WireTimestamp) throws {
        self.`id` = `id`
        self.`source` = `source`
        self.`subscriptionRef` = `subscriptionRef`
        self.`windowId` = `windowId`
        self.`severity` = `severity`
        self.`expiresAt` = `expiresAt`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`id` = try c.decode(String.self, forKey: .`id`)
        self.`source` = try c.decode(String.self, forKey: .`source`)
        self.`subscriptionRef` = try c.decode(String.self, forKey: .`subscriptionRef`)
        self.`windowId` = try c.decode(String.self, forKey: .`windowId`)
        self.`severity` = try c.decode(WireUnreadSeverity.self, forKey: .`severity`)
        self.`expiresAt` = try c.decode(WireTimestamp.self, forKey: .`expiresAt`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`id`, forKey: .`id`)
        try c.encode(`source`, forKey: .`source`)
        try c.encode(`subscriptionRef`, forKey: .`subscriptionRef`)
        try c.encode(`windowId`, forKey: .`windowId`)
        try c.encode(`severity`, forKey: .`severity`)
        try c.encode(`expiresAt`, forKey: .`expiresAt`)
    }
    private func validate() throws {
        try WireValidation.identity(`id`)
        try WireValidation.reference(`subscriptionRef`)
    }
}

public enum WireUnreadSeverity: Codable, Sendable, Equatable {
    case `warning`
    case `critical`
    case unknown(String)
    public init(rawValue: String) {
        switch rawValue {
        case "warning": self = .`warning`
        case "critical": self = .`critical`
        default: self = .unknown(rawValue)
        }
    }
    public var rawValue: String {
        switch self {
        case .`warning`: return "warning"
        case .`critical`: return "critical"
        case .unknown(let value): return value
        }
    }
    public var isKnown: Bool { if case .unknown = self { return false }; return true }
    public init(from decoder: Decoder) throws { self.init(rawValue: try decoder.singleValueContainer().decode(String.self)) }
    public func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); try c.encode(rawValue) }
}
public struct WireUnreadState: Codable, Sendable {
    public let `records`: [WireUnreadRecord]
    private enum CodingKeys: String, CodingKey {
        case `records`
    }
    public init(`records`: [WireUnreadRecord]) throws {
        self.`records` = `records`
        try validate()
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.`records` = try c.decode([WireUnreadRecord].self, forKey: .`records`)
        try validate()
    }
    public func encode(to encoder: Encoder) throws {
        try validate()
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(`records`, forKey: .`records`)
    }
    private func validate() throws {
    }
}

public extension WireDisplayMessage {
    var resolvedText: RowsText? {
        switch key {
        case .`summaryReady`:
            return try? RowsText(en: "Readings and actions are available", zh: "读数或操作可用")
        case .`summaryConsentChanged`:
            return try? RowsText(en: "Consent changed; waiting for a stable snapshot", zh: "授权已更改，等待稳定快照")
        case .`summaryReadersOff`:
            return nil // a sentence of WireCatalogue
        case .`summaryNoConsent`:
            return try? RowsText(en: "Choose tools to allow in Settings", zh: "在设置中选择允许读取的工具")
        case .`summaryNoQuota`:
            return try? RowsText(en: "No quota to show yet", zh: "还没有可显示的额度")
        case .`summaryReading`:
            guard let tools = args.tools else { return nil }
            return try? RowsText(en: "Reading \(tools.en)…", zh: "正在读取 \(tools.zh)…")
        case .`summaryAction`:
            guard let tools = args.tools else { return nil }
            guard let action = args.action else { return nil }
            return try? RowsText(en: "\(tools.en): \(action.en)", zh: "\(tools.zh)：\(action.zh)")
        case .unknown: return nil
        }
    }
}
public extension WireCockpitData {
    var summaryText: RowsText {
        let fallback = projection.rowsSummary.text
        guard let text = summaryMessage?.resolvedText, text.en == fallback.en, text.zh == fallback.zh else { return fallback }
        return text
    }
}
