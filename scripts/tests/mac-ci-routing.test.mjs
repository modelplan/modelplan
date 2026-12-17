// SPDX-License-Identifier: MIT
// D512: the Mac job routing table. (a) a job listed self-hosted-only keeps exactly the if/os/task lines it had when the
// table was written (a change is a deliberate routing decision: review it, then run node scripts/mac-ci-routing.mjs --write),
// (b) no caller names a self-hosted label, (c) docs/mac-ci.md carries the same rows. The pinned trusted-mac.yml's own
// fallback conditions (GUI switch, runner switch, actor, ref) are out of scope here (todo d512-gui-admission).
import assert from "node:assert/strict";
import { test } from "node:test";
import { jobLines, read, snapshot } from "../mac-ci-routing.mjs";

import { SHARED_MAC_CHECKS, SHARED_MAC_EVIDENCE } from "../train/shared-mac.mjs";

const routing = JSON.parse(read("scripts/mac-ci-routing.json"));
const code = (lines) => lines.filter((l) => !/^\s*#/.test(l)).join("\n");

test("self-hosted-only jobs keep the routing lines they have on main", () => {
  for (const e of routing.jobs.filter((x) => x.route === "self-hosted")) {
    assert.ok(e.snapshot, e.workflow + " " + e.job + ": has a snapshot");
    assert.equal(snapshot(e.workflow, e.job), e.snapshot, e.workflow + " " + e.job + ": if/os/task changed; a self-hosted-only job must not be re-routed");
  }
});

test("hosted jobs follow their route and no caller names a self-hosted label", () => {
  for (const e of routing.jobs) {
    const lines = jobLines(e.workflow, e.job);
    const label = e.workflow + " " + e.job;
    if (e.via === "runs-on") {
      const ro = lines.find((l) => /^\s+runs-on:/.test(l)) ?? "";
      if (e.route === "self-hosted") assert.match(ro, /self-hosted/, label + ": keeps its self-hosted label");
      else assert.doesNotMatch(ro, /self-hosted/, label);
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

test("docs/mac-ci.md lists every routed job with its route", () => {
  const doc = read("docs/mac-ci.md");
  for (const e of routing.jobs) {
    const row = doc.split("\n").find((l) => l.startsWith("|") && l.includes("`" + e.workflow + "`") && l.includes("`" + e.job + "`"));
    assert.ok(row, e.workflow + " " + e.job + ": row in the docs/mac-ci.md routing table");
    assert.ok(row.includes(e.route), e.workflow + " " + e.job + ": docs row says " + e.route);
    assert.ok(row.includes(e.reason), e.workflow + " " + e.job + ": docs row carries the JSON reason");
  }
});

test("#1952: both shared train jobs use the GitHub-hosted Mac pool", () => {
  for (const [job, image] of [[SHARED_MAC_CHECKS, "macos-15"], [SHARED_MAC_EVIDENCE, "macos-latest"]]) {
    const lines = jobLines("train.yml", job);
    assert.equal(lines.find((line) => /^\s+runs-on:/.test(line))?.trim(), "runs-on: " + image);
    assert.doesNotMatch(code(lines), /self-hosted|modelplan-mac/);
  }
});
