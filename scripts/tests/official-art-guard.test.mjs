// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { officialArtProblems, splitJobs } from "../official-art-guard.mjs";

const dir = fileURLToPath(new URL("../../.github/workflows/", import.meta.url));

const GOOD = `jobs:
  art-gui:
    if: \${{ github.event_name == 'merge_group' || (github.event_name == 'push' && github.ref == 'refs/heads/main') }}
    runs-on: macos-15
    environment: official-art
    steps:
      - run: fetch
        env:
          OFFICIAL_ART_TOKEN: \${{ secrets.OFFICIAL_ART_TOKEN }}
      - if: \${{ always() }}
        run: rm -rf "$RUNNER_TEMP/official-art"
`;
const withJob = (edit) => edit(GOOD);

test("every real workflow passes the official-art rules", () => {
  for (const f of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) assert.deepEqual(officialArtProblems(readFileSync(dir + f, "utf8"), f), [], f);
});

test("a compliant art job passes and is found", () => {
  assert.equal(splitJobs(GOOD).length, 1);
  assert.deepEqual(officialArtProblems(GOOD), []);
});

test("art for pull_request, dispatch or without the environment fails", () => {
  assert.ok(officialArtProblems(withJob((t) => t.replace("github.event_name == 'merge_group'", "github.event_name == 'pull_request'"))).length);
  assert.ok(officialArtProblems(withJob((t) => t.replace("merge_group", "workflow_dispatch"))).length);
  assert.ok(officialArtProblems(withJob((t) => t.replace("    environment: official-art\n", ""))).some((p) => /environment/.test(p)));
  assert.ok(officialArtProblems(withJob((t) => t.replace(/    if: .*\n/, ""))).some((p) => /limited to/.test(p)));
});

test("any upload from an art job fails, including screenshots and caches", () => {
  for (const use of ["actions/upload-artifact@v4", "actions/upload-pages-artifact@v3", "actions/cache/save@v4", "actions/cache@v4"]) {
    const t = withJob((x) => x.replace("      - run: fetch", `      - uses: ${use}\n      - run: fetch`));
    assert.ok(officialArtProblems(t).some((p) => /uploads nothing/.test(p)), use);
  }
});

test("art must be deleted by an always() step", () => {
  assert.ok(officialArtProblems(withJob((t) => t.replace(/      - if: .*\n.*\n/, ""))).some((p) => /deletes the art/.test(p)));
});

test("art used by a job with no OFFICIAL_ART marker is not flagged (other jobs untouched)", () => {
  assert.deepEqual(officialArtProblems("jobs:\n  a:\n    runs-on: macos-15\n    steps:\n      - uses: actions/upload-artifact@v4\n"), []);
});
