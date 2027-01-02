// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("the first-run scenario runs the pull request's capture from its harness and requires every picture (#2976)", () => {
  const p = plan("Design-captures: 2976-te-first-run", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, true, "the page is the official build");
  const [scenario] = p.scenarios;
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture2976.swift";
  assert.deepEqual(scenario.harnessFiles, [file]);
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  assert.ok(harness.includes(`func ${scenario.filter.split("/")[1]}()`));
  const pictures = ["list", "consent", "none", "failed", "list-sign-in", "consent-sign-in", "consent-grok-sign-in", "consent-kimi-sign-in", "looking", "keychain", "default", "not-saved", "allowed", "sources",
    "end", "end-nothing-allowed", "end-offer", "offer-claude-code-installed", "offer-codex-installed", "offer-confirm", "offer-not-installed",
    "offer-sending", "offer-instructions", "offer-planned", "offer-unverified", "offer-unknown", "offer-full-list", "offer-confirm-full-list"].flatMap((state) => ["silver", "black"].flatMap((finish) =>
    ["en-US", "zh-CN"].map((locale) => `first-run-${state}-${finish}-${locale}.png`)));
  assert.deepEqual([...scenario.outputs].sort(), [...pictures, "manifest.json"].sort());
});
