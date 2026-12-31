# App updates (D531)

ModelPlan for macOS updates itself with [Sparkle 2](https://sparkle-project.org), as Pulse and CodexBar do.
The updater is **off by default**: a build only carries it when it is packaged with `MODELPLAN_SPARKLE=1`,
which only the updater path of `.github/workflows/macos-release.yml` sets. Every other build (CI, builds from source, test builds)
is the D5 build: no Sparkle, no feed URL, no key; `check_app_architectures.py` refuses anything else.

## What an updater build carries

- `Contents/Frameworks/Sparkle.framework`, arm64 only, without the sandbox XPC services.
- `SUFeedURL` (`https://updates.modelplan.ai/macos/appcast.xml`, fixed in `macos-release.yml`) and `SUPublicEDKey`
  (`sparkle-public-key.txt` in this folder, the owner's committed public key).
- `SUEnableAutomaticChecks` true: the General > "Check for updates automatically" toggle is the choice, so
  Sparkle's own first-launch question (which an accessory app would show behind other windows) never appears.
- Never `SUAutomaticallyUpdate` or `SUEnableSystemProfiling`: an update is offered, not installed behind the
  user, and the check sends nothing but the request for the feed.

The app checks once a day plus up to an hour of jitter (re-drawn at every launch). Settings > About has
"Check for updates" and the update channel (stable or beta).

## Two feeds, one per channel (R1393-9)

`tools/distribution/update_feed.py` writes one feed per channel. Copies set to stable read `appcast.xml` (the fixed
`SUFeedURL`); copies set to beta read `appcast-beta.xml` next to it (`AppUpdateFeed` in `AppUpdate.swift`). A beta
release is written to `appcast-beta.xml` only, so publishing it never takes the stable offer away. A stable release is
written to both, so beta copies are offered it too. Beta items also carry `<sparkle:channel>beta</sparkle:channel>`.
Build numbers rise across both channels, signatures are 64-byte EdDSA, URLs plain HTTPS, notes inline in English and
Chinese.

A copy whose user has not picked a channel reads the channel its build was packaged for (`ModelPlanUpdateChannel` in
Info.plist, from the run's `channel` input), so beta testers stay on the beta feed. The feed job publishes a build only
on that channel.

For now each feed file holds one release only (CR-1796701374), so publishing a new build replaces the previous entry
of the feeds it writes; the GitHub releases keep every build.

## Releasing

1. Prepare `notes/<version>.en.md` and `notes/<version>.zh.md` (what changed, for someone deciding whether to install),
   the CLI version and native engine pin, review inventory and acceptance checklist continuously as changes land.
2. Reserve or join the exact candidate train using the [main train reservation](../../../docs/mac-ci.md#main-train-d587-wp2). Wait for full green proof at that SHA. Dispatch
   "macOS release signing" (`macos-release.yml`) from main with `expected_sha` set to that full SHA, the version and
   channel (`updater` on). Main may have moved on: the workflow file runs from the head, and the hosted `candidate` job
   accepts the commit before the Mac build is eligible (#3059). It refuses a short SHA, a commit that is not on main's
   first-parent history (a merged pull request's own commits are not), a commit older than the release boundary
   (`RELEASE_BOUNDARY` in the workflow), a commit without its own full train proof and, unless `owner_test` is on, a
   build number that is not higher than the channel's highest published build. Every later job checks out exactly the
   accepted commit, so the notes in step 1 must be in it. Landing need not pause. The sign and feed jobs read the train
   runs again right before their first key: if the accepted run and attempt is no longer the newest at that commit,
   for example because a newer train failed while an approval waited, they stop, and the release is dispatched again
   with the newest proven commit; whoever starts the release watches it to its end. The
   build job has no secrets. The sign job (environment `macos-release`, owner approval) signs with Developer ID,
   notarizes and staples, and leaves the result as a private candidate (below). The feed job (environment `macos-update`,
   owner approval again) is the publishing step: it refuses an unfinished milestone, takes exactly the proven file, signs it
   with `SPARKLE_ED25519_PRIVATE_KEY`, adds it to the feed and leaves a draft GitHub release with the zip,
   the feed file(s) (`appcast-beta.xml`, and `appcast.xml` for stable), `SHA256SUMS` and the build receipt.
3. Publish the reviewed draft by hand, as below.
4. The workflow runs only from main; tags never reach its jobs (a tag would choose the workflow code that checks it).

### Private signed candidate (#4337)

The checks on a real Mac need a signed file, so they do not wait for the last issue. A release run may start while issues of
the version's milestone are open; its `candidate` job only names them.

1. The `sign` job leaves `ModelPlan-arm64.zip`, `build-receipt.json` and `SHA256SUMS` in the draft
   `release-candidate-<run id>-<attempt>` of the private repository `OWNER_TEST_RELEASE_REPO`, where the owner test packages go.
   No artifact of this repository holds a signed file: every signed-in user could download it. The run keeps the SHA-256 of
   the archive and the receipt as outputs of the `sign` job.
2. The run then waits for the approval of `macos-update`. Check the private file on a real Mac now, and compare its
   SHA-256 with the run summary.
3. Approve once the file is proven and the milestone is finished. The `feed` job reads the milestone again and refuses, before
   any key, while an issue is open or the milestone cannot be read completely. It then downloads the private file and refuses
   it when one byte differs from what the `sign` job signed.
4. A waiting run holds the release queue. To free it for a newer candidate or an owner test build, reject the approval; the
   private draft stays. A rejected or refused run publishes the same file later through "Re-run failed jobs" (GitHub allows
   that for 30 days after the run started). Never use "Re-run all jobs": it signs another file.

Owner setup, once, before the first publication this way: the secret `OWNER_TEST_RELEASE_TOKEN` and the variable
`OWNER_TEST_RELEASE_REPO` also in the `macos-update` environment. Without them the `feed` job stops before the Sparkle key.

### Release freeze

To freeze `main`, activate the ruleset on `refs/heads/main` that has "Restrict updates" and no bypass, so that nothing
merges. Disable the ruleset again after the freeze.

### Candidate evidence

Keep a single candidate record keyed by the full `expected_sha` and the release run ID. Before accepting a candidate,
verify all of the following against that SHA:

- The exact commit has a passing, current train proof (`train-ok`, see [Main train](../../../docs/mac-ci.md#main-train-d587-wp2)).
  Record the train run and attempt. A later green commit or a proof for an earlier commit cannot qualify this candidate.
- Record the version and hashes from `desktop/native/consent-cli-pin.json` at the candidate commit. The build checks out
  that commit and checks the packaged helper against its pin. A later change to the engine pin belongs to another candidate.
- `build-receipt.json` `sourceCommit` equals `expected_sha`, and its `workflowRun` identifies the recorded run. The run's
  own head SHA is the main commit the workflow file came from and may be newer. Keep the archive SHA-256 and the existing artifact comparison and publication checks below.
- Record the conformance decision, review inventory, acceptance checklist and applicable scenario results for this SHA
  and the exact release archive digest. Apply the existing [proof levels](../../../docs/adr/0006-proof-levels-and-review-tiers.md)
  and hold acceptance for missing or failing required evidence.

A subsequent critical fix needed in this release explicitly invalidates the old candidate in the record. Do not accept or
publish that candidate. Establish a new SHA and repeat the dispatch, then obtain evidence for the new
candidate. Ordinary later landings can proceed without invalidating the recorded candidate.

An `owner_test` run (`updater` on) produces the signed and notarized owner test package (cockpit open) with
Sparkle, the feed URL and key for the gear lamp (D665). The `build` job uploads only its parts (closed app and page);
the `sign` job assembles, signs and notarizes the app and leaves it only in a draft release of the private repository
`OWNER_TEST_RELEASE_REPO` (`tools/distribution/README.md`). Its receipt says `updateCandidate: false` and the `feed`
job does not run, so it reads its channel's feed but is never in one.

D770 (owner, 12-13): a release run on the **beta** channel (`owner_test` off) packages the app with the cockpit entry
**open** (TE deck), so beta copies update straight to the cockpit; **stable** runs keep it closed. The receipt says
`cockpitEntry` (`open`/`closed`) and `updateChannel`, and `check-upload` refuses a stable draft (`appcast.xml`)
whose archive does not keep the entry closed (`tools/distribution/README.md`).

### Testing updates end to end (R1393-6b)

1. Install the owner test package from the private draft: `shasum -a 256 -c SHA256SUMS`, compare with the run summary,
   then `spctl -a -vv ModelPlan.app` must print `source=Notarized Developer ID`.
2. Release a beta with a higher build number (any later `main` commit) as above and publish its feed.
3. In the owner test app, Settings > About > "Check for updates" (or wait for the daily check): the gear lamp lights and
   Sparkle offers the new version. "Later" keeps the owner test app; installing replaces it with the release app
   (cockpit open on beta since D770, closed on stable), which also proves the install path.
4. The install path on its own: install the previous beta release, update to the new one, check the version, `spctl`
   and that settings are kept.

Owner test builds never update to each other (they are in no feed). Rollback is the same as for releases (below); an
owner test machine reinstalls the previous owner test draft.

The gear on the cockpit shows a small blue lamp while a found update waits (D532 option B); pressing it opens
Settings > About, where "Check for updates" shows Sparkle's window. A scheduled find never opens a window by itself.

## Publishing a reviewed draft (manual for now, CR-1796701374)

The release run stops at a draft GitHub release with `ModelPlan-<version>-<build>-arm64.zip`, the feed file(s)
(`appcast-beta.xml`; for stable also `appcast.xml`), `SHA256SUMS` and `build-receipt.json`. The same files except the
archive are the run's `modelplan-macos-update-signed` artifact (kept 90 days); its `SHA256SUMS` names the archive's digest
(#4337). CI uploads nothing to the update host. The owner does
it by hand, in this order (#4346): GitHub prerelease, update rehearsal, update host. Until the feed on the update host
changes, no installed app is offered the build.

1. Review the run you approved (its summary lists the files and digests). The approval is that run: anyone with write
   access can replace the draft's files, its `SHA256SUMS` and its release body together, but nobody can replace a
   finished run's artifact (R1393-5). Never take digests from the release body.
2. Download the draft files into an empty folder. In `build-receipt.json` check `notarized: true`, `stapled: true`,
   `signing: Developer ID Application`, `bundleIdentifier: ai.modelplan.app`, the version and build, and `cockpitEntry`
   with `updateChannel` (`open` only on `beta`, D770). Optional: unzip,
   then `spctl -a -vv ModelPlan.app` must print `source=Notarized Developer ID`.
3. Check, publish on GitHub, rehearse, check again:
   - Run the check below. It must pass before anything becomes public.
   - Publish the draft of a beta as a prerelease and never as the latest release, because `install.sh` takes the CLI from
     the latest one. The run's draft carries neither mark, so set both in the same command:
     `gh release edit macos-v<version>-b<build> -R modelplan/modelplan --draft=false --prerelease --latest=false`.
     `gh api repos/modelplan/modelplan/releases/latest -q .tag_name` must still print a CLI version (`v...`).
     (A stable release leaves out `--prerelease` and keeps `--latest=false`.)
   - Rehearse the update of a beta to this run, and go on only when it passed
     ([how](../verification/update-rehearsal/README.md)). If it fails, upload nothing, set the release back to a draft
     (`--draft=true`) and decide about the build; a new candidate needs a new rehearsal.
   - Right before uploading, run the check again. It compares the folder with the run, so it does not matter that the
     release is no longer a draft.

   The check, from a main checkout with `gh` signed in:
   `python3 desktop/native/tools/distribution/update_publish.py check-upload --draft <folder> --run-id <run id>`.
   It checks that the run is a successful manual `main` run of `macos-release.yml`, downloads that run's artifact and
   refuses, before anything is written, when a draft file differs from it, when the channel's highest published build
   is equal to or higher than this draft (R1393-8), when a beta draft carries
   `appcast.xml`, when a stable draft (`appcast.xml`) carries an archive whose Info.plist does not keep the cockpit
   entry closed (D770), or when a live feed cannot be read. It reads the live feeds past the CDN cache. Add
   `--first-publication appcast.xml` (or `appcast-beta.xml`) only for a feed that has never been published. It prints
   the files to upload, in order; upload exactly those and nothing else. A stable release leaves `appcast-beta.xml`
   out of the list if its build is equal to or lower than the highest build published on beta.
4. Make sure `macos/<zip name>` does not exist yet in the `modelplan-updates` bucket (archives are never replaced),
   then upload the zip first (`Content-Type: application/zip`; the host's rule serves it immutable for a year).
5. `curl -fsS https://updates.modelplan.ai/macos/<zip name> | shasum -a 256` must print the zip's digest from the run.
6. Only then upload the listed feed file(s) under `macos/` (`Content-Type: application/xml`; cached 5 minutes).
7. After up to 5 minutes, `curl -fsS https://updates.modelplan.ai/macos/<feed file> | shasum -a 256` must print each
   feed's digest from the run.
8. Run `python3 desktop/native/tools/distribution/update_publish.py publication`: every step of this build must be `done`.

### Publication record and check (#2755)

Each signed build (a successful release run with a `modelplan-macos-update-signed` artifact) has one record, headed by its
version, build number and run. Nobody ticks it off: `update_publish.py publication` works it out each time from the run's
own artifact, the live update host and GitHub, so it shows what is true now.

| Step | Done when | Owner | Deadline after signing |
| --- | --- | --- | --- |
| Signing | the release run succeeded and left its signed artifact | `macos-release.yml` | at once |
| Upload to the update host | the archive is live and each feed file offers this build | release owner | 24 hours |
| Live archive digest | the live archive has the signed artifact's digest | release owner | 24 hours |
| Live feed digest | each live feed file has the signed artifact's digest | release owner | 24 hours |
| GitHub publication | the GitHub release is public, no longer a draft | release owner | 48 hours |

The release owner is the person who approves the release environments. The deadlines are in `PUBLICATION_STEPS` in
`update_publish.py`.

`macos-publication-check.yml` runs the command daily (and on demand) and puts the records in its run summary. A step not
done by its deadline is `overdue`, and the run fails with the build, step, owner and reason (except as below). Before
the deadline it is `open` and the run stays green. A host, release or artifact that cannot be read is never counted as
done.

- A build that is not published on purpose is named in `tools/distribution/withheld-builds.json`: build number, version,
  reason and the link to the decision (#3311). Both build number and version must match. Its record is printed as
  `withheld`, with the reason and the link, and does not fail the run. Add the entry when you decide not to publish.
- An older build is not due any more once a newer build of the same channel is published (its archive is live and its
  GitHub release public): its open and overdue steps are `superseded`. A newer build that is only signed, or published
  on the other channel only, does not do this.
- A feed step is `superseded` when the live feed is exactly the one a newer signed build made. If the older build's
  archive was never uploaded either, it was passed over: its other steps are `superseded` too and are not reported. If its
  archive is live, a forgotten draft is still reported until a newer build of its channel is published.
- A beta and a stable release from one commit have the same build number. Either one's `appcast-beta.xml` then counts for
  the other: the stable release keeps the live beta feed, or takes it from a beta that never went up, which is passed
  over the same way.
- After a `withdraw` (below) the live feed matches no signed build, so the check fails until the fixed, higher build is live.
- When the artifact expires (90 days; 30 for runs before this check existed) or is deleted, the digests are gone, and
  the record is replaced by a note that the build can no longer be checked. The successful `feed` job still says that
  the run made a signed build, even when the artifact is no longer listed.
- The check has a read-only token (`contents: read`, `actions: read`). It uploads and publishes nothing; steps 1 to 7 stay
  manual and authorized by the owner.

## Rolling back

`update_feed.py withdraw` removes a bad build from the feed so no further copy is offered it. Copies that already
installed it get the fix as a new, higher build (the previous code rebuilt); Sparkle never downgrades. Anyone who
needs the previous version now downloads it from the GitHub release page.

Publish the full output of `withdraw`. It keeps the channel's highest published build in `modelplanHighestBuild`,
even when no items remain. For an older feed, `withdraw` takes that number from the newest item before removing it.
Practise a withdrawal on copies of both feeds first (`--previous <copy> --output <new file>` writes only that new file), as
`test_4337_withdrawal_is_practised_on_copies_of_both_feeds` does. A stable build has to go from both feeds.
Run `update_publish.py check-build --build <new build> --channel <stable or beta>` for the replacement.
Both `check-build` and the final `check-upload` require a higher number. After withdrawing build 30, use 31 or higher.
