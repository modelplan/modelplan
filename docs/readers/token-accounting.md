# Codex and Claude Code response accounting

Reference: ccusage@58866ba681343634ab6e5add61f18f3b70aa98f7,
`rust/adapters/codex/src/{parser,aggregate,types}.rs`,
`rust/adapters/claude/src/lib.rs`, `rust/crates/ccusage-core/src/types` (MIT).
This is a MATCH implementation in Go, sharing `tokenacct.Buckets/Windows` with
family 2 (#1017). The shared buckets source is identical to #1017@7007ed05.
The ccusage licence and the single notice identity cover the accounting paths.

Usage and speed have separate inputs. The response accountant reads usage even
when no turn has finished. Existing eligible-output / generation-time samples
remain the basis of t/s. Today and the recent 7/30 local calendar days expose
`totalTokens`; `observedOutputTokens` / `outputTokens` retain their output meaning.
Codex's reported output includes reasoning. Shared disjoint buckets therefore
subtract reasoning from ordinary output and put it in `reasoningTokens`; total
counts each token once. Legacy output fields include reasoning for compatibility.
Cache writes are also subtracted from inclusive Codex prompt input.

Deduplication covers cumulative notices, response/notice pairs, remote compaction
response identities, copied logs, fork replays, Claude streaming
updates and side conversation copies. An occurrence ordinal preserves distinct identical
Codex records in one file. Live snapshots replace a changed file's prior live contribution. Imports replace
only their requested per-file intervals, preserving earlier valid intervals and
independently owned live records. Records seen by both paths are counted once.
Fork replay follows ccusage@9ac3e355 (`rust/adapters/codex/src/{replay,parser}.rs`,
`parser/replay_filter.rs`). The fork's leading ordinary usage is matched, whatever its times, against
the parent's prefix or the end of the parent's usage, both cut at the parent's first record later than
the fork. Usage that matches nothing is the fork's own, also when it follows the fork at once.
Compaction responses neither match nor end the replay; one the parent has by the fork time is dropped
by its response ID, also when the parent paired it with an ordinary count.
A typed usage record or settings event that names the fork's own thread ends its replay, whatever
the time or counters. So does a typed usage record without a thread in a spawned subagent.
Records between a marker naming another thread and the fork's own are copies even when no parent
usage matches. Only a rollout's first header gives its identity; a copied parent header does
not. A header that is not the first line names no parent. Equal responses that two threads each recorded as their own are both counted.
A fork whose header has a `history_base` object, and a rotated rollout
(`rollout-<time>-<thread>_<rollout>.jsonl`), copy no usage and are not filtered.

Codex automatic reviews can open with an earlier sibling's `token_count`.
Following Tokei@505b5e7 (`usage.30s.py`, `_codex_review_head` and `_codex_review_replays`),
the accountant checks the opening notification against identified responses in other threads
with the same parent and grant. The earlier response must match both cumulative and last
counters. If a second count follows, it must identify a response and extend the opening
counters by exactly its own usage. A lone count whose cumulative and last counters agree
can be an independent request and stays. A request or output before the opening count
also rules out a replay.

The ledger keeps the records and matches them when it builds daily and session totals.
The live observer rereads stored Codex forks once to learn the review counters, even when
size and modification time agree. Import-only logs gain the evidence on reimport.
When the original logs are unavailable, the stored totals retain the earlier accounting.

Two costs are accepted. In a fork without thread markers, an own response whose counters equal the
parent's first (or last) usage is taken for its copy. Copies whose parent log is not stored (never read,
cleared, or outside the retention or import range) count on the fork, because ModelPlan matches against
stored records while ccusage reads the parent's file.

A cached log whose ownership was never read keeps the narrower earlier rule (the parent's prefix, of the
stored parent log with the first key). The live observer or an import that parses it again supplies the
ownership. If its source file is gone, the earlier rule stays. The live observer also reads a log once more
that was stored under older header and marker rules; a log only the import read keeps them until it is
imported again.
A log that was both observed live and imported stores both reads. Once its ownership is read, replay
is matched on one copy of each response in time order, for the fork and for its parent, so neither
the second copy nor a day imported later is counted again.

Usage views replace timing usage with response accounting only where accounting read the same log.
The session records name each live row's logs. Timing usage of a log the live accounting scan never
read (it was recorded before the accounting existed and its log is gone or unchanged) stays, with
unknown token kinds left unknown. Imported rows are replaced once an import has read usage for
their source; before that they give up only the responses from before the live ledger's start that a
live scan read again, never the rest of the day. Live usage that no session record explains stays only
on days without any accounted response, because on the other days it may repeat one.

A Claude Code session is filed under the signed-in account only when all of it is known to have run on
Claude's own endpoint. The transcript says so itself in newer versions (an `api-request-route` line whose
`provider` is `anthropic`; a custom `ANTHROPIC_BASE_URL` reads `customEndpoint`; seen in 2.1.358). For a
transcript without that line, the environment of the status line or hook that reads it counts, and for the
app the verdict the status line recorded for the session from that same environment (a recorded sighting
without a verdict proves nothing). A recorded verdict elsewhere stands for all of them, also after the
session was resumed on Claude's own endpoint. When none of them says, the session stays
unassigned: a model's name is no evidence.

The status-line snapshot keeps the eight most recently seen sessions from the last 24 hours.
With more than eight open sessions, the oldest verdicts can drop out before the app reads the
transcripts. If the app then reads a turn without any endpoint evidence, the session stays
unassigned even if the status line later records a verdict for it again.

For a session filed by an earlier version, the first reread checks up to 8 MiB of transcript
before the saved cursor. It removes the account assignment only if a turn there names another
endpoint. A status-line verdict alone cannot correct those earlier turns. Without a recorded
route, the old assignment can still include custom-endpoint usage.

When a turn today runs elsewhere or its endpoint is unknown, the account's Today figure counts
only sessions filed under that account. This also applies when the session was already
unassigned because it spanned two accounts.

A Claude Code fork (`--resume --fork-session`) copies the responses of the session it continues, with
their times. When accounting read the fork and never the older log, the older session's timing usage
gives up those responses, matched by time, model and tokens. The timing ledger stores no response
identity, so the copies are what the fork's log holds up to the older session's newest request, when it
holds that request at the same instant, and otherwise what lies within the older session's time before
the fork's own first timed turn. If a copy fits none of the older session's sums, that one session's
timing usage is dropped and the accounted responses stand. A turn that never finished in another log
at the same time and with the same model cannot be told from a copy and is treated as one.

A Claude Code record with no `type` counts as a response when it carries usage, a message id and a
model, as ccusage counts it. A record that states another type does not: ccusage 20.1.4 counts those
too, and ModelPlan does not. The timing reader still needs `type`, so such a record gives no speed.

Claude copies and cache writes (ccusage d1450843, 0720eaef, c0aab394). A stated
`cache_creation_input_tokens` is the cache-write count; the `cache_creation` split, or the summed
splits of the message iterations, is the count only without it, and a sum too large to count refuses
the record. An iteration split with a null or negative counter is no split at all. A record with zero top-level counters beside message iterations that report usage is the
copy auto-compact writes: it is skipped. So is a record whose `forkedFrom.sessionId` names another
session (Agent SDK `forkSession`). Advisor iterations are not counted as entries of their own.
Records stored by an earlier version are replaced when their transcript changes and is read again;
otherwise they, and imported ones, stay until the 35-day retention drops them.

Claude Code subagents. Claude Code writes a subagent's requests to `<session>/subagents/**/*.jsonl` beside
the session's transcript. The accountant reads those logs and counts each request once, by its own model
and for the account of the session that started the subagent. A request that is newer than that session's
last finished turn counts for the session's account when Claude Code was signed in to that account while
the request was first read; otherwise it stays unassigned until the turn ends. The session and the account
come from the subagent's own record, whichever copy gives the token counts. Totals by account, model,
day and hour include these requests, live and imported. The session rows, the project rows, the "used the
most tokens" sentence and all speed figures do not: a subagent's log makes no session, turn or sample.

A message ID stands for one response in all of a session's logs. The copies are told apart as ccusage does
(`rust/adapters/claude/src/dedupe.rs`), but over all copies at once, so the order of reading cannot matter:

- A side question replays the conversation with new request IDs and times. The replay counts once with its
  original, also when another session's log repeats it (2f5b067f).
- A record without a request ID joins a request of another record only through a side copy with the same
  session, time and prompt counts (9bf13595).
- A gateway can reuse one message ID for every response. Then a side record repeats a main record only
  with equal input and cache counts (3c85bd7e).
- The main session's progress record of a subagent's response can hold fewer tokens than the subagent's
  own. The full record counts (9ab770a3).

ModelPlan differs in four points. A replay whose original is older than the recording, older than 35 days
or cleared is dropped with it, because the original is no longer stored to compare with. When a
subagent's log grows and its session's transcript cannot be read, what an earlier read of that log left out
stays out. Limit: when the whole entry of the log is gone from the accounting too, nothing proves the copy and
it counts. An empty request ID counts as none. Lines of one session that repeat a message without a request ID and with equal counts are one
response; ccusage links them by their record chain. ccusage gives a copy with a recorded price precedence; ModelPlan reads no recorded price.

The live observer reads a subagent's log while it or its session is in use. After an update, logs written
since recording began are read once in the background, and an existing import reads its logs once more
within the range already granted. Importing again changes no total. Live reading and import both read the
session's transcript with a subagent's log to know its copies, also when it is older than the import's range;
such a transcript gives no usage of its own. A bounded import
judges a log by its newest usage, which can stand in a progress record under an older outer time (ccusage
c6f5f11f). Days that leave the 35-day cache keep the subagents' sums per day and model in `daily-long.json`.

An import that cannot read every log leaves the count of subagents open. It keeps the records it read, in the
form of the accounting cache, in `import-subagents.json.gz`, with the imported sums they gave. The next import
takes out exactly those sums and counts the kept records and the logs it can read together, so a log that is
gone by then still counts, and each request once. The file goes when the count is settled, on import removal,
and when Claude Code's history is cleared or its consent is withdrawn. Without it, as in a span an older version
wrote, a day keeps its saved subagent rows when they hold more requests than are found now; a log that becomes
readable later is then not added to that day. ccusage has no equivalent: it stores no totals.

The private compressed cache contains token counts, timestamps, model names,
consent epochs and hashed identities. It contains no transcript text or raw IDs or
paths. It retains 35 local days. A live observer fills its first local day; older
days use the existing history import under its consent fence. Imported accounting
remains removable, including import-only records on the live ledger's first day.
Ownership comes from the observing path, not a calendar-day guess; import metadata
does not suppress a later live scan. Unproven pre-release cache ownership fails
closed on import removal. A version marker makes existing admitted imports eligible for
one re-read, preserving their earlier coverage. Clear/revoke boundaries apply to
both paths. No provider request or new dependency is needed.

An import that cannot read a log keeps it in a list and adds it to its days later. That is right only for
days that the same version wrote: accounting version 1 could keep an older row of a day and then add the
day's logs to it, so their turns counted twice (#4293). A span of version 1 is therefore read again once,
without a question, and settled day by day:

- The new reading replaces a day when it holds at least as many requests and turns as the saved row.
- It also replaces a day whose saved row is the new reading plus, once more, the turns of the logs that the
  record no longer lists as open. Turns and their milliseconds must match exactly, or requests and output.
- Any other larger day has lost logs since, and keeps its row. A day that counted twice and has also lost
  logs cannot be told from it and stays as it is.

If a log still cannot be read and a day had to keep its row, the span stays at version 1 and the next import
settles it. Otherwise it becomes version 2, and an open log is added when it can be read. A cancelled import
changes nothing. The automatic retries start anew with the version. ccusage has no equivalent: it stores no
totals and reads every log on every run.

The personal CLI snapshot exposes the shared `tokenAccounting` windows per source;
account rows and cockpit details expose optional `observedTotalTokens`. The native
and web today number prefer it, with older-engine output fallback. No layout or
copy changes are needed: the today label is generic, and explicitly labelled
output rows remain output-only. Historical session/project rankings and speed
configuration samples remain explicitly output-based.

## Validation

Pinned `npx ccusage@20.0.51` was run on both synthetic fixtures, not hand-computed
alone. `TestAccountingUnfinishedResponsesNotSpeedSamples` fails against the old
observer (no usage for the unfinished turn), then passes with response accounting.

Read-only real-log comparison: **2026-11-15**, **America/Los_Angeles**, a completed
local day. Only aggregates were exported; no logs were added to the repository.

| Tool / bucket | ModelPlan | ccusage | Difference |
| --- | ---: | ---: | ---: |
| Codex uncached input | 20,063,348 | 20,063,348 | 0.00% |
| Codex cache read | 440,342,656 | 440,342,656 | 0.00% |
| Codex cache write | 0 | 0 | 0 tokens |
| Codex output including reasoning | 974,820 | 974,820 | 0.00% |
| Codex reasoning (output subset) | 239,872 | 239,872 | 0.00% |
| Codex total | 461,380,824 | 461,380,824 | 0.00% |
| Claude uncached input | 3,585 | 3,585 | 0.00% |
| Claude cache read | 565,980,236 | 565,980,236 | 0.00% |
| Claude cache write | 17,335,129 | 17,335,129 | 0.00% |
| Claude output | 924,041 | 924,041 | 0.00% |
| Claude total | 584,242,991 | 584,242,991 | 0.00% |

Reproduce with the opt-in read-only Go test:

```sh
cd cli
MODELPLAN_ACCOUNTING_VALIDATE_ROOT="$HOME/.codex/sessions" \
MODELPLAN_ACCOUNTING_VALIDATE_DAY=2026-11-15 \
MODELPLAN_ACCOUNTING_VALIDATE_ZONE=America/Los_Angeles \
go test ./internal/speed -run '^TestAccountingReferenceLocalLogs$' -v -count=1
```

For Claude set root to `$HOME/.claude/projects` and source to
`MODELPLAN_ACCOUNTING_VALIDATE_SOURCE=claude-code`. Compare against
`npx --yes ccusage@20.0.51 codex daily --json --offline --since 2026-11-15
--until 2026-11-15 --timezone America/Los_Angeles` (replace `codex` with `claude`).
Pricing is not added by this token-count change; no D127 cost-parity claim is made.
Other tool families and the GLM account 30-day view follow the coordinator's
separate family plan; quota/reset readers are unchanged.
