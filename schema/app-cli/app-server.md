# `modelplan app-server` protocol (v1 sketch, revision 3)

Status: interface frozen on 2026-10-29 with foundation v2. The executable binds the shared consent/read-state backend and the refresh, credential, installation and query adapters. Dedicated Go wire DTOs are the source of truth:

- field names;
- presence: `omitempty` means the field may be absent;
- nullability: a pointer may be null;
- enum sets and size limits.

The Swift types are generated from them. The numbers in "Flow control" are implementation choices and may change in review.

Related:
- design: [`docs/architecture/foundation-v2.md`](../../docs/architecture/foundation-v2.md);
- rows: [`rows-design.md`](rows-design.md).

## Transport

- JSON-RPC 2.0, one UTF-8 JSON object per `\n`-terminated line, on anonymous pipes for the child's stdin and stdout.
- stderr carries allow-listed log lines only and is never parsed.
- The app is the only client. The process exits when stdin closes, or after `shutdown`.
- Every request has a deadline and can be cancelled with `$/cancel { id }`.
- A response carries either `result` or `error`, never both.

The ordinary command accepts `--offline` and `--read-only`; these bind the shared
backend, refresh scheduler, credential broker and plugin installer. Unsupported
history kinds/providers return `history_unavailable`; available token histories
read the engine's sanitized cache only. An unreadable consent store yields a
degraded, readers-off backend until an explicit repair/reset and restart.

## Envelope

The session and the consent context travel in one place: a wrapper around every result, every server notification's params, and every error's `data`. DTOs do not repeat these fields.

| Message | Envelope |
|---|---|
| Results and notifications | `{ sessionId, storeEpoch, consentGeneration, scopes?, data }` |
| Errors | `sessionId`, and `storeEpoch` and `consentGeneration` when known, in `error.data` |
| App requests | No `sessionId`, except `initialize`: the pipe is the session |

- `consentGeneration` is the generation the content was produced or admitted under, within `storeEpoch`, the consent store's random epoch (it changes only when a damaged store is reset). The app orders consent by `(storeEpoch, consentGeneration)`.
- A rejected `consent/grant` uses the backend's authoritative stamp in `error.data`, independently of watcher delivery.
- `scopes` lists the consent scopes the content covers. It is set on results that carry private values: rows, history and cockpit.

Initialize:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"sessionId":"s-7f3a","protocolVersion":"1.0","appVersion":"0.6.0","capabilities":["rows","consent","credentials"]}}
{"jsonrpc":"2.0","id":1,"result":{"sessionId":"s-7f3a","storeEpoch":"e-91c2","consentGeneration":41,"data":{"protocolVersion":"1.0","serverVersion":"0.6.0","capabilities":["rows","consent","credentials","refresh","plugin_install"]}}}
```

Success with private values:

```json
{"jsonrpc":"2.0","id":7,"result":{"sessionId":"s-7f3a","storeEpoch":"e-91c2","consentGeneration":41,"scopes":["claude.local_history"],"data":{"items":[{"at":"2026-10-29T13:00:00Z","model":null,"tokens":1200,"window":null,"value":null}],"nextCursor":"c1.opaque"}}}
```

Error:

```json
{"jsonrpc":"2.0","id":8,"error":{"code":-32023,"message":"consent_changed","data":{"sessionId":"s-7f3a","storeEpoch":"e-91c2","consentGeneration":42}}}
```

Notification:

```json
{"jsonrpc":"2.0","method":"rows/changed","params":{"sessionId":"s-7f3a","storeEpoch":"e-91c2","consentGeneration":42,"scopes":["claude.local_history","codex.runtime_usage"],"data":{"sequence":18,"projection":{}}}}
```

## Sessions and ordering

- **Session id.** The app generates a random `sessionId` before it starts each child, and passes it in `initialize`. The app drops any message whose envelope carries another session.
- **Sequence.** `sequence` orders `rows/changed` within one session only. `rows/subscribe` returns the current projection with its `sequence`. The app then drops any notification in the same session whose sequence is lower or equal.
- **Generation floor.** The app keeps a committed consent-generation floor across sessions, and a new session never lowers it. The app drops any projection, query result or consent fact older than the floor.

## Hidden subscriptions

- `initialize.doNotRead` carries the list before the first automatic read; `reads/exclude` replaces it. A `refresh/request` sent after a list is handled after it. An engine that never received a list reads everything.
- A member id is the `subscriptionRef`, or `<row id>#<route>` for the only unverified account of a route.
- The scheduler starts no scheduled read and no refresh without `member` for a listed subscription. Such a scope is answered with `disabledReason: "withheld"`. A `member` refresh is the user's explicit choice and still runs. Local logs are still read.
- A list that arrives before the request to the provider is sent stops the read. A request that was already sent is not withdrawn.
- When a subscription leaves the list, the engine reads it at once, as a user's refresh: the provider's floor, back-off and `Retry-After` still apply. No new consent is needed.
- **One login per tool.** While the known account is hidden, the tool is not read, so the engine does not notice that another account signed in. **The new account appears after the hidden subscription is shown again.** A tool with separate profiles skips only the hidden ones.
- **No account in the rows.** The list is matched against the accounts in the rows. When a tool's rows name none (first read, a sign-in change seen locally, consent granted again, or a failed reading that aged out), one read finds out whose login it is. For a listed account it stops before the usage request and keeps only the `subscriptionRef`, so the row names the account without any value; the next read is withheld. [ADR 0002](../../docs/adr/0002-engine-owned-rows.md) lists what each tool needs for this.
- Rows are never filtered by the list.

## Flow control

- **Frames.**
  - The reader scans input incrementally. A line that passes 8 MiB with no terminator is rejected at once; the reader never buffers past the limit.
  - A bad or oversized frame is a protocol error, and the receiver ends the session. The app treats a bad frame from the server as a crash and restarts it under supervision.
  - Nothing is truncated.
- **Outbound classes.** There is one writer per direction, with two queues.
  - **Control**, always sent first: consent receipts, `consent/changed`, `credentials/request`, `engine/health` and errors. It is never coalesced or dropped while the connection is up.
  - **Data**: `rows/changed` and query results. `rows/changed` coalesces to the latest snapshot.
- **Caps.** Over a cap, a new request gets `busy` at once and is never queued.

  | Cap | Limit |
  |---|---|
  | In-flight app requests | 16 |
  | In-flight history or cockpit queries | 2 |
  | Open credential operations per provider | 1 |
  | Queued data messages | 64 |

  | Queued control messages | 256, or 4 MiB |
  | Write timeout for one frame | 10 s |

  - **Data queue full.** New query requests get `busy`, and `rows/changed` keeps only its latest snapshot. A query is admitted only while a result slot is reserved for it, so a query that has started always has room for its result.
  - **Control queue full, or write timeout.** The writer is stuck: the receiver has stopped reading. The server ends the session rather than drop a control message, and the app recovers by receipt replay and `consent/get` after the restart.
  - **Scheduling in the server.** Revoke, Forget, `$/cancel` and `credentials/result` are admitted ahead of queued queries and never get `busy`, up to the control limit.
  - **Acceptance.** The app stops reading. Two queries complete, a revoke arrives and health changes. The session ends within the write timeout, and after the restart the revoke receipt replays.
- **Disconnect.**
  - A receipt may be lost when the connection drops. After a restart, the app retries the same `requestId` and the stored receipt is replayed, or it calls `consent/get`.
  - A committed transaction is never undone by EOF or cancel.

## Versioning

- `protocolVersion` is `major.minor`.
- A different major is rejected with `protocol_mismatch`. The server exits, and the app does not restart it.
- A minor version adds methods, fields or enum values, announced in `capabilities`.
- The app decodes unknown enum values as `.unknown(String)` and ignores unknown fields.
- The app and its bundled engine ship together, so there is no multi-version negotiation beyond this.

## Methods

| Method | Direction | Purpose | Needed by |
|---|---|---|---|
| `initialize` | app → server | Handshake: `sessionId`, protocol version, capabilities | first candidate |
| `shutdown` | app → server | Flush and exit | first candidate |
| `rows/subscribe` | app → server | Current projection and sequence; starts `rows/changed` | first candidate |
| `rows/changed` | server → app | Full projection after a change (coalesced) | first candidate |
| `consent/get` | app → server | Per-scope consent facts | first candidate |
| `consent/grant` | app → server | Per-scope allow, deny and forget, plus Keychain decisions; idempotent by `requestId` | first candidate |
| `consent/changed` | server → app | Consent changed outside the app, for example from the CLI | first candidate |
| `credentials/request` | server → app | Ask the app to read a credential | first candidate |
| `credentials/result` | app → server | Outcome, and the token on success | first candidate |
| `refresh/request` | app → server | Ask for refreshes within the shared budget | first candidate |
| `system/signal` | app → server | One fact the app saw: `wake`, `network_lost` or `network_returned`, with its age `agoMs`. The engine alone decides what it means for reads. What happened before the engine started travels in `initialize.signals`. Capability `systemSignalsV1`. `unlock` (capability `credentialRecoveryV1`, #2157) is sent only here, after the handshake: an engine that does not know the kind refuses an `initialize` that names it. An unlock lets a credential read that failed as `temporarily_unavailable` run again early, once; it changes no provider budget | beta.6 (D791) |
| `reads/exclude` | app → server | The do-not-read list: `members`, the ids of the subscriptions hidden in the app. It replaces the earlier list and lasts for the session. See "Hidden subscriptions". Capability `readExclusionsV1` | #2672 |
| `plugin/install` | app → server | Same contract as `plugin install --json` | first candidate |
| `readerkey/set`, `readerkey/test`, `readerkey/remove`, `readerkey/status` | app → server | Manual key for GLM or OpenCode Go (D90). One `ReaderKeyParams` (`provider`, `region`, `key`), one `ReaderKeyResult` (`present`, `region`, one outcome word). The key travels only in set and test params, is stored in a 0600 file in the app support directory, is sent only to the official host of its region, and is never echoed. `inKeychain` says that the app holds the key instead of the file (P2-54). `refused` is true while the provider refuses the key saved now, also when another source supplies the reading; the key stays saved until it is replaced or removed (#2986). `unusable` is true beside it when the saved entry holds no key that can be sent, so no provider refused it (#4291). `savedGeneration` counts the recorded saves of this entry (0 without an entry or a count, absent when the record cannot be read): a client that lost the reply to a save compares it with the value before the save (#4292). `test` without a key tests the saved one: only while the key's own scope is allowed (otherwise `not_allowed`, and the key is neither read nor sent), and a key the app holds is asked for with `credentials/request` (`keychain_unavailable` when it cannot be read). Capability `reader_key` | first candidate |
| `readerkey/handoff`, `readerkey/moved`, `readerkey/kept` | app → server | For an app that keeps pasted keys in its own Keychain items (P2-54). `handoff` answers once per session with the file's key (`ReaderKeyHandoff`, an empty key when there is none), as a private reply under the key's own scope that a consent change before delivery turns into `consent_changed`; `moved` drops that exact key from the file after the app wrote the item, read it back and compared it; `kept` records a newly pasted key that is already in its item. `moved` and `kept` take no key and answer with `ReaderKeyResult`. From then on the engine asks with `credentials/request` for the key's own scope (`zai.account_usage.api_key`, `opencodego.account_usage.api_key`), never interactive. With `keySaveUnconfirmedV1` the app answers `save_unconfirmed` while it holds two keys and cannot tell which one the engine recorded; the row then says `key_save_unconfirmed` (#4292). Capability `readerKeyVaultV1`, which the client must declare | P2-54 |
| `history/import_start` | app → server | `{days 1..371, firstRun}`; starts the local usage-history import in the background and answers at once with its `HistoryImportStatus` (usually running; a fast run may already be done). `busy` while one runs. Capability `history_import_v1` | v1 (HIST-IMP-01) |
| `history/import_status` | app → server | `{}` → `HistoryImportStatus` (phase, files done/total, coverage, imported rows, first-run marker, and `revision`, which changes exactly when a run settles or imported history is removed, so a client refreshes imported-history views once per operation; older engines omit it). Read-only: reads `imported.json` only, never a log | v1 |
| `history/import_cancel` | app → server | `{}`; stops a running import before it writes anything, answers when it has stopped | v1 |
| `history/import_remove` | app → server | `{}`; deletes exactly the imported rows (`origin: "import"`), keeps the first-run marker; `busy` while running | v1 |
| `diagnostics/get` | app → server | Sanitized engine health and per-scope state codes | first candidate |
| `engine/health` | server → app | `ok`, `degraded` or `recovering`, with a code | first candidate |
| `history/query` | app → server | Paged history items for one scope; fenced, see below | cockpit |
| `cockpit/query` | app → server | Cockpit display data computed by Go; fenced, see below | cockpit |
| `unread/acknowledge` | app → server | Acknowledge the IDs captured when a reminder list opened, capability `unreadRecordsV1` | D667 |
| `publication/get` | app → server | Verified publication summary | cockpit |

## Unread quota records (D667)

An app that declares `unreadRecordsV1` receives `projection.unread.records` in
`rows/subscribe`, `rows/changed` and `cockpit/query`. The Widget and menu bar use
the rows projection. The Deck and Glance use the same set in the cockpit
projection. With the capability enabled, an empty set is `records: []`. Older
clients receive the projection without `unread`.

The first reminder press opens the list and retains its IDs. The second press
sends `{ "ids": [...] }` with that batch. The engine acknowledges only those IDs
that are still active. Records arriving while the list is open remain unread.
An expired or withdrawn record disappears without an acknowledgement. A
recurrence has a new ID, so replaying a batch cannot acknowledge it. Delivery and
acknowledgement use the current consent stamp. A stamp change discards the
session's reminder state. IDs are scoped to this engine process.

The feed covers admitted quota conditions on verified subscriptions and uses the
default Go quota thresholds until the display-policy work supplies configured
thresholds. The separate notice and update sources can add records without
changing the batch protocol.

## Sensitive queries

`history/query` and `cockpit/query` return private values, so:

- **Admission.** The engine admits the query under the current consent of every scope it touches.
- **Re-check.** After reading, it checks `(storeEpoch, generation)` again. If either moved, the answer is `consent_changed` with no items.
- **Envelope.** The result lists the scopes it covers and the epoch and generation it was admitted under.
- **Cursors.** A cursor is opaque. It is bound to the session, the scopes, the account reference, the store epoch and the generation, and a cursor from another epoch or an older generation returns `cursor_stale`.
- **App.** The `scopes` on a result tell what the content covers. They do not tell which scopes a consent change touched.
  - When any message arrives with a higher generation or a new store epoch, the app first clears **all** private views, derived caches and cockpit page values, and sends `CockpitBridge` a `clear`. Only then does it advance the floor. This applies to errors too.
  - The app then rebuilds the views only from results admitted under the new generation.
  - Acceptance: a Claude history page is open at g=41, and the CLI revokes Claude (g=42). A Codex result at g=42 arrives before `consent/changed`. The Claude page must be cleared when that result arrives.

### Cockpit display DTO

When `cockpitDetailsV1` is negotiated, `cockpit/query` may specify `redBelow`
as 10, 15, 20, 25, 30 or 40 (remaining percent). Omission defaults to 25;
other values, including 16 and explicit null, are invalid.

`cockpit/query` accepts an empty object. It returns `CockpitData` with the existing
`RowsProjection` in `projection` and a `subscriptions` array. Go groups verified
subscription references; each group contains `subscriptionRef` and an `accounts`
array of `{tool, account}` using stable tool IDs and the existing account display
DTO. Unknown bindings are not grouped. Context and covered scopes remain only in
the envelope. See [cockpit query](../../docs/cockpit-query.md) for its admission and
no-mutation contract, and the generated schema for exact field types.

## Type sketch (Go wire DTOs)

```go
// package appserver/wire — wire DTOs only. JSON tags are the contract.

type Envelope[T any] struct { // every result and server notification params
	SessionID         string   `json:"sessionId"`
	StoreEpoch        string   `json:"storeEpoch"`
	ConsentGeneration uint64   `json:"consentGeneration"`
	Scopes            []string `json:"scopes,omitempty"` // set on results with private values
	Data              T        `json:"data"`
}

type InitializeParams struct { // the only app request that carries sessionId
	SessionID       string   `json:"sessionId"`       // random, app-generated
	ProtocolVersion string   `json:"protocolVersion"` // "1.0"
	AppVersion      string   `json:"appVersion"`
	Capabilities    []string `json:"capabilities"`
	DoNotRead       *ReadExclusions `json:"doNotRead,omitempty"` // the subscriptions hidden in the app
}

type ReadExclusions struct { // also the params of reads/exclude
	Members []string `json:"members"` // at most 1000
}

type InitializeResult struct {
	ProtocolVersion string   `json:"protocolVersion"`
	ServerVersion   string   `json:"serverVersion"`
	Capabilities    []string `json:"capabilities"`
}

type RowsSnapshot struct { // rows/subscribe result and rows/changed data
	Sequence   uint64          `json:"sequence"`
	Projection rows.Projection `json:"projection"` // rowsVersion, rows (with route codes), rowsSummary; never filtered by app preferences
}

type ConsentScope struct {
	Scope          string  `json:"scope"`        // e.g. "gemini.account_usage.saved_login"
	Tool           string  `json:"tool"`
	Route          string  `json:"route"`        // "saved_login_api" | "runtime_rpc" | "local_log" | "api_key_api" | ...
	Detected       bool    `json:"detected"`
	Retired        bool    `json:"retired"`      // still listed, so it can be revoked
	State          string  `json:"state"`        // "allowed" | "denied" | "unset"
	DefaultCheck   bool    `json:"defaultCheck"` // first-run default for undecided users
	Keychain       *string `json:"keychain"`     // null when the scope needs no Keychain
	CleanupPending bool    `json:"cleanupPending"`
	Disabled       *string `json:"disabledReason,omitempty"` // e.g. "policy_pending" for a POST read awaiting approval
	HistoryKept    bool    `json:"historyKept,omitempty"`    // a stopped local_history path whose saved usage is still here
}

type ConsentFacts struct {
	Scopes []ConsentScope `json:"scopes"` // the generation is in the envelope
}

type ConsentGrantParams struct {
	RequestID        string            `json:"requestId"`       // replay is keyed by (storeEpoch, requestId)
	ExpectStoreEpoch string            `json:"expectStoreEpoch"` // a different epoch is rejected with consent_stale before any commit
	ExpectGeneration uint64            `json:"expectGeneration"`
	TextVersion      int               `json:"consentTextVersion"`
	Allow            []string          `json:"allow"`              // scope ids; subject to admission
	Deny             []string          `json:"deny"`               // revoke; always accepted for known or retired scopes
	StopHistory      []string          `json:"stopHistory,omitempty"` // stop reading local_history, retaining saved usage
	Forget           []string          `json:"forget,omitempty"`   // revoke, and erase history and identity records
	Keychain         map[string]string `json:"keychain,omitempty"` // scope -> "allow" | "deny"
	Partial          bool              `json:"partial,omitempty"`  // requires partialGrantV1; see "Partial grants"
}

type ConsentRefusal struct { // one tool a partial grant did not save
	Tool   string `json:"tool"`
	Reason string `json:"reason"` // "unknown_tool" | "unknown_scope" | "reader_unavailable" | "policy_pending" | "keychain_not_supported"
}

type ConsentReceipt struct {
	RequestID           string   `json:"requestId"`
	Committed           bool     `json:"committed"`
	CommittedGeneration *uint64  `json:"committedGeneration"` // set whenever Committed, also on cleanup_pending
	CleanupPending      []string `json:"cleanupPending,omitempty"`
	Code                string   `json:"code"` // "ok" | "cleanup_pending" | "stale_generation" | "stale_consent_text" | "rejected"
	Refused             []ConsentRefusal `json:"refused,omitempty"` // only for a partial grant
}

type CredentialRequest struct { // server -> app
	OperationID       string `json:"operationId"`
	Provider          string `json:"provider"` // "claude" in v1
	Scope             string `json:"scope"`
	Interactive       bool   `json:"interactive"` // true only after an explicit Settings action
}

type CredentialResult struct { // app -> server; the only message that may carry a token
	OperationID string     `json:"operationId"`
	Outcome     string     `json:"outcome"` // "ok" | "canceled" | "denied" | "not_found" | "interaction_required" | "timeout" | "error" | "login_expired" | "temporarily_unavailable" (only when both sides negotiated credentialRecoveryV1) | "save_unconfirmed" (only for a pasted key, when both sides negotiated keySaveUnconfirmedV1) | "removal_unfinished" (only for a pasted key, when both sides negotiated keyRemovalUnfinishedV1)
	AccessToken *string    `json:"accessToken,omitempty"` // only when Outcome == "ok"
	ExpiresAt   *time.Time `json:"expiresAt,omitempty"`
}

type RefreshRequestParams struct {
	Scopes []string       `json:"scopes,omitempty"` // legacy form: empty = all allowed scopes
	Member *RefreshMember `json:"member,omitempty"` // requires memberRefreshV1, mutually exclusive with scopes
}

type RefreshMember struct {
	RowID string `json:"rowId"`
	Route string `json:"route"`
	SubscriptionRef string `json:"subscriptionRef,omitempty"`
	AccountLocator string `json:"accountLocator,omitempty"`
}

type MemberRefreshResult struct {
	Outcome string `json:"outcome"` // started | deferred
	NotBefore *time.Time `json:"notBefore,omitempty"`
	Reason *string `json:"reason,omitempty"` // floor | backoff | budget | not_granted | offline
}

type RefreshScheduled struct { // result; deferral is a normal result, not an error
	Scope          string    `json:"scope"`
	At             time.Time `json:"at"`
	DisabledReason *string   `json:"disabledReason,omitempty"` // "cooldown" | "read_only" | "offline" | "policy_pending" | "withheld" | "budget_unknown" (the read limits cannot be read; nothing was queued)
}

type HistoryQueryParams struct {
	Kind   string `json:"kind"`             // "tokens" | "quota_cycles" | "sessions"
	Tool   string `json:"tool"`
	Ref    string `json:"ref,omitempty"`    // subscriptionRef or accountLocator
	Cursor string `json:"cursor,omitempty"` // opaque; bound to session, scopes, ref and generation
	Limit  int    `json:"limit"`            // 1..500
}

type HistoryItem struct { // new wire DTO; not an internal storage type
	At     time.Time `json:"at"`
	Model  *string   `json:"model"` // null when the model is unknown
	Tokens *int64    `json:"tokens"`
	Window *string   `json:"window"`
	Value  *float64  `json:"value"`
}

type HistoryPage struct {
	Items      []HistoryItem `json:"items"`
	NextCursor string        `json:"nextCursor,omitempty"`
}

type Diagnostics struct {
	ProtocolVersion string      `json:"protocolVersion"`
	ServerVersion   string      `json:"serverVersion"`
	UptimeSeconds   int64       `json:"uptimeSeconds"`
	Scopes          []ScopeDiag `json:"scopes"`
	LastErrorClass  string      `json:"lastErrorClass,omitempty"`
}

type ScopeDiag struct {
	Scope     string     `json:"scope"`
	State     rows.State `json:"state"`
	Code      rows.Code  `json:"code"`
	LastRead  *time.Time `json:"lastRead"`
	NextDueAt *time.Time `json:"nextDueAt"`
}
```

## Client surface (Swift, hand-written and thin)

```swift
// One store consumes the engine and fans out to the Dock, menu bar and Settings.
@MainActor public protocol EngineStore: AnyObject {
    var state: EngineState { get }              // rows, summary, consent facts, health, generation floor
    func start() async                          // spawn, handshake with a new sessionId, supervise
    func grant(_ request: ConsentGrantRequest) async throws -> ConsentReceipt   // raises the floor from any committed generation
    func refresh(_ scopes: [String]) async throws -> [RefreshScheduled]
    func history(_ query: HistoryQuery) async throws -> HistoryPage   // dropped if older than the floor
    func diagnostics() async throws -> Diagnostics
}

// Answers credentials/request; runs SecItemCopyMatching off the main thread; drops late callbacks by operationId.
public protocol CredentialAgent: Sendable {
    func handle(_ request: CredentialRequest) async -> CredentialResult
}
```

## Errors (JSON-RPC `error.code`)

| Code | Name | Meaning |
|---|---|---|
| -32010 | `protocol_mismatch` | The major version differs. The server exits and the app does not restart it |
| -32011 | `not_initialized` | A method was called before `initialize` |
| -32012 | `wrong_session` | The `sessionId` does not match the current session |
| -32013 | `busy` | Over an in-flight or queue cap, or a sensitive result could not acquire its publication lock within the bounded wait. Retry read-only requests later; no result was published |
| -32020 | `consent_stale` | `expectGeneration` is older than current. `error.data.consentGeneration` gives the current one |
| -32021 | `consent_rejected` | An `allow` for an unknown scope or a forbidden access class, or while readers are off. Also `cockpit/query` and `history/query` while no scope is allowed (readers off, or nothing allowed yet); nothing is read. For `cockpit/query` that is a normal empty state, not a failure. Deny and forget are never rejected for a known or retired scope |
| -32022 | `request_mismatch` | A known `requestId` arrived with a different payload |
| -32023 | `consent_changed` | The generation moved while a sensitive query ran. No items are returned |
| -32030 | `credential_rejected` | The result does not match an open operation, or has expired |
| -32050 | `history_unavailable` | The history store cannot be read. Rows are not affected |
| -32051 | `cursor_stale` | The cursor was issued under another session, scope set, reference or generation |
| -32099 | `internal` | Sanitized. Details only in `diagnostics/get` |

A committed `consent/grant` always returns a result with a `ConsentReceipt`, `cleanup_pending` included. It never returns an error.

### Partial grants

Without `partial`, one allowed scope that cannot be admitted refuses the whole grant with `consent_rejected`. An engine that advertises `partialGrantV1` accepts `partial: true` and then saves every other choice:

- The unit is the tool. When one allowed scope of a tool cannot be admitted, none of the grant's allowed scopes of that tool is recorded, nor their Keychain choices, and no credential is requested for it. Its earlier decisions stay as they were, a refusal included.
- `refused` names each such tool once with its reason. `deny` and `forget` always apply.
- With nothing left to save, the reply is a receipt with `committed: false` and code `rejected`. The store and its generation do not change.
- A stale epoch, generation or consent text, readers off, and a malformed request, which includes an extension scope named with other scopes, still refuse the whole grant.

## Invariants (tested)

1. **Row set.** With a valid consent and readers on, `rows` contains exactly the expected row set by stable id, never filtered by app preferences. There are no duplicates.
   - Each engine empty state (`readers_off`, `pending`, `no_consent`, empty) has its own `rowsSummary.state`.
   - "All hidden" is an app state and never appears here.
2. **Sequence.** Within a session, `sequence` strictly increases. Messages from another session are dropped.
3. **Generation floor.** The app's generation floor never decreases. Rows, query results and consent facts older than the floor are dropped.
4. **Token exposure.** A token appears only in `credentials/result.accessToken`. It never appears in any other message, log line, diagnostics field, error or the cockpit page.
5. **Credential matching.** A `credentials/result` whose operation or generation does not match an open request is rejected and never used.
6. **No background prompt.** `credentials/request` with `interactive: false` never causes a visible prompt.
7. **Budget.** No remote request happens outside the shared per-vendor budget.
8. **Query isolation.** A failing `history/query` or `cockpit/query` never changes the next `rows/changed`.
9. **Revoke and Forget are final.** After a revoke or Forget from any process, no value for that scope is cached, emitted or shown again. That includes a query result or cursor issued before the revoke.
10. **Tightening is always accepted.** Deny and forget succeed with readers off, for undetected and retired tools, and when no reader exists.
11. **No unbounded waits.** Control messages are never delayed behind data messages, and no request waits without bound: over a cap, it gets `busy`.


The real-executable checks are `go test ./internal/appserver/...` from `cli/`
(first-candidate commands, shared runtime budget/deferrals and lifecycle) and
`python3 -m unittest discover -s tools/u14/tests -p test_runner.py` (shared-store
revoke/reset, positive reading removal, query isolation/cursors/caps/cancellation,
recording-provider admission and stopped stdout). The U14 bundle records exact
source/binary/overlay hashes and outcomes. Native agent prompting and signed app
supervision require their own device evidence; Linux engine checks do not earn it.

### Cockpit public model data

For a client that negotiated `cockpitDetailsV1`, `details.publication` is an
optional verified-cache projection. It contains `contractVersion`,
`publicationId`, `publishedAt`, `source`, `truncated`, and `models`. Each
model carries `id`, `name`, `developerId`, `recommended`, and `efforts`; each
effort carries `effort`, `label`, `star`, nullable `ability`, `cost`, and `time`,
plus optional `multiplier` and `provisional`. Missing values stay absent or null;
no relative multiplier is calculated. The producer uses only current admitted
readings to select matching vendors, puts models with a current session first, then
keeps the verified publication model-array order, emits at most three models and sets
`truncated` when more match. The current publication does not contain a global
cross-vendor ranking.

### Public reset event capability

The server advertises `resetEvents` when the verified-publication source is
configured. A client must include that capability in `initialize` to receive
optional `resetEvents` on the shared rows projection in `rows/subscribe`,
`rows/changed`, or `cockpit/query`. An omitted field means the verified source
was unavailable; an empty array means the verified source had no eligible
records. Older clients never receive the field. This is a public announcement,
not evidence that any personal quota was reset; acknowledgement and notification
state belong to the App. The events come from the verified publication cache, and
the rows watcher picks up a new publication. After the first session starts, the
server keeps that cache current with the ordinary public publication sync, which
needs no consent and carries no account data; `--offline` and `--read-only` start
no fetch. The events themselves start no fetch, and queries read only the cache.

With `resetArrivalsV1` and `resetEvents`, a direct reset can carry optional
`arrivals` on the rows projection and in cockpit details. Each entry names the
local `subscriptionRef` and a `state` of `arrived`, `not_arrived` or `cannot_tell`.
Only `arrived` carries `arrivedAt`, the start of the new period. A missing array,
missing subscription or unknown state means `cannot_tell`. The public status
keeps its own meaning. Reset credits use their existing count rule. The engine
keeps the comparison in the local account snapshot and sends it only over stdio.

The server advertises `resetEventFallbackV1` when a fallback is configured (D559).
While the engine has no usable publication (the cache cannot be loaded or verified,
whatever its timestamps say; a fresh cache waits for its first sync's outcome), its last successful check is older than 2 hours, or its last
sync failed, the engine reads AIhot's public reset feeds
(`https://aihot.news/api/v1/{codex,antigravity,claude,grok-bot}-resets/recent`, mapped to the
codex, antigravity (Gemini on Antigravity included), claude and grok rows, and only for rows the user has).
Requests are anonymous GETs with no credentials or user data, conditional (If-None-Match, 304 handled),
at most once per 15 minutes per feed, with backoff on errors, 429 and 5xx (capped at 2 hours; a longer Retry-After is honoured in full), a
one-hour stop on every feed after AIhot's 566/567 block, and none with `--offline` or `--read-only`.
Reported events join `resetEvents` with `source.kind` `"aihot-fallback"`, a report ModelPlan has not
confirmed, keeping AIhot's canonical page and the original post as typed links. Only clients that declare
the capability receive them. The publication always wins: an event with the same id, or one published no
later than the publication, is not added. A record observed on AIhot keeps AIhot's id in the
publication too, even when the publication adds an instant (`at`), so the id the client notifies on
never changes when the publication takes over. A negotiated empty list is `[]`, never `null`.
The Swift app does not declare the capability yet (its UI follow-up will), so it receives no
fallback event.

The server also advertises `resetEventLinksV1` when the publication source is
configured. Clients independently declare it to receive `source.links` on reset
events in snapshots, change notifications and cockpit details. Without it,
events are unchanged except that `links` is omitted. Links are derived only
from the verified record's `url` and `observationUrl`: an HTTPS AIhot page,
an X or Twitter status post, or a page on an exact approved official host.
All queries (including empty queries), fragments, userinfo, encoded paths and
personal or account-like paths are rejected. AIhot paths are single reset article
slugs; official paths must be public incident, documentation, article, news,
research, blog, update or release paths. An official citation is admitted
independently of the original-post slot; a missing original is never substituted. A rejected link does not remove the
event. Free-form scope remains row-wide; unsupported confirmation references
are dropped, and the drop count remains internal.

A published schedule with `precision: "deadline"` may have identical `from`
and `through` timestamps. It represents a point deadline, not an interval or
a personal quota reset; the event expires at that timestamp. Other schedule
precisions require `through` strictly after `from`, and reversed ranges are
invalid for every precision.


A client declares `memberRefreshV1` before using the member form. It supplies
an existing row ID, route and account locator and/or verified subscription
reference from the current rows. The server matches exactly one member, checks
the current consent fence, narrows managed readers to the verified profile and
rechecks the provider-wide budget at execution. Unbound or ambiguous members
are deferred with `not_granted`. A deferred `budget` without `notBefore`
means the deadline cannot be established safely. Legacy scope refresh remains
unchanged. The member result is an object rather than the legacy result array.

With this capability, each row and account with a granted live scope has a
`refreshNotBefore` property even when its data is fresh. A timestamp is a
lower bound, including a stable past timestamp when the reader is already due;
`null` means the deadline or member binding is unknown. The timestamp is not
permission to bypass the server's admission, in-flight or budget checks.

### Publication cache status

Clients that negotiate `cockpitPublicationStateV1` receive optional
`publicationState` in rows and cockpit projections and cockpit details.
`current` and `stale` describe a verified cached revision (stale means no
successful pointer check within 48 hours). `absent` means there is no cached
revision, and `rejected` means the cache could not be read or verified. A rejected
cache supplies no publication models, prices or official reset events. Independent
fallback observations retain their own provenance. The cockpit's publication,
models, prices, reset events and calendar are derived from the same captured
revision. The on-disk state, manifest and content-addressed object formats are
unchanged. Older clients receive the existing projection without this field.
