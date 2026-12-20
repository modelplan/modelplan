<!-- SPDX-License-Identifier: MIT -->
# Antigravity local usage reader (opt-in seam)

A Go reader for Antigravity's own conversation databases: per-day, per-model token use and
per-conversation sessions, like the other local history readers. The `antigravity.local_history`
scope is a local-log scope offered on first run and pre-checked like the other local-history scopes
(D240 rule, D542); nothing is read until the consent decision is recorded, and the
`antigravity.runtime_usage` quota grant does not stand for it. It is part of the production history
inventory: the production refresh (shared five-minute floor and 10/20/40/60-minute failure backoff)
reads the databases and publishes a sanitised cache through the live revocation fence; the app
snapshot's `localHistory` carries its per-day, per-model rows. Sessions (keyed reference, first and
last time, model, counts) are kept in the same cache and returned by `ReadAntigravityCache`; the
snapshot wire format is unchanged. Local only: no network, process or credential.

## Input

`AntigravityDatabases(home)` lists `*.db` files below `conversations/` of `~/.gemini/antigravity`,
`-cli`, `-ide`, `-backup`, `-acp` and `~/.config/antigravity`, never following a symlink and
opening nothing. `ReadAntigravityUsage` takes the chosen paths and the existing `HistoryAccess`
consent fence. Each database is opened with SQLite `mode=ro`, `query_only` and `trusted_schema=off`
under a ten-second overall deadline. Only the native `gen_metadata` table (and optionally `steps`
and `trajectory_metadata_blob`) is read; a database with `steps` or a trajectory table but no
`gen_metadata` is reported as an unsupported schema. No Antigravity process, CLI, socket, network
call, credential or config file is used.

Nothing under the store is listed or opened until the `antigravity.local_history` scope decision is recorded (a quota-only grant is not that decision). Discovery is newest modification time first; more than 64 databases reads the newest 64 and reports `partial` with `limit_exceeded`.

Bounds: 64 databases, 256 MiB per database, 50,000 rows and 4 MiB per blob, 200,000 events,
35 days of history. An unreadable database is skipped with a fixed reason
(`schema_changed`, `parse_error`, `file_unreadable`, `limit_exceeded`, `timeout`) and the result is
`partial`; driver text, paths and blob content never reach the result.

## Method (port of ccusage)

Reference: ccusage `rust/adapters/antigravity` (`loader.rs`, `parser.rs`, `parser/proto.rs`,
`parser/model.rs`), including the step-index de-duplication of unkeyed mirror usage (ccusage
`00fead09`) and real model names (ccusage `5e5c475c`). The exact Hydrogen tiered IDs are
listed in ccusage `ba98b3e`, `parser/model.rs` (`fallback_base_ids`). The Go implementation is original; no
upstream source or data is vendored.

- Generation and step blobs are protobuf; usage carries input, cache creation, cache read, total
  output, visible output and reasoning tokens. Output is the larger of visible output and total
  minus reasoning, so the buckets add up.
- Each usage record has identity keys (response, provider-assigned and message ids, else its step
  or generation index). Records sharing any key collapse into one, taking the larger of each
  counter, across all databases (a backup copy of a conversation counts once). A retry that mirrors
  the primary attempt is dropped; distinct retries stay.
- Timestamp order: the record's own, then a known one for the same identity, then the
  trajectory's. A record with none is dropped and the result is `partial`.
- Model names (D541): the reader matches literal model IDs, display names and Antigravity harness
  aliases from the same verified, local publication cache used by the cockpit. The compiled table
  retains reviewed historical spellings and the offline fallback, including the Hydrogen base and
  two tiered IDs. Unreviewed text, paths and the word `unknown` fall back to a known numeric ID's
  name or `Antigravity`. Cached labels undergo the same allow-list validation on read.

## Privacy

Rows carry day, model and counts; sessions carry an HMAC-keyed reference (the conversation file
name is never output), first and last time, last model and counts. Message ids, response ids,
paths and text are used in memory only. Consent withdrawn during a read drops the whole read.

## Tests

`go test ./internal/localusage -run TestAntigravity` (handwritten protobuf blobs in SQLite files in
a fake home, shaped like ccusage's fixtures).
