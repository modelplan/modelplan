// SPDX-License-Identifier: MIT
import Foundation

/// #2976: nothing is read before a tool's own consent. The engine reads its standard paths by default, so on a clean profile
/// the app asks the bundled engine, before it starts, for a permission store in which every path waits for a decision
/// (`consent reset confirmed`, which each released engine has had since the store exists). A store that already holds a
/// decision, or a privacy mode other than the default, is left exactly as it is: an upgraded profile keeps what was
/// allowed and refused.
struct FirstRunConsentGate: Sendable {
    enum Failure: Error, Equatable { case unreadable, refused }
    /// Runs the bundled engine once with these arguments and returns what it printed.
    typealias Run = @Sendable ([String]) async throws -> Data
    let run: Run

    private struct Scope: Decodable { let state: String, cleanupPending: Bool? }
    private struct Tool: Decodable { let allowed: Bool }
    private struct View: Decodable {
        let storeEpoch: String, mode: String, scopes: [Scope], tools: [Tool]
        /// No allow, refusal, pending erasure or privacy choice would be lost by starting the store again.
        var holdsNoDecision: Bool {
            storeEpoch.isEmpty || (mode == "automatic" && tools.allSatisfy { !$0.allowed }
                && scopes.allSatisfy { $0.state == "unset" && $0.cleanupPending != true })
        }
    }
    private struct Started: Decodable { let storeEpoch: String }

    /// Throws unless the engine confirms the store: the caller then does not start the engine.
    func requireConsent() async throws {
        guard let view = try? JSONDecoder().decode(View.self, from: await run(["consent", "--json"])) else { throw Failure.unreadable }
        guard view.holdsNoDecision else { return }
        guard let started = try? JSONDecoder().decode(Started.self, from: await run(["consent", "reset", "confirmed", "--json"])),
              !started.storeEpoch.isEmpty else { throw Failure.refused }
    }

    /// The same executable and environment as the engine that starts afterwards, so both use one store.
    static func engine(executable: URL, environment: [String: String], timeout: TimeInterval = 15) -> FirstRunConsentGate {
        .init { arguments in
            try await withCheckedThrowingContinuation { done in
                DispatchQueue(label: "modelplan.first-run.consent").async {
                    let process = Process(), output = Pipe()
                    process.executableURL = executable; process.arguments = arguments; process.environment = environment
                    process.standardInput = FileHandle.nullDevice; process.standardOutput = output; process.standardError = FileHandle.nullDevice
                    do { try process.run() } catch { done.resume(throwing: error); return }
                    // An engine that hangs must not hold the launch: it is killed (its store writes are
                    // atomic), and the answer counts as a failure.
                    let limit = DispatchWorkItem { if process.isRunning { kill(process.processIdentifier, SIGKILL) } }
                    DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: limit)
                    let data = output.fileHandleForReading.readDataToEndOfFile()
                    process.waitUntilExit(); limit.cancel()
                    if process.terminationReason == .exit, process.terminationStatus == 0 { done.resume(returning: data) }
                    else { done.resume(throwing: Failure.refused) }
                }
            }
        }
    }
}
