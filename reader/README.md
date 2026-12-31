# Public publication reader

MIT validation, integrity and caching for published data. This retains the verifier already shipped publicly in the Codex plugin. It does not compute model scores, fit parameters or choose recommendations. Runtime clients display production-published verdicts.

The private producer may consume a reviewed, hash-verified copy of this reader. Production scoring/recommendation source, full calibration records, input construction, entry/exit automation, acquisition/review/publication and official visuals remain private. Formula explanations and source weights remain in the methodology documents. No scoring engine or complete calibration snapshot belongs in this module.

Run `npm ci --prefix reader && npm test --prefix reader` (Node 24+). Source rebuilds require a full checkout; the packaged plugin uses its bundled runtime.

The verifier accepts optional published selection metadata: top-level `selectionRevision` and nullable per-model `lineageId`, `lineageStatus` (`current`, `older`, `preview`, `retired`) and `defaultSelected`. Historical and partial publications remain valid. These are producer verdicts; the reader validates their types and preserves them without computing a selection. Strict model validation, content hashes and dependency checks still apply.

Optional `client.data.earlierScores` maps published model IDs to the last score on a former benchmark version: `{version, asOf, ability, effort}`. All four fields are required and no other is accepted. `version` is a nonempty string, `asOf` a calendar day (`YYYY-MM-DD`), `ability` a finite number, and `effort` the native effort key the score was measured at, or `null` when that is not known. A key that is not a published model, `__proto__` included, is rejected (`invalid_client_earlier_score`). The record sits beside `models` so older readers can ignore it. It is not a current score: a pending model still has no efforts, recommendation or rank, and nothing ranks, stars, defaults, compares or advises on the record. The Go digest exposes it as `Model.EarlierScore` and drops a malformed record alone, with its diagnostic.

An effort may carry `provisional: true` (absent otherwise; `false` is rejected): its ability rests on evidence outside the range its cross-source link was fitted on. It belongs to its own model's effort ladder only; the producer already leaves such configurations out of every cross-model lineup, so the reader preserves the flag without changing any lineup. Any other unknown effort field is still rejected.

From `projectionVersion: "client-v1.5"` an effort may carry `aaScore` (a finite number above 0, absent when unscored): the raw Artificial Analysis Intelligence Index score for that model and effort, the same value as the publication's model capability. Provisional efforts keep it. A top-level `aaIndexVersion` (non-empty string, for example `"4.3"`) names the index version and is present exactly when some effort carries `aaScore`. A digest below client-v1.5 that carries either field is rejected.

A lineup's `tie` is the ability gap treated as equal, in index display points: `1` on display scale 0.3 and `0.815` on scale 0.4 (the same gap re-expressed; verdicts are unchanged). Both are accepted so historical and current publications validate; any other value is rejected.

From `projectionVersion: "client-v1.6"` the digest may carry public API list prices and a usage trend; below client-v1.6 every one of these fields is rejected (`invalid_client_v16_projection`):

- `models[].price`: `{input, output, cacheRead?, cacheWrite?, source, asOf, longContext?}` in USD per 1M tokens. `input` and `output` are above 0; cache rates are 0 or more and absent (never null) when unpublished; `source` is `litellm` or `modelsdev`; `asOf` is a `YYYY-MM-DD` date. `longContext` (`aboveInputTokens`, a positive integer, plus the same rate fields) applies per request: a request whose input tokens exceed `aboveInputTokens` is priced at those rates as a whole. The reader only validates prices; it never computes a cost.
- `models[].pricesByProvider` (optional, additive): `{<providerId>: <price>}`, each value shaped exactly like `price`. It carries the same model's list price from each maker endpoint that sells it (GLM: `zai` is the Z.ai international USD list used by `api.z.ai`, `zhipuai` is BigModel/Zhipu), so a client prices usage by the endpoint a subscription uses. `price` stays the default and must be present alongside it; the map is never empty (`invalid_client_prices_by_provider`). Provider ids are 1 to 40 characters of lowercase `[a-z0-9-]`; an id outside that, including `__proto__`, is rejected.
- `priceUnit`: `usd-per-1m-tokens`, present exactly when some model has a price (`invalid_client_price_unit`).
- `models[].small`: a boolean.
- `models[].evaluation: "pending"`: a listed model that is not yet evaluated. It has `efforts: []`, `recommended: null`, `recommendationBasis: null` (present), `defaultSelected` never `true`, and it never appears in a lineup's `baseline`, `frontier` or `members` (`invalid_client_pending_model`). Consumers must tolerate a model with no efforts and no recommendation.
- `speedTiers[].apiPriceMultiplier`: a finite number above 1, the tier's public API price as a multiple of Standard.
- `usageTrend`: `{source: "openrouter-paid-daily", asOf, days (1–90), ranks}`, where `ranks` maps a published model ID to one daily rank per day (an integer of 1 or more, or null when unranked). Every key is a published model, every array has `days` entries, and the serialized object is at most 8192 bytes (`invalid_client_usage_trend`).

From `projectionVersion: "client-v1.7"` an effort's `ability` is the cross-model ability index (`abilityBasis: "abilityIndex"`, or `"capability"` as before when the index has none), so rankings, lineups and leaders compare models on it. Every effort also carries `abilityWithinModel`: the same-source chain of that model's efforts (a finite number, or null where no bridge reaches the effort). What one step of the same model buys is the difference of `abilityWithinModel`, never of `ability`; a null side makes the step unknown. Below client-v1.7 `ability` was itself the chain (`abilityBasis: "abilityWithinModel"`), so the difference of `ability` is the step. Below client-v1.7 the `abilityIndex` basis and the `abilityWithinModel` field are rejected; from client-v1.7 every effort must carry the field and none may be on the `abilityWithinModel` basis (`invalid_client_v17_projection`).

From `projectionVersion: "client-v1.7"` a model may carry `rankEstimate: {ability, basis}` (absent otherwise): the estimated score the producer ranks a single-configuration model at when its vendor offers several efforts but only one configuration was measured. `ability` is a finite number of 0 or more, never above the measured ★ effort's `ability`; `basis` is `same-model` (the model's own best-to-★ gap measured by another source) or `population` (the median gap of fully measured models). It requires `recommendationBasis` `single-configuration` or `assumed-highest` and is never on a pending model (`invalid_client_rank_estimate`). It is a published ordering verdict, not evidence: the reader validates it and never re-ranks with it; scores, the ★ and lineups are unchanged. A model sorted at an estimate takes no ordinal rank.

From client-v1.7 a model may also carry `starSetting` (absent otherwise), the label of a single-configuration ★: `fixed` (the vendor documents no depth control), `thinking-on` (a verified thinking toggle mode), `observed` (a toggle model measured in an unlabelled configuration) or `top-only` (graded levels, only the top measured). It requires `recommendationBasis` `single-configuration` or `assumed-highest` (`invalid_client_star_setting`) and is a display label, not evidence.

## Published output speed: two measures

In the `models` component, `indexMetrics` may carry two separate output-speed measures. Both are optional and one effort may carry both.

| | `outputThroughput` | `outputThroughputV3` |
|---|---|---|
| Source field | `median_output_tokens_per_second` | `performance_v3.mean_output_tokens_per_second` |
| `statistic` | `source-reported-median` | `source-reported-end-to-end-mean` |
| `tokenBasis` | `source-defined-output` | `output-including-reasoning` |
| `windowDays` | absent | `5` |
| Meaning | the source's median output rate | mean over a five-day window of each request's full duration, including time to first token and reasoning tokens |

The two are not comparable. Each has its own `history`, and neither accepts the other's names or records, so a v3 value cannot be published as a median or joined with the median history. `speedDiagnostics` compares medians: beside `outputThroughputV3`, a non-null `throughputQuantile` or `throughputVsMedian` needs an available `outputThroughput` (`speed_v3_in_median_diagnostics`).

A client that shows the v3 value must say what it is: an end-to-end mean over a five-day window. It never uses the median's label, and a client that cannot say this shows no speed. No client in this repository shows either measure.

Released clients keep working without an update. The Go CLI and the Codex plugin download and validate only the `client` component, which carries neither measure. Released copies of this reader that validate `models` ignore the new field, because `indexMetrics` allows additional fields. Two conditions keep that true for the producer: publish the v3 value only under `outputThroughputV3` (released readers reject it inside `outputThroughput`), and do not add it to the `client` component, whose efforts reject unknown fields.

`validateComponent(kind, component, manifest)` validates one decoded component, such as `models`; it does not check hashes.

## Client component transport

The `client` component may be published as `schemaVersion: 2`, like other components: its `data` is the lossless record table (`format: "record-table-v1"`: object shapes, repeated long texts and repeated large records stored once, key order and values unchanged). The manifest reference and the body carry the same `schemaVersion` (`publication_incompatible_component` otherwise). The content hash covers the packed bytes as published. The reader unpacks the data after the hash check, so consumers always see the plain data; `verifyClientDigest` re-packs a schemaVersion 2 component (`encodePublicComponent`) before re-checking the hash, so a table the producer could not have written (for example an unused record) is rejected. A cache shared with the Go CLI must store `encodePublicComponent(component)`. On load it checks the manifest against the state's `manifestHash` and the stored object's size and SHA-256 against the manifest reference, both before decoding, and only then goes through `decodePublicComponent`. The Go CLI expands the same table in `cli/internal/digest/record_table.go`. schemaVersion 1 clients still read.

A failed custom rule reports its code as the `message` of the matching `validationIssues` entry.

This reader is the producer's validator and rejects every violation above. The app-facing Go CLI digest (`cli/internal/digest/clientv16.go`) drops malformed optional fields with a diagnostic. This includes a bad `models[].small`, `models[].price`, `price.longContext` or `models[].pricesByProvider`, a bad `speedTiers[].apiPriceMultiplier` and a bad `usageTrend`. For ZCode, GLM usage whose record identifies a reviewed endpoint uses its provider price. Usage without that evidence stays unpriced. The digest rejects v1.6 fields below client-v1.6, any pending-row violation, and a `priceUnit` that is not `usd-per-1m-tokens` or does not match whether a model still has a price after the drops.
