# ModelPlan reference

Read the lookup section for every query. Read time-of-use or personal state only when that branch matters. Use IDs discovered from the response, not guessed family aliases.

## Lookup and publication consistency

Default origin: `https://modelplan.ai`. The Skill does not scrape vendors, require a key, or use the old `/v1/explore` and `/v1/recommendations` paths. Fetch only what the question needs, keep responses for the current answer, and report HTTP/schema failures rather than interpreting an error body as data. Use bounded requests and at most one retry of a failed read.

This Skill needs a shell and anonymous HTTPS. No account, key or MCP server is involved, and nothing about the user leaves the machine. In the Codex plugin the prompt hook handles downloads. Its finder prefers the checksum-checked release pinned in the plugin, then an installed CLI while the pin is unavailable. Use the returned absolute path for every command. Elsewhere check `command -v modelplan` (else `~/.local/bin/modelplan` or `~/.cache/modelplan-cli/<version>/modelplan`; Homebrew's `bin` too) and `modelplan --help`. CLI commands:

```sh
modelplan sync
modelplan doctor --json
modelplan lineup --dev openai --json --offline
modelplan windows --plan '<exact plan id>' --json  # cache only, if listed in --help
modelplan plan --dev openai --json --offline       # decision-view alias, if listed in --help
modelplan models --dev openai --json --offline
modelplan effort '<exact model id>' --json --offline
modelplan agent-quota --json      # engine-owned quota summary, see "Personal state"
modelplan advise --json           # v0.4+: current hints derived from quota + publication
```

## Speed and billing

Read `/v1/client` `data.speedTiers` (client-v1.2) or the model's `speedTiers` from `modelplan effort --json` (v0.4+). Match harness, model ID and eligibility. Each tier has `{id, harness, tier, label, toggle, eligibility, model:{vendorModelId, modelId, speed}, billing[], caveats[]}`. Check `billing[]` for `plan-quota`, `usage-credits`, `credits` or `api`. If the tier or multiplier is missing, say it is unknown. Never substitute remembered figures.

Speed describes token generation. Tools and tests take their own time. Preserve `speed.ratio` qualifiers (`up-to`, `approximate`, `unstated`). An upper bound on speed gives a lower bound on generation time by taking the reciprocal. Within one model on one plan, estimate quota burn as the effort cost ratio × the tier's `plan-quota` ratio.

Codex Fast drawing included usage can make sense with surplus or when time matters. Reserve Ultrafast for urgent work with plenty of allowance and confirmed eligibility. Claude Code fast mode bills usage credits (money) even with allowance left. Enabling it mid-conversation re-bills the whole context once. For local timings see **History and measured speed**.

## Advice events

The CLI advice already accounts for an announced reset, so follow its recommendation and keep the condition that the reset must cover your account.

Start quota advice with `modelplan advise --json`. It matches the harness's current configuration and picks the next effort that scores higher. Relay the arithmetic as given. Each event has `source`, `window`, `at`/`inMinutes`, `remainingPercent`, the harness `model`/`effort`, and `suggest` = `{action, model, effort, label, recommended, abilityDelta, costRatio}` against the current configuration (`step_up`, `stronger_model`, `step_down`, `switch_back`, `wait`, `use_card`, `none`), plus `text.zh`/`text.en`.

Events in urgency order:

- `window_exhausted` carries Codex `credits` (CLI 0.5.29+) when the account has usage credits. Say that further use draws on them and quote the balance. Never suggest buying more.
- `window_tight` with Codex `fast` means Fast is on now. Suggest turning it off before stepping down. An `alternative` (CLI 0.5.9+, action `cheaper_model`) gives the cheapest effort of another published model usable in that harness within the lineup's `tie` (CLI 0.5.24+, before: at least as high) on the same cost basis, with `kind` `equivalent` or `stronger`. Since 0.5.24 the hint names it before stepping down. Offer both choices.
- `reset_passed_switch_back` exists only because the CLI remembers windows it advised on; the Skill alone cannot know it. From CLI 0.5.18 its `suggest` points back to the model and effort in use when the window was first advised on (`modelChange` when that is another model), and it comes only when the user is not on that configuration now or the window was used up. With `fastOff` (Codex), Fast was turned on since and draws plan quota, so say to turn it off.
- `better_model_available` (CLI 0.5.24+) needs no quota. The publication marks the session's model as beaten (`dominatedBy`) and the model that beats it runs in this harness. `suggest` (action `better_model`, `kind`) is its cheapest effort within a tie of the current configuration that costs at most 0.7× of it, and `current` is the configuration in use. The hook tells the user once per model and effort (not again for 90 days), and the status line shows the suggestion for a week. Repeat the published comparison and explain why the task may still need the current model. Leave the choice to the user. Its `costRatio` is a reference-task API cost ratio, a rough guide to plan usage across models, never a promised saving.
- `reset_soon_with_surplus` covers any window of the pool that runs slower than time, even well before reset.
- `announced_reset_with_surplus` (Codex) means OpenAI announced a reset for a stated time within a day while at least 20% of the longer window is left. Say plainly that it applies only if the reset covers the user's account, and never present the announcement as their own reset. From CLI 0.5.40 it is not given once a reading taken after the post shows the reset already reached the account (the window began after the post, or within six hours before it, or restarted or gained 10 points since the hint), and a `public_reset_announced` for that announcement is dropped too. A reading older than the post waits for the next one. Its switch-back comes only after a later reading shows the window restarted, from 0.5.40 also before the stated time when the reset lands early.
- `peak_starts_soon`, `offpeak_starts_soon`, `cards_expiring`, `public_reset_announced`. A Codex account with `via: "codex-account"` was also read from Codex's own account API (CLI 0.5.2+). Its `cards` with `kind: "full"` are reset credits that restore every window, which the user redeems in Codex. Never redeem one or suggest you can.

Without `--json`, `modelplan effort` prints the ladder with both views: each effort against ★ and against the step below.

### Reading the publication

One sync followed by offline reads pins the verified cache for the answer. A CLI older than v0.2.2 cannot read the current publication (`manifest: incompatible graph`); suggest updating it and use HTTPS meanwhile. `lineup` returns `publicationId`, `units`, and a developer-keyed `lineups` object; `models` is an array, and `effort` is one model. Use `doctor` for the source/release and cache freshness. If the CLI cannot supply a required view, use its pinned cache for that view and the public API for missing data, checking identity before joining. When `--help` lists `windows`, it returns `{schemaVersion, publicationId, evaluatedAt, horizon, groups}` from the verified cache without account reads or network requests. Each provider/plan-family group separates region, generation and client scope; `series` carries the model override, current `{at, multiplier, status}` and next changes, with UTC instants. Text uses the user's local timezone. `lineup` / `plan` add `billingContext` for plans explicitly recorded in `local.json`: `{planId, generation?, region?, model, baseCost, multiplierNow, effectiveCost, status, nextCheaperAt?, nextMultiplier?, nextStatus?}`. `effectiveCost` is base API reference-task cost × current time rate, not plan quota; published rankings remain unchanged. A cheaper start is included only within six hours, as an option. Unknown rates/costs are null; TENTATIVE means unverified. The task-start brief carries the same context and the user decides whether to wait or switch. `modelplan declare <planId> [generation] --region <published-region-id>` records explicit scope; missing required scope remains unknown. Older CLIs do not expose these windows: read `/v1/client` for timing and bind it to the same publication. A failed sync may retain last-good data; disclose its age. Do not claim an HTTPS response independently performed the CLI's hash verification.

Without the CLI:

```sh
curl --fail --silent --show-error --max-time 20 \
  'https://modelplan.ai/v1/client'
```

REST JSON is an envelope: `schemaVersion`, `releaseVersion`, `publication`, `asOf`, `sourceSnapshots`, `data`. The publication ID is **`publication.publicationId`**, not a top-level field. Reject unsupported schema. CLI JSON and REST data have different wrappers but the same published model/lineup semantics. REST `data.lineups` is an array keyed by `developerId`; CLI `lineups` is an object. Never rebuild an absent lineup.

Use one publication for joined numbers. Supplementary requests should match `publication.publicationId`. Some legacy calendar envelopes omit that ID: compare `publication.publicationVersion`, release and as-of to the client envelope, and disclose the weaker binding. If identities differ, retry the affected reads once; if still inconsistent, retain one complete view and label the other supplementary/unjoined. Query generation time is not source freshness; preserve source evidence dates and stale/review flags.

## Model and lineup fields

| Field                                    | Meaning                                                                                              |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `data.units`                             | `ability=websiteAbility`, `cost=usdPerReferenceTask`, `time=taskTimeCrossModel`                      |
| `models[].id`, `developerId`, `name`     | Exact model-version identity and研发厂商; not a plan/channel                                         |
| `current`                                | Published current selection; not a guarantee of account entitlement                                  |
| `recommended`                            | ModelPlan native ★ effort ID, or null; no model-specific fallback invented by the Skill             |
| `harnessIds`, `harnessEvidence`          | Reviewed exact aliases, qualification and required endpoint conditions; not proof of personal access |
| `efforts[].effort`, `label`, `available` | Native measured/available configuration in this view; do not invent missing efforts                  |
| `ability`, `abilityBasis`                | Published points; not a percentage success rate. Never use `abilityIndex` instead                    |
| `abilityWithinModel`                     | client-v1.7+: the same-model chain behind effort steps (null = no bridge); `ability` compares models  |
| `cost`, `costBasisId`                    | Approximate USD per declared reference task; not a subscription deduction or arbitrary task quote    |
| `time`, `timeEstimated`, `timeBasis`     | Task-time multiplier with source/cohort/boundary/reference seconds; not AA generation time or TTFT   |
| `provisional`                            | Only `true` when present: ability is valid within this model's ladder; never compare it across models |

The Go CLI uses the same model keys; its `cost` is USD, not the old unitless expense index. Null is unknown; real zero remains zero. A zero-cost configuration cannot define a cost ratio. For effort comparisons, show each configuration's own ability/cost. Compute simple differences/ratios only with a shared basis and positive denominator; identify the baseline, and do not modify ★. Compare time only with compatible source, cohort and boundary; an estimated ratio remains estimated. Do not turn a benchmark time into a promised completion deadline.

Ask only for facts that change the choice. ★ is the best-value effort among the model's own efforts, weighing ability, cost and task time. It is not the top effort and is not meant to match the vendor's default. Never describe it as an error or as "not recommending the top"; when the user wants maximum quality regardless of cost, point to the top effort from the same ladder. Ability is a frozen scale (50 = the September 2026 frontier average). A negative or above-100 value is valid data, not a bug.

Start with `best_value` or `strongest`, skipping `dominated` and `equivalent_costlier`. If you cannot tell whether a configuration is sufficient, say so instead of underpowering it.

`lineups[]`: `developerId`, `costBasisId`, `method`, `tie`, `baseline`, `frontier`, `steps`, `members`.

- `members[].tags`: `cheapest`, `strongest`, `best_value`, `equivalent_costlier`, `dominated`; one member can have several.
- `dominatedBy` is the published comparison, including its `equivalent`/`weaker` kind. “Equivalent” follows the declared product tolerance, not a statistical confidence interval.
- `costRelative` is relative to the lineup baseline, not this model's ★ effort. `steps[].abilityDelta` and `costRatio` describe published frontier steps.
- `status=incomplete` cannot prove sufficiency or a cheapest/best-value verdict. Missing lineup means no published verdict, not permission to rebuild it.
- Across makers, compare available configurations on a shared cost basis without inventing a global frontier/tag. State task-fit reasoning and any missing evidence separately.

## Plans, access and time of use

Use public IDs only; never place balances, reset-card counts, tokens or task text in URLs.

```sh
curl --fail --silent --show-error --max-time 20 \
  'https://modelplan.ai/v1/plans?provider=zhipu'
curl --fail --silent --show-error --max-time 20 --get \
  --data-urlencode 'plan=<plan id>' --data-urlencode 'model=<model id>' \
  --data-urlencode 'effort=<effort id>' \
  'https://modelplan.ai/v1/plan-coverage'
curl --fail --silent --show-error --max-time 20 \
  'https://modelplan.ai/v1/rules?provider=zhipu'
```

`/v1/plans` data is an array; read the precise plan's `provider`, `region`, `generation`, `models`, `clients`, `quotaTerms`, conditions and source dates. Domestic `zhipu` and international `zai` are distinct scopes. Coverage data is an array: check `modelStatus` and `effortStatus` (or selected `effortStatuses`), `channel`, qualification, validity and source flags. Unknown is not available, and conditional is not confirmed entitlement. A model's harness alias and a plan's advertised list do not replace exact coverage.

### Published multiplier windows (first)

Use `modelplan windows` when listed in `--help`, otherwise the client data below. Keep base costs and published verdicts. Offer waiting as an option and leave any switch to the user.

`/v1/client` projection `client-v1.1` publishes `data.multipliers` and `data.multiplierHorizon = {from, to, selection:"highest-priority-no-stacking"}`. These are producer-resolved quota coefficients, including generation-specific holiday and other-client fallbacks. Use them as published; do not expand raw recurring rules, apply relative factors or perform timezone/DST arithmetic for a covered instant.

1. Check the requested instant is in `[multiplierHorizon.from, multiplierHorizon.to)`. Keep this published horizon, normally 48 hours from build; do not extend it from the current clock. A missing pack in an older projection means timing unavailable, not an empty verified forecast.
2. Match `startsAt <= at < endsAt` using absolute ISO instants. `timezone` is for display/provenance. Match `provider`, `planIds`, `generations`, `region`, `models`, `clients` exactly. Model/tool selectors are published labels (e.g. `GLM-5.3`, `Claude Code`), not necessarily client model/harness IDs; use reviewed plan/model identities rather than substrings. Empty scope arrays are unrestricted; unknown required context is unknown, not a wildcard.
3. Respect `minClientVersions`, `requiresQuotaAvailable` and `conditions`. A confirmed mismatch excludes that scenario; missing required version/quota/context retains uncertainty. Only an explicitly compatible normal/fallback entry may replace it. Do not borrow a lower coefficient from another generation, plan, region or tool.
4. Choose one highest numeric `priority` among matching and possibly matching scenarios. A possibly applicable higher-priority entry cannot be silently discarded in favour of a confirmed cheaper one. `TENTATIVE`, null multiplier, unknown conditions, or conflicting top-priority coefficients give an unknown resolved rate (`needs_confirmation`). You may cite a TENTATIVE coefficient as a clearly provisional reported value, never a guaranteed discount or free entitlement. Even `CONFIRMED` public evidence does not prove account entitlement.
5. To consider waiting, use the published future boundaries and re-select the applicable entry there, within the same horizon. Give the absolute next-start time and elapsed wait. A lower future rate with uncertain evidence stays conditional; a published end is exclusive. Do not equate “peak ends” with an assured new discount.

### Condition details and beyond-horizon lookup (second)

`/v1/rules` has `data.rules` and `data.unresolved`; consult it for qualifications/source explanations or when the requested time lies beyond the digest's horizon. Do not use it to replace a covered published multiplier, promote tentative evidence, multiply rules, or invent an unresolved factor. Raw records retain plan/generation/region/models/clients, kind, priority, validity, timezone, hour/minute/weekday bounds and tool/quota requirements. These are evidence details, not a second client ranking policy.

Outside the horizon, prefer server-expanded `/v1/calendar` intervals for the explicitly requested public scope/date; check raw rule conditions and source validity as supplementary evidence. If a compatible future interval/coefficient is not published or needs unverified expansion, keep it unknown and say a refresh/confirmation is needed. Never imply an expired 48-hour pack covers the requested future day. A new credits-plan rate cannot replace a legacy-plan rate.

The multiplier describes **plan quota deduction**. Keep `cost` USD unchanged; never multiply it by that quota rate or claim zero-rate plan use is a free API. Percent remaining cannot be converted into tokens or task counts. A `wait` requires a known improving boundary and a feasible deadline; otherwise explain the optional wait or use `needs_confirmation`.

## Public resets and opportunities

For personal windows, unused allowance expires at a fixed reset. A rolling window releases usage over time. A past reset time alone establishes no new balance. Compare owned card expiry with the next confirmed natural reset before suggesting use.

```sh
curl --fail --silent --show-error --max-time 20 \
  'https://modelplan.ai/v1/reset-events?provider=openai&lang=en'
curl --fail --silent --show-error --max-time 20 --get \
  --data-urlencode 'provider=zhipu' --data-urlencode 'tz=Asia/Shanghai' \
  'https://modelplan.ai/v1/opportunities'
```

`client.data.resets` is a summary: `status`, `at`, `precision`, `publishedAt`, `url`, `scope`. Read `/v1/reset-events` (`data.events`) for `eventType`, `verificationStatus`, `eligibilityStatus`, `sourcePosts`, `sourceUrl`, `occurredOn`/`datePrecision`, `schedule`, `claimDeadline`. A schedule/deadline is an announcement, not confirmed execution. Publication/fetch/confirmation timestamps do not fill an unknown reset time. Even a confirmed completed public reset does not establish this user's restored balance. Withdrawn/cancelled reports are not current opportunities.

`/v1/opportunities` returns provider/timezone/evaluatedAt/windows/notes; `/v1/calendar` contains events and announcements with their conditions. Both may default to a provider or context: specify the intended public provider/plan/model/client and display timezone rather than accept an unrelated default. The browser timezone does not prove account region. Keep [start,end) boundaries and uncertain eligibility. Public cards-issued records are not owned cards.

## Effort ladder arithmetic

For each step up, show ability `+N points` and cost `×R` against the step below; time `×T` only when both efforts share a time basis. Give USD per reference task only if asked. Across models, vendors weight usage their own way. A lower reference cost is a reason to consider switching, never a promise of proportionally longer quota.

Lead with multipliers. For efforts `lo` → `hi` of one model, both with ability and positive cost on the same `costBasisId`: step = `hi.abilityWithinModel - lo.abilityWithinModel` points (client-v1.7+; unknown when either is null; before v1.7, `hi.ability - lo.ability`) and `hi.cost / lo.cost`. Against ★: the same with ★ as `lo`. Round points to one decimal and ratios to two. Time ratios need both `timeBasis` objects equal; keep `timeEstimated` as "estimate". Within one model on one subscription, the cost ratio is the best available estimate of how much faster a step burns quota; say so. Never multiply USD by a quota multiplier, and never turn a percentage into a token or task count.

## Personal state (local only)

Run exactly one of:

```sh
modelplan agent-quota --json                        # engine-owned row facts
python3 '<this skill directory>/scripts/quota.py'   # same engine summary; unavailable without the CLI
```

The agent summary has `schemaVersion`, `status`, `evaluatedAt` (when known) and `rows`. Each row carries the app engine's state, reason and accounts. Account `valueState`, window `current` and `remainingPercent`, and `quotaDisplay` are the engine's facts. Use these directly. A missing engine produces `status: unavailable` and an empty row list. The raw-report fields described below remain the contract for the standalone `modelplan quota --json` command and existing advice, not the agent summary.

Use each window's label, remaining percentage, reset and observation time. The engine's `quotaDisplay` gives the account and per-window availability verdict, including `normal`, `runs_out`, `used_up`, `stale`, `failed`, `consent` and `none`. A run-out time is an estimate at the recent rate. A window omitted from the summary has no displayable reading.

The standalone raw quota report returns readings supported by the installed release. The following local files were the inputs used by the historical Python reader:

| Source | File | Notes |
| --- | --- | --- |
| `claude-code` | `<cache>/observed/claude-code.json` | Written by `modelplan statusline` from the `rate_limits`, `effort` and `fast_mode` Claude Code passes to the status line. Sessions on one endpoint share its windows: an idle session that repeats its last response never replaces a newer reading. The top level is the latest writer's endpoint; `pools` holds the others in use. `elsewhere` lists shortened one-way keys of sessions last seen on a custom endpoint whose own reading is no longer kept: their quota is unknown, not the shared windows (`elsewhereFull: true`: the same for any session without a reading). `conflict: true` means open sessions report numbers that cannot be ordered yet, and no window is then `surplus`. Present only for claude.ai Pro/Max (or a gateway spend limit) and once the status line has run |
| `codex` | `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl` (default `~/.codex`) | Only the `token_count` → `rate_limits` readings (used %, window minutes, reset time, plan type: the latest per window, and the last hour's for the recent rate) and `turn_context` model/effort. Message content is never decoded |
| `user` | `~/.config/modelplan/local.json` | Maintained by the user; schema below |

`modelplan quota --refresh-account` adds `refresh {source, status, nextAt, reason}` for Codex: `refreshed`, `too_soon` (`nextAt` is when it can be asked again; `reason` names an earlier failure), `failed` or `not_allowed`. Without it nothing was asked. Without `--quiet` the flag also asks the allowed Claude, Cursor, Gemini, Grok and Kimi saved logins, each at most every five minutes and never before a provider's Retry-After; other sources are not refreshed by it.

For `too_soon`, use the cached reading and give its age. For `recent-thread`, say "latest local reading, this conversation unknown" and give `observedAt`. Report `runsOutInMinutes` as "at the recent rate", never as a forecast.

When reading is off, `sources` has one `readers` entry with status `off`: reason `reader-privacy` (`MODELPLAN_READERS` is off, or the consent record cannot be read) or `consent-newer` (a newer ModelPlan wrote the record; say the plugin or CLI needs updating). Neither means the user has no quota.

Report shape: `accounts[]` with `source`, `plan`, `generation` (a declared plan's, when given), `observedAt`, `stale` (older than 60 min), `harness {model, effort, fastMode, version, serviceTier, observedAt, attribution, origin, endpoint}` (`endpoint`: Claude Code's `ANTHROPIC_BASE_URL` as scheme, host and path, when set) (Codex: `attribution` is `current-thread` when `CODEX_THREAD_ID` named the thread, else `recent-thread`, the newest interactive thread; background review threads such as `codex-auto-review` never supply it; an empty `effort` means the turn named none, i.e. the model's default. Claude Code: `current-thread` when `CLAUDE_CODE_SESSION_ID` matches the session the status line last rendered for, or one of the recent sessions it keeps its own last reading for (`sessions[]`: at most 8, none older than a day; the snapshot stores only one-way `sessionKey`s), `recent-thread` when it was another session, absent when either is unknown; the usage windows are the account's either way), `windows[]`, `cards[]`, `subscription` (CLI 0.5.30+: `{subscriptionRef, status, basis, observedAt}`, a random local reference to the account the windows belong to; never name or guess the account from it), `credits` (CLI 0.5.29+, Codex: the account's usage credits, `{balance, unlimited, observedAt, ageMinutes}`, from the newest turn or account reading; absent when it has none; Codex draws on them once a plan window is used up, and they restore no window), `headroom` (`spend` / `normal` / `conserve` / `exhausted` / `unknown`), `deciding` (the window kind that set it) and `pool` (CLI 0.5.22+: the allowance the thread last drew from when Codex keeps more than one; absent for the main one). Codex meters GPT Reserve from a weekly allowance of its own (`limit: "reserve"`): `headroom` and `deciding` describe only the windows of `pool`, so a used-up Reserve never makes the main allowance tight, nor the other way round. Claude Code's status line reports only the shared five-hour and weekly windows, so a per-model cap inside them (Fable may use only part of the weekly limit before it bills usage credits) is not visible here; say so when it matters. Each window: `kind` (`five_hour`, `weekly`, `monthly`, `spend`, `unknown`), optional `limit` (`reserve` for GPT Reserve, else a non-default Codex limit id; windows are merged across recent Codex threads, newest reading per limit id and window, each with its own `observedAt`/`ageMinutes`), `usedPercent`, `windowMinutes`, `resetsAt`, `resetMode`, `remainingPercent`, `resetsInMinutes`, `expiresAt` and `expiresInMinutes` (a one-time grant such as Kiro bonus credits, with `resetMode` `none`: it ends then and never resets, so do not call that date a reset), `elapsedPercent`, `projectedPercent` (used share at reset if the current pace holds; only after 10% of the window), `ageMinutes`, `stale` (present and true when this window's own reading is over 60 minutes old; the account's `stale` covers only its newest reading), `recentPercentPerHour` (how fast it filled over the recent readings: the oldest within 45 minutes of the latest, at least 10 minutes back, latest no older than 10 minutes; null otherwise, e.g. when the harness is idle), `runsOutInMinutes` (when it is used up at that rate, only when that comes before the reset and the rise was 2 points or more), `pace`. The Claude Code snapshot keeps the last hour of status-line readings for this; Codex readings come from every turn in its logs (CLI 0.5.19+ and this reader).

## Pace and headroom

Historical raw-report pace rules (tested against `cli/internal/quota/testdata/pace-cases.json`): one measure, allowance left against time left in the window. `left` = 100 − usedPercent; `timeLeft` = resetsInMinutes ÷ windowMinutes × 100; margin 5 points.

- `exhausted` at ≥100% used.
- `tight` when `left` < `timeLeft` − 5 and either 20% of the window has passed or ≥50% is used (an early window is noisy: it must be underway), or when `runsOutInMinutes` ≤ 180 (a recent burst that runs the window out within three hours, whatever the average), or when `left` < 10 and `left` < `timeLeft`.
- `surplus` when not tight, `left` ≥ `timeLeft` + 5, `left` ≥ 5 and no run-out is forecast before the reset. Otherwise `on_track`. Rolling or reset-less windows only get `tight` (≥90% used or a run-out forecast) or `exhausted`.

Any exhausted window wins. Otherwise the longest window with known pace decides in both directions. Use `deciding` to name it.

- `exhausted` means wait for reset, use another plan or consider the API.
- `conserve` (`tight`) means stay at ★ or one step lower, use a cheaper sibling for routine work and keep the strong model for hard parts. A five-hour surplus never overrides a tight week.
- `spend` (`surplus`) means allowance will reset unused at this pace. Suggest stepping up or using a stronger model until usage catches up. A tight shorter window under a surplus or on-track week calls for a short wait for its refill.
- `normal` (`on_track`) means use ★ or stronger if the task warrants it. Never go below ★ to save quota unless the pace is tight.
- `unknown` means give public advice and explain how to enable readings.

The pulled view (`modelplan quota`, status) prints `on_track` as "on track" only when the pace so far is known and the window lasts to its reset at the average pace (`projectedPercent` ≤ 100 and no `runsOutInMinutes`); while the pace is unknown (too early to project) it says "pace unclear", and when the window would not last at the average or recent rate it says "may not last" with the projection beside it. The Pace value in the JSON is unchanged.

The Claude Code and Codex prompt hooks also tell the agent when quota has room to spare. The CLI sends one line in `additionalContext` for `reset_soon_with_surplus`, `announced_reset_with_surplus`, or a longer window that reset within the last six hours and has used at most half its elapsed share. The line names the window and gives the reset date, time and zone without a percentage. The agent may suggest a stronger model or higher effort and delegate independent work to more subagents. The user decides whether to switch. A public announcement is conditional on coverage and expires at its deadline. Only a reading from this account can confirm its reset. A short quota warning takes priority. Each session gets the line once per reason when it first applies, and again after compact or resume while it still applies. Missing or stale readings give no surplus line.

`sources[]` gives each source's status: `ok`, `missing`, `empty` (Codex logs without a rate-limit snapshot, e.g. API-key login), `invalid`, `unreadable`, `unsafe_path`, `too_large`, `unsupported_schema`. Interpret literally: `missing` means nothing recorded yet, not a permission problem. If the host refuses to run the reader, say so instead of inventing a status. No usable state means unknown quota, not zero.

## History and measured speed

History (CLI 0.5.20+, not in the Skill reader): `modelplan history --json` lists, per usage window cycle (`source`, `kind`, `resetsAt`), the use at its last reading (`lastUsed`, final once `resetsAt` has passed; `hitLimit`), the use at the first reading here (`firstUsed`, points before it are unattributed: the cycle started earlier or on another machine), and `spent[]`, the points each configuration (`model`, `effort`, `fast`) spent, each rise counted for the configuration of the reading that saw it. It is recorded on this machine only when the status line, a plugin hook or `advise` runs (Claude Code: the latest session's configuration, so parallel sessions blur it), kept 28 days for five-hour cycles and 12 weeks for longer ones; `MODELPLAN_HISTORY=off` stops it. Use it when the user asks how much they usually use or where their quota went, as their own local record. It is not yet a recommendation: suggest a different default only from several finished weekly cycles, and say what it is based on.

Measured speed (CLI 0.5.23+, not in the Skill reader): `modelplan history --json` adds `measured[]`, and `modelplan effort <model> --json` the model's rows, one per configuration over the last 28 days: `source`, `model` (the harness's id), `effort` ("" = the harness default), `speed` ("" = standard, else e.g. `fast`), `days`, `requests` and `turns` (valid samples), `outputTokensPerSecond` (output tokens over generation time, first token to last output), `ttftSeconds` (median time from the prompt or tool result to the first token), `turnSeconds` and `turnOutputTokens` (median turn, prompt to last output, tools included). A figure is null below 5 samples. Read from the current Claude Code transcript and recent Codex rollouts, timestamps and token counts only. Use it when the user asks how fast an effort or Fast is for them: compare against ★ in standard mode, beside the published time multiple or speed-up, and say it is their own machine's measurement, with its sample count. Turn time depends on the task as much as the effort; a few turns say little.

How the user turns readings on, when they ask or when it would change the advice:

- **Claude Code**: the status line remains optional. Offer `/modelplan:statusline` only if the user wants it. The Python helper delegates to the engine summary.
- **Codex**: nothing to set up. Readings appear after the first turn of a ChatGPT-login session.
- **Other plans**: create `~/.config/modelplan/local.json` with the schema below. Do not create or overwrite it unless asked.

User-maintained schema (no secrets):

```json
{
  "schemaVersion": 1,
  "plans": [{ "planId": "<plan id from /v1/plans>", "generation": "<optional, e.g. legacy-v2>", "harnesses": ["claude-code"] }],
  "resetCards": [
    { "planId": "<plan id>", "kind": "five_hour", "count": 2, "expiresAt": "2026-10-20T00:00:00+08:00" }
  ],
  "windows": [
    {
      "planId": "<plan id>",
      "kind": "weekly",
      "remainingPercent": 40,
      "resetAt": "2026-10-16T10:00:00+08:00",
      "observedAt": "2026-10-14T10:00:00+08:00",
      "resetMode": "fixed"
    }
  ]
}
```

`generation` names how the plan meters use when the publication lists more than one way for it (`planMetering` in the client data, e.g. Zhipu's `legacy-v2` per-request plans and `credits-2026` credit plans); ask the user which one their subscription is, never guess, and record the answer with `modelplan declare <planId> [generation]` (CLI 0.5.15+; `--remove` takes it out), which validates both against the publication and keeps the rest of the file. With a declared plan, a Claude Code session on that vendor's model through its endpoint (GLM through `https://api.z.ai/api/anthropic`, from `ANTHROPIC_BASE_URL`) is advised by that plan's rules (CLI 0.5.15+): per-request plans never get "step down", since every effort costs one request, and get the next off-peak start instead; its windows come from the plan's `windows` here or from CodexBar's reading of that vendor.

`resetMode` is `fixed`, `rolling` or `unknown` (default). Labels are dropped by the readers. A future or missing `observedAt` makes a reading unusable. Cards: suggest using them first only when the count is positive, the expiry is in the future and a confirmed natural reset comes after the expiry. Never redeem automatically.

Harness windows (`claude-code`, `codex`) are fixed until `resetsAt`, so allowance left at the reset is lost; that is what `spend` means. A user window marked `rolling` never implies expiring allowance.

## Other plans

When one plan runs low or before a large batch on a tight plan, report the current tool first, then every other account in the same quota report. For each, name the window, remaining allowance, reset and reading age. Percentages of different windows (5-hour, weekly, monthly) are not the same unit.

Use each account’s `quotaDisplay` availability and reading usability as provided by the engine. For retained, failed or unavailable readings, give the row reason and observation time when present. Never fill in a number.

Give one recommendation: wait for the reset, or switch to a named plan's model and effort. Compare models only with ModelPlan's published ability and cost (lineup, ladder); when a model has no published data, say so instead of comparing from memory.

## Packaging

`skills/model-plan` in github.com/modelplan/modelplan is the canonical Skill. `node scripts/package-skill.mjs` copies `SKILL.md`, `reference.md` and `scripts/quota.py` into the Claude Code and Codex plugins; `--check` (run in CI) fails on drift. Public model data is usable without either plugin, the CLI or an MCP server. Personal quota requires a CLI that supports `agent-quota`.
