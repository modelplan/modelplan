// SPDX-License-Identifier: MIT
import Foundation
import Dispatch
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

/// Splits the child's stderr into lines. A line longer than `limit` bytes keeps its first `limit` bytes and drops
/// the rest up to the newline (marked " [cut]"), so the whole kept part is redacted together and no continuation
/// of a sensitive field is ever written as a line of its own.
struct EngineStderrLines {
    var limit = 4096
    private var pending: [UInt8] = []
    private var overflow = false
    init(limit: Int = 4096) { self.limit = limit }
    mutating func append<Bytes: Sequence>(_ bytes: Bytes) -> [String] where Bytes.Element == UInt8 {
        var out: [String] = []
        for byte in bytes {
            if byte == UInt8(ascii: "\n") { out.append(take()); continue }
            if pending.count >= limit { overflow = true; continue }
            pending.append(byte)
        }
        return out
    }
    mutating func finish() -> String? { pending.isEmpty && !overflow ? nil : take() }
    private mutating func take() -> String {
        defer { pending.removeAll(keepingCapacity: true); overflow = false }
        return String(decoding: pending, as: UTF8.self) + (overflow ? " [cut]" : "")
    }
}

/// One owned child. Blocking pipe work runs on dedicated queues, never an actor executor.
final class EngineProcess: @unchecked Sendable {
    let id: UUID
    let process: Process
    private let input = Pipe()
    private let output = Pipe()
    private let errors = Pipe()
    private let writer = DispatchQueue(label: "modelplan.engine.stdin")
    private let lock = NSLock()
    private var aborted = false
    private var inputClosed = false
    private let writeTimeout: Double

    init(id: UUID, configuration: EngineClientConfiguration, writeTimeout: Double,
         frame: @escaping @Sendable (UUID, Data) async -> Void,
         ended: @escaping @Sendable (UUID, Bool) async -> Void) throws {
        self.id = id
        self.writeTimeout = writeTimeout
        self.process = Process()
        process.executableURL = configuration.executableURL
        process.arguments = ["app-server"] + (configuration.offline ? ["--offline"] : []) + (configuration.readOnly ? ["--read-only"] : [])
        process.environment = configuration.allowedEnvironment
        process.standardInput = input
        process.standardOutput = output
        process.standardError = errors
        for handle in [input.fileHandleForWriting, input.fileHandleForReading,
                       output.fileHandleForReading, output.fileHandleForWriting,
                       errors.fileHandleForReading, errors.fileHandleForWriting] {
            _ = fcntl(handle.fileDescriptor, F_SETFD, FD_CLOEXEC)
        }
        #if canImport(Darwin)
        // Darwin pipe signals need descriptor-local suppression. Blocking on
        // the writer thread alone does not protect other host-app threads.
        guard fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1) == 0 else {
            throw EngineClientError.invalidConfiguration
        }
        #endif
        // Diagnostics: the child's stderr, start and exit go to engine.log (redacted) so a Go panic trace or a
        // signal survives the process. With no log configured, stderr is drained and discarded as before.
        let log = configuration.engineLog ?? DiagnosticsLog.shared.engine
        process.terminationHandler = { finished in
            let reason = finished.terminationReason == .uncaughtSignal ? "signal" : "exit"
            DiagnosticsLog.shared.engineEvent(pid: finished.processIdentifier,
                "exited reason=\(reason) status=\(finished.terminationStatus)", into: log)
            // Let stdout drain before classifying exit, especially a final
            // protocol_mismatch error. A leaked child pipe cannot wait forever.
            Task { try? await Task.sleep(for: .seconds(1)); await ended(id, false) }
        }
        do { try process.run() } catch {
            for handle in [input.fileHandleForWriting, input.fileHandleForReading,
                           output.fileHandleForReading, output.fileHandleForWriting,
                           errors.fileHandleForReading, errors.fileHandleForWriting] { try? handle.close() }
            throw EngineClientError.interrupted(.notSent)
        }
        let pid = process.processIdentifier
        DiagnosticsLog.shared.engineEvent(pid: pid, "started" + (configuration.offline ? " offline" : "") + (configuration.readOnly ? " read-only" : ""), into: log)
        // These parent copies must not keep the child's stdin/stdout alive.
        try? input.fileHandleForReading.close()
        try? output.fileHandleForWriting.close()
        try? errors.fileHandleForWriting.close()
        let fd = input.fileHandleForWriting.fileDescriptor
        _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
        DispatchQueue(label: "modelplan.engine.stdout").async { [self] in
            let handle = output.fileHandleForReading
            defer { try? handle.close() }
            var decoder = LineFramer()
            var buffer = [UInt8](repeating: 0, count: 16_384)
            do {
                while true {
                    let size = read(handle.fileDescriptor, &buffer, buffer.count)
                    if size == 0 { try decoder.finish(); break }
                    if size < 0 {
                        if errno == EINTR { continue }
                        throw EngineClientError.protocolViolation
                    }
                    for bytes in try decoder.append(Data(buffer.prefix(size))) {
                        // One outstanding handoff bounds frame tasks while actor ingress
                        // stays independent of consumer/credential acknowledgments.
                        let ack = DispatchSemaphore(value: 0)
                        Task { await frame(id, bytes); ack.signal() }
                        ack.wait()
                    }
                }
                Task { await ended(id, false) }
            } catch { Task { await ended(id, true) } }
        }
        DispatchQueue(label: "modelplan.engine.stderr").async { [self] in
            let handle = errors.fileHandleForReading
            defer { try? handle.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            var lines = EngineStderrLines()
            while true {
                let size = read(handle.fileDescriptor, &buffer, buffer.count)
                if size == 0 { break }
                if size < 0 { if errno == EINTR { continue }; break }
                // Stderr never reaches an Error or the UI; with a log configured each line is redacted into engine.log.
                guard let log else { continue }
                for line in lines.append(buffer[0..<size]) { DiagnosticsLog.shared.engineOutput(pid: pid, line: line, into: log) }
            }
            if let log, let rest = lines.finish() { DiagnosticsLog.shared.engineOutput(pid: pid, line: rest, into: log) }
        }
    }

    private func canWrite() -> Bool {
        lock.lock(); defer { lock.unlock() }
        return !aborted && !inputClosed
    }
    private func markAborted() {
        lock.lock(); aborted = true; lock.unlock()
    }

    /// Check admission before each attempt to write the first byte. A refusal returns false without writing
    /// any of the frame. Once a write succeeds, finish the frame to keep the stream aligned.
    @discardableResult
    func send(_ bytes: Data, timeout: Double? = nil, admit: @escaping @Sendable () -> Bool = { true }) async throws -> Bool {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Bool, Error>) in
            writer.async { [self] in
                do { continuation.resume(returning: try writeFrame(bytes, timeout: timeout, admit: admit)) }
                catch { continuation.resume(throwing: EngineClientError.interrupted(.connectionLost)) }
            }
        }
    }

    private func writeFrame(_ bytes: Data, timeout: Double?, admit: () -> Bool) throws -> Bool {
        if bytes.isEmpty && !admit() { return false }
        guard canWrite() else { throw EngineClientError.interrupted(.connectionLost) }
        // Linux SIGPIPE is thread-directed. Darwin uses F_SETNOSIGPIPE above.
        // Neither path changes the host app's process-wide signal disposition.
        #if !canImport(Darwin)
        var pipeSignal = sigset_t()
        var oldMask = sigset_t()
        sigemptyset(&pipeSignal); sigaddset(&pipeSignal, SIGPIPE)
        guard pthread_sigmask(SIG_BLOCK, &pipeSignal, &oldMask) == 0 else {
            throw EngineClientError.interrupted(.connectionLost)
        }
        var before = sigset_t(); sigpending(&before)
        let wasPending = sigismember(&before, SIGPIPE) == 1
        defer {
            var pending = sigset_t(); sigpending(&pending)
            if !wasPending && sigismember(&pending, SIGPIPE) == 1 {
                var received: Int32 = 0
                _ = sigwait(&pipeSignal, &received)
            }
            _ = pthread_sigmask(SIG_SETMASK, &oldMask, nil)
        }
        #endif
        let deadline = ProcessInfo.processInfo.systemUptime + min(writeTimeout, timeout ?? writeTimeout)
        return try bytes.withUnsafeBytes { raw in
            var offset = 0
            while offset < raw.count {
                guard canWrite(), ProcessInfo.processInfo.systemUptime < deadline else { throw EngineClientError.protocolViolation }
                if offset == 0 && !admit() { return false }
                let count = write(input.fileHandleForWriting.fileDescriptor, raw.baseAddress!.advanced(by: offset), raw.count - offset)
                if count > 0 { offset += count; continue }
                if count < 0 && errno == EINTR { continue }
                guard count < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) else { throw EngineClientError.protocolViolation }
                var descriptor = pollfd(fd: input.fileHandleForWriting.fileDescriptor, events: Int16(POLLOUT), revents: 0)
                _ = poll(&descriptor, 1, 25)
            }
            return true
        }
    }

    func closeInput() async {
        await withCheckedContinuation { continuation in
            writer.async { [self] in
                lock.lock()
                let close = !inputClosed
                inputClosed = true
                lock.unlock()
                if close { try? input.fileHandleForWriting.close() }
                continuation.resume()
            }
        }
    }

    private func cleanupPause() async {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.02) { continuation.resume() }
        }
    }
    func finish() async -> Bool {
        markAborted()
        await closeInput()
        let graceful = ProcessInfo.processInfo.systemUptime + 2
        while process.isRunning && ProcessInfo.processInfo.systemUptime < graceful { await cleanupPause() }
        if process.isRunning { process.terminate() }
        let terminate = ProcessInfo.processInfo.systemUptime + 2
        while process.isRunning && ProcessInfo.processInfo.systemUptime < terminate { await cleanupPause() }
        if process.isRunning { _ = kill(process.processIdentifier, SIGKILL) }
        // Process's termination handler owns reaping; await completion without
        // blocking a cooperative executor. SIGKILL leaves no running child.
        let reap = ProcessInfo.processInfo.systemUptime + 1
        while process.isRunning && ProcessInfo.processInfo.systemUptime < reap { await cleanupPause() }
        return !process.isRunning
    }
}
