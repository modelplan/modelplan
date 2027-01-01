// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import path from "node:path";
import { plan, readCaptures } from "../design-captures-plan.mjs";
import { assertListed } from "./design-captures-helpers.mjs";

const registry = readCaptures();

test("#3720 captures Usage All without a total in three ranges, both finishes and both languages", () => {
  const id = "3720-usage-all-no-total";
  const p = plan("Design-captures: " + id, registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, true);
  const [scenario] = p.scenarios;
  const harness = scenario.harnessFiles.map(file => fs.readFileSync(new URL("../../" + file, import.meta.url), "utf8")).join("\n");
  const states = ["usage-all-today", "usage-all-7d-record-inside-range", "usage-all-30d-record-before-range"];
  assertListed(scenario, states);
  for (const state of states) assert.ok(harness.includes(`"${state}"`));
  const pictures = states.flatMap(state => ["silver", "black"].flatMap(finish =>
    ["en-US", "zh-CN"].map(locale => `deck-${state}-${finish}-${locale}.png`)));
  assert.deepEqual(scenario.outputs, ["manifest.json", ...pictures]);
  assert.deepEqual(registry.surfaces.filter(s => s.scenarios.includes(id)).map(s => s.path.split("/")[2]),
    ["ModelPlanTEShell", "ModelPlanCockpitShell", "ModelPlanCockpitWeb"]);
});
