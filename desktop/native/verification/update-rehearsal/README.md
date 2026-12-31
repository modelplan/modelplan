<!-- SPDX-License-Identifier: MIT -->
# App update rehearsal

Walks one app update from an installed older version (#4346): find, offer, download, install, start again. It runs only on
a throwaway GitHub-hosted Mac and only when somebody starts it:

```sh
gh workflow run macos-publication-check.yml -R modelplan/modelplan --ref <branch> -f update_rehearsal_run=<release run id>
```

The run ID is a successful `macos-release.yml` run whose signed files (`modelplan-macos-update-signed`) still exist. The
installed older version is the public beta.3 release. Nothing is signed, uploaded to the update host or published.

## How it works

- Both packages and feeds are used byte for byte. `rehearse.py` first reads the signature, team, bundle ID, build, key,
  feed and channel from the packages themselves and stops on a difference.
- The real addresses of `updates.modelplan.ai` are blocked, the name leads to a local HTTPS server, and a test certificate
  is trusted on that Mac only. If any of this fails, the run stops; there is no fallback.
- `requests.jsonl` has one line per request with path, digest and user agent: the proof of what the app fetched.
- Each starting build gets one prepared profile (first run done, widget moved, history imported, a throwaway key saved).
  Every case starts from a fresh copy of it.

| Case | Starts from | Feed |
|---|---|---|
| `wrong-signature` | older build | copy with the older release's signature on the new archive |
| `no-connection` | older build | server stopped, then started again |
| `cut-download` | older build | half of the archive |
| `withdrawn` | older build | output of `update_feed.py withdraw`; proves only that a fresh check no longer offers the build |
| `update` | older build | unchanged |
| `lower-offer` | newer build | the older release's feed, unchanged |
| `lower-archive` | newer build | copy that claims a high number for the older signed archive |

`out/SUMMARY.md` has one line per checked row, `result.json` the same with the package facts and digests. A hosted Mac
cannot answer for macOS permission questions (Notifications, Accessibility): that row says `not-run` and needs a person.
