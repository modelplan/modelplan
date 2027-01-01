// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import path from "node:path";
import { plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("the missing usage captions have both Quota views and Usage in Chinese on both finishes (#3691)", async () => {
  const id = "3691-te-no-usage-source";
  const result = plan("Design-captures: " + id, registry);
  assert.equal(result.error, undefined);
  const [scenario] = result.scenarios;
  const views = ["quota-all", "quota-single-reported", "quota-single-fallback", "usage"];
  assert.deepEqual(scenario.outputs, ["manifest.json", ...["silver", "black"].flatMap(finish =>
    views.map(view => `deck-no-usage-source-${view}-${finish}-zh-CN.png`))]);
  const offered = registry.surfaces.filter(surface => surface.scenarios.includes(id)).map(surface => surface.path.split("/")[2]);
  assert.deepEqual(offered, ["ModelPlanTEShell", "ModelPlanCockpitShell", "ModelPlanCockpitWeb"]);

  const harness = scenario.harnessFiles.map(file => fs.readFileSync(new URL("../../" + file, import.meta.url), "utf8")).join("\n");
  assert.ok(harness.includes(`func ${scenario.filter.split("/")[1]}()`));
  const script = harness.split('private static let reviewScenes = """')[1].split('"""')[0];
  const reviewScene = Function(script + "\nreturn reviewScene")();
  const { teEdgeFixture } = await import("../../desktop/tests/cockpit/te-edge-fixture.mjs");
  const data = reviewScene(teEdgeFixture, "no-usage-source", "2026-12-24T12:00:00Z", "kiro");
  const rows = data.projection.rows;
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].name.zh, rows[1].name.zh);
  assert.deepEqual(data.history.providerHistory, [{ tool: rows[0].id, availability: "not_offered" }]);
  assert.equal(rows[1].id, "kiro");
  assert.ok(rows.every(row => row.accounts[0].credits === null));
  assert.equal(data.history.recordingSince, null);
  assert.equal(data.history.dailyFrom, null);
  assert.deepEqual(data.history.subscriptions, []);
  assert.equal(data.history.usage, undefined);
  assert.equal(data.history.cost, undefined);
  assert.deepEqual(data.subscriptions.map(sub => sub.accounts[0].tool), rows.map(row => row.id));
});
