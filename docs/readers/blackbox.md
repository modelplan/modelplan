# Reader black box (D692)

Opt-in, local record of each ZCode / Z.ai and Codex quota read, so a wrong card can be traced to the
round that produced it. Code: `cli/internal/blackbox`; rounds are opened in
`cli/internal/quota/quota_native.go` (ZCode / Z.ai, every route) and `codexaccount.go` (Codex), and
answers are recorded at the HTTP helpers `getJSONHeaders` and `codexOAuthGet` and at the app-server
`account/rateLimits/read` answer. Method from Pulse `ResponseLog.swift` / `ConnectionDiagnostic.swift`
(qunqin24/Pulse@637e08d).

## Owner steps

1. `modelplan diagnostics blackbox on` (prints what is and is not recorded).
2. Use the app as usual. `modelplan diagnostics blackbox status` shows the size.
3. `modelplan diagnostics blackbox preview` prints the whole export and names a preview id (valid 24 h;
   a new preview replaces the previous one). The id is the start of the SHA-256 of the export's canonical
   encoding; the preview file stores only that digest and the line ids.
4. `modelplan diagnostics --share --blackbox <preview id>` rebuilds the export from the ring and adds it
   only when its digest still matches: nothing newer, nothing edited, nothing else. An edited line (a
   changed number, a duplicate member) is not spelled canonically and is dropped, so the export fails.
5. `modelplan diagnostics blackbox off` deletes everything it recorded.

## One line per round

`id` (8 hex), `at`, `provider` (zai, codex), `route` (saved-login, pasted-key, provider-file,
detected-key, oauth, app-server), `trigger` (auto, manual, desktop), `skip` (not_due, busy, consent,
too_soon, route_moved, key_changed, reader_gate), `http` statuses, `ms`, `code` (ReaderErrorCode),
`empty`, `windows` (this attempt), `cache` (replaced, kept_last_good, cleared, unchanged, dropped,
none) and `cacheWhy`, `card` (fresh, stale, no_usage_windows, unreadable) and `cardWindows`. Every
word is checked against its vocabulary when written and again when exported; anything else is "other".

## Shapes

Kept only when a round is odd (`empty`, `parse`, `window_change`) or is the first good read of a
provider and route (`baseline`). A shape keeps allow-listed key names per answer, value types
(`string`, `int`, `float`, `bool`, `null`, `string:empty`), empty arrays, enum values of a fixed list
(Z.ai limit `type`), and reset or expiry times as whole minutes from capture. A key that is not
allow-listed keeps only its value's shape under `?1`, `?2`. No value, credential, account or plan id,
email or text is kept; a non-JSON answer is its kind and byte count. A pattern guard and a structural
check withhold any shape that would carry more.

## Limits

`<cache>/observed/blackbox`, one file per UTC day. Every append (and status, preview, export) removes
lines older than 7 days, expired previews, and then the oldest lines while the whole folder would pass
5 MB. Each `on` after an `off` starts a new session; a round begun in an earlier session is never
written, and a round whose reading was not published because consent changed keeps only a consent skip.
Codex limit ids are kept as keys only from an exact list (`codex`); any other key is a placeholder.

## Daily health (D702)

`modelplan diagnostics blackbox status` shows today's health by route in the Mac's local time. A route
with zero rounds has no coverage. The report counts observed field-type changes, window-count changes,
percentages outside 0–100, parse failures, and rounds whose card showed only stale values. The recorder
keeps only types for allow-listed fields and a flag for an out-of-range percentage. New field names
outside the allow-list stay masked.

The first pair of consecutive parse failures or consecutive stale-only rounds marks the second sample
with one local notice per route per day. Skips do not interrupt a streak because they have no answer.
Use the notice's sample ID to find its round in the local preview. These checks run using normal reader
rounds with the black box enabled and make zero additional network requests.
