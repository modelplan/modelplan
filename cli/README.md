# modelplan — Go thin client

`modelplan connect --detected` offers detected tools in a pre-checked list with one
confirmation. `--json` previews without changes. `--privacy automatic|passive`
persists reader privacy; `MODELPLAN_READERS=passive|off` restricts it.
`modelplan disconnect <tool|--all>` revokes permission and deletes cached readings.
[Shared consent](../docs/cli-consent.md).

Audited standard CodexBar access is included in the checked group with Keychain
disabled and `cookieSource: off` in the generated helper config. Browser-session
tools stay in a separate unchecked advanced group;
`connect <tool> --browser-session` explains Safe Storage and the helper's cookie
cache before its own confirmation; only that provider gets `cookieSource: auto`.
Forget also clears that provider's cookie cache. Not-read/token-refresh and
API-key-only helper platforms are not offered.
Every `connect --json` is a preview; connecting starts no reader or refresh.
The config covers the complete effective helper registry and is checked after
normalization; all providers except the granted advanced target keep cookies Off.
A user-set Keychain disable remains in force and leaves cookie cleanup pending.

标准 CodexBar 路径须经审核并关闭钥匙串及 cookie 导入（`cookieSource: off`）；浏览器会话单列为高级未勾选组，
用 `connect <工具> --browser-session` 查看 Safe Storage 和 cookie 缓存说明后单独确认，只有该提供商使用 `cookieSource: auto`。
忘记读数也会按提供商清除 cookie 缓存；所有 `connect --json` 只预览，连接不启动读取器。
配置包含完整有效注册表并核对规范化结果；只有本次高级授权目标可用 Auto，其余均为 Off。
用户的钥匙串禁用设置不会被覆盖；清理受阻时保留待清理标记。

`modelplan connect --detected` 预勾选已检测工具，只确认一次；`--json` 仅预览。
`--privacy automatic|passive` 保存隐私级别，`MODELPLAN_READERS=passive|off` 进一步限制。
`disconnect <工具|--all>` 撤销授权并删除缓存读数。[共享授权](../docs/cli-consent.md)。

`modelplan detect [--json]` checks tool presence from the verified cached catalogue
(built-in fallback before publication support), without credentials, network calls
or tool launches. Detected does not mean signed in. [Detection contract](../docs/cli-detection.md).

`modelplan detect [--json]` 使用已核验的本地目录（尚未发布时使用内置回退）检测工具是否存在；
不读取凭据、不联网、不启动工具。检测到不代表已登录。[检测约定](../docs/cli-detection.md)。

Tool CLIs also work under a Finder/GUI PATH: discovery includes `~/.npm-global/bin`, `~/.volta/bin`, `~/.bun/bin` and nvm installations. A CLI with an `env node` shebang runs through a resolved Node runtime (Bun as a fallback). If the script exists but no runtime is found, the reason is `binary_found_but_runtime_missing`, with a next step to install Node.js or make it available beside the CLI. `desktop --json` reports native Claude consent and admission after a grant; on macOS an unset Keychain choice points to “Allow Keychain for Claude Code in Settings”.

Finder/GUI 最小 PATH 下也会查找 npm-global、Volta、Bun 和 nvm 安装；`env node` 脚本通过定位的 Node/Bun 运行。工具已找到但缺少运行时单独报告，并提示安装 Node.js 或在工具旁提供运行时。`desktop --json` 显示 Claude 原生授权及准入；macOS 钥匙串未选择时给出明确设置入口。

This is a read-only, anonymous, single static binary with no GUI. It reads the verified public publication, keeps the shared local cache (see [`../README.md`](../README.md)) and prints the hangar views in a terminal. The Claude Code and Codex plugins call it (their hooks run `advise --hook`), and the desktop menu-bar app will be built on it later. Install: `curl -fsSL https://raw.githubusercontent.com/modelplan/modelplan/main/install.sh | sh` (latest release, checksum-checked, into `~/.local/bin`).

```sh
cd cli
go test -race ./...
go build -o dist/modelplan ./cmd/modelplan

./dist/modelplan sync                 # verify and cache the current publication
./dist/modelplan lineup               # WHICH ENGINE for Anthropic and OpenAI
./dist/modelplan lineup --dev openai --json
./dist/modelplan publication --json --offline  # public recommendations only
./dist/modelplan effort opus          # ladder relative to ★ recommended
echo '{"model":{"id":"claude-opus-5-5"}}' | ./dist/modelplan statusline
./dist/modelplan statusline --harness codex --model gpt-6-astra --no-color
./dist/modelplan doctor
./dist/modelplan quota                # your own windows, read on this machine only
./dist/modelplan advise               # what is worth doing about them now
./dist/modelplan connect --detected         # standard detected tools; explicit consent
echo '{"model":{"id":"claude-opus-5-5"},"rate_limits":{"five_hour":{"used_percentage":39,"resets_at":2000000000}}}' \
  | ./dist/modelplan statusline --preview   # a sample line, nothing recorded
```

### Clean reset

`modelplan reset` lists every folder and file that holds ModelPlan's own state in the profile in force: settings, permissions, usage history, the file of pasted API keys, caches, the plugins' notices and, on macOS, the app's settings, logs, cache and preferences. It removes them only after you type `reset`, or with `--confirm`; without a terminal, or with `--json`, it only lists them. The next start is a first run, except for keys in the Mac app's Keychain (below). Two empty lock files stay in the settings folder, so a waiting reader or permission change cannot slip past the reset. A few lock files also stay in the data folder's `observed` folder, for the same reason: they guard the pace and effort notices, the advice state, the project labels and the background refresh, and hold no data. If a background refresh or another ModelPlan command is still working after about two seconds, the reset stops before it removes your data; run it again. There is no undo.

**Not removed: keys pasted in the app stay in the macOS Keychain.** The signed Mac app keeps the keys you paste for GLM Coding Plan and OpenCode Go in its own Keychain items. The command neither removes them nor looks for them, and says so before and after the removal. To remove them after the reset, open the signed app, go to **Subscriptions**, open the API key entry of each of the two, and choose **Remove** where it says that the Keychain holds a ModelPlan key.

Before it removes anything, the command reads ModelPlan's own key file (`reader-keys-v1.json`), which marks a key that the app holds. If there is such a mark, or on macOS if the file cannot be read, the reset ends as not complete: exit code 1, and `--json` status `incomplete_keychain_keys`. Without a mark a key can still be there, for example after an earlier reset removed the file, so on macOS the command never claims a complete reset: exit code 0, status `files_removed` (or `no_files` when there was nothing to remove) instead of `done` (or `first_run`). `keychainKeysMayRemain` is `true` in all of these cases on macOS.

It never removes other tools' files or sign-ins, the ModelPlan programs or the plugins. A link inside ModelPlan's folders is removed without following it; if one of the listed folders is itself a link, or if the folder in `MODELPLAN_CACHE` holds files ModelPlan does not write, it stops before removing anything. Quit the Mac app first. The login item and the notification permission stay with macOS. `MODELPLAN_PROFILE_ROOT` limits the reset to that profile.

`modelplan reset` 会先列出当前配置中 ModelPlan 自己的全部状态：设置、授权、用量记录、粘贴 API 密钥的文件、缓存、插件的提示记录，以及 macOS 应用的设置、日志、缓存和偏好。输入 `reset` 或加上 `--confirm` 后才删除；没有终端或使用 `--json` 时只列出。之后会像首次运行一样启动（Mac 应用钥匙串中的密钥除外，见下），无法撤销。设置文件夹中会留下两个空的锁文件，避免等待中的读取或授权更改绕过重置。数据文件夹的 `observed` 中也会留下几个锁文件，原因相同：它们保护节奏和强度提示、建议状态、项目名称和后台刷新，不含任何数据。如果约两秒后后台刷新或其他 ModelPlan 命令仍在运行，重置会在删除数据之前停止；请再运行一次。

**不会删除：在应用中粘贴的密钥会留在 macOS 钥匙串中。** 已签名的 Mac 应用把你为 GLM 编程套餐和 OpenCode Go 粘贴的密钥保存在它自己的钥匙串项目中。此命令不会删除也不会查找它们，并在删除前后都会说明。要移除它们，请在重置后打开已签名的应用，进入**订阅**，分别打开这两家的 API 密钥输入，在提示钥匙串里有 ModelPlan 保存的密钥时选择**移除**。

删除任何内容之前，命令会读取 ModelPlan 自己的密钥文件（`reader-keys-v1.json`），其中会标记由应用保管的密钥。如果有这样的标记，或在 macOS 上无法读取该文件，重置会以不完整结束：退出码为 1，`--json` 的状态为 `incomplete_keychain_keys`。没有标记时仍可能存在密钥（例如之前的重置已删除该文件），所以在 macOS 上命令不会声称完整重置：退出码为 0，状态为 `files_removed`（没有可删除内容时为 `no_files`），而不是 `done`（或 `first_run`）。在 macOS 上，这些情况下 `keychainKeysMayRemain` 都是 `true`。

它不会删除其他工具的文件或登录、ModelPlan 程序或插件。ModelPlan 文件夹里的链接只删除链接本身；如果列出的文件夹本身是链接，或 `MODELPLAN_CACHE` 指向的文件夹里有不属于 ModelPlan 的文件，则不删除任何内容并停止。请先退出 Mac 应用。登录项和通知权限由 macOS 保留。设置 `MODELPLAN_PROFILE_ROOT` 时只重置该配置。

### Shareable diagnostics

`modelplan diagnostics --share` prints a copy-safe JSON report for a bug report. It includes the CLI and app versions, OS version, consent-enabled reader scopes, and up to eight distinct fixed error codes observed in the last seven days. Enabled scopes reflect consent and compiled admission, not tool installation or whether a reader has run. The command reads bounded local ModelPlan state, does not start readers or access the network, and does not write files. It excludes account identifiers, emails, home paths, credentials and vendor messages. Review the report before pasting it into an issue.

The app version is `unknown` for a standalone CLI unless an enclosing app provides it with `--app-version`; it is read automatically from an enclosing app bundle when available. Unavailable or unrecognised versions are `unknown`. If consent cannot be read consistently, scopes and errors are omitted.


`modelplan doctor readers [--json]` prints a sanitised verification row for every compiled native quota reader, local-history adapter (`:history`) and Claude session projection (`:session`). It checks presence metadata, production admission and ModelPlan's cache only; it never opens tool credentials or sessions, makes requests, prompts or creates files. `consent` is `granted`, `none` or `denied` (the Claude rows report the recorded decision for their own scope, as `modelplan consent --json` does: a reader that is on by default shows `none` with `admitted=yes`); `admitted` is the current production permission, which privacy settings can restrict independently. `windows` counts unexpired quota windows (zero for history/session readers); `last` is the UTC age of the latest cached observation in whole seconds, or `unknown`. Beta flags remain unchanged. Output omits identifiers, paths, hashes, provider text and quota values, and ends with a safe-sharing message.

Native failures use `state=unavailable:reader_error:<code>` in both text and JSON. Codes are limited to `file_missing`, `file_unreadable`, `file_linked` (the file is reached through a link and is not read), `parse_error`, `schema_changed`, `http_401`, `http_403`, `http_429`, `http_5xx`, `network`, `timeout`, `runtime_missing`, `unsupported_login`, `not_signed_in` (Claude Code installed but signed out), `not_found` (the tool command was not found), `rpc_error` (the tool's background service answered with an error), `closed` (it closed before answering), `no_key` (no key or login in the tool; z.ai/GLM), `region_refused` (the configured address is a third-party relay, not an official host), `no_plan` (z.ai's quota service says the key has no Coding Plan; a state, not a server error), `codex_custom_provider` (Codex is set to Amazon Bedrock or another custom model provider, so there are no ChatGPT plan limits; read-only check of its `config.toml`), `team_unsupported` (a Grok team login, whose usage the billing endpoint does not report), `unsupported_client` (the provider retired this tool for the account: Google's consumer-tier Gemini CLI shutdown; use Antigravity), `option_rejected` (the installed tool rejected an option the reader passes, such as a kiro-cli without `--agent-engine`; update the tool), `login_expired` (ZCode's QR-code sign-in has ended or was rejected; sign in to ZCode again, ModelPlan never renews it), `consent_required` (ZCode's QR-code sign-in was found but its own consent, `zai.account_usage.saved_login`, is off), and `other`; no provider message, path or identifier is included. Desktop native connection reasons use the same codes, including a failed refresh that retains a last-good reading. Older generic failures report `other` until an explicit refresh captures a specific cause. Consent and Keychain next steps remain separate from reader failures. A failed state also prints `cause=<code>` (JSON `cause`) so the code is visible without parsing `state`. For `codex`, `doctor readers` lists the last 10 failures from its snapshot (JSON `failures`: `code`, `at`, `streakSeconds`; fixed codes and UTC times only), which survive later good reads; a failure older than six hours reports `stale`, never `reader_error`. In the desktop rows, the same words reach each row (`reason.code`) and account (`lastFailure.code`) as the row codes `not_found`, `rpc_error`, `closed`, `region_refused`, `codex_custom_provider`, `team_unsupported`, `no_plan`, `unsupported_client`, `option_rejected` (and `key_missing` for `no_key`). For a signed-out or missing Codex, Claude Code, Gemini CLI, Grok Build or Kiro, the row's `nextStep.hint` carries that tool's own sign-in or install command (`signInCommand`, `installCommand`, `installUrl`) for the app to offer as a copyable line; ModelPlan never runs it.

原生失败在文本和 JSON 中使用 `state=unavailable:reader_error:<code>`。错误码仅限文件缺失/不可读/经过链接而不读（`file_linked`）、JSON 解析/格式变化、HTTP 状态、网络、超时、运行时缺失、不支持的登录、找不到命令（`not_found`）、后台服务报错（`rpc_error`）、后台服务提前退出（`closed`）、没有密钥或登录（`no_key`）、第三方转发地址（`region_refused`）、密钥没有开通编程套餐（`no_plan`，z.ai 的额度服务如此回答，不是服务器错误）、Codex 使用其他模型服务商（`codex_custom_provider`）、团队版用量读不到（`team_unsupported`）、服务商已为此账户停用该工具（`unsupported_client`，如 Google 停止个人版 Gemini CLI，请改用 Antigravity）、已安装的工具不接受读取器使用的选项（`option_rejected`，如不支持 `--agent-engine` 的 kiro-cli，请更新该工具）、ZCode 扫码登录已失效或被拒绝（`login_expired`，请重新登录 ZCode，ModelPlan 从不续期）、找到了 ZCode 扫码登录但它自己的授权（`zai.account_usage.saved_login`）未开启（`consent_required`）和 `other` 等固定项，不含提供方消息、路径或个人标识。桌面原生连接原因使用相同代码，即使保留上次成功读数也能显示本次失败；旧缓存中的泛化失败显示 `other`，显式刷新后才能记录具体原因。授权及钥匙串下一步提示与读取失败分别保留。失败状态另外输出 `cause=<代码>`；`codex` 还会列出快照里最近 10 次失败（代码、UTC 时间、连续失败时长，不含任何文本），后来读取成功后仍保留；超过六小时的失败显示为 `stale`，不再显示 `reader_error`。未登录或未安装 Codex、Claude Code、Gemini CLI、Grok Build、Kiro 时，桌面行的 `nextStep.hint` 带上该工具自己的登录或安装命令，供应用显示复制按钮；ModelPlan 从不运行这些命令。

Use `modelplan doctor readers --refresh [--json]` on your own account to perform one foreground read per admitted provider, within existing request budgets, backoff and a five-minute minimum. Ordinary refreshes share these provider reservations, so faster session sweeps cannot trigger early quota reads. This is explicit interactive refresh even with `--json`, so an admitted Keychain reader may prompt. Nothing is uploaded; paste the output back to the coordinator for verification. `--offline` cannot be combined with `--refresh`.

`modelplan doctor readers [--json]` 为每个编译内置的原生额度读取器、本机历史适配器（`:history`）和 Claude 会话投影（`:session`）输出一行脱敏核验结果。仅检查存在性元数据、生产授权与 ModelPlan 缓存，不打开工具凭据或会话，不请求、不提示、不创建文件。`consent` 为 `granted`、`none` 或 `denied`（Claude 各行报告自身授权范围已记录的决定，与 `modelplan consent --json` 一致：默认开启而未作决定的读取器显示 `none` 且 `admitted=yes`）；`admitted` 表示当前生产权限，隐私设置可独立限制它。`windows` 为未过期额度窗口数（历史与会话为零）；`last` 为最新缓存观测距当前的 UTC 整秒数，未知时为 `unknown`。保留原有 beta 标记，不输出个人标识、路径、哈希、提供方文本或额度值，末尾提示可安全分享。

在自己的账号上运行 `modelplan doctor readers --refresh [--json]`，按生产授权为每个已准入提供方执行一次前台读取，遵守现有请求预算、退避和至少五分钟间隔。普通刷新共享这些提供方预约，因此更快的会话轮询不会提前读取额度。即使使用 `--json`，这也是显式交互刷新，已授权的钥匙串读取器可能弹窗。不上传任何内容；可将输出粘贴给协调者核验。`--offline` 不能与 `--refresh` 同用。

`modelplan doctor --share [--json]` prints a versioned, sanitised source/status report for an issue. It reads only bounded ModelPlan cache metadata, never starts readers or network requests, and creates no files. It excludes paths, hosts, raw errors, account/session/subscription identifiers, credential values and quota numbers. The report includes the sanitised `MODELPLAN_READERS` mode and keeps distinct cached failure/plan states, including denied, expired login, unsupported, estimated, stale, pay-as-you-go and organisation-managed; multiple accounts can contribute distinct states without exposing their aliases or refs. `cached` describes a local cache envelope, not a fresh provider reading or a live authentication check. Ordinary `doctor` output remains local and can contain paths; use `--share` for material you intend to paste.

`modelplan doctor --share [--json]` 输出可贴到 issue 的版本化、脱敏来源/状态报告。只读取有限大小的 ModelPlan 缓存元数据，不启动读取器、不联网、不创建文件；不输出路径、主机、原始错误、账号/会话/订阅标识、凭据或额度数字。报告包含脱敏后的 `MODELPLAN_READERS` 模式，区分拒绝授权、登录过期、不支持、估算、过期读数、按量计费和组织管理等缓存状态；多个账号的不同状态保留，但不输出别名或引用。`cached` 仅表示本机有缓存封装，不证明实时读数或登录状态。普通 `doctor` 仍可能包含本机路径，要分享时请使用 `--share`。

### Public publication JSON

`modelplan publication --json [--offline]` returns one versioned public-only object:

```json
{
  "schemaVersion": 1,
  "publicationId": "<verified manifest publicationId>",
  "publishedAt": "<manifest timestamp, or null when unknown>",
  "units": {
    "ability": "websiteAbility",
    "cost": "usdPerReferenceTask",
    "time": "taskTimeCrossModel"
  },
  "models": [],
  "lineups": [],
  "speedTiers": []
}
```

The arrays contain the verified client digest's published entries in publication order, without filtering or ranking. `models[]` retains `id`, `name`, `developerId`, `recommended`, `harnessIds` and `efforts[]` (`effort`, `label`, `ability`, `cost`, `time` and published basis metadata). `lineups[]` retains each developer's published `frontier`, members and steps; it is an array, unlike `lineup --json`'s developer-keyed object. `speedTiers[]` retains `harness`, `models[].modelId`, `models[].speed.{ratio,qualifier}`, `billing[]`, eligibility, caveats and sources. Ratios keep their `up-to`, `approximate` or `unstated` qualifier: they describe token generation, never measured speed or task time. Eligibility does not establish a local entitlement. Unknown numeric values and model IDs stay `null`; missing speed tiers yield `[]`. No scores, ratios or rankings are inferred.

The command reads no credentials, account data, quotas, sessions, local configuration or speed/history ledgers, and starts no account readers or background processes. Online it uses the same anonymous publication refresh as `models` and `lineup` (at most once per 10 minutes), retaining a verified last-good cache with a warning on stderr if refresh fails. `--offline` only re-verifies cached publication files: it makes no network requests and creates or changes no files. Missing or invalid cached data produces no JSON, a clear stderr error and exit code 3; `--json` is required (usage errors exit 2).

A native host can pair this object with `modelplan desktop --json --read-only`. Require `schemaVersion: 1`, compatible `units` and an exact match between this `publicationId` and `snapshot.publication.publicationId` before joining their models. Keep views blank on an unavailable or mismatched publication; refresh the personal snapshot after the publication changes. A valid publication can be older when offline or after a failed refresh; its ID and timestamp describe that publication, not the current clock.

`modelplan publication --json [--offline]` 仅返回经过校验的公开推荐：`schemaVersion: 1`、清单中的 `publicationId` / `publishedAt`、`units`、按发布顺序保留的 `models[]`、`lineups[]` 和 `speedTiers[]`。不读取凭据、账号、额度、会话、本地配置或速度/历史账本，不启动账号读取器或后台进程。在线沿用匿名刷新和已校验旧缓存；刷新失败在 stderr 提示。`--offline` 仅重新校验缓存，不联网、不创建或改写文件；无有效缓存时不输出 JSON，stderr 说明原因并退出 3。必须带 `--json`，用法错误退出 2。

未知数值和型号 ID 保留 `null`，缺失速度档位为 `[]`；保留 `up-to` / `approximate` / `unstated` 限定，不将生成速度当作任务时间或实测保证，也不把适用套餐当作本地权益。客户端不补分数、不推算排名。与个人快照拼接前，必须检查版本、单位，以及 `publicationId` 与 `snapshot.publication.publicationId` 完全一致；缺失或不匹配时保持空白，公开发布更新后应重新获取个人快照。

`modelplan windows --provider zai [--json]` reads the verified public cache only. Every series includes `next: {at, multiplier, status}` (or `null` when unavailable), retaining `now` and `changes`. The next scheduled change is shown even beyond the short multiplier horizon, using server-expanded calendar intervals and rule scopes verified against the same publication manifest. `sync` caches this optional supplement; an existing cache can be backfilled by `modelplan sync --force`. No recurring rule is expanded locally and billing's multiplier horizon is unchanged. A single schedule timezone is shown explicitly, for example `GLM-5.3: ×1 → Mon 14:00 CST ×3`; mixed-zone schedules use the local timezone. Missing, invalid or expired calendar data leaves the future unknown. When the CLI refuses a published calendar (too large as a file or once expanded, different from the publication, or unreadable), `windows` says which, in the chosen language, and `--json` adds `calendarRefusal: {reason, message}`.

`modelplan windows --provider zai [--json]` 只读经过校验的公开缓存。每个系列新增 `next: {at, multiplier, status}`（不可用时为 `null`），保留 `now` 和 `changes`。即使下一次变化超出短期倍率范围，也会使用同一发布清单校验的服务端日历展开区间及规则范围显示。`sync` 缓存这份可选补充；已有缓存可用 `modelplan sync --force` 补齐。不在本机展开周期规则，也不延长计费倍率的已验证期限。单一日历时区会明确显示，例如 `GLM-5.3: ×1 → Mon 14:00 CST ×3`；多时区系列使用本地时区。日历缺失、损坏或过期时，未来倍率保持未知。CLI 未采用已发布的日历时（文件或展开后过大、与发布清单不一致或无法读取），`windows` 会用所选语言说明原因，`--json` 增加 `calendarRefusal: {reason, message}`。

`advise` events: a window used up, tight (also early: half used and on pace to run out; or a recent burst that runs it out within three hours, with the time), reset soon with allowance left, an announced Codex reset, switch back after a reset (to the configuration in use before the hint, and Codex Fast off if it was turned on since), peak and off-peak rates, expiring cards and public resets. A tight window suggests a lower effort and, when there is one, a cheaper published model that scores at least as high (`alternative`). Multiples (×) are the published API cost of a reference task: they track plan usage roughly within one model and are only a guide across models.

A user-only `window_pace_warning` event appears when a window is at least 10 percentage points ahead of elapsed time **and** its last-24-hour quota rate runs it out before reset. It says when the quota runs out and when it resets, once per tool/window across text `advise`, hook user messages and the Claude Code status line, including after model/effort changes. Atomic claims in local `observed/pace-warning.json` prevent concurrent duplicate notices; they contain only hashed window keys and expiries. It never enters the model's task brief or hook context. The rate requires a fresh current reading and same-cycle observations at the 24-hour boundary. It averages those endpoints; continuous sampling is not required, and unobserved drops inside gaps cannot be detected. Missing boundary history, observed meter drops and a forecast lasting until reset are silent. The separate factual weekly run-out notice sent to the model has no 10-point lead requirement: it appears when the last-day forecast runs out before reset, whatever remains. Advice-state saves in `advise`, the status line, hooks and desktop retry a busy lock once; hooks use their remaining time budget. A failed save records only a fixed code in local `observed/advice-save-error.json`, or on stderr if that record cannot be written. This preserves the existing 45-minute burst warnings. Local quota snapshots retain sparse samples for 25 hours (two-minute samples in the recent hour, ten-minute samples earlier); no prompts, tokens or new account readers are involved, and nothing is uploaded. `MODELPLAN_HISTORY=off` disables the new day-rate warning and restores the previous short sample retention.

当窗口用量比已过时间比例至少高 10 个百分点，**且**最近 24 小时的额度消耗速度预计会在重置前耗尽时，会产生仅供用户查看的 `window_pace_warning`。提示预计用完及重置的时间；`advise` 文本、钩子用户消息与 Claude Code 状态栏按工具和窗口共享一次提示，更换型号或档位也不重复。本机 `observed/pace-warning.json` 用原子预约避免并发重复，仅存窗口键哈希与到期时间。绝不进入模型任务简报或钩子上下文。需要新鲜的当前读数与同一周期 24 小时边界处的读数，按这两个端点计算平均速度；不要求连续采样，采样空档中未被观察到的下降无法识别。边界历史不足、观察到额度读数下降或仍能撑到重置时不提示。发送给模型的独立每周耗尽事实提示不要求领先 10 个百分点：无论剩余多少，只要最近一天的预测会在重置前耗尽就会提示。`advise`、状态栏、钩子及桌面端保存建议状态时遇到锁繁忙会重试一次；钩子在剩余时间预算内重试。保存仍失败只会在本机 `observed/advice-save-error.json` 记录固定代码，无法写入时输出到标准错误。保留原有 45 分钟突发用量提醒。本机额度快照稀疏保留 25 小时样本（最近一小时每两分钟一次，更早每十分钟一次）；不涉及提问、token 或新增账号读取器，不上传。`MODELPLAN_HISTORY=off` 关闭新增日速率提醒，并恢复原来的短期采样保留。

`modelplan history` (`--json`) shows the local quota history: for each window cycle, how much was used by its last reading and how many points each model, effort and Fast setting spent (each rise goes to the configuration of the reading that saw it). It is recorded in `observed/cycles.json` whenever the status line, a plugin hook or `advise` runs, kept 28 days for five-hour cycles and 12 weeks for weekly ones, and never uploaded. Since CLI 0.5.27 the same readings also go into `observed/pace.json`, which keeps every counted reading, its gaps and drops, for the desktop snapshot's `paceHistory` (see [docs/personal-snapshot.md](../docs/personal-snapshot.md)). `MODELPLAN_HISTORY=off` stops both; deleting a file clears it. Each ledger keeps which readings fed each cycle in a small file beside it (`cycles-feeds.json`, `pace-feeds.json`), so a scoped Forget erases only that scope's cycles even after an older engine rewrote the ledger. `modelplan history --import [--days N]` (default 30, at most 371) reads older Claude Code and Codex logs into `observed/imported.json`: timestamps, model, effort, speed mode and token counts only, never prompts, replies, paths or ids; each tool needs its own history consent, rows carry `origin: "import"`, it stops at the live ledger's start so nothing is counted twice, and `modelplan history --remove-imported` deletes exactly them. Quota cycles are not reconstructed. C14 default-effort suggestions are off by default pending the owner's go-live (no earlier than 2026-11-07; no automatic activation). Explicit local opt-in (`modelplan history --effort-suggestion on` or `MODELPLAN_EFFORT_SUGGESTION=on`) permits at most one notice per rolling seven days in text history or the Claude Code status line, only within 24 hours after a weekly reset and after three comparable finished weeks. The adjacent effort and reference-cost ratio come from the verified publication. Hooks, desktop JSON and agent/plugin outputs never include the suggestion; JSON history stays a raw measurement feed. See [local effort suggestions](../docs/effort-suggestion.md) for thresholds, caveats and dismiss/off/on controls.

C14 本机默认档位建议默认关闭，等待所有者批准上线（最早 2026-11-07，不会到期自动启用）。可用 `modelplan history --effort-suggestion on` 或 `MODELPLAN_EFFORT_SUGGESTION=on` 明确在本机开启。三个可比较的周周期结束后，仅在周重置后的首 24 小时内通过历史文本或 Claude Code 状态栏提示，每滚动七天共享最多一次；相邻档位及参考成本比来自已验证的公开发布。建议绝不进入钩子输出、Agent 上下文、桌面 JSON 或插件输出；历史 JSON 保持原始记录格式。阈值、归因限制和 dismiss/off/on 控制见[本机档位建议](../docs/effort-suggestion.md)。

`modelplan desktop` prints the personal snapshot for the desktop app as JSON: each harness session's configuration against ★, the quota accounts, the advice events with their text and menu-bar form, and the measured speed. The format is in [docs/personal-snapshot.md](../docs/personal-snapshot.md). Its project ranking names projects by their folder (not their path) unless you turn that off: `modelplan project-labels off` deletes the stored names and keeps only opaque references, and the choice is kept. The names stay on this machine.

The same command, and `modelplan effort <model>` for one model, also show **your measured speed** per configuration (model, effort, speed mode) over the last 28 days: output tokens per second of generation, the median time to the first token, and the median turn time and output tokens per turn, each effort against ★ in standard mode (beside the published time multiple) and a speed mode's rate against the same effort in Standard (beside the published speed-up). The CLI reads them from the current Claude Code session's transcript (`transcript_path`, given to the status line and hooks) and the recent Codex rollouts: only timestamps, output token counts, model, effort and speed mode; never prompts, replies, tool input or output; no paths or ids are stored. A figure needs 5 samples. They are kept per day in `observed/speed.json`. Since CLI 0.5.27 the same readings also go into a second ledger, `observed/perf.json` (35 days, counted only from when it was created), behind the desktop snapshot's `perfStats[]` and `daily[]` (see [docs/personal-snapshot.md](../docs/personal-snapshot.md)). Since CLI 0.5.32 its days are also rolled up per day, source and model into `observed/daily-long.json` (371 days, below 1 MiB; only days, model names, output tokens and requests), behind `dailyLong[]`. `MODELPLAN_HISTORY=off` stops all three; deleting a file clears it. While recording is off the logs are not marked as read, so a later run with recording on can still pick up what was written meanwhile, within the usual read limits. `--json` adds `measured[]` (`source`, `model`, `effort`, `speed`, `days`, `requests`, `turns`, `outputTokensPerSecond`, `ttftSeconds`, `turnSeconds`, `turnOutputTokens`).

### Time-of-day billing windows

`modelplan windows [--provider ID] [--plan ID] [--model ID-or-name] [--region ID] [--json]` reads only the verified public cache; run `modelplan sync` first. It groups shared plan schedules, indents model overrides, labels tentative rates as unverified, and shows upcoming changes in the schedule's timezone (local time for mixed-zone schedules; UTC instants in JSON). Highest priority wins without stacking; conflicts, gaps and expired horizons are unknown.

`modelplan lineup <developer-id>` is equivalent to `--dev <developer-id>`. `modelplan plan` is a decision-view alias of `lineup`. Both preserve published verdicts and base API reference costs, and add the base cost × current time rate for explicitly declared matching plans. Record region where required with `modelplan declare <planId> [generation] --region <published-region-id>`; unknown required scope is never guessed. `--json` adds `billingContext`, including nullable `multiplierNow`, `effectiveCost`, and an optional `nextCheaperAt` within six hours. Text offers one cheaper-window hint. These values also reach the task-start brief as context only: waiting is an option and the user chooses any setting changes. Fast stays off unless the user changes it. Without a matching declared plan, the base costs remain and a footnote points to `modelplan windows`.

`modelplan windows` 只读已核验的公开缓存，不需要账号；先运行 `modelplan sync`。可按供应商、套餐、模型、地区筛选；共享时段合并、模型例外缩进，未核实倍率明确标记。文本使用日历时区（多时区系列使用本机时区），JSON 使用 UTC。重叠规则取最高优先级、不叠乘；冲突、空缺或超出发布时域均为未知。

`lineup <开发者 ID>` 等同于 `--dev`，`plan` 是同一决策视图的别名。两者保留公开排序和基础 API 参考成本，并为明确声明的匹配套餐显示「基础成本 × 当前时段倍率」；不是套餐额度预测。需要地区时用 `declare <planId> [generation] --region <公开地区 ID>` 明确记录。JSON 的 `billingContext` 和任务简报包含当前倍率及六小时内可选的低价时段；是否等待、换模型或改设置由用户决定。没有匹配套餐时保留基础成本，并提示查看 `windows`。

### Kimi Code plan-key quota

`modelplan connect kimi --region china` (default) or `--region international` opts into the undocumented compatibility `GET /coding/v1/usages` endpoint on `api.kimi.com` or `api.kimi.ai`. Only `KIMI_CODE_API_KEY` (or `--key-env NAME`) is read; no credential files, OAuth, cookies, inference or Moonshot balance. Connections disclose the variable/host and undocumented status; a missing key keeps quota unknown and sends nothing. The key is never printed or stored. Disconnect or `MODELPLAN_NATIVE=off` stops reads. Native cache/backoff and keyed-hash regional bindings apply. [Contract, privacy, limits and MIT source references](../docs/kimi-code-quota.md).

`modelplan connect kimi --region china` 或 `--region international` 显式启用未公开文档的兼容额度端点，分别仅调用 `api.kimi.com` / `api.kimi.ai`。只读取 `KIMI_CODE_API_KEY` 或 `--key-env NAME` 指定的环境变量，诊断披露变量名、主机与文档状态；未设置 key 不发送请求，额度保持未知。不读取凭据/OAuth/浏览器，不调用推理或 Moonshot 余额，key 不打印、不落盘。沿用原生缓存、退避和按地区区分的带密钥哈希身份。[详情](../docs/kimi-code-quota.md)。

### Other plans through CodexBar

`modelplan connect --detected` offers audited standard helper routes alongside native readers. Browser-session routes require `modelplan connect <tool> --browser-session` and their separate explanation/confirmation. Head providers use native readers with no automatic helper fallback. An unaudited, unknown-access or not-read route remains unsupported.

- **Consent and access class.** Helper use requires the current catalogue audit/class and the shared grant. Standard runs force `CODEXBAR_DISABLE_KEYCHAIN_ACCESS=1`; browser access is off until its explicit per-provider grant. Legacy `codexbar enable` settings alone cannot bypass these gates. `MODELPLAN_CODEXBAR=off` stops usage reads.
- **Credential handling.** ModelPlan reads only the helper's sanitised JSON. Standard helpers use their audited local login/read-only CLI route without refresh. Advanced browser routes may ask for Safe Storage and cache a session cookie in CodexBar's own Keychain item; Forget runs provider-scoped cookie cleanup. No browser discovery runs during detection or connect.
- **Pinned release.** The first run downloads the CodexBar CLI release pinned in `internal/quota/codexbar-pin.json`: about 14 MB on macOS and 53 MB on Linux. It is checked against the pinned SHA-256 and kept under the cache's `codexbar/` directory. `MODELPLAN_CODEXBAR=<path>` uses another copy, and one the user installed is used when there is no pinned copy. The `codexbar-pin` workflow proposes newer releases weekly, after a live check that their JSON still parses.
- **Runs in the background.** At most every 10 minutes (30 after every provider failed), one provider per call, with a 60 s limit each and English output. The cached reading (`observed/codexbar.json`) holds windows, reset times and the plan name only. Identities, account ids and error text naming local paths or addresses are dropped.
- **Shown, not hinted.** `quota` and the dashboards show these plans. They give no prompt hints in Claude Code or Codex, which do not draw on them.
- **Estimates are not quota.** CodexBar's OpenCode Go estimate from local history uses fixed denominators, so it is reported as `estimated` and not shown as a quota.

`advise --hook claude-code|codex` is the plugins' prompt hook: it reads the hook input from stdin and shows new hints to the user once (the hook's `systemMessage`; they never reach the model). The model gets a task-start brief with the published options on a thread's first prompt, and one line with the ladder of a model the thread was not briefed on. It also gets a factual line about the harness's own 5-hour and weekly windows, in `--lang` / `MODELPLAN_LANG` (English or Chinese), with at most one pace notice and one used-up notice per window cycle per thread. The weekly window: when its used share is at least twice the even share of the days begun since the reset (elapsed time rounded up to whole days; `Weekly quota: 35% used, day 1 of 7 begun (even share 14%); at the average pace so far it runs out in about 3 hours 20 minutes (resets in 6 days 14 hours).`), when 15% or less is left with more than a day to the reset, or when the recent forecast runs out more than a day before reset and the last three hours also ran faster than the pace needed to last until reset. The recent-pace notice uses the countdown from `quota --json`. The 5-hour window: when half is used and the recent rate (`runsOutInMinutes`) runs it out at least an hour before its reset (`5-hour quota: at the current pace it runs out in about 50 minutes, 2 hours 20 minutes before the reset (resets in 3 hours 10 minutes).`). Either window: when it is already used up (`Weekly quota is used up; it resets in 8 hours.`). Stale or missing readings and unreadable resets are silent. The same pace rule drives the user-only warning in the hook's `systemMessage` and the status line (`window_pace_warning`, `window_near_warning`), which share one claim per window cycle. With two windows, only the one that qualifies is named. The short quota line carries no advice, step, cheaper model or other plan, and no percentage left. Those comparisons are in `modelplan plan`, `effort` and `lineup`. `advise --hook` with a `SessionStart` input (sources `compact` and `resume`; the plugins' second hook) re-sends the quota facts the thread was sent while they still hold, as `SessionStart` `additionalContext`; it marks, refreshes and records nothing, and a plain session start says nothing. They only read local cached quota; they never wait on the network. Their per-thread state lives beside the brief state in `observed/advice.json`, with the same eight-day expiry and cleanup. The hook never fails the prompt; with no publication cached yet its existing brief sync waits up to 3.5 s, then goes on in the background. `MODELPLAN_TASK_BRIEF=off` turns off both the brief and these quota lines.

The Claude Code and Codex prompt hooks also tell the agent when quota has room to spare. The CLI sends one line in `additionalContext` for `reset_soon_with_surplus`, `announced_reset_with_surplus`, or a longer window that reset within the last six hours and has used at most half its elapsed share. The line names the window and gives the reset date, time and zone without a percentage. The agent may suggest a stronger model or higher effort and delegate independent work to more subagents. The user decides whether to switch. A public announcement is conditional on coverage and expires at its deadline. Only a reading from this account can confirm its reset. A short quota warning takes priority. Each session gets the line once per reason when it first applies, and again after compact or resume while it still applies. Missing or stale readings give no surplus line.

Example output (publication `23cd7308…`, release 0.18.9):

```text
WHICH ENGINE 选哪台 · Anthropic · 各模型都在 ★推荐档 · 成本以 Haiku 5.5 为 ×1
  Haiku 5.5 → Sonnet 5.5      能力 +8.3  成本 ×3.1
  Sonnet 5.5 → Opus 5.5       能力 +8.5  成本 ×1.9
  跳过：Fable 5.1、Opus 5（又贵又不更强）

  Opus 5.5           ★Med     能力  55.4 ████████████  成本 ×6.0   ▰▰▰▰▱  最强 最划算
  Fable 5.1          ★Med     能力  52.9 ███████████▌  成本 ×12    ▰▰▰▰▰  不如 Opus 5.5
  Sonnet 5.5         ★High    能力  46.9 ██████████▏   成本 ×3.1   ▰▰▰▱▱
  Opus 5             ★Med     能力  46.5 ██████████▏   成本 ×11    ▰▰▰▰▰  ≈ Sonnet 5.5 但更贵
  Haiku 5.5          ★XHigh   能力  38.6 ████████▍     成本 ×1.0   ▰▱▱▱▱  最省

▲ Opus 5 ★Med │ 能力 46.5 │ 成本 ×11 vs Haiku 5.5 │ ≈ Sonnet 5.5 但更贵
```

### Copilot monthly premium requests (opt-in)

`modelplan connect copilot` selects the native reader; `modelplan disconnect copilot` turns it off. The installed `copilot` executable is resolved on PATH, or by the absolute path in `MODELPLAN_COPILOT`. It runs `--headless --no-auto-update --stdio`, negotiates protocol 3 and calls server-scoped `account.getQuota` with empty parameters. It reuses Copilot-managed authentication, starts no session or inference, reads no credential file itself, and collects no identity. Credentials are never printed or stored by modelplan. Copilot itself owns its GitHub requests (normally `api.github.com`, with enterprise host selection owned by the runtime); modelplan makes no direct vendor HTTP request. `modelplan connections` / desktop connection diagnostics include this boundary.

Only `premium_interactions` becomes a monthly window. JSON adds `windows[].requests` with nullable `used` / `limit`, `unlimited` and an optional reason; text shows the counts. No entitlement is guessed from a plan name, missing fields, zero limits or unlimited entitlements. Counts expire at the supplied reset. Sanitized quota follows the existing 10-minute native cache, 30-minute error retry and 6-hour cache ceiling. `MODELPLAN_NATIVE=off` stops it. If the runtime is absent, signed out or incompatible, the reason points to the explicit compatibility fallback: `modelplan connect copilot --backend codexbar`. No bridge is silently enabled and modelplan never harvests GitHub tokens.

Wire/schema reference: [official Copilot SDK usage and billing](https://github.com/github/copilot-sdk/blob/538675843887643ce471c874a3a9870ebda3f6f4/docs/features/usage-and-billing.md). The wrapper and fixtures are independently written; no external implementation or new dependency is included. Live account acceptance and enterprise host behavior are unverified.


## Explicit standalone CLI updates

`modelplan update [--json]` updates only standalone or Skill-installed copies. Plugin cache copies (including symlinks) and App bundles are refused before any network/cache work; update those through their owner. No other command updates the executable.

The command refreshes/verifies the publication (with a last-verified-cache fallback on network failure), reads `client.data.cli.latest` and `cli.sha256["os/arch"]` from FEEDFIX's catalogue design, and downloads that exact release archive from GitHub Releases. It never asks GitHub for “latest”, accepts a download URL from metadata or guesses a missing platform checksum. Until the publication carries a supported pin, it reports unavailable and leaves the binary alone. Older/equal pins do not downgrade a newer CLI.

The archive must match its SHA-256 before bounded tar/ZIP extraction. Invalid checksums, unsafe archive entries, truncation, cancellation and failed staging keep the current executable. A successful replacement keeps the previous binary at `<executable>.previous`. A per-executable lock prevents overlapping updates; the updater never deletes the verified catalogue or reader/helper caches. Publication/download HTTP follows the CLI's one proxy policy: proxy variables first, then the macOS system proxy (`internal/netproxy`). `--offline` refuses without network or executable changes.

`modelplan update [--json]` 只更新独立或 Skill 安装的副本；插件缓存（包括符号链接）和 App 包内的副本在联网/访问缓存前拒绝，请通过其管理方更新。其他命令绝不更新可执行文件。仅从已校验发布中的 `cli.latest` 和按 `os/arch` 索引的 SHA-256 选择准确版本，不查 GitHub 的 latest API、不接受元数据 URL、不猜缺失校验值；发布尚无该字段时明确报告不可用。校验、归档、取消或暂存失败保留现有文件，成功后在 `.previous` 保留上一个副本，不删除已校验目录/读取器缓存。HTTP 继承 App 传入的代理；离线模式不更新。

## Layout

| Package | Role |
| --- | --- |
| `cmd/modelplan` | Commands, flags, exit codes: 0 ok, 1 error, 2 usage, 3 no verified data, 75 another sync running. |
| `internal/publication` | Read protocol: pointer + ETag → manifest → component, each sha256-verified. The last good publication is kept on any failure. |
| `internal/store` | Shared cache: atomic writes, `sync.lock`, pruning. |
| `internal/digest` | **The only place that maps publication fields.** It decodes the published `client.data` fields only; missing client returns an explicit error. |
| `internal/lineup` | Published lineup DTOs; the old reference algorithm is test-only and pinned to the shared golden fixture. |
| `internal/render` | Terminal visual language: ANSI 256 amber/gold, zh/en, honours `NO_COLOR`. |
| `internal/detach` | Background sync for the status line. |

Only the standard library is used. The module requires Go ≥ 1.24.

Statusline defaults to `--harness claude-code`. For Codex, pass `--harness codex` and its exact native model ID. IDs are resolved only through the publication's reviewed, harness-specific mappings; display names and family names are not fallback identities. `未核对型号` / `id not reviewed` means this incoming ID is not reviewed for that harness, even if the model itself is in the catalogue. Sync once after a mapping update; the statusline remains cache-only.

### Qwen Code local history (opt-in)

Run `modelplan usage qwen enable`, then `modelplan usage qwen [--json]`. Once enabled, existing local session history is read automatically. `modelplan usage qwen disable`, `MODELPLAN_QWEN=off` or `MODELPLAN_HISTORY=off` stops it. An absolute `MODELPLAN_QWEN_HOME` selects a different history root. No export step or cloud plan login is needed.

This reuses the [Gemini reader in PR #121](https://github.com/modelplan/modelplan/pull/121): one consent/HMAC store (`~/.config/modelplan/local-usage.json`), bounded discovery, safe file reads, message deduplication, unknown-preserving sums, local-day/model history, opaque session references and partial-coverage reporting. Gemini and Qwen opt-ins are independent. No Qwen executable, credentials/settings/OAuth files or network host are accessed. Prompts, replies, thoughts text, tool payloads and raw identifiers never enter output or storage. Only modelplan's own consent/HMAC file is written; source files and local history are never rewritten or cached.

Current Qwen writes `~/.qwen/projects/<project>/chats/<sessionId>.jsonl` records with `uuid`, `type: assistant`, `usageMetadata` and model/timestamp metadata. The reader also accepts Gemini-style Qwen snapshots/JSONL under `~/.qwen/tmp/*/chats/` and legacy `~/.qwen/*/chats/`. Reads stay within direct `chats` files (`*.jsonl`, legacy `session-*.json`), without arbitrary recursive scanning. Symlinks are refused. Limits match Gemini: 35 local days, 20,000 directory entries, 256 files, 8 MiB/file, 32 MiB read and 50,000 unique messages. Deleted/cloud-only/subdirectory histories cannot be reconstructed; incomplete/unsupported files produce partial coverage.

Native prompt/cached and candidate/thought counters retain their meanings and may overlap: do not add them. Missing/invalid counters and sums containing them stay `null` / `--`, including absent cache/thought fields. Copied/forked UUIDs count once; session totals, user/tool records, edits and rewinds do not invent extra usage or refunds. No remaining quota, subscription debit, API-price cost or generation speed is inferred. Connections disclose exact patterns, privacy and an empty host list. Desktop schema v1 adds Qwen to #121's `localUsage[]`; quota, speed and daily-ledger fields retain their meanings.

First-party source reviewed (Apache-2.0): [ChatRecord and recordAssistantTurn](https://github.com/QwenLM/qwen-code/blob/5a0be334326566bec502a0cfcaf35c11557247d3/packages/core/src/services/chatRecordingService.ts), [Storage.getProjectDir](https://github.com/QwenLM/qwen-code/blob/5a0be334326566bec502a0cfcaf35c11557247d3/packages/core/src/config/storage.ts). The implementation and fixtures are original Go/handwritten JSON; no Qwen code was copied. The record service's older tmp-path comment is superseded by its actual `getProjectDir()` call; the reader supports both layouts. Live installations and future schemas remain unverified.

Qwen Code 默认关闭。`modelplan usage qwen enable` 后自动读取本机已有聊天记录，`modelplan usage qwen --json` 查看；`disable`、`MODELPLAN_QWEN=off` 或 `MODELPLAN_HISTORY=off` 停止读取。可用绝对路径 `MODELPLAN_QWEN_HOME` 指定记录根目录，不需要手动导出或云账号。与 Gemini 共用 #121 的同意设置、带密钥哈希身份、安全扫描、去重、可空求和和时间/模型汇总，但独立启用。读取 `.qwen/projects/*/chats/*.jsonl` 及旧版 tmp/根目录布局，保留原生 token 定义，不叠加重叠计数。缺失为 `null`/`--`；只统计有界本机历史，不推断额度、费用或速度。凭据/设置/OAuth 不读取，不运行 Qwen 或联网；提问、回复、思考正文、工具内容与原始标识不输出或存储，不改写源文件。桌面仅新增 `localUsage` 的 Qwen 条目，不改变原有额度或速度字段。

#### Optional JSON exports

The existing `modelplan qwen-usage --export PATH` and `MODELPLAN_QWEN_USAGE_EXPORT` remain an independent optional view for Qwen's own aggregated JSON exports (`/stats export daily|monthly --format json`). A directory reads only `qwen-token-usage-*.json`, at most 64 files of 1 MiB each. It never enables session reads, calls a host, rewrites exports or merges them into session accounting. Re-exporting replaces the same calendar bucket; overlapping day/month exports stay separate. `qwenUsage` remains an optional snapshot field for this view only. Unset the variable to stop it. [Export contract](https://github.com/QwenLM/qwen-code/blob/5a0be334326566bec502a0cfcaf35c11557247d3/packages/core/src/services/tokenUsageService.ts).

原有 `qwen-usage --export PATH` 和 `MODELPLAN_QWEN_USAGE_EXPORT` 仅作为可选聚合导出视图保留，不是自动读取所必需，不会启用会话读取或把导出与会话重复相加。取消环境变量即可停止；可选快照字段 `qwenUsage` 仍只表示导出。

### Gemini CLI local history (opt-in)

Run `modelplan usage gemini enable`, then `modelplan usage gemini [--json]`. `modelplan usage gemini disable` stops reads; `MODELPLAN_GEMINI=off` and `MODELPLAN_HISTORY=off` also stop them. The choice and a random HMAC key are stored only in modelplan's `~/.config/modelplan/local-usage.json` (0600). No Gemini credential, settings, OAuth file or remote quota is read; no Gemini process or network request is started. `modelplan connections` discloses source paths and this boundary.

The source is `~/.gemini/tmp/*/chats/session-*.json` / `.jsonl`, plus legacy `~/.gemini/*/chats/` files; an absolute `MODELPLAN_GEMINI_HOME` overrides the root. Only Gemini message IDs, session/project IDs, timestamps, model names and token counters are selected. Prompts, replies, thoughts text and tool contents are never printed or stored. Session/message references are keyed hashes; raw IDs are never persisted. Antigravity directories and symlinks are excluded. Reads never rewrite a source file, and no token-history cache is created.

Output contains per-day/model rows and opaque session summaries for the last 35 local calendar days, including history predating modelplan setup. Each counter is nullable: missing/invalid output or other fields remain unknown, including aggregate sums containing an unknown field. Input includes cached prompt tokens; cached is a subset, output excludes thoughts, and the provider's total is preserved rather than recomputed. No subscription usage, invoice cost, generation timing or remaining quota is inferred.

JSON snapshots, JSONL full-message records and legacy `$set.messages` checkpoints are supported. Repeated IDs are counted once across resumed/copied histories; within a file, a later token-bearing record replaces its earlier version, and the newest file wins across copies. Conversation edits and rewinds do not refund observed usage. Deleted/cloud-only history is unavailable; future or invalid timestamps are excluded. Incomplete/malformed files are skipped until readable. Coverage says when results are partial: at most 20,000 directory entries, 256 files, 8 MiB per file, 32 MiB read, 50,000 unique messages per invocation. It is a bounded local view, never a complete account total.

`modelplan desktop --json` adds `localUsage[]` and Gemini connection diagnostics. Existing quota, speed and daily-ledger fields retain their meanings; local Gemini accounting is separate. `--read-only` writes nothing. [First-party session management](https://geminicli.com/docs/cli/session-management/) and [record types](https://github.com/google-gemini/gemini-cli/blob/cd1b45c2db0a5ea7b7fc3b67c1ba5879601d6005/packages/core/src/services/chatRecordingTypes.ts) establish the file/schema facts. The reader and synthetic fixtures are independently written, with no imported implementation or new dependency. Remote quota is deferred.

## Cursor native quota (opt-in) / Cursor 原生额度（可选）

`modelplan connect cursor` uses the editor SQLite sign-in read-only and private Cursor dashboard JSON. No refresh, copy, credential persistence, browser/keychain access or automatic backend fallback. Unsupported or expired credentials keep quota unknown. `modelplan connect cursor --backend codexbar` selects the existing bridge explicitly. [Paths, endpoints, privacy and limits](../docs/cursor-native-quota.md).

`modelplan connect cursor` 只读编辑器 SQLite 登录状态，访问未公开仪表盘接口，不刷新、复制或保存凭据，不读取浏览器和钥匙串。不支持或过期时额度未知；`--backend codexbar` 显式选择已有桥接。[路径、接口与限制](../docs/cursor-native-quota.md)。

## MiniMax plan quota (opt-in) / MiniMax 套餐额度（可选）

`modelplan connect minimax` reads only `MINIMAX_CODING_API_KEY` (or `--key-env NAME`). `--region international` (default) uses `api.minimax.io`; `--region china` uses `api.minimaxi.com`. Current Token Plan JSON is primary, with legacy JSON fallback on the same host for endpoint/auth rejection. No cross-region probing, browser/config/token-file reads, refresh, credential storage, balance or inference. Missing entitlement and unsupported values stay unknown. Connections/desktop disclose the selected variable, host and documentation status. [Method, privacy and limitations](../docs/minimax-quota.md).

`modelplan connect minimax` 仅读取 `MINIMAX_CODING_API_KEY` 或 `--key-env NAME` 指定变量。`--region international`（默认）/ `china` 分别调用国际/国内 API 主机，不跨地区尝试。优先读取 Token Plan JSON，仅在端点或授权拒绝时回退同主机旧接口。不读取浏览器或凭据文件，不刷新或保存 key，不调用余额、推理接口。缺失权益或无效值保持未知；诊断披露变量、主机及文档状态。[详情](../docs/minimax-quota.md)。

## Plugin installation for App Settings

`modelplan plugin install claude-code|codex [--json]` runs the documented marketplace-add and plugin-install commands through the host CLI when `claude` or `codex` is on PATH. It uses fixed argument arrays without a shell, inherits the App-provided environment (including any proxy variables), and stops if a step fails. The App obtains its one confirmation before invoking this explicit installation command. No quota readers, consent records or publication cache are touched.

When the host CLI is unavailable, it prints the commands and documentation link instead. `--offline` always prints a plan without executing anything; `--json` returns a versioned result (`installed`, `instructions`, `planned` or `failed`), routing host output to stderr so stdout remains valid JSON.

`modelplan plugin install claude-code|codex [--json]` 在 PATH 中存在 `claude` 或 `codex` 时，通过宿主 CLI 运行文档中的市场添加和插件安装命令。使用固定参数数组、不经过 shell，继承 App 传入的环境和代理；某一步失败就停止。App 在调用这个显式命令之前取得一次确认。不触碰额度读取器、授权记录或发布缓存。没有宿主 CLI 时打印命令和文档链接；`--offline` 只打印计划，`--json` 返回版本化结果，宿主输出转到 stderr，保持 stdout 为有效 JSON。

### Local usage doctor

Run `modelplan doctor usage [--json] [--show-ids]` to check every admitted
local usage reader on the machine over the last 30 days. The command reads
history locally through the production decoders and uses the verified cached
publication to resolve model IDs. It leaves history and caches unchanged and
makes no network requests.

Each provider has one row with `sessions_30d`, `model_ids`,
`unpublished_ids` and `result`. PASS means sessions were found and all IDs
are published, WARN means some IDs are unpublished, FAIL means the reader
could not complete or the publication was unavailable, and SKIP means no
admitted recent history. FAIL also covers Grok history that the local usage
read reports as partial, such as a turn Grok marks incomplete, and a recent
OpenCode record whose token counts cannot be read. Undated usage cannot
establish a recent session.
The exit status is 1 if any row is FAIL and 0 otherwise. JSON uses the same
columns. By default only counts and states are printed. Explicit
`--show-ids` adds the safe unpublished model IDs. Paths, accounts, project
names and session names are never printed.
