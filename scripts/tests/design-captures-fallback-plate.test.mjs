// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("the fallback plate scenario takes its sample points from the app's key frames", () => {
  const [s] = plan("Design-captures: 2365-te-glance-fallback-plate", registry).scenarios;
  const harness = fs.readFileSync(new URL(`../../${s.harnessFiles[0]}`, import.meta.url), "utf8");
  assert.match(harness, /descendant\("previous"\) as\? TECompactPlate\.Request/);
  assert.match(harness, /for key in keys \{\s*let x = Int\(key\.midX\), y = Int\(key\.maxY\)/);
});

test("the Glance fallback plate scenario names a test of its harness, and every picture that test writes", () => {
  const p = plan("Design-captures: 2365-te-glance-fallback-plate", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, false);
  const [s] = p.scenarios;
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture2365.swift";
  assert.deepEqual(s.harnessFiles, [file]);
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const [type, method] = s.filter.split("/");
  assert.ok(harness.includes(`class ${type}:`) && harness.includes(`func ${method}()`), s.filter);
  // The switch to the plate without the material exists only in #2780, so this scenario asks for it.
  assert.deepEqual(s.swiftFlags, ["-DMODELPLAN_GLANCE_FALLBACK_KEYS"]);
  assert.ok(harness.includes(`#if ${s.swiftFlags[0].slice(2)}\n`));
  assert.deepEqual(s.outputs, ["silver", "black"].flatMap((finish) => ["1x", "keys-8x"].map((size) => `glance-fallback-plate-${finish}-${size}.png`)));
});
