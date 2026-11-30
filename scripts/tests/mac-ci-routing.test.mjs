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

// The pinned trusted-mac.yml sends a job to the owner Macs only for these tasks, os macos-latest and its admission terms;
// anything else (another task such as native-hosted-gui or native-headless, another os, a disabled GUI switch, a tag ref)
// runs on a hosted Mac. An owner-only caller must therefore name an owner task and decline the inadmissible events itself.
export function ownerRouteProblems(e, lines) {
  const code = lines.filter((l) => !/^\s*#/.test(l));
  const text = code.join("\n");
  const problems = [];
  if (!/^\s+os: macos-latest\s*$|^\s+- macos-latest\s*$/m.test(text)) problems.push("os must stay macos-latest");
  if (/macos-15|macos-14|ubuntu/.test(text)) problems.push("must not be routed to a hosted os");
  const task = code.find((l) => /^\s+task:/.test(l)) ?? "";
  const literals = [...task.replace(/^.*?\s&&\s(?='[\w-]+'\s*\|\|)/, "").matchAll(/'([\w-]+)'|task:\s*([\w-]+)\s*$/g)].map((m) => m[1] ?? m[2]);
  if (!literals.length || !literals.every((x) => e.tasks.includes(x))) problems.push("task " + task.trim() + " is not an owner task " + e.tasks.join("/"));
  const ifLine = code.find((l) => /^\s{4}if:/.test(l)) ?? "";
  for (const term of e.requires) if (!ifLine.includes(term)) problems.push("if: must carry " + term + " so a hosted fallback never runs it");
  return problems;
}

test("the owner-route check catches hosted-task substitution, disabled admission and tag probes", () => {
  const ok = ["  native:", "    if: ${{ x && vars.MAC_CI_GUI == 'enabled' }}", "    uses: a/b/.github/workflows/trusted-mac.yml@" + "0".repeat(40), "    with:", "      task: native", "      os: macos-latest"];
  const e = { tasks: ["native"], requires: ["vars.MAC_CI_GUI == 'enabled'"] };
  assert.deepEqual(ownerRouteProblems(e, ok), []);
  assert.notDeepEqual(ownerRouteProblems(e, ok.map((l) => l.replace("task: native", "task: native-hosted-gui"))), []);
  assert.notDeepEqual(ownerRouteProblems(e, ok.map((l) => l.replace(" && vars.MAC_CI_GUI == 'enabled'", ""))), []);
  assert.notDeepEqual(ownerRouteProblems(e, ok.map((l) => l.replace("os: macos-latest", "os: macos-15"))), []);
  const probe = { tasks: ["gui-probe", "probe"], requires: ["startsWith(github.ref, 'refs/heads/')"] };
  const p = ["  runner-probe:", "    if: ${{ a && startsWith(github.ref, 'refs/heads/') }}", "    with:", "      task: ${{ b && 'gui-probe' || 'probe' }}", "      os: macos-latest"];
  assert.deepEqual(ownerRouteProblems(probe, p), []);
  assert.notDeepEqual(ownerRouteProblems(probe, p.map((l) => l.replace(" && startsWith(github.ref, 'refs/heads/')", ""))), []);
});

test("each admission term of an owner-only caller is required on its own", () => {
  for (const e of routing.jobs.filter((x) => x.requires)) {
    const lines = jobLines(e.workflow, e.job);
    assert.deepEqual(ownerRouteProblems(e, lines), [], e.job);
    for (const term of e.requires) {
      const without = lines.map((l) => (/^\s{4}if:/.test(l) ? l.split(term).join("true") : l));
      assert.notDeepEqual(ownerRouteProblems(e, without), [], e.job + ": dropping " + term + " must be caught");
    }
  }
  for (const job of ["native", "native-owner-gui"]) {
    const e = routing.jobs.find((x) => x.job === job);
    for (const term of ["vars.MAC_CI_RUNNER_V2 == 'self-hosted'", "vars.MAC_CI_GUI == 'enabled'"]) assert.ok(e.requires.includes(term), job + " requires " + term);
  }
});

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
    assert.doesNotMatch(text.split("vars.MAC_CI_RUNNER_V2 == 'self-hosted'").join(""), /self-hosted|modelplan-mac/, label + ": callers never hard-code a self-hosted label");
    const os = osOf(lines);
    if (e.route === "self-hosted") {
      assert.deepEqual(ownerRouteProblems(e, lines), [], label);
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
