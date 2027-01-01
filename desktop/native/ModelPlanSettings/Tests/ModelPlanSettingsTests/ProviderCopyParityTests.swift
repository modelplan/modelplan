// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanWire
@testable import ModelPlanSettings

/// The names and the "what is read" lines that Settings shows come from the provider descriptors.
@MainActor final class ProviderCopyParityTests: XCTestCase {
    func testToolNamesAliasesAndReadLinesMatchTheDescriptors() {
        let titles = ["claude": "Claude Code", "codex": "Codex", "cursor": "Cursor", "copilot": "GitHub Copilot", "gemini": "Gemini CLI",
                      "grok": "Grok Build", "kimi": "Kimi Code", "zai": "ZCode / GLM", "qwen": "Qwen", "opencodego": "OpenCode Go",
                      "opencode": "OpenCode", "kiro": "Kiro", "amp": "Amp", "droid": "Droid", "antigravity": "Antigravity", "minimax": "MiniMax", "deepseek": "DeepSeek API"]
        for (id, title) in titles {
            XCTAssertEqual(SettingsScopeConsentView.toolName(id), SettingsText(title, title))
        }
        for id in ["glm", "zcode", "claude-code", "unknown", "CODEX"] {
            XCTAssertEqual(SettingsScopeConsentView.toolName(id), SettingsText("Other tool", "其他工具"))
        }
        for (alias, id) in ["openai": "codex", "glm": "zai", "zcode": "zai", "opencode": "opencodego", "claude-code": "claude", "CODEX": "codex", "unknown": "unknown"] {
            XCTAssertEqual(SubscriptionRowModel.toolID(vendor: alias), id)
        }
        XCTAssertEqual(SettingsScopeConsentView.zcodeOptInTitle, SettingsText("QR-code sign-in found \u{00B7} tick to read this Mac's saved sign-in to look up quota (read-only, nothing uploaded). macOS may ask once for Keychain access; choose \u{201C}Always Allow\u{201D}.", "检测到扫码登录 · 勾选后读取本机登录信息查询额度（只读，不上传）。macOS 可能询问一次钥匙串权限，请选“始终允许”。"))
        let disclosures: [String: SettingsText] = [
            "claude": .init("Reads the Claude Code sign-in saved in its credentials file or the Keychain, and its local history.", "读取 Claude Code 保存在凭据文件或钥匙串里的登录，以及本机历史记录。"),
            "codex": .init("Asks Codex's own app server for usage with the sign-in Codex saved, and reads its local history.", "通过 Codex 自带的后台服务，用它已保存的登录查询用量，并读取本机历史记录。"),
            "cursor": .init("Reads the sign-in Cursor saved in its local database, and its local history.", "读取 Cursor 本地数据库里保存的登录，以及本机历史记录。"),
            "grok": .init("Reads the sign-in Grok saved in ~/.grok, and its local history.", "读取 Grok 保存在本机的登录，以及本机历史记录。"),
            "kiro": .init("Asks the Kiro CLI for usage with the sign-in Kiro saved. ModelPlan does not read or keep Kiro's credentials.", "调用 Kiro 命令行工具查询用量，沿用它已保存的登录。ModelPlan 不读取也不保存 Kiro 的凭据。"),
            "opencodego": .init("Reads OpenCode's local history, and OpenCode Go usage with the OpenCode Go API key you set (OPENCODE_API_KEY), or the key OpenCode saved if you allow it.", "读取 OpenCode 的本机历史记录；设置了 OpenCode Go 的接口密钥环境变量，或你允许读取 OpenCode 已保存的密钥时，也读取 OpenCode Go 额度。"),
            "zai": .init("Reads the GLM Coding Plan key you saved in ZCode, and its local history.", "读取你在 ZCode 里保存的 GLM 编程套餐密钥，以及本机历史记录。"),
        ]
        for (id, text) in disclosures {
            for prompts in [false, true] {
                let tool = FirstRunTool(tool: id, scopes: [], routes: [], block: nil, promptsKeychain: prompts)
                let suffix = prompts
                    ? SettingsText(" macOS may ask once for Keychain access; choose “Always Allow”.", "macOS 可能会询问一次钥匙串权限，请选“始终允许”。")
                    : SettingsText(" No Keychain prompt.", "不会弹出钥匙串授权。")
                XCTAssertEqual(SettingsScopeConsentView.readLine(tool), SettingsText(text.english + suffix.english, text.chinese + suffix.chinese), id)
            }
        }
        let unknown = FirstRunTool(tool: "unknown", scopes: [], routes: [], block: nil, promptsKeychain: false)
        XCTAssertEqual(SettingsScopeConsentView.readLine(unknown), SettingsText("Reads its usage on this Mac. No Keychain prompt.", "读取它在本机的用量。不会弹出钥匙串授权。"))
    }
    func testScopeHeadingsAndAppNamesForEveryProvider() {
        let headings = ["claude": "Claude Code", "codex": "Codex", "cursor": "Cursor", "copilot": "GitHub Copilot",
                        "gemini": "Gemini", "grok": "Grok Build", "kimi": "Kimi", "zai": "ZCode", "qwen": "Qwen",
                        "opencodego": "OpenCode Go", "kiro": "Kiro", "amp": "Amp", "droid": "Droid",
                        "antigravity": "Antigravity", "minimax": "MiniMax", "deepseek": "DeepSeek API", "opencode": "OpenCode"]
        let apps = ["claude": "Claude", "codex": "Codex", "cursor": "Cursor", "gemini": "Gemini", "grok": "Grok",
                    "kimi": "Kimi", "zai": "ZCode", "opencodego": "OpenCode", "opencode": "OpenCode", "antigravity": "Antigravity"]
        for provider in GeneratedProviders.catalogue.providers {
            for tool in [provider.id] + provider.aliases {
                XCTAssertEqual(SettingsScopeConsentView.scopeTitleName(forTool: tool), headings[tool], tool)
                XCTAssertEqual(SubscriptionFixLauncher.appName(for: tool), apps[tool], tool)
            }
        }
    }

    func testHistoryImportLineDoesNotPromiseProjectFolderNames() {
        XCTAssertTrue(HistoryImportText.subtitle.english.contains("(never the full path)"))
        XCTAssertTrue(HistoryImportText.subtitle.chinese.contains("不含完整路径"))
    }
}
