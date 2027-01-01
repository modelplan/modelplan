// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("the three later scenarios are offered for the registered directories they show (#3621, #3515)", () => {
  const offered = (id) => registry.surfaces.filter((s) => s.scenarios.includes(id)).map((s) => s.path.split("/")[2]);
  assert.deepEqual(offered("3621-te-remove-subscription"), ["ModelPlanSettings"]);
  assert.deepEqual(offered("3515-te-reset-arrival-card"), ["ModelPlanTEShell"]);
  assert.deepEqual(offered("3515-te-reset-arrival-card-states"), ["ModelPlanTEShell"]);
  assert.deepEqual(offered("3515-te-reset-arrival-deck"), ["ModelPlanTEShell", "ModelPlanCockpitShell", "ModelPlanCockpitWeb"]);
});
