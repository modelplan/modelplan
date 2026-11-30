// SPDX-License-Identifier: MIT
// D512: a job listed as self-hosted-only in scripts/mac-ci-routing.json must not be routed to hosted, a job listed as
// hosted must not name a self-hosted route, and docs/mac-ci.md carries the same table.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const routing = JSON.parse(read("scripts/mac-ci-routing.json"));

function jobLines(workflow, job) {
  const lines = read(".github/workflows/" + workflow).split("\n");
  const start = lines.findIndex((l) => l === "  " + job + ":");
  assert.notEqual(start, -1, workflow + ": job " + job);
  const end = lines.findIndex((l, i) => i > start && /^  [A-Za-z][\w-]*:\s*$/.test(l) || /^[A-Za-z_"'-]+:/.test(l) && i > start);
  return lines.slice(start, end === -1 ? lines.length : end);
}
const osOf = (lines) => (lines.find((l) => /^\s+os:/.test(l)) ?? "").trim();

test("every routed job exists and follows its declared route", () => {
  for (const e of routing.jobs) {
    const lines = jobLines(e.workflow, e.job);
    const text = lines.filter((l) => !/^\s*#/.test(l)).join("\n");
    const label = e.workflow + " " + e.job;
    if (e.via === "runs-on") {
      const ro = lines.find((l) => /^\s+runs-on:/.test(l)) ?? "";
      if (e.route === "self-hosted") assert.match(ro, /self-hosted/, label + ": must keep its self-hosted label");
      else assert.doesNotMatch(ro, /self-hosted/, label + ": must not name a self-hosted label");
      continue;
    }
    assert.match(text, /uses: modelplan\/modelplan\/\.github\/workflows\/trusted-mac\.yml@[0-9a-f]{40}/, label + ": calls the pinned trusted-mac.yml");
    assert.doesNotMatch(text, /self-hosted|modelplan-mac/, label + ": callers never hard-code a self-hosted label");
    const os = osOf(lines);
    if (e.route === "self-hosted") {
      // The pinned workflow sends only os macos-latest to the owner Macs; any other os (macos-15, macos-14, ubuntu) is hosted.
      assert.match(text, /^\s+os: macos-latest\s*$|^\s+- macos-latest\s*$/m, label + ": self-hosted only, so its os must stay macos-latest");
      assert.doesNotMatch(text, /macos-15|macos-14|ubuntu/, label + ": self-hosted only, must not be routed to hosted");
    } else if (e.os === "macos-15") {
      assert.match(os, /macos-15/, label + ": hosted macos-15");
    } else if (e.os === "matrix-macos-15") {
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
  }
});
