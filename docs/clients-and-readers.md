# Clients, readers and updates

The Mac App, plugins, Skill and CLI use the same engine. This guide covers detection, permissions, usage reads and updates.

## 1. Roles

| Surface | Role | Who it is for | Owns | Never |
|---|---|---|---|---|
| **CLI** (`modelplan`) | The single data engine | Everyone, usually without knowing it; terminal and Linux users directly | Verified publication sync, tool detection, quota readers, history, advice, consent records | A UI of its own beyond the terminal |
| **Mac App** | A dashboard for people | Mac users who want quota at a glance outside any agent | Dock, cockpit, notifications, Settings, consent, Keychain access and plugin install | Reading quota or computing advice itself |
| **Plugins** (Claude Code, Codex) | Automatic in-agent help | People who use Claude Code or Codex | Prompt-time hints and the task-start brief (hooks), slash commands, Codex's panel; bundle the Skill and fetch the pinned CLI | Duplicating CLI logic; the Codex panel is feature-frozen |
| **Skill** (`model-plan`) | The playbook an agent follows | Any coding agent; also the light option for people who do not want hooks | How to answer model/effort questions and how to call the CLI | Installing anything without asking once |

The Skill can use public data alone or ask the CLI for personal quota. Plugins provide automatic hints. The App works independently of both.

**Who installs the CLI:** plugins fetch their pinned copy; the App bundles one; the Skill asks once and then runs `scripts/install-cli.sh` (pinned version, SHA-256 checked, into `~/.local/bin`). GitHub Releases remain the distribution source for all of them.

## 2. One machine, several CLI copies

A machine may hold the plugin's copy (`~/.cache/modelplan-cli/<version>/`), the App's bundled copy, and a standalone copy. They share one data directory (cache, consent, readings, history).

- Consent uses schema 2. On the first writable load of schema 1 the engine locks the store, saves the original bytes in `consent.v1.bak`, assigns a new store epoch and maps tool decisions to the scopes they covered. Receipts move under that epoch. The backup grants no access. Schema 1 clients reject schema 2.
- CLI copies share reader locks, cached readings and request budgets. The usual five-minute interval has exceptions, including Codex's first retries (section 4).
- A copy managed by a plugin or by the App never updates itself; its owner updates it (section 6).

## 3. Detection and consent

1. `modelplan detect` checks local presence using the cached or built-in catalogue (section 5). For OpenCode Go it can query `opencode.db` read-only for an active `opencode-go` row or scan up to 64 KiB of `auth.json` for that top-level key. It selects no credential column, skips JSON values and makes no network call.
2. Permissions apply to each read scope across the App, plugins and CLI copies on this user account. Automatic mode can read default scopes without asking. Other routes require a grant. See section 4 for the defaults and destinations.
3. The App offers choices by scope. `modelplan connect --detected` offers available tools together for confirmation. Browser sessions require a separate choice per provider.
4. `modelplan disconnect <tool|--all>` revokes access and removes ModelPlan's cached readings and local history for each tool. The tool's own files stay intact.

### App–engine contract

The App starts one bundled `modelplan app-server` and uses [JSON-RPC over stdio](../schema/app-cli/app-server.md). The engine schedules reads and sends rows to the App. The commands below serve CLI clients.

The [command inventory, behavior contract and generation instructions](../schema/app-cli/README.md)
cover CLI commands including `connections` and `doctor readers`.
The [JSON Schemas](../schema/app-cli/) distinguish machine values from display text,
exit behavior, background work and reader floors. Desktop and publication schemas
reference the frozen v1 contracts rather than introducing a parallel wire format.

Any app–CLI contract change must update its schema, regenerate the
[real-binary synthetic fixtures](../schema/app-cli/fixtures/manifest.json), and
update both the CLI conformance tests and the Swift consumer tests **in the same PR**.
Run `make app-cli-fixtures` to regenerate and `make app-cli-contract-check` to
verify; `go test ./...` also regenerates and rejects drift in CI. Swift tests read
these files directly from the checkout. Current decoder examples must come from
this capture set; deliberate negative mutations and pinned historical compatibility
fixtures remain separate test cases.

App–CLI 契约变更须在同一 PR 更新 schema、重新生成真实 CLI 的合成样例，并同步更新
CLI 与 Swift 两侧测试。字段展示文本不能充当主机名、授权状态或刷新指令。

The [plugin-install schema](../schema/app-cli/plugin-install.json) and its
[generated capture guide](../schema/app-cli/README.md#plugin-installation) cover
`plugin install claude-code|codex --json`, including `--offline` planning. The
existing command returns `instructions` (exit 0) for a missing host and `failed`
(exit 1, possibly with one completed command) for a host command error. A
host-present manual-step error is also `failed`. App installer decoder tests
must load these captures and use the manifest exit codes rather than inventing
a separate success/failure shape. The app owner wires the confirmed Settings
action through the engine.

插件安装接口同样使用真实 CLI 合成样例；缺少宿主并非失败状态，宿主命令失败可保留
已完成步骤。App 授权操作与解码测试须采用同一契约。

### CLI consent API

`modelplan consent --json` reads the store and checks local presence, including
the OpenCode Go entry check above. It starts no reader or network request.
Loading a v1 store can write the migration. On a fresh home, run
`modelplan consent init --json` to establish an epoch before granting access.
The read returns `storeEpoch`, `generation`, integer `consentTextVersion`, effective `mode`
(`automatic|passive|off`), `consentText: {"en": "…", "zh": "…"}`, and
`tools` for detected or previously recorded tools. Use `scopes` for each route's
detection, saved decision, default selection, cleanup status and applicable
Keychain choice. Each tool includes `id`, `displayName`, `accessClass`
(`standard|browser-session|not-read`), `detected`, saved `allowed`, catalogue
`backend` and `readerId`, Keychain consent `keychain` (`allowed|denied|unset`), and provider
`hosts` and structured `hostDetails`. Show the consent text and all destinations
before granting access. The tool labels omit Gemini's token endpoint and ZCode's
billing and reset host (section 4). Detection alone cannot establish a login.
Privacy settings and catalogue blocks still apply.

Each tool always includes both fields, with this exact schema:

```json
{"hosts":["https://api.anthropic.com"],"hostDetails":[{"host":"api.anthropic.com","note":""}]}
```

`hosts` retains its existing display strings unchanged. `hostDetails` is an
array of objects with required string fields `host` and `note`. `host` is a bare
DNS name: no scheme, port, path, whitespace or annotations. `note` is display
context, or the empty string. For example, Codex returns
`{"host":"chatgpt.com","note":"Codex runtime"}` alongside the unchanged
`"https://chatgpt.com (Codex runtime)"` label. Local-only, loopback and unknown
destinations have `hostDetails: []`; their descriptions remain in `hosts`.
The field is display metadata, never a URL or an instruction to contact a host.
Legacy tool grants return tool rows. Scoped grants return a receipt. Use a
fresh read for current host details.

`hostDetails` 将裸 DNS 主机名和说明分开，保留原有 `hosts` 展示字符串；本机记录、
回环或未知目的地返回空数组。按范围授权返回回执，重新读取可获取当前主机信息。

An online `desktop --json` call returns a snapshot and can schedule due Codex,
native reader, CodexBar and publication refreshes in the background. `--offline` and
`--read-only` suppress scheduling. The App uses its engine's scheduler.

`modelplan consent grant --json` accepts one JSON object on stdin (at most 64 KiB):

```json
{"requestId":"d91cd465-a255-4bd4-bfed-47ddab82f682","expectStoreEpoch":"0123456789abcdef0123456789abcdef","expectGeneration":0,"consentTextVersion":2,"allow":["claude.account_usage.saved_login","codex.runtime_usage"],"deny":[],"keychain":{"claude.account_usage.saved_login":"allow"}}
```

Copy `storeEpoch` into `expectStoreEpoch`, `generation` into `expectGeneration`
and `consentTextVersion` from the read. Use a fresh UUID per decision. The CLI
commits the listed scopes together and increments generation once. A successful
receipt includes `requestId`, `storeEpoch`, `committed: true`,
`committedGeneration` and `code: "ok"`. Repeating the same request in the same
epoch replays a retained receipt. Changed contents with that UUID fail with
`request_mismatch`.

Failures use JSON `{"ok":false,"error":"…"}` and a nonzero exit status.
`consent_stale`, `stale_generation` and `stale_consent_text` require a fresh
read and review. Scoped allows require a detected native tool. Unknown scopes
fail with `unknown_scope`, undetected tools with `unknown_tool` and off mode
with `readers_off`. The legacy tool-ID form uses `request_id_conflict`
and returns `ok`, `generation` and `tools`.

Use `keychain` on the saved-login scope for Claude Code or ZCode
(`zai.account_usage.saved_login`). A new choice defaults to `unset`.
Omitting it preserves a recorded choice. Put the scope in `allow` to grant
Keychain access. The legacy tool form supports only Claude for Keychain.
The App can request a foreground read after a grant. A file-based Claude
login works without Keychain access.

Codex saved-login access depends on `codex.runtime_usage`. Gemini token
refresh depends on `gemini.account_usage.saved_login`. Grant each extension
alone. Revoking its prerequisite stops the dependent read.

`deny` and `forget` revoke before cleanup. Withdrawing `local_history` erases
that tool's local history, including derived usage and speed records. The
App's `stopHistory` action stops new reads and keeps saved usage. Forget also
requests erasure of the scope's identity records. Shared request budgets
survive. A `cleanup_pending` receipt lists unfinished scopes in `cleanupPending`.
Retry with `modelplan consent cleanup --json`. For a pending browser cookie
clear, use explicit disconnect. Replaying a receipt does no cleanup.

CLI 使用 `consent --json` 读取授权文本、主机和各读取范围的状态。提交
`consent grant --json` 时，复制 `storeEpoch` 到 `expectStoreEpoch`、
`generation` 到 `expectGeneration`，并传入 `consentTextVersion`。
同一存储周期内可用原 UUID 重放已保留的回执。浏览器会话须单独授权。
撤销本地历史权限会清除该工具的本地历史。应用的 `stopHistory` 只停止新读取。
清理未完成时返回 `cleanup_pending`，权限仍已撤销。

## 4. Readers

**Native readers** include Claude Code, Codex, ZCode / GLM, Cursor, Grok Build, GitHub Copilot, Gemini CLI, Kimi Code, Kiro, Antigravity, MiniMax, DeepSeek and OpenCode Go.

**CodexBar CLI:** the engine can download the pinned release and check its SHA-256. The bridge lists Copilot, Cursor, Z.ai, Kiro and OpenCode Go. It runs one enabled provider per call, normally at least ten minutes apart. ModelPlan's `observed/codexbar.json` keeps sanitised readings, timestamps, status, source, plan, windows and any local subscription reference. It excludes credentials, raw account IDs and errors naming local paths.

**CodexBar access classes** are recorded per provider in the catalogue.
- **Standard:** audited local login or read-only CLI, with no token refresh. ModelPlan sets `CODEXBAR_DISABLE_KEYCHAIN_ACCESS=1` and turns cookie import off.
- **Browser session:** off by default. Use `modelplan connect <provider> --browser-session` for separate consent. macOS may ask for the browser's Safe Storage key, which unlocks saved sign-ins. CodexBar keeps the session cookie in its own Keychain item. Explicit disconnect requests removal of that cache.
- **Not read:** unaudited, unknown or blocked routes cannot run.

**Automatic mode** admits undecided local history (except `opencode.local_history`), runtime usage, Claude Code and Codex saved logins, and the GLM key in ZCode's provider file without a confirmation. A refusal or a reset requiring fresh consent blocks these defaults. ZCode's QR sign-in, the OpenCode credential store, Gemini refresh and Keychain access require separate choices. Detection never scans browser data.

**Routing**, per provider, from the catalogue: `preferred: native | codexbar | off`.

- **Route selection.** CodexBar requires an enabled connection, an audited access class and `preferred: codexbar`. Native failures trigger no automatic fallback. `off` blocks the route.
- **Account identity.** Cursor and Grok Build have no verified common seat ID for The X Subscription. Their references stay separate and their readings are never summed, even when usage or reset times match.

**Safeguards**
- Never rewrite another tool's credentials. For an expired login, open the tool to refresh it. Gemini's separately authorised exchange below keeps the new access token in memory only.
- Never call inference or consume reset credits.
- Keep sign-in secrets out of logs, output and caches. Store sanitised readings and keyed references.
- Disclose every destination before sending a credential to authenticate a usage request.
- On macOS the App uses Security.framework under its own identity to read Claude Code's `Claude Code-credentials` or ZCode 3.19+'s `ZCode Credential Encryption` key for the encrypted store. Each requires its own saved-login and Keychain permissions. The engine receives the result in memory. A standalone CLI cannot read these items.
- Launching a provider's CLI is allowed only for an audited read-only command that consumes no quota (for example `copilot --headless … account.getQuota`).

**Local sessions:** Claude Code's model, effort and Fast state come from its local records. The status line and plugin hooks are optional sources.

**Native HTTP requests** are pinned by scope. A read uses at most two usage requests, or three requests for Gemini with token refresh. No stage repeats. Cached metadata can skip a request.

| Route | Hosts | Requests |
|---|---|---|
| Claude Code | `api.anthropic.com` | 2, profile and usage |
| Codex saved login | `chatgpt.com` | 2, usage and reset credits |
| Cursor | `cursor.com`, `api2.cursor.sh` | 2, plan and period usage respectively |
| Grok Build | `cli-chat-proxy.grok.com` | 2, billing and models |
| Gemini CLI | `cloudcode-pa.googleapis.com` | 2, project and quota |
| Gemini token refresh | `oauth2.googleapis.com` | 1 additional exchange of the saved refresh token for a new access token |
| Kimi Code | `api.kimi.com` for saved login, that host or `api.kimi.ai` for a key | 2 for login (usage and models), 1 for a key |
| GLM key | `api.z.ai` or `open.bigmodel.cn` | 1 quota request |
| ZCode sign-in | `api.z.ai` or `open.bigmodel.cn` for quota, `zcode.z.ai` for z.ai accounts only | 1 balance or quota request, plus up to 1 reset status request after quota |
| MiniMax | `api.minimax.io` or `api.minimaxi.com` | 2 on the same regional host |
| DeepSeek | `api.deepseek.com` | 1 balance request |
| OpenCode Go | `opencode.ai` | 1 usage request with the configured key or separately authorised store entry |

**Codex timing.** The local `codex app-server` can report account windows without handing ModelPlan a credential. `quota --refresh-account` uses the account reader. Its normal interval is five minutes. Before the first success, the first three failures allow retries after 20 seconds, one minute and five minutes. The ordinary failure wait is 30 minutes. Transient failures use five, ten, twenty and then thirty minutes.

## 5. The detector catalogue (data, not code)

The CLI normally checks the public pointer after ten minutes plus jitter, or after three minutes during a pending reset announcement. It uses the cached ETag only with a verified copy. Before switching, it checks the manifest's SHA-256 against the pointer, recomputes the publication ID and validates the graph. It checks the client component's SHA-256, size, schema and dependencies against the manifest and parses it. These checks establish consistency with the pointer.

The client component supplies `detectors[]`. Each entry names a provider, reader, preferred route, CodexBar audit and access class, and minimum CLI version (`minCli`). Signals cover bundle IDs, safe relative paths, Keychain item names, command presence and the presence of `DEEPSEEK_API_KEY`. Unknown signal types are ignored. The engine implements the OpenCode Go entry check locally.

The catalogue supplies data only. Changes to native readers or the CodexBar pin require an engine release.

## 6. Keeping things current

- **CodexBar:** the engine embeds [codexbar-pin.json](../cli/internal/quota/codexbar-pin.json) with the version and per-platform archive checksums. The weekly `codexbar-pin` workflow checks for a new release, tests JSON parsing without credentials and proposes a changed pin.
- **CLI:** plugins update through `cli-pin.json` and the App updates its bundled engine. For a standalone or Skill-installed copy, explicit `modelplan update` reads the optional `cli` pin from the verified publication and checks the release archive's SHA-256.
- **Compatibility:** below `minCli`, detection reports `update-required` and "update to read <tool>". The App says "Update ModelPlan to read this". There is no general new-version reminder.
- **Diagnostics:** `modelplan doctor --share` prints a sanitised cache report without starting readers or contacting the network.

## 7. Plugin install from the App

Settings offers installation for Claude Code and Codex. After confirmation the App asks the engine to install the plugin. If the host CLI is missing, the installer returns commands and a documentation link.

## 8. Local sources

Claude Code assistant records may include top-level `effort`, `message.model` and `message.usage.speed`. The reader handles each field independently. Codex session records come from rollouts under the Codex home.

## 9. Privacy and display rules

1. **Privacy levels:** Automatic is the default (section 4). Passive allows local history, runtime and explicit key scopes subject to their own permissions. Off blocks reads. `MODELPLAN_READERS=passive|off` restricts access.
2. **Keychain prompts:** only an explicit Settings action may request interactive access to a saved sign-in. Background reads never prompt. A denial can be revisited in Settings.
3. **Scheduling:** the engine checks consent, due times and shared budgets before dispatch. The App can withhold automatic reads for hidden subscriptions.
4. **Plans without quota windows:** API-key / pay-as-you-go use and team or enterprise pools the user cannot see are shown as "pay-as-you-go" or "managed by your organisation", never as 0% or 100%.
5. **Several accounts per provider:** personal and work logins (several `CLAUDE_CONFIG_DIR`s, Codex profiles) are separate subscriptions with their own keyed refs and user aliases.
6. **Proxies:** the CLI uses proxy environment variables first. When none is set, it reads the macOS system proxy (`cli/internal/netproxy`, cached 30 seconds). PAC is reported as `pac-unsupported`.
7. **Beta label:** a reader stays "beta" in the UI and the catalogue until verified on a real account. Beta readers still respect every safeguard.
8. **Failure display:** no tool detected, denied, expired login, unsupported, estimated and stale are distinct states, each with one next step. A broken reader never shows a guessed number.
9. **Notices and legal:** CodexBar (MIT) and any Pulse-derived logic (Apache-2.0) are listed in `THIRD-PARTY-NOTICES.md` and the App's About → Licences. The privacy page is updated and reviewed by the owner.
10. **Thresholds:** the App's red threshold is a level (remaining ≤ threshold). The CLI's "tight" is a pace (on track to run out before the reset).
