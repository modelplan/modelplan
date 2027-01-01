// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { parseDeclaration, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("the default is Settings general", () => {
  assert.equal(registry.default, "settings-general");
});

test("no declaration selects the default scenario", () => {
  for (const body of ["", null, undefined, "Decision: x\nScenarios: y"]) assert.deepEqual(parseDeclaration(body, registry), { ids: ["settings-general"] });
});

test("a valid list is parsed in order, ignoring case, whitespace and duplicates", () => {
  assert.deepEqual(parseDeclaration("x\r\n  Design-Captures :  2417-Settings-Alerts , settings-general,2417-settings-alerts \r\ny", registry),
    { ids: ["2417-settings-alerts", "settings-general"] });
});

test("an unknown id or empty declaration is rejected", () => {
  const error = parseDeclaration("Design-captures: settings-general, nope", registry).error;
  assert.match(error, /Unknown .*"nope".*Registered: /);
  assert.deepEqual(error.split("Registered: ")[1].split(", "), Object.keys(registry.scenarios).sort());
  assert.match(parseDeclaration("Design-captures:", registry).error, /lists no scenario/);
  assert.match(parseDeclaration("Design-captures: a,,b", registry).error, /Unknown/);
  assert.match(parseDeclaration("Design-captures: x", { default: "x", scenarios: {} }).error, /registry is invalid/);
});
