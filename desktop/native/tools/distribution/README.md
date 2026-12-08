# macOS v1 distribution checks

The v1 neutral build is an ad-hoc-signed Apple silicon application for macOS
15 or later. It does not include Sparkle, a Sparkle feed URL or automatic
updates. The independently approved credential helper remains byte-for-byte
universal and is the only permitted non-arm64 bundle executable. The app and
bundled CLI are arm64-only. The architecture check rejects an unknown or
modified helper, any other non-arm64 Mach-O, `Sparkle.framework` anywhere in
the bundle, and an `SUFeedURL` in the app Info.plist.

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
`build` job has no secrets and builds the same ad-hoc package as the CI path. Only
its `sign` job is bound to the `macos-release` environment (owner as required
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
workflow publishes nothing: it uploads a 14-day CI artifact. Publication and Sparkle
(#1393) are separate.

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
historical compatibility. Neither the v1 CI workflow nor the Developer ID release
calls them. Their presence is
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
