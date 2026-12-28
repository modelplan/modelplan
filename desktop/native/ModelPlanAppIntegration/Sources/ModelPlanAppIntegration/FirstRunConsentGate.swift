// SPDX-License-Identifier: MIT
import Foundation

/// #2976: the bundled engine checks and prepares the permission store under the grant lock before launch.
struct FirstRunConsentGate: Sendable {
    enum Failure: Error, Equatable { case unreadable, refused }
    /// Runs the bundled engine once with these arguments and returns what it printed.
    typealias Run = @Sendable ([String]) async throws -> Data
    let run: Run

    private struct Started: Decodable { let ok: Bool }

    /// Throws unless the engine confirms the store: the caller then does not start the engine.
    func requireConsent() async throws {
        let response = try await run(["consent", "first-run", "--json"])
        guard let started = try? JSONDecoder().decode(Started.self, from: response) else { throw Failure.unreadable }
        guard started.ok else { throw Failure.refused }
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
