// SPDX-License-Identifier: MIT
import ModelPlanSettings

/// Which failures the user has to act on, so that the collapsed strip marks their "?" cell (#2859 design review).
/// The causes are those the engine counts as needing the user (cli/internal/appserver/read_schedule.go, actionCauses)
/// that have a step to take. A cause that clears by itself (timeout, network, a busy provider), a tool that is not open
/// and one with nothing to do (a relay address, a key with no plan) are not listed: an unknown cause gets no mark.
/// Every cause that desktop/tests/shared/reader-causes.json gives a step for counts (DockTEStripTests).
enum DockCellMustAct {
    private static let causes: Set<String> = [
        "consent_required", "consent_denied", "consent_outdated",
        "keychain_unset", "keychain_denied", "keychain_not_found", "keychain_unavailable",
        "login_expired", "http_401", "http_403", "unsupported_login", "unknown_store_format",
        "key_missing", "file_linked", "not_found", "runtime_missing", "update_required", "option_rejected",
        "saved_key_refused", "not_signed_in", "unsupported_client",
    ]

    static func needsUser(codes: [String], tool: String) -> Bool {
        codes.map(ReaderCauseTable.canonical).contains { code in
            // Two causes depend on the tool, and the Settings row's own fix tells them apart. A missing runtime that
            // only needs the tool opened is a tool that is not open. A changed format that needs an install is a
            // command-line tool to update.
            let fix = ReaderCauseTable.rowEntry(code: code, tool: tool)?.target
            if code == "runtime_missing", fix == .openTool { return false }
            if code == "schema_changed", fix == .installTool { return true }
            return causes.contains(code)
        }
    }
}
