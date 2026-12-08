# App updates (D531)

ModelPlan for macOS updates itself with [Sparkle 2](https://sparkle-project.org), as Pulse and CodexBar do.
The updater is **off by default**: a build only carries it when it is packaged with `MODELPLAN_SPARKLE=1`,
which only the updater path of `.github/workflows/macos-release.yml` sets. Every other build (CI, builds from source, test builds)
is the D5 build: no Sparkle, no feed URL, no key; `check_app_architectures.py` refuses anything else.

## What an updater build carries

- `Contents/Frameworks/Sparkle.framework`, arm64 only, without the sandbox XPC services.
- `SUFeedURL` (`https://updates.modelplan.ai/macos/appcast.xml`, fixed in `macos-release.yml`) and `SUPublicEDKey`
  (`sparkle-public-key.txt` in this folder, committed once the owner has generated the key).
- `SUEnableAutomaticChecks` true: the General > "Check for updates automatically" toggle is the choice, so
  Sparkle's own first-launch question (which an accessory app would show behind other windows) never appears.
- Never `SUAutomaticallyUpdate` or `SUEnableSystemProfiling`: an update is offered, not installed behind the
  user, and the check sends nothing but the request for the feed.

The app checks once a day plus up to an hour of jitter (re-drawn at every launch). Settings > About has
"Check for updates" and the update channel (stable or beta).

## One feed, two channels

`tools/distribution/update_feed.py` keeps one `appcast.xml`. Stable items carry no channel; beta items carry
`<sparkle:channel>beta</sparkle:channel>` and reach only copies set to beta. Build numbers rise across both
channels, signatures are 64-byte EdDSA, URLs plain HTTPS, notes inline in English and Chinese.

For now each published appcast holds one release only (CR-1796701374), so publishing a new build replaces the
previous entry; the GitHub releases keep every build.

## Releasing

1. Write `notes/<version>.en.md` and `notes/<version>.zh.md` (what changed, for someone deciding whether to install).
2. Run "macOS release signing" (`macos-release.yml`) from main with the version and channel (`updater` on). The
   build job has no secrets. The sign job (environment `macos-release`, owner approval) signs with Developer ID,
   notarizes and staples. The feed job (environment `macos-update`, owner approval again) signs the stapled zip
   with `SPARKLE_ED25519_PRIVATE_KEY`, adds it to the feed and leaves a draft GitHub release with the zip,
   `appcast.xml`, `SHA256SUMS` and the build receipt.
3. Publish the reviewed draft by hand, as below.
4. The workflow runs only from main; tags never reach its jobs (a tag would choose the workflow code that checks it).

The gear on the cockpit shows a small blue lamp while a found update waits (D532 option B); pressing it opens
Settings > About, where "Check for updates" shows Sparkle's window. A scheduled find never opens a window by itself.

## Publishing a reviewed draft (manual for now, CR-1796701374)

The release run stops at a draft GitHub release with `ModelPlan-<version>-<build>-arm64.zip`, `appcast.xml`,
`SHA256SUMS` and `build-receipt.json`. The appcast holds this one release only (no earlier entries are carried
forward). CI uploads nothing to the update host. The owner does it by hand, in this order:

1. Download the four draft files into an empty folder and run `shasum -a 256 -c SHA256SUMS`. Both lines must say OK.
2. In `build-receipt.json` check `notarized: true`, `stapled: true`, `signing: Developer ID Application`,
   `bundleIdentifier: ai.modelplan.app`, the version and build, and that `archiveSHA256` equals the zip's digest.
3. Optional: unzip, then `spctl -a -vv ModelPlan.app` must print `source=Notarized Developer ID`.
4. Make sure `macos/<zip name>` does not exist yet in the `modelplan-updates` bucket (archives are never replaced),
   then upload the zip there first (`Content-Type: application/zip`; the host's rule serves it immutable for a year).
5. `curl -fsS https://updates.modelplan.ai/macos/<zip name> | shasum -a 256` must print the same digest.
6. Only then upload `appcast.xml` as `macos/appcast.xml` (`Content-Type: application/xml`; cached 5 minutes).
7. After up to 5 minutes, `curl -fsS https://updates.modelplan.ai/macos/appcast.xml | shasum -a 256` must match the
   draft's `appcast.xml` line in `SHA256SUMS`.
8. Publish the GitHub draft release (the archive of every build and the "install previous" mirror).

## Rolling back

`update_feed.py withdraw` removes a bad build from the feed so no further copy is offered it. Copies that already
installed it get the fix as a new, higher build (the previous code rebuilt); Sparkle never downgrades. Anyone who
needs the previous version now downloads it from the GitHub release page.
