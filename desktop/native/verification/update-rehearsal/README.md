<!-- SPDX-License-Identifier: MIT -->
# App update rehearsal

Walks one app update from an installed older version (#4346): find, offer, download, install, start again. `rehearse.py`
replaces the app and its data, so it refuses every Mac but a throwaway GitHub-hosted one. It signs, uploads and publishes
nothing.

## Run it

With `RELEASE_STOP` on, the publisher runs this same rehearsal automatically on a hosted Mac
after the GitHub prerelease. It fetches the preceding public beta and the approved archive,
and the delivery job verifies the result from the same publisher run. The manual procedure
below is for the existing path with the switch off.

```sh
gh workflow run macos-publication-check.yml -R modelplan/modelplan --ref <branch> -f update_rehearsal_run=<release run id>
```

It starts from public beta.7 (build 14697) and takes the feed and the digests from the run's `modelplan-macos-update-signed` artifact,
which exists after the `feed` job. Since #4337 that artifact holds no archive. The job then takes the archive from the
run's GitHub release, while that is still a draft, and stops when its digest is not the one the artifact names. GitHub
shows a draft only to a token with `contents: write`, so this job has it; only the fetching step is given the token
(the checkout does not keep it), and nothing writes with it. The order of a publication is in [the update README](../../update/README.md): this rehearsal,
GitHub prerelease, then the update host. A withheld build, or one not higher than build 14697, is refused. A
replaced candidate needs a new rehearsal: its digests are in the summary.

`-f update_rehearsal_start=true` instead checks the start alone, with public files: the profile, the way to About and the
use of a saved key.

The update from the newest owner test package (build 14010) is not part of this: it is the owner's own test on a real Mac.

## How it works

- Packages and feeds are used byte for byte. The script first reads the signature, team, bundle ID, build, key, feed and
  channel from the packages themselves and stops on a difference.
- The real addresses of `updates.modelplan.ai` and `api.z.ai` are blocked, both names lead to a local HTTPS server, and a
  test certificate is trusted on that Mac only. If any of this fails, the run stops; there is no fallback.
- `requests.jsonl` has one line per request: the proof of what the app fetched.
- Each starting build gets one prepared profile (first run done, widget moved, history imported, a throwaway key in the
  legacy file). Every case starts from a fresh copy. Beta.7 must move the key to the Keychain before the update.
  Every candidate must keep it there and use it after the update. Only a beta.3 start may use the file.
- The key is made for the run. The local server answers for the provider and logs only whether the key it got was the saved
  one. No value is printed; the final scan covers all evidence including both reports.
  Any file holding the key is removed and the run fails.

| Case | Starts from | Feed |
|---|---|---|
| `update` | older build | unchanged |
| `wrong-signature` | older build | copy with the older release's signature on the new archive |
| `no-connection` | older build | server stopped, then started again |
| `cut-download` | older build | half of the archive |
| `withdrawn` | older build | output of `update_feed.py withdraw`; proves only that a fresh check no longer offers the build |
| `lower-offer` | newer build | the older release's feed, unchanged |
| `lower-archive` | newer build | copy that claims a high number for the older signed archive |

After a move to the Keychain the old key file stays by design, as a record without the key. The row "no file holds the
key" therefore looks for the key in every file of the profile, not for a missing file.

`out/SUMMARY.md` has one line per checked row, `result.json` the same with the package facts and digests. A hosted Mac
cannot answer for macOS permission questions (Notifications, Accessibility): that row says `not-run` and needs a person.
