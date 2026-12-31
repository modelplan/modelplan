<!-- SPDX-License-Identifier: MIT -->
# App update rehearsal

Walks one app update from an installed older version (#4346): find, offer, download, install, start again. `rehearse.py`
replaces the app and its data, so it refuses every Mac but a throwaway GitHub-hosted one. It signs, uploads and publishes
nothing.

## The two parts

**Start check**, here, with public files only: the profile, the way to About and the use of a saved key, on public beta.3.

```sh
gh workflow run macos-publication-check.yml -R modelplan/modelplan --ref <branch> -f update_rehearsal_start=true
```

**The whole rehearsal** needs the signed candidate and, for the second start, the newest owner test package. Both wait in
private drafts (#4337), and no workflow of this repository but `macos-release.yml` may read those. So it runs beside them,
on a hosted Mac of the repository that holds them, with that repository's own token, from an exact commit of this one:

```sh
rehearse.py --helper H --work W --target T --start S --start-build 8230                # public beta.3, all cases
rehearse.py --helper H --work W --target T --start O --start-build <build> --owner-test # owner test package, the update
```

- `T`: `ModelPlan-arm64.zip` of the private candidate, with `appcast-beta.xml` and `SHA256SUMS` of the release run's
  `modelplan-macos-update-signed` artifact. That artifact cannot be replaced, so its digest decides which archive is taken.
  It exists only after the `feed` job, which makes the update signature.
- `S`: the files of the public beta.3 release. `O`: the files of the owner test draft.
- `H`: `swiftc -O desktop/native/verification/walkthrough/walkthrough_input.swift -o H`. `W`: a folder that does not exist.

Only `W/out` is evidence. A replaced candidate needs a new rehearsal: the digests are in the summary.

## How it works

- Packages and feeds are used byte for byte. The script first reads the signature, team, bundle ID, build, key, feed and
  channel from the packages themselves and stops on a difference.
- The real addresses of `updates.modelplan.ai` and `api.z.ai` are blocked, both names lead to a local HTTPS server, and a
  test certificate is trusted on that Mac only. If any of this fails, the run stops; there is no fallback.
- `requests.jsonl` has one line per request: the proof of what the app fetched.
- Each starting build gets one prepared profile (first run done, widget moved, history imported, a throwaway key in the
  file where beta.3 keeps it). Every case starts from a fresh copy of it.
- The key is made for the run. The local server answers for the provider and logs only whether the key it got was the saved
  one. No value is printed; a file of the evidence that held it would be removed and the run would fail.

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
