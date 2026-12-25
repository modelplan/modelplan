# Rocket cockpit display rules

The Rocket skin was removed in #2524; the Rocket paths below exist only at the revision named here.

Inventory for [#2113](https://github.com/modelplan/modelplan/issues/2113), comparing Rocket and TE at `538b18c80`. Rocket paths are relative to `study/rocket-r1/` unless they start with `src/`. TE paths are relative to `src/skins/te/`. Status describes the comparison at that revision. The last column records the corresponding TE decision or implementation.

| Rule | Rocket source | TE status and disposition |
| --- | --- | --- |
| Narrow model names preserve family and version | `short-label.js`; `src/skins/rocket/prototype-deck.ts`, `prototype-tape.ts`, `prototype-hud.ts` | Gap. #2093 family/version rules shared by both skins. TE keys, LCD, model map, comparison, Usage and Where use them. |
| Fit aliases could remove spaces or version | `short-label.js` | Replaced by #2093. Keep the version and normal spacing. The nine-character Rocket card can close the space before the version to fit both. |
| Keep a snapshot date when two displayed names share a stem | `short-label.js` | Replaced by #2093. Shared naming takes the view's names for disambiguation. Without peer context, it keeps the date. |
| Preserve the full name for hover and assistive technology | `src/skins/rocket/prototype-deck.ts`, `prototype-hud.ts` | Follows. TE supplies full titles and accessible labels with shorter visible names. |
| Unpublished models use the safe provider display name and an Unlisted badge | `session-line.js`, `mfd-pages/tune.js:37` | Gap. #2118. Shared naming used in Where and key classification. Usage cost buckets have no display name. |
| Unreadable names use one Unknown model label | `session-line.js:28`, `strings/faders.js` | Gap. Localized in Where. Usage omits the unknown-model breakdown row by the accepted merge assumption; aggregate usage accounting stays unchanged. |
| An unpublished model has no ability, cost ladder or recommendation star | `mfd-pages/tune.js:38` | Follows. TE unscored keys have no published effort levels. |
| Rank by period tokens, then recommended ability on ties | `src/model-order.ts`, `mfd-pages/tune.js:19` | Gap. TE source fallback sorts by tokens. The model-key tie rule needs confirmation (D698). |
| Keep the selected model when possible and select the first eligible model otherwise | `mfd-pages/tune.js:108`, `src/skins/rocket/prototype-deck.ts` | Replaced by TE automatic key selection (D698). `screen.ts` keeps a valid selection, then selects the first key. |
| Pinned models are ordered ahead of usage-ranked ones | `src/model-order.ts` | Replaced by D698. TE keys have no pinning. |
| Today's list clears after local midnight until a new delivery | `mfd-pages/page-range.js`, `mfd-pages/where.js:18` | Follows. `where.ts` and `screen.ts` use the delivery day. |
| Verified scoped sessions may feed a subscription's model ranking | `src/skins/rocket/prototype-hud.ts`, `mfd-pages/tune.js:24` | Follows. `quota.ts` prefers the engine's scoped ranking. |
| Single-subscription fallback for unbound sessions | `src/session-binding.ts` | Replaced by #2095/#2106 and #1641. Use Usage's source-wide current binding for model ranking only in an individual subscription with no session-ranked model. Where retains verified session attribution and can explain source Usage without linked sessions. |
| Distinguish no models from models with no scores | `mfd-pages/tune.js:84`, `mfd-pages/frontier.js` | Gap. #2095. `models.ts` separates the two messages and preserves provider-history notices. |
| Current, recommendation and trial are separate | `mfd-pages/views.js:15` | Follows. `quota.ts` keeps current evidence separate from the comparison baseline. |
| Unknown current with a recommendation uses the ★ for display | `mfd-pages/views.js:17` | Gap. #2098. The key and LCD share the current-or-★ rule. |
| No ★ uses the highest scored tier with a cost | `src/field-model.ts:16`, `mfd-pages/frontier.js:9` (D640, D515) | Replaced in part by #2116. Shared scored fallback is used for chart cost reference and comparison basis. The key and LCD only show current or ★. |
| Provisional tiers remain visible and do not establish the frontier | `src/hud-fleet.ts:51`, `src/field-model.ts:58` (D637) | Follows (#2117). Both skins read `comparableAcrossModels` in `shared/runtime/model-display.js`. TE draws provisional points like any other, leaves them out of domination, the best-value line, the unused frontier and "close", and names a provisional compare basis. |
| Only active subscription models by default | `src/hud-fleet.ts`, `src/plan-models.ts` (D86/D123) | Gap. #2098 retired-model filtering for the model chart. |
| Used models first, then strongest ★, then by ability | `mfd-pages/tune.js:26`, `src/hud-fleet.ts` | Gap. #2098 chart membership and unused fill order. |
| Cap the displayed field | `src/field-model.ts:13`, `mfd-pages/tune.js:29` | Replaced by #2098. TE caps names at eight per the later correction. |
| Keep a selected model beyond the cap | `mfd-pages/tune.js:108` | Replaced by #2098. The selected line claims a name slot while the displaced point stays. |
| Show All bypasses the normal chart filter and cap | `src/hud-fleet.ts`, `mfd-pages/tune.js` | Gap. #2098 chart-specific switch behavior. |
| Frontier prefers stronger, cheaper eligible points | `mfd-pages/frontier.js:13`, `src/hud-fleet.ts:51` | Replaced in part by #2098. Used points establish the TE frontier. Unused fill prefers frontier models and skips dominated models. |
| Compare ability separately from cost and speed | `mfd-pages/views.js:41` (D165, D292) | Replaced by #2098. TE compares ability as signed percent including ±0%, and cost/speed as ratios. |
| Compare only, without changing the running effort | `mfd-pages/views.js:15` | Follows. `controls.ts` and `overlays/comparison.ts` preserve preview separate from observation. |
| Multi-key trial controls and Fast mode | `mfd-pages/views.js:203` (D405) | Replaced by TE single-knob interaction, #2098. |
| Preserve order of quota windows and represent missing windows as missing | `engine-model.js:103` | Follows. `quota.ts` orders engine windows and the Quota page handles missing readings. |
| Used percentage is the complement of remaining | `engine-model.js:33` (D130) | Follows. TE quota controls apply the shared quota display basis. |
| Thresholds and run-out forecasts use the current reading and reset | `engine-model.js:23` (D539/D667) | Follows. TE uses shared quota and forecast helpers. |
| Retained and failed readings have distinct treatment | `engine-model.js:51`, `:142` | Replaced by TE grey state colours (D672). Engine freshness remains authoritative. |
| A retained reading stops applying after reset | `engine-model.js:54` | Follows. `quota.ts` uses shared window deadlines. |
| Allowed overrun is distinct from exhaustion | `engine-model.js:71`, `mfd-pages/plans.js:51` (D507) | Follows. `pages/quota.ts` displays full and depleted states separately. |
| Reserve expiry shows within 48 hours | `engine-model.js:135` | Follows. Both use the shared reserve expiry helper. |
| Public reset announcements are separate from quota measurements | `engine-model.js:118` (D466) | Follows. Quota data and reminder/news events are separate. |
| Scope and range govern usage, with total-token basis | `mfd-pages/overview.js:101`, `mfd-pages/where.js:48` (D656/D470) | Follows. `usage.ts` and `where.ts` consume total-token aggregates. |
| API prices are estimates, shown separately from tokens | `mfd-pages/overview.js:94` (D464/D474) | Follows. `usage.ts` uses the estimate and tracks priced coverage. |
| Measured zero is distinct from absent usage | `mfd-pages/overview.js:80`, `:163` | Follows. `usage-data.ts` retains measured zero and excludes unknown totals. #2095 copy clarifies local use. |
| Project tokens must have valid scope attribution | `project-attribution.js`, `mfd-pages/where.js:48` | Follows. `where.ts` uses engine-scoped aggregates and flags incomplete lists. |
| Project rows with no tokens do not rank | `mfd-pages/where.js:48` | Follows. `where.ts` filters zero-token project and session rows. |
| Rank sessions by tokens and mark running without pinning | `mfd-pages/where.js:157` (D470) | Follows. `where.ts` uses tokens then time. |
| Unknown session segments are omitted | `session-line.js:19` (CKP-STRIP-16) | Replaced by the TE Where columns. Elapsed status can show a dash and has its own copy. |
| Session Strip stays live independently of range | `session-line.js:2` (D277) | Replaced by the TE range-driven Where view and its live indicators. |
| Range bars and hourly grid have distinct empty messages | `mfd-pages/overview.js:230`, `:250` (D390/D536) | Replaced by the TE Usage layout, whose chart and rows share the chosen range. |
| Compact token units | `session-line.js:25`, `shared/runtime/mfd-pages/fmt.js` | Gap pending confirmation. TE Usage uses uppercase K/M/B and Where uses locale formatting. |
| Duration and reset time wording | `window-time.js`, `session-line.js` | Replaced by TE localized durations, including Chinese wording, and its clock rules. |

## Merge decisions

- Assumption: All-scope Models retains the main session-ranking behavior. Source-wide Usage fallback applies only to individual subscriptions.
- Assumption: Usage omits the unknown-model token-totals row, consistent with main's tests. Where still labels unreadable session model names.

## Open items

- **Assumption (#2098, #2117)** The complete chart design belongs with the accepted #2098 point layers. Confirm the unused-ring capacity and Show All interaction with the later eight-name correction before changing geometry, labels, hover/focus, arrows, quadrants, ring ordering, used-only frontier, and cross-model domination or close comparison.
- **Assumption (#2113, D698, Q16)** Keep model-key tie order, the current-tier meaning of last observed, and current compact-unit casing until the outstanding decisions are confirmed.
- **Assumption (#2118)** A source-wide cost bucket can include imported use and several provider spellings. Its tokens cannot be attributed to named session rows from a different scope. Usage omits the unknown-model row under the accepted merge assumption. A reviewed per-source display breakdown would let Usage name those rows without guessing.
- **Assumption (#2093)** Verify LCD/key fitting on the real TE package and use the accepted split or full-name fitting rule where needed. The logic change uses a short name in the existing caption and key slots. The full label stays available to assistive technology.
