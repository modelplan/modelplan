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

## Releasing

1. Write `notes/<version>.en.md` and `notes/<version>.zh.md` (what changed, for someone deciding whether to install).
2. Run "macOS release signing" (`macos-release.yml`) from main with the version and channel (`updater` on). The
   build job has no secrets. The sign job (environment `macos-release`, owner approval) signs with Developer ID,
   notarizes and staples. The feed job (environment `macos-update`, owner approval again) signs the stapled zip
   with `SPARKLE_ED25519_PRIVATE_KEY`, adds it to the feed and leaves a draft GitHub release with the zip,
   `appcast.xml`, `SHA256SUMS` and the build receipt. The first feed ever is run with `bootstrap`.
3. Either check the draft and run again with `publish` (uploads archive, then appcast, to the update host and reads
   them back), or upload the two files by hand in that order. Then publish the GitHub release.

The gear on the cockpit shows a small blue lamp while a found update waits (D532 option B); pressing it opens
Settings > About, where "Check for updates" shows Sparkle's window. A scheduled find never opens a window by itself.

## Rolling back

`update_feed.py withdraw` removes a bad build from the feed so no further copy is offered it. Copies that already
installed it get the fix as a new, higher build (the previous code rebuilt); Sparkle never downgrades. Anyone who
needs the previous version now downloads it from the GitHub release page.
