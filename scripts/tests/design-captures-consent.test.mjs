// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("the consent scene captures the first run, the tour and Quota in both finishes and languages", () => {
  const p = plan("Design-captures: te-consent-location", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, true);
  const [s] = p.scenarios;
  const harness = s.harnessFiles.map(file => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")).join("\n");
  assert.match(harness, new RegExp(`func ${s.filter.split("/")[1]}\\(\\) async throws \\{\\s*try await edgeCaptures\\("te-consent-location"\\)`));
  const pictures = ["first-run-mixed", "first-run-tour", "quota-consent"];
  assert.match(harness, /for variant in \["first-run-mixed", "first-run-tour", "quota-consent"\]/);
  for (const name of pictures) assert.match(harness, new RegExp(`case [^\n]*"${name}"[^\n]*:`));
  assert.deepEqual(s.outputs, ["manifest.json", ...pictures.flatMap(name => ["silver", "black"].flatMap(finish =>
    ["en-US", "zh-CN"].map(locale => `${name}-${finish}-${locale}.png`)))]);
});
