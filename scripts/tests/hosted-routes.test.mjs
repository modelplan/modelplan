// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { isWorkflowFile, TRUSTED_MAC_PATH, trustedMacPinProblems, workflowProblems } from "../workflow-policy.mjs";

const root = new URL("../../", import.meta.url);

function checkRoutes(files) {
  assert.ok(files[TRUSTED_MAC_PATH], "missing trusted Mac workflow");
  assert.deepEqual(trustedMacPinProblems(files), []);
  for (const [path, source] of Object.entries(files)) {
    if (path !== TRUSTED_MAC_PATH) assert.doesNotMatch(source, /self-hosted/i, path);
    assert.deepEqual(workflowProblems(source, path), [], path);
  }
}

test("D1080: only the pinned trusted Mac workflow may name a self-hosted runner", () => {
  const files = {};
  for (const name of readdirSync(new URL(".github/workflows/", root))) {
    const path = ".github/workflows/" + name;
    if (isWorkflowFile(path)) files[path] = readFileSync(new URL(path, root), "utf8");
  }
  checkRoutes(files);
});

test("D1080: a planted self-hosted route fails the repository check", () => {
  const trusted = readFileSync(new URL(TRUSTED_MAC_PATH, root), "utf8");
  const path = ".github/workflows/planted.yaml";
  const source = "jobs:\n  build:\n    runs-on: [self-hosted, macOS]\n";
  assert.throws(() => checkRoutes({ [TRUSTED_MAC_PATH]: trusted, [path]: source }), /planted\.yaml/);
});
