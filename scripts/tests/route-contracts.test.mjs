// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { findRouteContracts, replayPassed, routeContracts } from "../merge-gates/route-contracts.mjs";
import { selectChecks } from "../preflight.mjs";
import { portTouch } from "../merge-gates/rules.mjs";

test("D702 selects route tests for their own adapter and shared reader code", () => {
  const ids = (files) => findRouteContracts(files).map(({ id }) => id);
  const all = routeContracts.map(({ id }) => id);
  assert.deepEqual(ids(["cli/internal/quota/zcode_login.go"]), ["zcode.signin"]);
  for (const path of ["cli/internal/readers/admission.go", "cli/internal/rows/build.go", "cli/internal/appserver/refresh.go"]) {
    assert.equal(portTouch([path]), true);
    assert.deepEqual(ids([path]), all);
  }
  assert.deepEqual(ids(["cli/internal/appserver/plugin.go", "docs/readers/zai.md"]), []);
  assert.ok(selectChecks({ changed: ["cli/internal/rows/build.go"], goAvailable: true })
    .some(({ name }) => name === "reader route contracts"));
});

test("D702 requires a passing selected test, not a package exit or a skipped replay", () => {
  const event = (Action, Test) => JSON.stringify({ Action, Test });
  const events = [event("pass"), event("skip", "TestReplay/route"), event("pass", "TestReplay/other")];
  assert.equal(replayPassed(events.join("\n"), "TestReplay/route"), false);
  assert.equal(replayPassed([...events, event("pass", "TestReplay/route/sample")].join("\n"), "TestReplay/route"), true);
  assert.equal(replayPassed(event("fail", "TestReplay/route"), "TestReplay/route"), false);
});
