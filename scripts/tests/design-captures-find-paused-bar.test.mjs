// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";

test("the paused Find scenario names a test of its harness, and every picture that test writes", () => {
  const p = plan("Design-captures: 4671-te-find-paused-bar", readCaptures());
  assert.equal(p.error, undefined);
  assert.equal(p.npm, false);
  const [scene] = p.scenarios;
  const tests = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/";
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture4671.swift";
  assert.deepEqual(scene.harnessFiles, [file, `${tests}DesignCapture3051.swift`, `${tests}SurfaceScenes.swift`]);
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const [type, method] = scene.filter.split("/");
  assert.ok(harness.includes(`class ${type}:`) && harness.includes(`func ${method}()`), scene.filter);
  const written = ["dimmed", "after", "bar"];
  for (const name of written) assert.ok(harness.includes(`"find-paused-${name}-\\(suffix)"`), name);
  const pictures = written.flatMap((name) => ["silver", "black"].flatMap((finish) =>
    ["en", "zh"].map((language) => `find-paused-${name}-${finish}-${language}.png`)));
  assert.deepEqual([...scene.outputs].sort(), pictures.sort());
});
