# Claude Code account reader (beta)

The native reader uses Claude Code's saved OAuth login for read-only account quota.
It needs no ModelPlan status line or plugin. It never refreshes, rewrites, moves or
copies Claude credentials, runs Claude, reads browser data or calls inference.
Expired or rejected credentials give one next step: **Open Claude Code to refresh**.

CLIJIT supplies `quota.Paths.ReaderAccess` from its shared consent record; a missing
grant permits no tool-file, Keychain or network access. Legacy connection settings
alone do not grant access. The consent line is: “Read Claude Code's saved login to
show usage. The credential is sent to Anthropic to authenticate. macOS may ask
you to allow Keychain access.” `MODELPLAN_READERS=passive|off` suspends collection.
The proxy policy is on the default transport (`cli/internal/netproxy`); the reader
preserves that transport and refuses redirects. CLIJIT owns command/consent wiring.

## Local sources and identity

An admitted profile uses `~/.claude/.credentials.json`, or
`$CLAUDE_CONFIG_DIR/.credentials.json`. Only the `claudeAiOauth` access token,
expiry, scopes and plan type are consumed; no refresh operation exists. API keys,
auth helpers, cloud logins and alternate API hosts are unavailable without a
request. A malformed/expired file never falls back to another account's Keychain
item. Multiple locally admitted profiles are visited in rotation, sharing one
provider-wide budget. Custom-directory Keychain derivation is unsupported.

If the default profile has no credential file, a separate Keychain grant permits
`/usr/bin/security find-generic-password -s Claude Code-credentials -w`. The item
name is fixed. Background reads require a prior grant and run with a **two-second
deadline**. A timeout kills and reaps the process, records
`keychain-confirmation-needed`, and suspends background Keychain calls. Deny records
`denied` and also suspends them. Both states persist across processes and retain
the last good reading and capture age. Their sole next step is **Allow in Settings**.
Only an explicit Settings/App refresh or CLI action can request an interactive
read with a longer deadline; success clears the blocked state. A timer, resume or
JSON read can never make an interactive request. Deny is never retried automatically.
Only safe state strings are persisted; stdout and stderr are never logged.

Profile account/org IDs and credential generations are stored only as
domain-separated keyed hashes using ModelPlan's existing installation identity key.
Public readings carry an opaque subscription reference. The raw account/org IDs
are not stored. Stable identity metadata lives for at most 24 hours and is bound
to the credential. A changed credential invalidates that binding before expiry/scope validation,
including expired or missing-scope replacements. Same-token validation failures
retain the original capture age; malformed or unavailable file bindings cannot
inherit another account. Keychain Deny/timeout keeps the last good capture as
required by the separate confirmation policy above.

## Requests and quota shapes

The compiled host is `https://api.anthropic.com`. Bearer requests use the beta
header `oauth-2025-04-20`; the undocumented OAuth contract is sourced from
[CodexBar 0.81.0](https://github.com/steipete/CodexBar/tree/0.81.0/Sources/CodexBarCore/Providers/Claude)
(MIT; ee890b5f392e70d6e20162d3e95cf9f1be265b60). This is an independent implementation.

One provider read has **at most two requests**. A cold read uses
`/api/oauth/profile` plus `/api/oauth/usage`. With valid cached profile metadata,
usage uses one slot. V1 makes no prepaid or organisation-enumeration request.
Usage windows always come from one usage response.

`five_hour` maps to `five_hour`; `seven_day` and model-specific Opus/Sonnet windows
map to `weekly`, with labels for model-specific limits. OAuth apps and Cowork have
separate weekly labels. Extra usage maps to a spend window with USD amounts in
major units (the source amounts are cents); there is no guessed reset timestamp.
No MCP/request quota is invented when the response provides none. Plans explicitly
returning null windows remain valid readings without invented allowances.

**TODO (later, not v1):** prepaid credits are omitted by the owner's decision on
2026-10-27. No sanitised response exists for
`/api/oauth/organizations/{org}/prepaid/credits`, and development must not call it
with real credentials. Add a mapping only after a sanitised fixture establishes
the OAuth response fields and units. CodexBar's web shape is insufficient. V1
exposes only evidenced usage windows and extra-usage spend/limit, with no guessed
wallet or zero balance.

## Cache, cadence and verification

A cross-process provider reservation enforces a five-minute floor across all
profiles and callers, including Forget, reconnect, new grant generations and
process restarts. The separate non-personal reservation
`observed/reader-attempts/claude.json` contains only its next permitted attempt
time and `releasedAt`; purging personal readings must preserve it. One exception to the
floor, for every saved-login reader: a reading thrown away because consent changed while it
ran gives its reservation back, at most once per floor, unless the provider asked for a wait
or the read failed. After a successful read
the next is due by the age of the newest signal: a local agent session, a number that moved
or a look (the Deck or Glance, or a requested refresh): 5 minutes within an hour, 15 within
four, then 30. A wake or a passed reset makes it due at the floor, and a requested refresh
waits only for the floor or Retry-After (issue 3166). Failures back
off to 10/20/40/60 minutes and honor a longer Retry-After; a network that returned ends
that wait after a network failure or a timeout, at the floor, and so does a sign-in file
the tool wrote again, after a good read too (issue 3219; not Cursor, whose sign-in is in the
database it writes all the time). Native readers share the
existing serialization lock. Failures preserve the last good account and its
capture time, except that a changed credential cannot inherit an unverified old
identity. Cache projections drop windows whose reset has passed. Duplicate
profiles with a verified common subscription reference show the newest reading.
The cache projection performs no tool-file reads, HTTP, subprocess or refresh.
Effective source/account JSON emits `beta:true` on success, stale captures and
unavailable results until real-account acceptance; CLIJIT must preserve this label.

Tests use synthetic credential files and an `httptest` server only. Keychain tests
inject fast success, a child process killed on deadline and Deny exit codes;
none accesses the real Keychain. Session-state extraction is a separate PR in
`cli/internal/quota/claudesession*`; this reader does not edit `cli/internal/speed`.
