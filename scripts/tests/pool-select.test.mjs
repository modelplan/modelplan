// SPDX-License-Identifier: MIT
// Dual-pool selector: scripts/ci-pool/select.mjs, and its wiring in desktop.yml and mac-compile.yml.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { decide, ownerGuiNeeded } from "../ci-pool/select.mjs";

const L = "modelplan-mac-gui", now = Date.parse("2026-12-02T12:00:00Z");
const job = (status, minutesAgo = 1, extra = {}) => ({ status, labels: ["self-hosted", L], created_at: new Date(now - minutesAgo * 60000).toISOString(), run_id: 1, ...extra });
const base = { label: L, ownerValue: "owner-mac", capacity: 2, fallbackMinutes: 15, now, ownRunId: 99 };
const runner = (status, busy) => ({ status, busy, labels: [{ name: "self-hosted" }, { name: L }] });

test("a forced pool wins over any load", () => {
  assert.equal(decide({ ...base, force: "hosted", jobs: [] }).pool, "hosted");
  assert.equal(decide({ ...base, force: "owner-mac", jobs: [job("in_progress"), job("in_progress")] }).pool, "owner-mac");
  assert.equal(decide({ ...base, force: "bogus", jobs: [] }).pool, "owner-mac", "an unknown value is not a force");
});

test("job counts: owner while a slot is free, hosted when full", () => {
  assert.equal(decide({ ...base, jobs: [] }).pool, "owner-mac");
  assert.equal(decide({ ...base, jobs: [job("in_progress")] }).pool, "owner-mac");
  assert.equal(decide({ ...base, jobs: [job("in_progress"), job("in_progress")] }).pool, "hosted");
  assert.equal(decide({ ...base, jobs: [job("in_progress"), job("queued")] }).pool, "hosted");
  assert.equal(decide({ ...base, jobs: [job("completed")] }).pool, "owner-mac");
});

test("jobs of other labels and of this run do not count", () => {
  const other = { status: "in_progress", labels: ["self-hosted", "modelplan-mac-nongui"], created_at: new Date(now).toISOString(), run_id: 2 };
  assert.equal(decide({ ...base, jobs: [other, other, other] }).pool, "owner-mac");
  assert.equal(decide({ ...base, jobs: [job("queued", 1, { run_id: 99 }), job("in_progress", 1, { run_id: 99 })] }).pool, "owner-mac");
});

test("a job queued longer than the fallback means the pool is saturated or offline: hosted", () => {
  assert.equal(decide({ ...base, jobs: [job("queued", 16)] }).pool, "hosted");
  assert.equal(decide({ ...base, jobs: [job("queued", 5)] }).pool, "owner-mac", "a young queued job still leaves a slot");
  assert.equal(decide({ ...base, fallbackMinutes: 3, jobs: [job("queued", 5)] }).pool, "hosted");
});

test("runner list: offline and busy runners go hosted, an idle one goes owner", () => {
  assert.equal(decide({ ...base, runners: [runner("offline", false), runner("offline", false)] }).pool, "hosted");
  assert.equal(decide({ ...base, runners: [runner("online", true), runner("online", true)] }).pool, "hosted");
  assert.equal(decide({ ...base, runners: [runner("online", true), runner("online", false)] }).pool, "owner-mac");
  assert.equal(decide({ ...base, runners: [runner("online", false)], jobs: [job("queued")] }).pool, "hosted", "the idle runner is spoken for by a queued job");
  assert.equal(decide({ ...base, runners: [{ status: "online", busy: false, labels: [{ name: "other" }] }], jobs: [] }).pool, "owner-mac", "no runner with the label listed: fall back to job counts");
});

test("native-owner-gui has work only when the selection includes an ownerGui class", () => {
  const manifest = { packages: { a: { ownerGui: ["D41KeychainJourneyTests", "DockAccessibilityFrameTests"] }, b: {} } };
  assert.equal(ownerGuiNeeded("full", manifest), true, "merge queue, nightly, main: the whole share");
  assert.equal(ownerGuiNeeded("none", manifest), false);
  assert.equal(ownerGuiNeeded("SettingsWindowHostTests,S1GalleryTests", manifest), false);
  assert.equal(ownerGuiNeeded("S1GalleryTests,DockAccessibilityFrameTests", manifest), true);
  assert.equal(ownerGuiNeeded("full", null), true, "unreadable manifest: needed");
  assert.equal(ownerGuiNeeded("not a selection", manifest), true, "malformed selection: needed");
});

test("a pool that looks down is flagged so the summary can warn", () => {
  assert.equal(decide({ ...base, jobs: [job("queued", 20)] }).down, true);
  assert.equal(decide({ ...base, runners: [runner("offline", false)] }).down, true);
  assert.notEqual(decide({ ...base, jobs: [job("in_progress"), job("in_progress")] }).down, true, "saturated, not down");
});

const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const job_ = (text, name) => new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, "m").exec(text)?.[1] ?? "";

test("desktop.yml: gui-pool picks the pool, the three GUI jobs follow it, trusted-mac.yml is untouched", () => {
  const text = read(".github/workflows/desktop.yml");
  const pool = job_(text, "gui-pool");
  assert.match(pool, /needs: \[gui-scope, gui-defer\]\n/);
  assert.match(pool, /runs-on: ubuntu-latest\n/);
  assert.match(pool, /\n      actions: read\n/);
  assert.match(pool, /node scripts\/ci-pool\/select\.mjs/);
  assert.match(pool, /LABEL: modelplan-mac-gui\n/);
  assert.match(pool, /FORCE: \$\{\{ inputs\.gui_pool \|\| vars\.MAC_CI_GUI_POOL \}\}/);
  assert.match(pool, /RUNNERS_TOKEN: \$\{\{ secrets\.MAC_CI_RUNNERS_TOKEN \}\}/);
  for (const [name, want] of [["native", "owner-mac"], ["native-hosted", "hosted"], ["native-owner-gui", "hosted"]]) {
    const body = job_(text, name);
    assert.match(body, /needs: \[gui-scope, gui-defer, gui-pool\]\n/, name);
    assert.ok(body.includes(`needs.gui-pool.outputs.pool == '${want}'`), name);
    assert.doesNotMatch(body, /vars\.MAC_CI_GUI_POOL/, name + ": the variable is read once, by gui-pool");
  }
  assert.ok(job_(text, "native-owner-gui").includes("needs.gui-pool.outputs.owner_gui == 'true'"), "no ownerGui class selected: native-owner-gui is skipped, not queued");
  assert.match(pool, /GUI_CLASSES: \$\{\{ needs\.gui-scope\.outputs\.classes \}\}/);
});

test("mac-compile.yml: plan selects the pool for workflow_run, a dispatch keeps its explicit pool", () => {
  const text = read(".github/workflows/mac-compile.yml");
  const plan = job_(text, "plan");
  assert.match(plan, /node scripts\/ci-pool\/select\.mjs/);
  assert.match(plan, /LABEL: modelplan-compile\n/);
  assert.match(plan, /\n      actions: read\n/);
  assert.match(plan, /github\.event_name == 'workflow_run'/);
});
