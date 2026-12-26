# Used profiles

Installations that have been in use for a while, with invented data (issue #3037). Each `*.json` file is one profile:
what an earlier session left on disk, and what the state tables say each surface shows for it.

`cli/internal/usedprofile` writes a profile into a temporary directory. Tests that are not written in Go follow the
same rules.

## Files

| Key starts with | Written to |
|---|---|
| `home/` | `HOME` |
| `config/` | `<MODELPLAN_PROFILE_ROOT>/engine/config` |
| `cache/` | `<MODELPLAN_PROFILE_ROOT>/engine/cache` |
| `bin/` | a directory first on `PATH` |

A string value is written as it is (a script, or a damaged record). Any other value is written as JSON.
A script (it starts with `#!`) is written executable.
`config/consent.json` gets its empty `consent.json.lock` beside it. `env` adds variables.

## Tokens

| Token | Becomes |
|---|---|
| `{{home}}`, `{{root}}` | the home directory, the profile's temporary directory |
| `{{time:-2m}}` | RFC 3339 time, relative to now |
| `{{unix:D}}`, `{{unixms:D}}` | Unix seconds or milliseconds; a number when it is the whole string |
| `{{hash|domain|value}}` | HMAC-SHA256 of `reader:domain`, a zero byte and `value`, with the key in `cache/observed/subscriptions.json` |

## Expectations

`surface` is `settings`, `deck`, `glance`, `widget`, `usage` (the cockpit's usage history) or `engine` (what the engine
did over several reads). `table` names the row the values come from: `quota:<id>` (`../states/quota.json`, #3016),
`glance:<id>` or `widget:<id>` (#3020), or `issue:#<n>` where no table row covers it.

`want` is what the table says. `pending` marks a wanted value the product does not show yet, with today's value and what
it waits for. The test then requires exactly today's value. A change that brings the wanted value fails the test until
the mark is removed, so a repair takes its marks with it. Do not change `want` to match the output.

## Update test

`cli/cmd/modelplan/update_release_binary_test.go` installs the last published release over each profile and lets it
save choices and records of its own, replaces the program with the current build, and requires that every saved choice,
quota reading and record is still reported as before. CI (job `cli`) takes the version before from the release list.
To run it on Linux, unpack the program of a published release and name it:

```sh
(cd cli && MODELPLAN_PREVIOUS_BINARY=/path/to/modelplan go test -count=1 ./cmd/modelplan -run '^TestUpdate')
```

## Hosted walkthrough

The three profiles in `walkthrough/` use only `home/` files. The walkthrough checks their surfaces through
`desktop/native/verification/walkthrough/steps.json`, so these profiles have empty `expect` lists and sit
outside the engine, cockpit and update test inventory. The `walkthrough` object supplies the step subset,
translations, extra grants, session recipes and reset news for the runner.

The runner calls `cli/internal/usedprofile/cmd/walkthrough` for each empty home, including the synthetic
fresh-profile probe. It binds the Codex reading to the bundled CLI's live consent grant, generates dated
rollouts and adds reset news after sync. The separate acceptance scenarios still use `seed-acceptance.json`.
