<!-- SPDX-License-Identifier: MIT -->
# Shared reader consent

`modelplan connect --detected` uses the same offline presence report as
[`modelplan detect`](cli-detection.md). Standard tools start checked. Enter keeps the
checked list; comma-separated numbers choose a subset; `none` means Not now.
One final `y` confirmation records the selection. EOF, invalid input or declining
enables nothing. The command starts no reader, download or background work.
`--json` reports proposed choices, access lines, beta flags, consent text and
text version without prompting or writing.

Every reader is ModelPlan's own: it uses the tool's own sign-in, the tool's own
CLI or runtime, or a key you configured. No helper program runs. Publications may
still carry a `codexbar: {audited, accessClass}` field; it grants nothing.
Detection never scans browser profiles or stores.

A selection that an earlier version read through the CodexBar helper counts as not
connected (#2539). Reading the consent file drops it: a refusal stays recorded,
and an allowed selection is removed, so that tool waits for a new explicit grant
to the native reader. A stored helper selection grants nothing. For GLM (Z.ai),
whose ZCode key is otherwise read by default, a helper selection in
`connections.json` or the old `codexbar.json` with no recorded GLM decision keeps
GLM waiting for consent. Disconnect and Forget still remove that tool's rows from
the helper's cached readings, and reset also removes the downloaded helper.

Every confirmation and preview names destination hosts and the selected native
region/key-variable name, never the key value. Existing native region choices
are shown and retained by the detected-tool chooser. Native host capabilities
come from the compiled reader. Unknown destinations remain unavailable until FEEDFIX
supplies their capability metadata; no destination is guessed. Host labels are
display metadata, never instructions to send a credential to a remote URL.
Legacy `connect <provider>` uses the same preview/confirmation contract and
starts no refresh or detached work. `connect --json` never saves a grant.

Consent explains the shared App/plugin/CLI grant, existing sign-in, credentials
sent only to their provider and never stored by ModelPlan, and possible macOS
Keychain prompts. Detection proves neither sign-in nor a subscription. Permission does
not imply a reader has shipped; unsupported readers stay unavailable until
FEEDFIX implements them.

`--privacy automatic|passive` persists the choice. Automatic permits the selected
reader after consent. Passive permits credential-free local/session or tool
runtime reads and explicitly configured keys; it blocks automatic tool credential
and Keychain import. `MODELPLAN_READERS=passive` further
restricts the persisted choice; `MODELPLAN_READERS=off` stops personal readers.
Presence detection and public data are unaffected: the publication carries no
account data, so the app fetches it without a grant. Unknown nonempty overrides
fail closed. Existing explicit native connections remain available until revoked.
Catalogue consent never silently broadens them.

`~/.config/modelplan/consent.json` uses schema 2 (mode 0600). Grants are
recorded by stable read scope, such as `claude.local_history` and
`claude.account_usage.saved_login`. Go constants live in
`cli/internal/consent/scopes.go`. Tool records retain route metadata for legacy
CLI entry points; they never extend a scope grant. Environment-only keys are
unchecked until explicitly selected. Passive mode and source denials remain vetoes.

The first v2 reader migrates schema 1 under the consent lock, preserves the
original bytes in `consent.v1.bak`, and maps only the read paths the old grant
provably covered. It retains denials, privacy, generation, pending erasure,
request hashes and receipt results. Backup files never supply runtime permission.
Schema-1 binaries reject schema 2, report readers off, and refuse mutations.
All copies that need readers must update together.

A random `storeEpoch` identifies the store. Generations are ordered only within
that epoch. Every publication compares the full epoch/generation pair while
holding the store lock, including the short cache commit. A reset at the same
numeric generation cannot admit an old result. Load failures keep readers off
and never overwrite the file. After explicit confirmation,
`modelplan consent reset confirmed --json` preserves damaged bytes and creates
an empty store with a new epoch and generation 1. Every permission must be given
again; old configuration cannot restore defaults. After a confirmed reset no
scope is granted automatically, also after setup has been answered again: newly
found tools are asked for.

For new clients, `modelplan consent init --json` establishes the epoch before a
mutation; ordinary `consent --json` remains read-only on a fresh home and returns
an empty epoch until initialization. Migration is the exception to read-only
loading. Mutation requests carry `expectStoreEpoch` and `expectGeneration`.
Readback includes per-scope facts alongside legacy tool rows. The CLI accepts
scope IDs in `allow`, `deny` and `forget`; only allow requires a detected,
admitted reader. Deny and Forget accept retired scopes and readers-off mode.
Deny erases that scope's readings and keeps its denial and request budgets.
Forget also erases its derived history and identity records. Independent key and
saved-login readings keep separate cleanup paths.

Receipts use explicit `(storeEpoch, requestId)` keys. Repeating the same request
returns the original result; changing its payload is rejected. Epoch validation
runs before receipt lookup. Permissions and receipts share one locked atomic
replacement and the 256 KiB file bound. Interrupted cleanup stays durable and
is retried on initialization or `modelplan consent cleanup --json`; retrying
cleanup does not change generation or rewrite the original client receipt.

The engine integration API is `consent.EnsureStore`, `consent.Capture` (or
`NewAdmission`), `Admission.Fence`, `Admission.ScopeFacts`, `consent.ApplyGrant`,
`consent.RetryCleanup` and `consent.Publish`. `ApplyGrant` takes compiled
admission and scoped erasure hooks. `quota.EraseScope` is the production cleanup
hook and preserves shared request budgets. `GrantReceipt.Replayed` is internal
metadata so an engine never repeats a credential operation after receipt replay.
An explicit Keychain grant starts one interactive credential operation; any
remote quota request still passes the normal shared five-minute budget.

Retained private captures carry an `admission` stamp: store epoch, generation,
and scope. The store keeps `revokeWatermarks`, keyed by exact scope; each number
is ordered within that store's epoch. Deny and Forget advance that scope's
watermark in the same permission commit. Readback accepts a retained value only
from the current epoch and newer than its scope's watermark. Regrant never
renews an old value's stamp. Missing stamps are rejected once a consent store
exists; migration therefore requires a fresh read of previously unbound caches.
Aggregate, typed last-good, managed, status-line and local-history captures keep
this provenance, independently of attempt metadata and request deadlines.

Codex session-log projection uses `codex.local_history`; its account/runtime
cache uses `codex.runtime_usage`. Denying either scope does not deny the other.

The first consent save is the durable commit point. If cleanup or persistence
of its final status fails, the API returns that committed recovery receipt,
including its epoch and generation, `code: cleanup_pending`, and a separate
bounded `cleanupError`. It never replaces the receipt with a permission error
and never returns an unpersisted optimistic result. The CLI's legacy tool
receipt adds the same commit metadata. Pre-commit failures remain errors.
History deletion parses the exact tool component before the 64-hex profile
suffix, so a hyphenated neighboring tool is preserved.


`State.KeychainStatus` is shared by API readback and production admission.
Existing native Claude `connect` grants implicitly permit Keychain and read back
as `allowed`; the same saved permission is `denied` under Passive/Off. Only
native Claude uses this consent capability. The API rejects explicit choices
for other routes with `keychain_not_supported` and reports their unused state
as `unset`, including old API records that had stored an ineffective choice.
New API grants start unset; omission preserves an existing implicit grant.

Catalogue routing cannot grant consent. `preferred: off` stops new reads, and
`minCli` gates admission after consent. FEEDFIX retains routing/reader
implementation ownership. Shared refresh functions add framework
admission/publication guards; provider HTTP/auth implementations remain untouched.
`quota.Paths` supplies the invocation version and permitted reports carry a
non-JSON generation for downstream cache writers. Beta is catalogue metadata and
fixtures cannot clear it.

`modelplan disconnect <tool>` or `--all` captures any old cookie-cleanup marker from the
current records inside the revocation transaction, then disables legacy connections
and removes only that tool's ModelPlan-owned readings. It filters reading
snapshots, cycles/pace, tagged speed/performance history and keeps other tools and
attempt gates. ZCode/OpenCode's stored `zcode`/`opencode` source aliases map to
their `zai`/`opencodego` consent IDs. Owner-tool logs and credentials are never deleted. Reader/cache
locks prevent cleanup racing writers. If busy, revocation remains saved and the
command reports cleanup failure; retry disconnect to finish deletion. FEEDFIX's
future router must use generation checks and cancellation/purge hooks for new
cache formats. Rollback never resets grants, denials or provider call budgets.

A record written by an earlier version may carry a browser-session marker: the
removed helper cached a session cookie in its own Keychain item. ModelPlan cannot
clear that item any more. Disconnect or Forget revokes the permission and removes
ModelPlan's readings for the tool, then reports the cleanup as incomplete and
keeps the marker; remove the item yourself in Keychain Access. That tool then stays
cleanup-pending: ModelPlan does not read it again, even after a new grant. `disconnect` stops
erasing at such a tool after revoking every selected permission; run
`modelplan consent cleanup --json` to erase the remaining tools' readings.

A foreground `quota` call hints once for newly detected tools, pointing to
`modelplan connect --detected`. Previously granted, refused or revoked tools are
never hinted again. JSON stays clean; detection/JSON previews do not mark hints
seen. No tool or credential data is uploaded.

`modelplan connect --detected` 默认勾选检测到的工具，选择后只确认一次；`--json`
仅预览，不写入或运行读取器。授权在 App、插件及 CLI 副本间共享并记录文本版本。
`--privacy automatic|passive` 保存隐私级别；`MODELPLAN_READERS=passive|off` 进一步限制。
Passive 禁止自动导入工具凭据/钥匙串，Off 停止个人读取器。钥匙串拒绝不会自动重试。
`disconnect <工具|--all>` 先撤销授权，再删除该工具的 ModelPlan 缓存读数；保留其他工具、
调用间隔记录和原工具文件。新工具只提示一行；目录停用和不兼容 `minCli` 都不能越过本机授权。

所有读取器都是 ModelPlan 自己的：使用工具自身的登录、工具自身的命令行或运行时，或你配置的 key，
不运行任何辅助程序。旧版本经 CodexBar 辅助程序读取的选择视为未连接（#2539）：读取授权文件时丢弃该
选择，拒绝记录保留；原先允许的记录被删除，须重新明确授权原生读取器后才读取。存下的辅助程序选择
不授予任何权限。GLM（Z.ai）的 ZCode key 原本默认读取：若 `connections.json` 或旧的 `codexbar.json`
里存有辅助程序的 GLM 选择而没有任何 GLM 授权记录，GLM 须先授权。断开和忘记仍会删除辅助程序缓存
读数中该工具的条目，重置还会删除已下载的辅助程序。
旧记录可能带有浏览器会话标记：辅助程序把会话 cookie 缓存在它自己的钥匙串条目里，ModelPlan 已无法清除。
断开或忘记会撤销授权并删除该工具的读数，然后报告清理未完成并保留标记，请在“钥匙串访问”中自行删除。此后该工具保持待清理状态：即使重新授权，ModelPlan 也不再读取它。
`disconnect` 撤销所有选中的授权后，删除到这类工具即停止；运行 `modelplan consent cleanup --json`
删除其余工具的读数。确认前列出接收凭据的主机和所选地区；JSON 只预览，连接不触发读取或后台工作。

Schema 2 按读取范围保存授权，并在同一个锁内比较 `storeEpoch` 与 generation。
迁移仅保留旧授权确实覆盖的范围，同时保留拒绝、隐私模式、回执及待清理记录；原文件保存为
`consent.v1.bak`，备份不参与授权判断。旧版 CLI 拒绝 schema 2，不能继续读写授权。
新客户端先用 `consent init --json` 建立 epoch，变更时携带 `expectStoreEpoch`。
`deny` 撤销并删除该范围的读数，`forget` 额外删除派生历史及身份记录；两者均保留调用预算，
即使读取器关闭或工具已退役也可执行。损坏文件不自动覆盖；明确确认后的
`consent reset confirmed --json` 创建新 epoch，所有授权均需重新确认。
确认重置后，即使已重新完成设置，也不会自动授予任何范围；新检测到的工具都会先征求授权。
钥匙串确认只触发一次交互式凭据操作，远程请求仍遵守共享的五分钟预算。

保留的读数携带 epoch、generation 和 scope；授权存储为每个范围保存撤销水位。
撤销或 Forget 后，旧水位及旧 epoch 的读数即使重新授权也不会再次显示；必须重新读取，
且原调用预算仍保留。Codex 本机日志与运行时账户按两个独立范围投影。
首次保存完成即表示变更已提交；后续清理状态保存失败仍返回带 epoch/generation 的已提交回执，
并以独立的 `cleanupError` 说明清理未完成。历史清理精确匹配工具名，不删除相邻工具的缓存。
