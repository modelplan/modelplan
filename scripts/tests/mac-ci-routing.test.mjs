// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { jobLines, read } from "../mac-ci-routing.mjs";
import { NATIVE_HEADLESS_ROUTE, TRUSTED_MAC_ROUTE, TRUSTED_MAC_PATH, workflowProblems } from "../workflow-policy.mjs";

import { SHARED_MAC_CHECKS, SHARED_MAC_DOCK, SHARED_MAC_EVIDENCE } from "../train/shared-mac.mjs";

const routing = JSON.parse(read("scripts/mac-ci-routing.json"));
const code = (lines) => lines.filter((l) => !/^\s*#/.test(l)).join("\n");


test("hosted jobs follow their route and no caller names a self-hosted label", () => {
  for (const e of routing.jobs) {
    const lines = jobLines(e.workflow, e.job);
    const label = e.workflow + " " + e.job;
    if (e.via === "runs-on") {
      const ro = lines.find((l) => /^\s+runs-on:/.test(l)) ?? "";
      assert.doesNotMatch(ro, /self-hosted/, label);
      continue;
    }
    const text = code(lines);
    assert.match(text, /uses: modelplan\/modelplan\/\.github\/workflows\/trusted-mac\.yml@[0-9a-f]{40}/, label + ": calls the pinned trusted-mac.yml");
    assert.doesNotMatch(text, /self-hosted|modelplan-mac/, label + ": callers never hard-code a self-hosted label");
    const os = (lines.find((l) => /^\s+os:/.test(l)) ?? "").trim();
    if (e.os === "macos-15") assert.match(os, /macos-15/, label);
    if (e.os === "matrix-macos-15") {
      assert.match(os, /"macos-15"/, label + ": matrix macOS leg is hosted macos-15");
      assert.doesNotMatch(os, /macos-latest/, label + ": matrix must not use macos-latest (owner Macs)");
    }
  }
});

test("#4593: hosted callers pass no owner selection", () => {
  for (const { workflow, job, route } of routing.jobs) {
    assert.equal(route, "hosted");
    const caller = code(jobLines(workflow, job));
    assert.doesNotMatch(caller, /fallback_attempt|nongui-pool|gui-pool/);
  }
  assert.match(code(jobLines("desktop.yml", "native-headless")), /^\s+os: macos-latest$/m);
});

test("#2130: workflow policy requires attempt-bound PR admission for the revised native-headless route", () => {
  const trusted = read(TRUSTED_MAC_PATH);
  const headless = jobLines("trusted-mac.yml", "native-headless").join("\n");
  const currentRoute = headless.includes(NATIVE_HEADLESS_ROUTE) ? NATIVE_HEADLESS_ROUTE : TRUSTED_MAC_ROUTE;
  assert.ok(headless.includes(currentRoute));
  // Exercise the revised route before the workflow and its pin land.
  const revised = trusted.replace(headless, headless.replace(currentRoute, NATIVE_HEADLESS_ROUTE));
  assert.notEqual(NATIVE_HEADLESS_ROUTE, TRUSTED_MAC_ROUTE);
  assert.equal(revised.split(NATIVE_HEADLESS_ROUTE).length - 1, 1, "only native-headless has the new route");
  assert.doesNotMatch(NATIVE_HEADLESS_ROUTE, /inputs.task == 'native-headless' && github.event_name == 'merge_group'/);
  assert.deepEqual(workflowProblems(revised, TRUSTED_MAC_PATH), []);
  const unboundRoute = NATIVE_HEADLESS_ROUTE.replace(" && inputs.fallback_attempt == github.run_attempt", "");
  assert.notEqual(unboundRoute, NATIVE_HEADLESS_ROUTE);
  assert.ok(workflowProblems(revised.replace(NATIVE_HEADLESS_ROUTE, unboundRoute), TRUSTED_MAC_PATH).length);
});

test("docs/mac-ci.md lists every routed job with its route", () => {
  const doc = read("docs/mac-ci.md");
  for (const e of routing.jobs) {
    const row = doc.split("\n").find((l) => l.startsWith("|") && l.includes("`" + e.workflow + "`") && l.includes("`" + e.job + "`"));
    assert.ok(row, e.workflow + " " + e.job + ": row in the docs/mac-ci.md routing table");
    assert.ok(row.includes(e.route), e.workflow + " " + e.job + ": docs row says " + e.route);
    assert.ok(row.includes(e.reason), e.workflow + " " + e.job + ": docs row carries the JSON reason");
  }
});

test("#1952: shared train jobs use the GitHub-hosted Mac pool", () => {
  for (const [job, image] of [[SHARED_MAC_CHECKS, "macos-15"], [SHARED_MAC_DOCK, "macos-15"], [SHARED_MAC_EVIDENCE, "macos-latest"]]) {
    const lines = jobLines("train.yml", job);
    assert.equal(lines.find((line) => /^\s+runs-on:/.test(line))?.trim(), "runs-on: " + image);
    assert.doesNotMatch(code(lines), /self-hosted|modelplan-mac/);
  }
});
