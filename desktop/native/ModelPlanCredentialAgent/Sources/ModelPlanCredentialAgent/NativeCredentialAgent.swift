// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanEngineClient
import ModelPlanWire

private final class Completion: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<WireCredentialResult, Never>?
    private var result: WireCredentialResult?
    func install(_ value: CheckedContinuation<WireCredentialResult, Never>) {
        lock.lock()
        if let result { lock.unlock(); value.resume(returning: result) }
        else { continuation = value; lock.unlock() }
    }
    var termination: ItemReadTermination? {
        lock.lock(); defer { lock.unlock() }
        guard let result else { return nil }
        return result.outcome == .timeout ? .timeout : .canceled
    }
    func finish(_ value: WireCredentialResult) {
        lock.lock()
        guard result == nil else { lock.unlock(); return }
        result = value; let callback = continuation; continuation = nil
        lock.unlock(); callback?.resume(returning: value)
    }
}

/// Bridges one asynchronous engine probe to the dedicated Keychain worker.
private final class ConsentProbe: @unchecked Sendable {
    private let ready = DispatchSemaphore(value: 0)
    private let lock = NSLock()
    private var allowed = false

    func finish(_ value: Bool) {
        lock.withLock { allowed = value }
        ready.signal()
    }

    func wait(until deadline: DispatchTime) -> Bool? {
        guard ready.wait(timeout: deadline) == .success else { return nil }
        return lock.withLock { allowed }
    }
}
/// The caller supplies a thread-safe delivery fence and each operation supplies fresh consent.
/// EngineClient owns operation replay, explicit-action matching and final wire/session admission.
/// Logical expiry does not cancel an OS call: one blocked worker retains its slot until it returns.
public final class NativeCredentialAgent: CredentialAgent, @unchecked Sendable {
    private let reader: any FixedItemReading
    private let isCurrent: @Sendable (EngineDeliveryContext) -> Bool
    private let lock = NSLock()
    private var busy = false
    private let home: String
    public init(reader: any FixedItemReading, isCurrent: @escaping @Sendable (EngineDeliveryContext) -> Bool,
                home: String = FileManager.default.homeDirectoryForCurrentUser.path) {
        self.reader = reader; self.isCurrent = isCurrent; self.home = home
    }
    /// The fixed item a request may name, by provider and scope together; nil for anything else.
    static func query(for request: WireCredentialRequest, home: String) -> FixedItemQuery? {
        switch (request.provider, request.scope) {
        case ("claude", "claude.account_usage.saved_login"): return .init(interactive: request.interactive)
        case ("zai", "zai.account_usage.saved_login"): return .init(interactive: request.interactive, zcodeHome: home)
        default: return nil
        }
    }
    /// D380: ZCode's item holds a 32-byte key in unpadded base64url (43 characters); nothing else passes.
    static func zcodeKey(_ data: Data) -> String? {
        guard data.count == 43, let text = String(data: data, encoding: .utf8),
              text.unicodeScalars.allSatisfy({ CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_").contains($0) })
        else { return nil }
        return text
    }
    /// Review 11-24 #8: the Keychain item's own expiry and scopes decide, as on the credentials-file route. A login
    /// that is expired, lacks `user:profile`, or misses either field is a closed failure, so no provider request is
    /// made for it. Only the access token and its real expiry leave this read; the refresh token is never read out.
    enum ClaudeLogin {
        case valid(token: String, expiresAt: WireTimestamp)
        case expired
        case invalid
    }
    static func claudeLogin(_ data: Data, now: Date = Date()) -> ClaudeLogin {
        guard data.count <= 64 * 1024,
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let oauth = object["claudeAiOauth"] as? [String: Any],
              let token = oauth["accessToken"] as? String, !token.isEmpty,
              let number = oauth["expiresAt"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              let scopes = oauth["scopes"] as? [String], scopes.contains("user:profile") else { return .invalid }
        let millis = number.doubleValue
        guard millis.isFinite, millis > 0 else { return .invalid }
        let expires = Date(timeIntervalSince1970: millis / 1000)
        guard expires > now else { return .expired }
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let stamp = try? WireTimestamp(format.string(from: expires)) else { return .invalid }
        return .valid(token: token, expiresAt: stamp)
    }
    private func acquire() -> Bool { lock.lock(); defer { lock.unlock() }; guard !busy else { return false }; busy = true; return true }
    private func release() { lock.lock(); busy = false; lock.unlock() }
    public func handle(_ operation: EngineCredentialOperation) async -> WireCredentialResult {
        let id = operation.request.operationId
        // Generated request validation already admitted this operationId.
        @Sendable func outcome(_ kind: WireCredentialOutcome) -> WireCredentialResult { try! .init(operationId: id, outcome: kind) }
        guard let query = Self.query(for: operation.request, home: home), isCurrent(operation.delivery) else { return outcome(.error) }
        guard !operation.request.interactive || operation.userAction != nil else { return outcome(.denied) }
        guard !Task.isCancelled else { return outcome(.canceled) }
        guard ContinuousClock.now < operation.deadline else { return outcome(.timeout) }
        guard acquire() else { return outcome(.error) }
        let completion = Completion()
        // onCancel retires this logical operation even while its worker is inside an OS call.
        // The same local checkpoint gates both reader stages and final result handling.
        @Sendable func checkpoint() -> ItemReadTermination? {
            if let stopped = completion.termination { return stopped }
            if ContinuousClock.now >= operation.deadline { return .timeout }
            if !isCurrent(operation.delivery) { return .canceled }
            return nil
        }
        @Sendable func queryCheckpoint() -> ItemReadTermination? {
            if let stopped = checkpoint() { return stopped }
            let remaining = ContinuousClock.now.duration(to: operation.deadline).components
            let seconds = Double(remaining.seconds) + Double(remaining.attoseconds) / 1e18
            guard seconds > 0 else { return .timeout }
            let deadline = DispatchTime.now() + seconds
            let probe = ConsentProbe()
            let task = Task.detached { probe.finish(await operation.confirmConsent()) }
            defer { task.cancel() }
            guard let allowed = probe.wait(until: deadline) else { return checkpoint() ?? .timeout }
            return checkpoint() ?? (allowed ? nil : .denied)
        }
        let timeout = Task {
            do { try await Task.sleep(until: operation.deadline, clock: .continuous) }
            catch { return }
            completion.finish(outcome(.timeout))
        }
        defer { timeout.cancel() }
        return await withTaskCancellationHandler(operation: {
            await withCheckedContinuation { callback in
                completion.install(callback)
                Task.detached { [self] in
                    defer { release() }
                    if let stopped = checkpoint() { completion.finish(outcome(stopped.outcome)); return }
                    let result = await reader.read(query, authorize: queryCheckpoint)
                    if let stopped = checkpoint() { completion.finish(outcome(stopped.outcome)); return }
                    if let stopped = result.termination { completion.finish(outcome(stopped.outcome)); return }
                    guard let status = result.status else { completion.finish(outcome(.error)); return }
                    let kind = SecurityOutcome.map(status)
                    guard kind == .ok else { completion.finish(outcome(kind)); return }
                    if query.item == .zcode {
                        guard let data = result.data, let key = Self.zcodeKey(data),
                              let wire = try? WireCredentialResult(operationId: id, outcome: .ok, accessToken: key) else {
                            completion.finish(outcome(.error)); return
                        }
                        completion.finish(wire); return
                    }
                    guard let data = result.data else { completion.finish(outcome(.error)); return }
                    switch NativeCredentialAgent.claudeLogin(data) {
                    case .expired: completion.finish(outcome(.loginExpired))
                    case .invalid: completion.finish(outcome(.error))
                    case .valid(let token, let expiresAt):
                        guard let wire = try? WireCredentialResult(operationId: id, outcome: .ok, accessToken: token, expiresAt: expiresAt) else {
                            completion.finish(outcome(.error)); return
                        }
                        completion.finish(wire)
                    }
                }
            }
        }, onCancel: { completion.finish(outcome(.canceled)) })
    }
}
