# macOS v1 distribution checks

The v1 neutral build is an ad-hoc-signed Apple silicon application for macOS
15 or later. It does not include Sparkle, a Sparkle feed URL or automatic
updates. The one exception is the opt-in updater edition (D531,
`MODELPLAN_SPARKLE=1`, see `desktop/native/update/README.md`): the
architecture check then takes `--update-feed-url` and
`--update-public-key-file` and admits exactly that feed and key, Sparkle only
in `Contents/Frameworks` without XPC services, and no profiling or silent
install keys. The independently approved credential helper remains byte-for-byte
universal and is the only permitted non-arm64 bundle executable. The app and
bundled CLI are arm64-only. The architecture check rejects an unknown or
modified helper, any other non-arm64 Mach-O and, outside the updater edition,
`Sparkle.framework` anywhere in the bundle and an `SUFeedURL` in the app Info.plist.

`macos-distribution.yml` performs the neutral build and uploads a CI artifact;
it neither prepares Sparkle nor publishes a release. Its public PR jobs use no
release secrets. The app's reviewed CLI and helper artifacts must be available
and independently pinned. Build receipts and generated checksums describe only
the CI build; ad-hoc signing is not Developer ID signing or notarization.

`check_cli_pin_consistency.py` guards the App/CLI pair. With `--force` it
requires the native pin (`desktop/native/consent-cli-pin.json`, or `--pin`) to be
a valid release at least `EngineRowsEntry.minimumAppServerVersion`, its
`v<version>` tag to exist, and the commit's `cli/` tree to equal that tag. With
`--app` it inspects a packaged App: `Contents/Helpers/modelplan` must match its
recorded hash in `Contents/Resources/modelplan.sha256` and Info.plist, any
declared `ModelPlanHelperVersion`/source hashes must equal the pin, and the
helper itself must report exactly `modelplan <pin version>`.
`--require-release-identity` also requires those declarations. A candidate job
runs `--force --app <App>` after packaging, so a candidate is refused both when
its helper is not the pinned release and when the pinned release is older than
the candidate's own `cli/` (a stale engine). The neutral build and the packaged
smoke build run `--app` alone; they are not candidates and make no source-tree
claim. PRs labelled `release-candidate`, on a `candidate/` or
`release-candidate/` branch, titled `Release candidate:`, or changing the native
pin also run the tree check in `repo-checks.yml`. Missing tags, differing
trees and unreadable helpers fail closed; nothing is tagged or published.

## Developer ID release (D594)

`.github/workflows/macos-release.yml` produces the signed, notarized official app. It
starts only from a manual dispatch on the protected `main` branch; tags are refused,
because a tag would select the very workflow code that is meant to check it. Its
`build` job has no secrets and builds the ad-hoc package (with `updater` on, the
Sparkle edition, D531). Only its `sign` job is bound to the `macos-release` environment
(and only the `feed` job to `macos-update`) (owner as required
reviewer), and `scripts/workflow-policy.mjs` reads the parsed YAML to refuse any other
workflow or job that names that environment in any form, and any read of the
protected keys outside the `sign` job's step-level `env` bindings. A failed keychain
restore or delete fails the cleanup step. A rejected notarization prints only the
status, summary and issues from Apple's log, redacted.

Deployment rule for the `macos-release` and `macos-update` environments: branch `main`
only, no tag rule (verified via the deployment-branch-policies API on 2026-12-08, owner
change). The workflow's job gates and `developer_id.authorize` refuse every other ref
(tests: `test_only_manual_dispatch_of_this_workflow_from_main_or_a_release_tag`,
`test_actions_are_pinned_and_no_tag_reaches_a_job`).

### Owner test package (D617)

With the `owner_test` input, the same dispatch, run from `main` only, builds the owner test
flavour (`package-neutral.sh --owner-test`: cockpit open, unverified consent identity,
the same flavour as `desktop.yml`'s owner test build). The same `sign` job, `macos-release`
environment and guards sign and notarize it. `developer_id.py --owner-test` accepts only a
package with `ModelPlanOwnerTestBuild` and the cockpit entry set. Without the flag it
refuses an owner test package, as before (D39/D-E). The signing record and receipt carry
`ownerTestBuild`, and the notarize stage refuses a record of the other kind. The archive
`ModelPlan-owner-test-arm64.zip`, its receipt and `SHA256SUMS` go only to a draft release
(`owner-test-<run id>`), which only collaborators with write access can see. They never go
to an Actions artifact, which any signed-in reader of this public repository can download.
The receipt keeps `updateCandidate: false`, so no feed or update host takes the package.
It is for the owner's own testing; do not publish the draft.

Ruling 1393b: until the sealed-handoff follow-up, an `owner_test` run stops in the `build`
job (exit 1) after packaging and checking the app and before any upload, so the `sign` and
`feed` jobs never start and no owner test package is signed or delivered; owner test
builds come from `desktop.yml`'s owner test package path. The draft-release delivery above
and the D665 text below describe the design the follow-up restores.

D665 (R1393-6b): with `updater` on as well, the owner test package carries Sparkle, the
fixed feed URL and key, so the gear lamp works on a signed build (D625). It reads its
channel's feed but is never in one: its receipt keeps `updateCandidate: false`, the
`feed` job does not run for `owner_test`, and `update_publish.py receipt` refuses any
receipt with `ownerTestBuild` set. A newer release build in the feed lights the lamp, and
installing it replaces the owner test app with the release app (cockpit closed).

Sealed handoff (D665, SOL-1393-12; not wired since ruling 1393b, kept for the follow-up): the `build` job runs `npm ci` and the app build, so
it holds no secret; the `sign` job holds the signing keys, so it installs nothing.
Actions artifacts of this public repository can be downloaded by any signed-in reader, so
the unsigned owner test app never crosses between the two in the clear.
`handoff.py seal` encrypts it in the `build` job to the public key in the repository
variable `MACOS_OWNER_TEST_HANDOFF_PUBLIC_KEY` (fresh AES-256 and HMAC keys per run,
wrapped with RSA-OAEP), and only the `sign` job opens it with
`MACOS_OWNER_TEST_HANDOFF_PRIVATE_KEY` from the `macos-release` environment, after checking
the HMAC tag and the build job's SHA-256. That key opens owner test apps only and signs
nothing. The release package's unsigned handoff stays a plain one-day artifact: it is
published once signed. `scripts/workflow-policy.mjs` refuses a dependency install or app
build in a job with an environment, secret or write permission, an artifact an owner test
run could fill with an app in the clear, and a feed job that could see an owner test run.

Owner setup, once (on a trusted Mac; the private key never goes into the repository):

    python3 desktop/native/tools/distribution/handoff.py keygen --private-out handoff.pem > handoff.pub
    gh variable set MACOS_OWNER_TEST_HANDOFF_PUBLIC_KEY -R modelplan/modelplan < handoff.pub
    gh secret set MACOS_OWNER_TEST_HANDOFF_PRIVATE_KEY -R modelplan/modelplan --env macos-release < handoff.pem
    rm -P handoff.pem

SOL-1393-13 showed why this is unwired for now: the seal step ran in the same job and runner
as the dependency code, which could subvert it. The follow-up moves sealing to a job that
never runs dependency code; until then `workflow-policy.mjs` refuses any upload from an
owner test run, sealed or not, and requires the `build` job to stop such a run before its
first upload. Release runs never needed the handoff keys.

Step bodies use `if`/`else` instead of arrays: the hosted `/bin/bash` is 3.2, where an
empty array under `set -u` aborts.

1. `keychain`: imports the Developer ID Application identity from
   `MACOS_CERTIFICATE_P12_BASE64`/`MACOS_CERTIFICATE_PASSWORD` and Apple's pinned
   Developer ID G2 intermediate into a temporary keychain, and requires exactly one
   identity for `MACOS_TEAM_ID`. The decoded .p12 is deleted at once.
2. `sign`: refuses anything but the official `ai.modelplan.app` package carrying the
   approved helper bytes, then signs nested code inside-out (Mach-O files deepest first,
   then code bundles, never `--deep`) and the app last, each with hardened runtime, a
   secure timestamp and its existing identifier and entitlements; `get-task-allow` is
   refused. It re-pins the credential helper (below), refreshes the bundled CLI's
   identity records (`modelplan.sha256`, `ModelPlanBundledHelperSHA256`) before the
   app seal, and verifies team, runtime, timestamp, architectures and pins again.
3. `notarize`: submits with `notarytool` and the App Store Connect API key
   (`APPLE_NOTARY_KEY_P8_BASE64`, `APPLE_NOTARY_KEY_ID`, `APPLE_NOTARY_ISSUER_ID`),
   staples, and requires `stapler validate`, `codesign --verify --deep --strict`
   and `spctl -a -vv` reporting `source=Notarized Developer ID`. Only then does it
   write `ModelPlan-arm64.zip`, `SHA256SUMS` and `build-receipt.json`, which records
   `signing: Developer ID Application`, `notarized: true`, `stapled: true`, the notary
   request ID and the helper hashes. A rejected submission writes no archive or receipt.
4. `cleanup` (`if: always()`): restores the keychain search list and deletes the
   keychain, the key files and the signing state.

Secret values are read from step environments only, never passed to child processes'
environments, and redacted from tool output; `security` output is never shown. The
workflow itself publishes nothing from these jobs: it uploads a 14-day CI artifact (the
`feed` job also leaves a draft release; uploading to the update host stays manual).

### Updater path (D531, build 11 onward)

With the `updater` input (default on), the `build` job packages with
`MODELPLAN_SPARKLE=1`, the version from the `version` input, the build number
`git rev-list --count HEAD` and the feed fixed in the workflow
(`https://updates.modelplan.ai/macos/appcast.xml`). `developer_id.py sign` and
`notarize` then take `--update-feed-url`, check the bundle against exactly that feed
and `desktop/native/update/sparkle-public-key.txt`, and sign Sparkle's
`Autoupdate`, `Updater.app` and framework before the app. The receipt records
`updateCandidate: true` and the feed.

The `feed` job is the only job bound to the `macos-update` environment (owner
approval, `main` only) and reads only the Sparkle key. It never sees a Developer ID or notary key,
and the `sign` job never sees the update keys (`scripts/workflow-policy.mjs`).
It runs `update_publish.py receipt` (the stapled archive of this version, build and
feed only, renamed `ModelPlan-<version>-<build>-arm64.zip`), fetches Sparkle
2.9.6's `sign_update` by pinned URL and SHA-256, signs the archive with
`SPARKLE_ED25519_PRIVATE_KEY` (stdin only, checked against the app's own public
key) into a one-release appcast (`update_feed.py`), and leaves a draft GitHub release
with the archive, `appcast.xml`, `SHA256SUMS` and the receipt. Uploading to
`updates.modelplan.ai` is manual for now, with digest checks
(`desktop/native/update/README.md`).

### Credential helper re-pin

The approved helper is ad-hoc signed and pinned by its bytes
(`desktop/native/credential-agent-artifact-pin.json`, `MODELPLAN_CREDENTIAL_AGENT_SHA256`).
Notarization needs every executable signed with Developer ID, so its bytes change.
The sign step therefore:

1. checks the bundled helper equals the approved pin before any signature;
2. records the SHA-256 of the approved helper with its signature removed
   (`codesign --remove-signature` on a copy);
3. signs the helper (`--identifier ai.modelplan.credential-agent`, no entitlements);
4. requires the signed helper's code, with its signature removed again, to have the
   same SHA-256, and its signature to be the team's Developer ID with hardened runtime;
5. rewrites the bundle's `Contents/Resources/credential-agent.json` with the signed
   `sha256` and `bytes` (`inputSHA256` and `bundleIdentifier` unchanged) before the
   app seal covers it.

The repository pin is not changed: it still names the approved ad-hoc artifact, and
every release proves its signed helper is that code. The receipt keeps
`approvedSHA256`, `signedSHA256` and `unsignedContentSHA256`. If step 4 ever fails
(for example if a toolchain change makes signature removal not byte-identical), the
release stops without re-pinning anything. The fallback is a one-time signed-helper
approval: sign the approved helper once in this environment, upload it, and have the
owner approve its signed hash as a second pin, as was done for the helper itself in
D509. With Developer ID the helper's designated requirement is its identifier and team,
so Keychain grants survive later re-signing; the one change from the ad-hoc helper of
test build 10 to build 11 may ask once.

## Historical routines

`release.py` retains older signing, notarization and appcast helper routines for
historical compatibility. The Developer ID release calls only `fetch-cli`,
`check-archive`, `fetch-sparkle` and `sign_archive` (feed job); the rest, including the
ad-hoc beta appcast stages, has no caller (removal is a follow-up). Their presence is
not an update service or authorization to sign, notarize or publish. Real
release decisions, trusted-candidate verification, user consent and owner
approval remain separate gates.

For local synthetic checks run:

```sh
python3 -m unittest discover -s desktop/native/tools/distribution -p 'test_*.py' -v
node scripts/check-source-policy.mjs
```

The tests exercise fail-closed metadata, architecture, pin and orchestration
boundaries using synthetic fixtures. They do not prove a physical Mac run,
release signing, notarization or a user installation.
