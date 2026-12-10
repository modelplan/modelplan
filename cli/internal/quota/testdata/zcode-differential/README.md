# ZCode quota differential fixtures

The inputs contain synthetic values in the ZCode quota response shape. No live responses or real credentials are included. The contradictory case tests both percentage fallback precedence and the higher of reported consumption and consumption derived from remaining quota.

To upgrade, update the route's Token Monitor pin in `routes.registry.json`, then run from the repository root with a local Token Monitor clone containing that commit:

```sh
node scripts/zcode-reference-fixtures.mjs /path/to/token-monitor
(cd cli && go test ./internal/quota -run '^TestD702ZCodeDifferential$' -count=1)
```

Review the diff in `reference.json` alongside the upstream parser changes. The generator executes the exported `parseZaiUsage` from the pinned Git tree. The committed output lets ordinary Go tests run without Node, the clone, or network access. The Go test names the accepted differences on the specific input where they occur.

The contradictory response also goes through both of the actual ModelPlan credential routes from the existing D507 replays. Those cases exercise a selected provider-file key and a keyless provider file alongside a selected, sealed sign-in. The loopback server identifies which synthetic credential authorized the single request. Token Monitor does not implement ModelPlan's provider-file route or its consent policy.
