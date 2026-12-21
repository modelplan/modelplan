// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { parseDeclaration, plan, registryProblems } from "../design-captures-plan.mjs";

const registry = JSON.parse(fs.readFileSync(new URL("../../desktop/native/tools/ci/design-capture-registry.json", import.meta.url), "utf8"));

test("the checked-in registry is well formed and names the existing harness files", () => {
  assert.deepEqual(registryProblems(registry), []);
  assert.equal(registry.default, "settings-general");
  const root = new URL("../../", import.meta.url);
  for (const s of Object.values(registry.scenarios)) {
    for (const p of [...s.harnessFiles, ...(s.verifier ? [s.verifier] : [])]) assert.ok(fs.existsSync(new URL(p, root)), p);
  }
});

test("registry validation rejects unsafe or malformed entries", () => {
  const entry = registry.scenarios["settings-general"];
  const make = (patch) => ({ default: "x", scenarios: { x: { ...entry, ...patch } } });
  assert.deepEqual(registryProblems(make({})), []);
  for (const patch of [{ filter: "a b" }, { harnessFiles: ["../x.swift"] }, { harnessFiles: ["README.md"] },
    { swiftFlags: ["-Xevil"] }, { npmBuild: "yes" }, { outputs: ["a/b"] }, { outputs: [] }, { verifier: "/bin/sh" }]) {
    assert.notDeepEqual(registryProblems(make(patch)), [], JSON.stringify(patch));
  }
  assert.notDeepEqual(registryProblems({ default: "nope", scenarios: {} }), []);
});

test("no declaration selects the default scenario", () => {
  for (const body of ["", null, undefined, "Decision: x\nScenarios: y"]) assert.deepEqual(parseDeclaration(body, registry), { ids: ["settings-general"] });
});

test("a valid list is parsed in order, ignoring case, whitespace and duplicates", () => {
  assert.deepEqual(parseDeclaration("x\r\n  Design-Captures :  2417-Settings-Alerts , settings-general,2417-settings-alerts \r\ny", registry),
    { ids: ["2417-settings-alerts", "settings-general"] });
});

test("an unknown id or empty declaration is rejected", () => {
  assert.match(parseDeclaration("Design-captures: settings-general, nope", registry).error, /Unknown .*"nope".*Registered: settings-general, 2417-settings-alerts/);
  assert.match(parseDeclaration("Design-captures:", registry).error, /lists no scenario/);
  assert.match(parseDeclaration("Design-captures: a,,b", registry).error, /Unknown/);
  assert.match(parseDeclaration("Design-captures: x", { default: "x", scenarios: {} }).error, /registry is invalid/);
});

test("the plan carries the registry entry and whether npm is needed", () => {
  const p = plan("Design-captures: 2417-settings-alerts", registry);
  assert.equal(p.npm, true);
  assert.equal(p.scenarios[0].filter, "G1SettingsJourneys/testHostedDesignCapture2417");
  assert.equal(plan("", registry).npm, false);
});
