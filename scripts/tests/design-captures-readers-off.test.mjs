// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("#4248 captures the readers-off Settings pages and status menu in both finishes and languages", () => {
  const result = plan("Design-captures: 4248-te-readers-off-native", registry);
  assert.equal(result.error, undefined);
  const [scene] = result.scenarios;
  assert.equal(scene.filter, "SettingsWindowCaptureTests/testHostedDesignCapture4248");
  const harness = fs.readFileSync(new URL("../../" + scene.harnessFiles[0], import.meta.url), "utf8");
  assert.ok(harness.includes("extension SettingsWindowCaptureTests"));
  assert.ok(harness.includes("func testHostedDesignCapture4248()"));
  const surfaces = ["settings-diag", "settings-subscriptions", "status-menu"];
  const expected = [];
  for (const finish of ["silver", "black"]) {
    for (const locale of ["en-US", "zh-CN"]) {
      for (const surface of surfaces) expected.push(`${surface}-readers-off-${finish}-${locale}.png`);
    }
  }
  assert.deepEqual(scene.outputs, expected);
});
