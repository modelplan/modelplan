// SPDX-License-Identifier: MIT
// #2933: the cockpit unit tests that read files outside desktop/cockpit. The whole unit suite runs only in the WebKit job
// (u11-cockpit.yml), which most of those files do not start, so repo-checks.yml runs this list on every pull request and
// scripts/preflight.mjs runs the rows whose files changed. The tests stay where they are; this is the one list of them.
//   node scripts/outside-cockpit-tests.mjs          run them all (compile first: tsc in desktop/cockpit)
//   node scripts/outside-cockpit-tests.mjs --list   print each test and what it opens
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CAPTURE = "schema/app-cli/captures/WireCockpitData.json";
const PROVIDERS = ["desktop/tests/shared/provider-surfaces.json", "desktop/tests/shared/provider-zcode-login.json"];

// Test name -> what it opens outside desktop/cockpit and desktop/tests/cockpit. A trailing "/" means everything below it.
export const OUTSIDE_TESTS = {
  // Native Swift text and its fixtures.
  "d516-glossary": ["desktop/native/"],
  "d516-ui-tokens": ["desktop/native/", "desktop/scripts/gen-ui-tokens.mjs", "desktop/shared/ui-tokens.json"],
  "maker-colour-source": ["desktop/native/"],
  "native-control-scenarios": ["desktop/native/ModelPlanTEShell/fidelity/", "desktop/native/ModelPlanTEShell/tools/"],
  "deck-click-list": ["desktop/native/ModelPlanAppIntegration/Tests/"],
  "plugins": ["desktop/native/ModelPlanSettings/Sources/"],
  // Wording across the clients, the docs and the top-level pages.
  "d514-run-out": ["desktop/", "clients/", "docs/", "README.md", "README.zh-CN.md", "CHANGELOG.md"],
  // Bundle, shared tables and official visuals.
  "bundle": ["LICENSE", "source-policy.json", "desktop/official-visuals/", "desktop/third-party/", "schema/app-cli/",
    "scripts/check-porthole-pack.mjs", "scripts/check-visual-pack.mjs", "scripts/visual-pack-format.mjs"],
  "internal-visual-boundary": ["scripts/check-porthole-pack.mjs", "scripts/check-visual-pack.mjs", "scripts/visual-pack-format.mjs"],
  "rocket-frozen": ["desktop/native/ModelPlanAppIntegration/Tests/", "desktop/native/ModelPlanCockpitWeb/Sources/",
    "desktop/native/verification/walkthrough/", "desktop/shared/te/layout/", ...PROVIDERS, "schema/app-cli/", "scripts/merge-gates/visual.mjs",
    "testdata/cost-fixture/"],
  "te-params": ["desktop/native/ModelPlanTEShell/Sources/", "desktop/official-visuals/", "desktop/shared/te/params/", "scripts/generate-te-shell-scenes.mjs"],
  "te-layout": ["desktop/official-visuals/", "desktop/shared/te/"],
  "d700-skin-tokens": ["desktop/shared/ui-tokens.json"],
  "alert-lamp-blink": ["desktop/official-visuals/cockpit/strip/"],
  "skin-livery": ["desktop/official-visuals/", "source-policy.json"],
  "te-rest-details": ["desktop/official-visuals/te/"],
  "throttle-art": ["desktop/official-visuals/"],
  "throttle-ghost-grip": ["desktop/official-visuals/"],
  // The approved design reference: a git grep over desktop/ and scripts/, and the WebKit job's watched paths.
  "te-reference": ["desktop/", "scripts/", ".github/workflows/u11-cockpit.yml"],
  // Opens nothing outside today. It reads fidelity/harness.mjs as text, and that helper's fixture.mjs names a schema capture.
  "te-proto-diff": [],
  // Merge-gate code.
  "d700-rocket-skin": ["scripts/merge-gates/visual.mjs"],
  "visual-diff": ["scripts/merge-gates/", "scripts/ci-ok/"],
  // Shared test data.
  "alr-50-alert-sentences": ["desktop/tests/shared/alert-sentences.json"],
  "b8-owner-61-zcode-vanish": ["desktop/tests/shared/b8-owner-61-zcode-vanish.json", ...PROVIDERS, CAPTURE],
  "bridge": [...PROVIDERS, CAPTURE],
  "g8-reader-causes": ["desktop/tests/shared/reader-causes.json"],
  "model-display-rules": [...PROVIDERS, CAPTURE],
  "news-clock": ["desktop/tests/shared/direct-reset-restart.json", CAPTURE],
  "reserve-expiry": ["desktop/tests/shared/reserve-expiry.json"],
  "seen-subscriptions": ["desktop/tests/shared/seen-subscriptions.json", "schema/app-cli/captures/"],
  "te-audit-invariants": PROVIDERS,
  "estimated-cost-v16": ["testdata/client-v1.6/"],
  "independent-cost": ["testdata/cost-fixture/"],
  "te-zcode-timeout": ["cli/internal/rows/testdata/"],
  "q2-quota-display": ["cli/internal/rows/testdata/", "schema/app-cli/captures/", "testdata/cost-fixture/"],
  // The CLI wire contract and its captures.
  "announced-exact-moment": [CAPTURE],
  "aud-07-overage-full": [CAPTURE],
  "b7-effort-page": [CAPTURE],
  "b9-owner-80-account-working": [CAPTURE],
  "base-bell-binding": [CAPTURE],
  "build13-fixture-isolation": [CAPTURE],
  "calendar": [CAPTURE],
  "caution-reset-plan-target": [CAPTURE],
  "caution-tentative-peak": [CAPTURE],
  "d277-first-screen": [CAPTURE],
  "d544-api-accounts": ["schema/app-cli/captures/"],
  "details-adapter": ["schema/app-cli/captures/"],
  "details-contract": [CAPTURE],
  "estimated-cost": [CAPTURE],
  "g3-178-unticked-subscription-models": [CAPTURE],
  "generate-wire": ["schema/app-cli/"],
  "hud-frontier": [CAPTURE],
  "member-identity": [CAPTURE],
  "member-order": [CAPTURE],
  "p2-31-surfaces": ["schema/app-cli/surfaces/"],
  "plan-models": [CAPTURE],
  "porthole-scene": ["desktop/official-visuals/runtime/field-scene/", CAPTURE],
  "prototype-data-adapter": [CAPTURE],
  "provider-catalogue-parity": ["schema/app-cli/provider-descriptors.json"],
  "provider-id-branches": [CAPTURE],
  "q1-window-deadlines": ["schema/app-cli/captures/"],
  "te-glance-retained-lanes": [CAPTURE],
  "te-unread": [CAPTURE],
  "te-web-rulings": ["schema/app-cli/captures/"],
  "unscored-models-1208": [CAPTURE],
  "where-usage": ["schema/app-cli/captures/WireCockpitHistory.json"],
  "window-freshness": [CAPTURE],
};
// Also reads outside (native Swift, Go readers) and has its own step: repo-checks "Provider literal inventory and
// shrink-only baseline", preflight "provider literal inventory".
export const OWN_STEP = "provider-literal-baseline";

export const testPath = (name) => `desktop/tests/cockpit/unit/${name}.test.mjs`;
export const opens = (entry, file) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry);
export const outsideTestsFor = (changed) => Object.entries(OUTSIDE_TESTS)
  .filter(([, entries]) => entries.some((entry) => changed.some((file) => opens(entry, file))))
  .map(([name]) => testPath(name));

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--list")) {
    for (const [name, entries] of Object.entries(OUTSIDE_TESTS)) console.log(`${testPath(name)}: ${entries.join(" ")}`);
  } else {
    const run = spawnSync(process.execPath, ["--test", ...Object.keys(OUTSIDE_TESTS).map(testPath)],
      { cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: "inherit" });
    process.exit(run.status ?? 1);
  }
}
