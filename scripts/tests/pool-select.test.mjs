// SPDX-License-Identifier: MIT
// Dual-pool selector: scripts/ci-pool/select.mjs, and its wiring in desktop.yml and mac-compile.yml.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { decide, hostedGuiDisabled, hostedShortage, hostedSlot, HOSTED_MAC_LIMIT, main, ownerDeferral, ownerGuiNeeded, INVENTORY_MAX_AGE_MS, parseInventory, poolState, poolUnavailable } from "../ci-pool/select.mjs";
import { compileRunProblem } from "../pr-review/sol.mjs";
import { POOLS, readInventory } from "../ci-pool/inventory.mjs";
import { parseWorkflowYaml, runnerInventoryProblems, workflowProblems } from "../workflow-policy.mjs";
import { alertText, collectDeferrals, lastGreenNightly, prOfQueueBranch } from "../ci-pool/deferrals.mjs";

const L = "modelplan-mac-gui", now = Date.parse("2026-12-02T12:00:00Z");
// A live inventory in which every pool has the given online and idle runners.
const inventory = (idle = 2, up = 2, at = now) => ({ at, pools: Object.fromEntries(Object.keys(POOLS).map((label) => [label, { online: up, idle }])) });
const online = inventory(), sent = JSON.stringify(online);
const mainPush = { GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "push" };
const live = (idle, up) => JSON.stringify(inventory(idle, up, Date.now()));
const job = (status, minutesAgo = 1, extra = {}) => ({ status, labels: ["self-hosted", L], created_at: new Date(now - minutesAgo * 60000).toISOString(), run_id: 1, ...extra });
const base = { label: L, ownerValue: "owner-mac", capacity: 2, fallbackMinutes: 15, now, inventory: online, shortage: "synthetic shortage", ownRunId: 99 };
const hostedLoad = (count, over = {}) => Array.from({ length: count }, (_, i) => ({ id: 700 + i, run_id: 1, status: "in_progress", labels: ["macos-15"], runner_name: "GitHub Actions 1", steps: [{}], ...over }));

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

const LABELS = Object.keys(POOLS);
const hostedGui = (status, run_id) => ({ status, labels: ["macos-15"], name: "native-hosted-gui (macos-15)", created_at: new Date(now).toISOString(), run_id });
const unavailable = [
  [null, "missing"], [{ at: now, error: "runner group 3: HTTP 401" }, "credential failure"], [inventory(0, 0), "offline"],
  [inventory(2, 2, now - 91_000), "stale"], [inventory(2, 2, now + 1000), "future"], [{ at: now, pools: {} }, "no entry"],
  [{ at: now }, "no pools"], [{ pools: online.pools }, "no time"], [inventory(3, 2), "more idle than online"], [inventory("2", 2), "not a number"], ["x", "not an object"],
];

test("#2430: a pool with zero jobs is not available until GitHub lists an online runner", () => {
  for (const label of LABELS) for (const [value, name] of unavailable) {
    const result = decide({ ...base, label, inventory: value, jobs: [] });
    assert.equal(result.pool, "hosted", `${label} ${name}`);
    assert.equal(result.down, true, `${label} ${name}`);
    assert.ok(result.reason.length > 10, "a recorded reason");
  }
  for (const label of LABELS) assert.equal(decide({ ...base, label, jobs: [] }).pool, "owner-mac", label + " online");
  assert.match(decide({ ...base, inventory: { at: now, error: "runner group 3: HTTP 401" } }).reason, /inventory is unavailable: runner group 3: HTTP 401/);
});

test("#2430: the inventory is fresh for 90 seconds", () => {
  assert.equal(INVENTORY_MAX_AGE_MS, 90_000);
  assert.equal(poolUnavailable({ label: L, inventory: online, now: now + 90_000 }), null, "exactly 90 s");
  assert.match(poolUnavailable({ label: L, inventory: online, now: now + 91_000 }), /91 s old/);
  assert.equal(parseInventory(""), null);
  assert.deepEqual(parseInventory("{"), { error: "malformed output" });
});

test("#2430: with hosted GUI capacity full, an unavailable pool still waits hosted", () => {
  const full = [hostedGui("in_progress", 5), hostedGui("queued", 6)];
  for (const [value, name] of unavailable) {
    const result = decide({ ...base, inventory: value, jobs: full });
    assert.equal(result.pool, "hosted", name);
    assert.notEqual(result.capped, true, name);
  }
  assert.equal(decide({ ...base, jobs: [...full, job("queued", 16)] }).pool, "hosted", "a stalled owner queue");
  assert.equal(decide({ ...base, inventory: inventory(0, 2), jobs: full }).pool, "hosted", "online but busy: never selected");
});

test("#2430: an idle runner and a configured slot are both needed", () => {
  assert.equal(decide({ ...base, inventory: inventory(0, 2), jobs: [] }).pool, "hosted", "busy with work this selector cannot see");
  assert.notEqual(decide({ ...base, inventory: inventory(0, 2), jobs: [] }).down, true, "occupied, not down");
  assert.equal(decide({ ...base, inventory: inventory(1, 2), jobs: [job("queued")] }).pool, "hosted", "the idle runner is spoken for by a queued job");
  assert.equal(decide({ ...base, inventory: inventory(2, 2), capacity: 1, jobs: [job("in_progress")] }).pool, "hosted", "the capacity limit still holds");
});

test("#2430: every selector reads the live inventory, and one that expires during the job read is unavailable", async (t) => {
  let clock = now;
  t.mock.method(Date, "now", () => clock);
  const fetch = t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ workflow_runs: [] }) }));
  const env = { ...mainPush, OWNER_GUI_ELIGIBLE: "true", OWNER_GUI_RUNNER_MODE: "self-hosted", GITHUB_REPOSITORY: "modelplan/modelplan" };
  for (const LABEL of LABELS) {
    for (const [value, name] of [...unavailable, [undefined, "unset"]]) {
      const text = value === undefined ? undefined : value === null ? "" : JSON.stringify(value);
      assert.equal((await main({ ...env, LABEL, RUNNER_INVENTORY: text })).pool, "hosted", `${LABEL} ${name}`);
    }
    assert.equal(fetch.mock.callCount(), 0, "no occupancy read for an unavailable pool");
    assert.equal((await main({ ...env, LABEL, RUNNER_INVENTORY: sent })).pool, LABEL === "modelplan-mac-nongui" ? "hosted" : "owner", LABEL);
    fetch.mock.resetCalls();
  }
  fetch.mock.mockImplementation(async () => { clock = now + 91_000; return { ok: true, json: async () => ({ workflow_runs: [] }) }; });
  assert.equal((await main({ ...env, LABEL: L, RUNNER_INVENTORY: sent })).pool, "hosted");
});

test("#2430: the inventory counts online runners with every required label, over complete pages, without names", async () => {
  const mac = (name, status, busy, ...labels) => ({ id: 1, name, status, busy, labels: ["self-hosted", "macOS", "ARM64", ...labels].map((n) => ({ name: n })) });
  const groups = {
    3: [mac("secret-host-a", "online", false, "modelplan-mac", L), mac("secret-host-b", "online", true, "modelplan-mac", L), mac("secret-host-c", "offline", false, "modelplan-mac", L),
      mac("secret-host-d", "online", false, L), mac("secret-host-e", "online", false, "modelplan-mac-nongui")],
    5: [mac("secret-host-f", "offline", false, "modelplan-compile")],
  };
  const calls = [];
  const paged = async (url, options) => {
    const u = new URL(url), group = /runner-groups\/(\d+)\/runners$/.exec(u.pathname)[1], page = Number(u.searchParams.get("page"));
    calls.push(options.headers.authorization);
    return { ok: true, json: async () => ({ total_count: groups[group].length, runners: groups[group].slice((page - 1) * 3, page * 3) }) };
  };
  const result = await readInventory({ token: "synthetic-token", fetch: paged, now: () => now });
  assert.deepEqual(result, { at: now, pools: { [L]: { online: 2, idle: 1 }, "modelplan-mac-nongui": { online: 1, idle: 1 }, "modelplan-compile": { online: 0, idle: 0 } }, seed_slots: {} });
  assert.equal(calls.length, 3, "two pages of group 3 and one of group 5");
  assert.doesNotMatch(JSON.stringify(result), /secret-host|synthetic-token/);
  const failures = [
    ["no credential", { token: "" }, /no runner inventory credential/],
    ["rejected credential", { fetch: async () => ({ ok: false, status: 401 }) }, /^runner group 3: HTTP 401$/],
    ["incomplete list", { fetch: async () => ({ ok: true, json: async () => ({ total_count: 9, runners: [] }) }) }, /incomplete list/],
    ["invalid response", { fetch: async () => ({ ok: true, json: async () => ({}) }) }, /invalid response/],
    ["transport error", { fetch: async () => { throw new Error("request with synthetic-token failed"); } }, /^runner inventory request failed$/],
  ];
  for (const [name, over, error] of failures) {
    const failed = await readInventory({ token: "synthetic-token", now: () => now, ...over });
    assert.match(failed.error, error, name);
    assert.doesNotMatch(JSON.stringify(failed), /synthetic-token/, name);
    assert.equal(decide({ ...base, inventory: failed }).pool, "hosted", name);
  }
});

test("#2259: the inventory gives the numeric IDs of the runners that hold each seed slot, and nothing else about them", async () => {
  const mac = (id, status, ...labels) => ({ id, name: `secret-host-${id}`, status, busy: false, labels: ["self-hosted", "macOS", "ARM64", ...labels].map((name) => ({ name })) });
  const slots = async (...runners) => {
    const fetch = async (url) => { const list = url.includes("/5/") ? runners : []; return { ok: true, json: async () => ({ total_count: list.length, runners: list }) }; };
    const result = await readInventory({ token: "synthetic-token", fetch, now: () => now });
    assert.doesNotMatch(JSON.stringify(result), /secret-/);
    return result.seed_slots;
  };
  const C = "modelplan-compile", ONE = `${C}-slot-1`, TWO = `${C}-slot-2`;
  assert.deepEqual(await slots(mac(11, "online", C, ONE), mac(22, "offline", C, TWO, "secret-label")), { [ONE]: [11], [TWO]: [22] }, "an offline runner still holds its slot");
  assert.deepEqual(await slots(mac(22, "offline", C, TWO), mac(33, "online", C, TWO)), { [TWO]: [33] }, "a replaced runner left registered offline does not count");
  assert.deepEqual(await slots(mac(44, "online", ONE), mac(55, "online", C)), {}, "a runner that cannot take the leg");
});

test("#4149: every inventory credential declaration and pass is required", () => {
  const declaration = "    secrets:\n      RUNNER_INVENTORY_TOKEN:\n        required: false\n";
  const pass = "    secrets:\n      RUNNER_INVENTORY_TOKEN: ${{ secrets.RUNNER_INVENTORY_TOKEN }}\n";
  for (const [name, blocks] of [
    ["runner-inventory", [declaration]],
    ["nongui-pool", [declaration, pass]],
    ["train", [pass]],
    ["runner-inventory-proof", [pass]],
  ]) {
    const file = ".github/workflows/" + name + ".yml", text = read(file);
    assert.deepEqual(workflowProblems(text, file), [], name);
    for (const block of blocks) {
      assert.notDeepEqual(runnerInventoryProblems(text.replace(block, ""), file), [], name + " missing " + block);
      assert.notDeepEqual(workflowProblems(text.replace(block, "    secrets: inherit\n"), file), [], name);
      assert.notDeepEqual(runnerInventoryProblems(text.replace(block, block.trimEnd() + " # changed\n"), file), [], name);
    }
  }
});

test("#4149: the inventory credential cannot move to a different call or step", () => {
  const pass = "    secrets:\n      RUNNER_INVENTORY_TOKEN: ${{ secrets.RUNNER_INVENTORY_TOKEN }}\n";
  const train = ".github/workflows/train.yml", text = read(train);
  const fallback = "    uses: ./.github/workflows/runner-inventory.yml\n";
  const moved = text.replace(pass, "").replace(fallback, fallback + pass);
  assert.notDeepEqual(workflowProblems(moved, train), []);
  assert.notDeepEqual(workflowProblems(text, ".github/workflows/other.yml"), []);
  assert.notDeepEqual(workflowProblems(text.replace(fallback, fallback + pass), train), []);
  assert.notDeepEqual(workflowProblems(text.replace("secrets.RUNNER_INVENTORY_TOKEN", "secrets.OTHER"), train), []);
  const file = ".github/workflows/runner-inventory.yml", inventory = read(file);
  const binding = "          RUNNER_INVENTORY_TOKEN: ${{ secrets.RUNNER_INVENTORY_TOKEN }}\n";
  const second = "      - run: true\n        env:\n" + binding;
  assert.notDeepEqual(workflowProblems(inventory.replace("      - id: read\n", second + "      - id: read\n"), file), []);
  assert.notDeepEqual(workflowProblems(inventory.replace(binding, "").replace("      - id: read\n", second + "      - id: read\n"), file), []);
});

test("#2430: the inventory token reaches one step of one main-only job, and callers get counts only", () => {
  const file = ".github/workflows/runner-inventory.yml", text = read(file);
  assert.deepEqual(workflowProblems(text, file), []);
  for (const [from, to] of [
    ["github.ref == 'refs/heads/main' && ", ""], ["    environment: runner-inventory\n", ""], ["ref: main", "ref: ${{ github.sha }}"],
    ["run: node scripts/ci-pool/inventory.mjs", "run: node scripts/ci-pool/other.mjs"], ["  workflow_call:\n", "  pull_request:\n  workflow_call:\n"],
    ["          CREDENTIAL: ${{ inputs.credential }}", "          CREDENTIAL: ${{ secrets.RUNNER_INVENTORY_TOKEN }}"], ["      inventory: ${{ steps.read.outputs.inventory }}", "      inventory: ${{ secrets.RUNNER_INVENTORY_TOKEN }}"],
  ]) {
    assert.ok(text.includes(from), from);
    assert.notDeepEqual(runnerInventoryProblems(text.replace(from, to), file), [], from + " -> " + to);
  }
  const dir = new URL("../../.github/workflows/", import.meta.url);
  for (const name of fs.readdirSync(dir).filter((n) => /\.ya?ml$/.test(n) && n !== "runner-inventory.yml")) assert.deepEqual(runnerInventoryProblems(read(".github/workflows/" + name), ".github/workflows/" + name), [], name);
  for (const bad of ["env:\n  T: ${{ secrets.RUNNER_INVENTORY_TOKEN }}", "    environment: runner-inventory", "    environment:\n      name: runner-inventory", "  T: ${{ secrets['RUNNER_INVENTORY_TOKEN'] }}"]) assert.equal(runnerInventoryProblems(bad, ".github/workflows/x.yml").length, 1, bad);
});

test("#2430: live selection is off by default, and an untrusted event never reads the inventory", () => {
  const doc = (name) => parseWorkflowYaml(read(".github/workflows/" + name)).doc;
  const { read: job } = doc("runner-inventory.yml").jobs;
  assert.match(job.if, /&& \(vars\.MAC_POOL_INVENTORY == 'on' \|\| startsWith\(github\.workflow_ref, 'modelplan\/modelplan\/\.github\/workflows\/runner-inventory-proof\.yml@'\)\) \}\}$/);
  assert.doesNotMatch(job.if, /pull_request|merge_group/);
  for (const [name, source, picker, step] of [["desktop.yml", "gui-inventory", "gui-pool", "pick"], ["nongui-pool.yml", "inventory", "pick", "pick"]]) {
    const { jobs } = doc(name);
    assert.equal(jobs[source].uses, "./.github/workflows/runner-inventory.yml", name);
    const secrets = name === "nongui-pool.yml" ? { RUNNER_INVENTORY_TOKEN: "${{ secrets.RUNNER_INVENTORY_TOKEN }}" } : undefined;
    assert.deepEqual(jobs[source].secrets, secrets, name);
    assert.ok([jobs[picker].needs].flat().includes(source), name);
    assert.match(jobs[picker].if, /^\$\{\{ !cancelled\(\) && /, name + ": a skipped or failed read still selects, hosted");
    const env = jobs[picker].steps.find((s) => s.id === step).env;
    assert.equal(env.RUNNER_INVENTORY, "${{ needs." + source + ".outputs.inventory }}", name);
    assert.doesNotMatch(JSON.stringify(jobs[picker]), /POOL_STATE/, name);
  }
});

test("#2585: an inventory failure preserves a successful compile proof, but required job failures do not", () => {
  const doc = (name) => parseWorkflowYaml(read(".github/workflows/" + name)).doc;
  const jobs = doc("mac-compile.yml").jobs;
  const inventoryJob = doc("runner-inventory.yml").jobs.read;
  const repo = "modelplan/modelplan", sha = "a".repeat(40);
  const run = { repository: { full_name: repo }, path: ".github/workflows/mac-compile.yml",
    head_branch: "main", event: "workflow_run", display_title: `mac-compile ${sha}`, status: "completed" };
  // A failed job with continue-on-error does not fail the enclosing workflow.
  const proof = (failed, conclusion) => compileRunProblem({ ...run,
    conclusion: conclusion === "failure" && failed["continue-on-error"] === true ? "success" : conclusion }, repo, sha, 7);
  assert.equal(decide({ ...base, label: "modelplan-compile", inventory: null, jobs: [] }).pool, "hosted");
  assert.equal(proof(inventoryJob, "failure"), null, "the hosted compile can vouch after the read fails");
  for (const id of ["plan", "compile", "report"]) {
    assert.equal(proof(jobs[id], "failure"), "the mac-compile run is failure", id);
    assert.equal(proof(jobs[id], "cancelled"), "the mac-compile run is cancelled", id);
  }
});

test("#2507: a lost inventory warns while the switch is on, and only then", () => {
  const file = ".github/workflows/runner-inventory.yml", text = read(file), { warn } = parseWorkflowYaml(text).doc.jobs;
  const applies = new Function("vars", "needs", "cancelled", "contains", `return (${warn.if.slice(3, -2)});`);
  const warns = (result, inventory, value = "on", cancelled = false) => applies({ MAC_POOL_INVENTORY: value }, { read: { result, outputs: { inventory } } }, () => cancelled, (s, part) => s.includes(part));
  const good = JSON.stringify({ at: 1, pools: { "modelplan-mac-gui": { online: 0, idle: 0 } } }), failed = JSON.stringify({ at: 1, error: "runner group 3: HTTP 401" });
  // continue-on-error reports a failed read as success without an output; a timeout is cancelled.
  for (const [result, inventory] of [["success", ""], ["failure", ""], ["cancelled", ""], ["success", failed]]) {
    assert.equal(warns(result, inventory), true, result + " " + inventory);
    assert.equal(warns(result, inventory, ""), false, "switch off: " + result);
  }
  assert.equal(warns("success", good), false, "an offline pool is not a lost inventory");
  assert.equal(warns("skipped", ""), false, "an untrusted event never reads it");
  assert.equal(warns("cancelled", "", "on", true), false, "the whole run was cancelled");
  assert.deepEqual([warn.needs, warn["continue-on-error"], warn.environment, warn.steps.length], ["read", true, undefined, 1]);
  assert.match(warn.steps[0].run, /^echo "::warning::[^"$`]+"$/);
  const leak = text.replace("    needs: read\n", "    needs: read\n    environment: runner-inventory\n");
  assert.notEqual(leak, text);
  assert.notDeepEqual(runnerInventoryProblems(leak, file), [], "the warning never gets the token's environment");
});

test("#2430: every caller of a local workflow grants what its nested jobs ask for", () => {
  // GitHub refuses to start a run whose nested job asks for more than its caller grants. The PR checks list does not show it.
  const dir = new URL("../../.github/workflows/", import.meta.url), rank = { none: 0, read: 1, write: 2 };
  const docs = new Map(fs.readdirSync(dir).filter((n) => /\.ya?ml$/.test(n)).map((n) => [n, parseWorkflowYaml(read(".github/workflows/" + n)).doc]));
  const problems = (name, granted = null, path = name) => Object.entries(docs.get(name).jobs).flatMap(([id, job]) => {
    const asked = job.permissions ?? docs.get(name).permissions ?? granted;
    const over = granted && asked && typeof asked === "object" ? Object.entries(asked).filter(([scope, level]) => rank[level] > rank[granted[scope] ?? "none"]).map(([scope, level]) => `${path} > ${id}: ${scope}: ${level}`) : [];
    const callee = /^\.\/\.github\/workflows\/(.+)$/.exec(job.uses ?? "")?.[1];
    return [...over, ...(callee ? problems(callee, typeof asked === "object" ? asked : null, `${path} > ${id}`) : [])];
  });
  assert.deepEqual([...docs.keys()].flatMap((name) => problems(name)), []);
  docs.get("runner-inventory.yml").jobs.read.permissions = { contents: "read", actions: "read" };
  assert.ok(problems("desktop.yml").some((p) => /gui-inventory > read: actions: read/.test(p)), "the failure of 2026-12-21 is caught");
});

// GitHub skips a job without a status function when any ancestor was skipped, even if the job in between ran through
// !cancelled() or always(). Returns "<job> <- <job in between> <- <conditional ancestor>".
function silentlySkipped(jobs) {
  const needs = (id) => [jobs[id].needs ?? []].flat(), status = (id) => /\b(?:always|cancelled|failure|success)\(\)/.test(String(jobs[id].if ?? ""));
  const ancestors = (id, seen = new Set()) => { for (const k of needs(id)) if (!seen.has(k)) { seen.add(k); ancestors(k, seen); } return [...seen]; };
  const optional = (id) => jobs[id].if !== undefined || /runner-inventory\.yml$/.test(jobs[id].uses ?? "");
  return Object.keys(jobs).filter((id) => !status(id)).flatMap((id) => ancestors(id).filter(status)
    .flatMap((between) => ancestors(between).filter(optional).map((k) => `${id} <- ${between} <- ${k}`)));
}

test("#2430: a skipped inventory read never skips the jobs behind the selector", () => {
  const dir = new URL("../../.github/workflows/", import.meta.url);
  const jobs = (name) => parseWorkflowYaml(read(".github/workflows/" + name)).doc.jobs;
  for (const name of fs.readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) assert.deepEqual(silentlySkipped(jobs(name)), [], name);
  const broken = jobs("mac-compile.yml");
  broken.compile.if = broken.compile.if.replace("!cancelled() && ", "");
  assert.deepEqual(silentlySkipped(broken), ["compile <- plan <- inventory"], "the review finding of 2026-12-22 is caught");
});

test("#2430: the proof workflow runs on main by hand and routes nothing", () => {
  const { jobs, on, true: yamlOn } = parseWorkflowYaml(read(".github/workflows/runner-inventory-proof.yml")).doc;
  assert.deepEqual(Object.keys(on ?? yamlOn), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(jobs), ["read", "preview"]);
  assert.equal(jobs.read.uses, "./.github/workflows/runner-inventory.yml");
  assert.equal(jobs.preview.steps.at(-1).env.PREVIEW, "true");
  assert.equal(jobs.preview.outputs, undefined);
});

test("#3032: no compile is routed automatically; the compile Macs take only a hand start that names them", () => {
  const { jobs, on, true: yamlOn } = parseWorkflowYaml(read(".github/workflows/mac-compile.yml")).doc;
  assert.deepEqual(Object.keys(on ?? yamlOn), ["schedule", "workflow_dispatch"]);
  assert.deepEqual((on ?? yamlOn).workflow_dispatch.inputs.pool.options, ["none", "owner"]);
  assert.equal((on ?? yamlOn).workflow_dispatch.inputs.pool.default, "none");
  assert.match(jobs.compile.if, /needs\.plan\.outputs\.pool == 'owner'/);
  assert.match(jobs.plan.steps.find((s) => s.id === "pr").run, /\[ "\$POOL" = owner \] \|\| \{ echo "::error::[^\n]*exit 1; \}/);
  assert.doesNotMatch(read(".github/workflows/mac-compile.yml"), /ci-pool\/select\.mjs|workflow_run/);
});

test("#2430: a standing variable cannot force the owner GUI pool", () => {
  const force = /FORCE: \$\{\{ (.+) \}\}\n/.exec(job_(read(".github/workflows/desktop.yml"), "gui-pool"))[1];
  const value = (gui_pool, MAC_CI_GUI_POOL) => new Function("inputs", "vars", "return " + force)({ gui_pool }, { MAC_CI_GUI_POOL });
  assert.equal(value("", "owner-mac"), "");
  assert.equal(value("default", ""), "");
  assert.equal(value("", "hosted"), "hosted");
  assert.equal(value("hosted", ""), "hosted");
  assert.equal(value("owner-mac", "hosted"), "owner-mac", "the maintenance dispatch input");
});

test("per-runner seed renewals, queued or running, take no compile capacity from a PR", () => {
  const compile = { ...base, label: "modelplan-compile" };
  const on = (status, minutesAgo, ...labels) => ({ ...job(status, minutesAgo), labels: ["modelplan-compile", ...labels] });
  const seed = (status, slot, minutesAgo = 1) => on(status, minutesAgo, `modelplan-compile-slot-${slot}`);
  assert.equal(decide({ ...compile, jobs: [seed("in_progress", 1), seed("in_progress", 2)] }).pool, "owner-mac", "the seeds yield to an owner compile");
  assert.equal(decide({ ...compile, jobs: [seed("queued", 2, 600)] }).pool, "owner-mac", "an offline slot's renewal does not push PRs to hosted");
  // Real compile work still fills the pool.
  assert.equal(decide({ ...compile, jobs: [seed("in_progress", 1), on("in_progress", 1), on("queued", 1)] }).pool, "hosted");
  assert.equal(decide({ ...compile, jobs: [on("queued", 16)] }).pool, "hosted");
});

test("compile jobs waiting for a runner already reserve capacity", () => {
  const label = "modelplan-compile";
  const compile = (status, minutesAgo, extra) => job(status, minutesAgo, { labels: ["self-hosted", label], ...extra });
  const running = compile("in_progress", 1);
  for (const status of ["pending", "waiting", "requested"]) {
    const waiting = compile(status, 1);
    assert.equal(decide({ ...base, label, jobs: [waiting] }).pool, "owner-mac", status);
    assert.equal(decide({ ...base, label, jobs: [running, waiting] }).pool, "hosted", status);
    assert.equal(decide({ ...base, label, jobs: [compile(status, 16)] }).pool, "hosted", status);
  }
});

test("a queued compile without created_at can still show that the pool is stalled", () => {
  const label = "modelplan-compile";
  const queued = job("queued", 16, { labels: [label] });
  const withoutCreated = { ...queued, created_at: null, started_at: queued.created_at };
  assert.equal(decide({ ...base, label, jobs: [withoutCreated] }).pool, "hosted");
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

test("native-owner-gui has work only when the selection includes an ownerGui class", () => {
  const manifest = { packages: { a: { ownerGui: ["D41KeychainJourneyTests", "DockAccessibilityFrameTests"] }, b: {} } };
  assert.equal(ownerGuiNeeded("full", manifest), true, "merge queue, main: the whole share");
  assert.equal(ownerGuiNeeded("none", manifest), false);
  assert.equal(ownerGuiNeeded("SettingsWindowHostTests,S1GalleryTests", manifest), false);
  assert.equal(ownerGuiNeeded("S1GalleryTests,DockAccessibilityFrameTests", manifest), true);
  assert.equal(ownerGuiNeeded("full", null), true, "unreadable manifest: needed");
  assert.equal(ownerGuiNeeded("not a selection", manifest), true, "malformed selection: needed");
});

test("a pool that looks down is flagged so the summary can warn", () => {
  assert.equal(decide({ ...base, jobs: [job("queued", 20)] }).down, true);
  assert.equal(decide({ ...base, inventory: inventory(0, 0) }).down, true);
  assert.notEqual(decide({ ...base, jobs: [job("in_progress"), job("in_progress")] }).down, true, "saturated, not down");
});

test("#2751: an occupied pool with an old queue is not down; an offline pool is", () => {
  const old = job("queued", 20);
  for (const label of LABELS) {
    const at = (value, jobs) => decide({ ...base, label, inventory: value, jobs: jobs.map((j) => ({ ...j, labels: ["self-hosted", label] })) });
    const busy = at(inventory(0, 2), [old]);
    assert.deepEqual([busy.pool, busy.down], ["hosted", false], label + ": every online runner has work");
    assert.match(busy.reason, /occupied, not offline \(0 of 2 online runner\(s\) idle/);
    assert.equal(at(inventory(1, 2), [old, job("in_progress")]).down, false, label + ": a Mac just came free, the pool works");
    const offline = at(inventory(0, 0), [old]);
    assert.deepEqual([offline.pool, offline.down], ["hosted", true], label);
    assert.match(offline.reason, /no .* runner is online/);
    const stalled = at(inventory(2, 2), [old]);
    assert.deepEqual([stalled.pool, stalled.down], ["hosted", true], label + ": idle runners that take no job");
    assert.match(stalled.reason, /takes no work/);
  }
});

test("#2751: poolState names an outage only when a fresh inventory proves it", () => {
  const state = (value) => poolState({ label: L, inventory: value, now });
  assert.deepEqual([state(inventory(0, 2)), state(inventory(1, 2)), state(inventory(0, 0))], ["online", "online", "offline"]);
  for (const [value, name] of unavailable.filter(([, n]) => n !== "offline")) assert.equal(state(value), "unknown", name);
  assert.equal(state(inventory(0, 0, now - 91_000)), "unknown", "an old reading proves no outage");
});

const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const job_ = (text, name) => new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, "m").exec(text)?.[1] ?? "";

test("desktop.yml: gui-pool picks the pool, the three GUI jobs follow it, trusted-mac.yml is untouched", () => {
  const text = read(".github/workflows/desktop.yml");
  const pool = job_(text, "gui-pool");
  assert.match(pool, /needs: \[gui-scope, gui-defer, gui-inventory\]\n/);
  assert.match(pool, /runs-on: ubuntu-latest\n/);
  assert.match(pool, /\n      actions: read\n/);
  assert.match(pool, /node scripts\/ci-pool\/select\.mjs/);
  assert.match(pool, /LABEL: modelplan-mac-gui\n/);
  assert.doesNotMatch(pool, /secrets\.|RUNNERS_TOKEN/);
  assert.match(pool, /MAC_CI_GUI_CAPACITY \|\| '1'/);
  assert.match(pool, /OWNER_GUI_ELIGIBLE: .*vars\.MAC_CI_GUI == 'enabled'/);
  assert.match(pool, /OWNER_GUI_RUNNER_MODE: \$\{\{ vars\.MAC_CI_RUNNER_V2 \}\}/);
  assert.match(pool, /github\.triggering_actor == 'guanbear'/);
  for (const [name, want] of [["native", "owner-mac"], ["native-hosted", "hosted"], ["native-owner-gui", "hosted"]]) {
    const body = job_(text, name);
    assert.match(body, /needs: \[gui-scope, gui-defer, gui-pool\]\n/, name);
    assert.ok(body.includes(`needs.gui-pool.outputs.pool == '${want}'`), name);
    assert.doesNotMatch(body, /vars\.MAC_CI_GUI_POOL/, name + ": the variable is read once, by gui-pool");
  }
  assert.ok(job_(text, "native-owner-gui").includes("needs.gui-pool.outputs.owner_gui == 'true'"), "no ownerGui class selected: native-owner-gui is skipped, not queued");
  assert.match(job_(text, "native"), /owner_admitted == 'true'/);
  assert.match(job_(text, "native-owner-gui"), /owner_admitted == 'true'/);
  assert.equal(job_(text, "gui-owner-unavailable"), "");
  const guard = parseWorkflowYaml(text).doc.jobs["gui-pool"].steps.at(-1);
  assert.match(guard.if, /owner_admitted != 'true'/);
  assert.match(guard.run, /exit 1/);
  assert.match(pool, /GUI_CLASSES: \$\{\{ needs\.gui-scope\.outputs\.classes \}\}/);
});

const started = (minutesAgo, status = "completed") => ({ ...job(status, 90), started_at: new Date(now - minutesAgo * 60000).toISOString() });

test("owner leg deferral: only when no GUI job started for 30 minutes while GUI work waits", () => {
  const d = (jobs, value = null) => ownerDeferral({ label: L, now, jobs, inventory: value, ownRunId: 99 });
  assert.equal(d([job("queued", 31)]).defer, true, "queued 31 min, nothing started");
  assert.equal(d([job("queued", 29)]).defer, false, "queued 29 min: still waiting");
  assert.equal(d([job("queued", 40), job("in_progress", 50)]).defer, false, "a GUI job is running: the Macs work");
  assert.equal(d([job("queued", 40), started(10)]).defer, false, "a GUI job started 10 min ago");
  assert.equal(d([job("queued", 40), started(45)]).defer, true, "the last start was 45 min ago");
  assert.equal(d([]).defer, false, "idle and healthy: no deferral, the leg just runs");
  assert.equal(d([], inventory(0, 0)).defer, true, "every runner offline, nothing started");
  for (const value of [inventory(0, 0, now - 91_000), { at: now, error: "HTTP 401" }, inventory()]) assert.equal(d([], value).defer, false, "#2430: no fresh evidence of an outage");
  assert.equal(d([started(5)], inventory(0, 0)).defer, false);
  assert.equal(d([job("queued", 40, { run_id: 99 })]).defer, false, "this run's own jobs do not count");
});

test("a deferral is recorded by the job, the gate accepts nothing else", async () => {
  const R = await import("../merge-gates/rules.mjs");
  const step = (conclusion) => ({ name: R.GUI_OWNER_DEFER_STEP, conclusion });
  const queueScope = { name: "queue-scope", conclusion: "success", steps: [] };
  const hosted = { name: "native-hosted (macos-15) / native-hosted-gui (macos-15)", conclusion: "success" };
  const deferral = (c = "success", sc = c) => ({ name: R.GUI_OWNER_DEFER_JOB, conclusion: c, steps: [step(sc)] });
  assert.equal(R.guiLegState([queueScope, hosted, deferral()]).state, R.SUCCESS, "hosted green + recorded deferral");
  assert.equal(R.guiLegState([queueScope, hosted]).state, R.FAILURE, "no owner leg and no record");
  assert.equal(R.guiLegState([queueScope, deferral()]).state, R.FAILURE, "the hosted half must still run");
  assert.equal(R.guiLegState([queueScope, { ...hosted, conclusion: "failure" }, deferral()]).state, R.FAILURE, "a failed hosted half");
  assert.equal(R.guiLegState([queueScope, hosted, deferral("skipped")]).state, R.FAILURE, "a skipped deferral job is not a record");
  assert.equal(R.guiLegState([queueScope, hosted, deferral("success", "skipped")]).state, R.FAILURE, "the recording step must have run");
  assert.equal(R.guiLegState([queueScope, hosted, { ...deferral(), name: "gui-owner-deferral-x" }]).state, R.FAILURE, "only the exact job name");
  const scope = { name: "gui-scope", conclusion: "success" };
  const headless = { name: "native-headless (macos-15) / native-headless (macos-15)", conclusion: "success" };
  // D547: the covering run's hosted desktop Mac jobs (the ones a deferred entry skipped) must be green too.
  const spi = { name: "cockpit-spi-tests", conclusion: "success" }, smoke = { name: "app-smoke", conclusion: "success" };
  assert.equal(R.coverGuiState([scope, hosted, headless, spi, smoke, deferral()]).state, R.SUCCESS, "a validly deferred tail covers earlier entries");
  assert.equal(R.coverGuiState([scope, hosted, headless, deferral()]).state, R.PENDING, "SPI and app-smoke must have run too (D547)");
  assert.equal(R.coverGuiState([scope, hosted, deferral()]).state, R.PENDING, "headless must still be green");
  assert.equal(R.coverGuiState([scope, headless, deferral()]).state, R.PENDING, "hosted must still run");
  assert.equal(R.coverGuiState([scope, hosted, headless]).state, R.PENDING, "no record: no cover");
  assert.equal(R.coverGuiState([scope, hosted, headless, deferral("skipped")]).state, R.PENDING, "a skipped deferral is no record");
  assert.equal(R.coverGuiState([scope, { ...hosted, conclusion: "failure" }, headless, deferral()]).state, R.FAILURE);
  const cover = { run: { id: 7, path: R.DESKTOP_WORKFLOW, event: "merge_group", head_repository: { full_name: R.REPO }, head_branch: "gh-readonly-queue/main/pr-9-" + "a".repeat(40), head_sha: "b".repeat(40), status: "completed", conclusion: "success" }, contains: true, jobs: [scope, hosted, headless, spi, smoke, deferral()] };
  const covered = { name: R.GUI_DEFER_JOB, conclusion: "success", steps: [{ name: R.GUI_COVERED_STEP, conclusion: "success" }] };
  assert.equal(R.guiLegState([queueScope, covered], { cover, groupSha: "c".repeat(40), runId: 1 }).state, R.SUCCESS, "earlier entry covered by a deferred tail");
});

test("nightly alert names the PRs deferred since the last owner GUI pass", async () => {
  const run = (id, pr, min) => ({ id, event: "merge_group", head_branch: `gh-readonly-queue/main/pr-${pr}-abc`, head_sha: "f".repeat(40), created_at: new Date(now - min * 60000).toISOString() });
  const deferred = new Set([1, 3]);
  const list = await collectDeferrals({ runs: [run(1, 11, 60), run(2, 12, 50), run(3, 13, 600)], jobsOf: async (r) => deferred.has(r.id) ? [{ name: "gui-owner-deferral", conclusion: "success" }] : [{ name: "gui-owner-deferral", conclusion: "skipped" }], sinceMs: now - 120 * 60000 });
  assert.deepEqual(list.map((x) => x.pr), [11], "run 2 was not deferred, run 3 predates the last green nightly");
  assert.match(alertText(list), /#11 \(ffffffff, run 1\)/);
  assert.match(alertText([]), /no merge-queue owner GUI leg was deferred/);
  assert.equal(prOfQueueBranch("gh-readonly-queue/main/pr-77-deadbeef"), 77);
  assert.equal(prOfQueueBranch("main"), null);
  const nightly = [
    { id: 5, event: "schedule", conclusion: "success", created_at: "2026-12-01T09:23:00Z" },
    { id: 6, event: "schedule", conclusion: "success", created_at: "2026-12-02T09:23:00Z" },
    { id: 7, event: "schedule", conclusion: "failure", created_at: "2026-12-03T09:23:00Z" },
  ];
  const owner = { name: "native (macos-latest) / native (macos-latest)", labels: [L] };
  const jobsOf = async ({ id }) => [{ ...owner, conclusion: id === 5 ? "success" : "skipped" }];
  const green = await lastGreenNightly(nightly, 7, jobsOf);
  assert.equal(green, nightly[0]);
  const sinceMs = Date.parse(green.created_at);
  const outstanding = await collectDeferrals({ runs: [run(1, 11, 120)], jobsOf: async () => [{ name: "gui-owner-deferral", conclusion: "success" }], sinceMs });
  assert.deepEqual(outstanding.map(({ pr }) => pr), [11]);

});

// #2245: the real script against a fake GitHub API. `history` is main, oldest first; a commit outside it never landed.
const fakeApi = `
import { readFileSync } from "node:fs";
const f = JSON.parse(readFileSync(process.env.FAKE_API, "utf8"));
globalThis.fetch = async (url, init) => {
  const u = new URL(url), ok = (body) => ({ ok: true, json: async () => body });
  if (init.method === "POST") { console.log("ISSUE " + init.body); return ok({}); }
  if (f.unavailable && u.pathname.endsWith(f.unavailable)) return { ok: false, status: 503 };
  if (u.pathname.endsWith("/jobs")) {
    const id = u.pathname.split("/").at(-2), page = Number(u.searchParams.get("page") ?? 1);
    const latest = u.searchParams.get("filter") === "all" ? undefined : f.latestJobs?.[id];
    const jobs = latest ?? f.jobs[id] ?? f.queueJobs;
    console.log("JOBS " + id);
    return ok({ total_count: jobs.length, jobs: jobs.slice((page - 1) * 100, page * 100) });
  }
  const [, base, head] = /\\/compare\\/(\\w+)\\.\\.\\.(\\w+)$/.exec(u.pathname) ?? [];
  if (base) return f.history.includes(base) ? ok({ status: f.history.indexOf(base) <= f.history.indexOf(head) ? "ahead" : "behind" }) : { ok: false, status: 404 };
  const size = Number(u.searchParams.get("per_page")), page = Number(u.searchParams.get("page") ?? 1);
  const runs = u.pathname.includes("/train.yml/") ? f.trains ?? [] :
    u.searchParams.get("event") === "schedule" ? f.nightly : u.pathname.includes("/ci.yml/") ? f.shared ?? [] : f.queue;
  return ok({ workflow_runs: runs.slice((page - 1) * size, page * size) });
};`;
function runAlert(t, fixture) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deferrals-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "api.mjs"), fakeApi);
  fs.writeFileSync(path.join(dir, "api.json"), JSON.stringify({ queueJobs: [{ name: "gui-owner-deferral", conclusion: "success" }], ...fixture }));
  const out = execFileSync(process.execPath, ["--import", path.join(dir, "api.mjs"), "scripts/ci-pool/deferrals.mjs"], { encoding: "utf8",
    env: { FAKE_API: path.join(dir, "api.json"), GITHUB_REPOSITORY: "o/r", OWN_RUN_ID: "900", GITHUB_TOKEN: "synthetic-token" } });
  const issue = /^ISSUE (.*)$/m.exec(out);
  return { out, issue: issue && JSON.parse(issue[1]), named: [...(issue ? JSON.parse(issue[1]).body : "").matchAll(/#(\d+) \(/g)].map((m) => Number(m[1])) };
}
const at = (time) => `2026-12-02T${time}Z`;
const sha = (c) => c.repeat(40);
const queued = (id, pr, head, created_at) => ({ id, event: "merge_group", head_branch: `gh-readonly-queue/main/pr-${pr}-abc`, head_sha: head, created_at });
const nightlyRun = (id, conclusion, head, committed, created_at) => ({ id, event: "schedule", conclusion, head_sha: head, head_commit: { timestamp: committed }, created_at });
const ownerJob = (conclusion) => [{ name: "native-owner-gui (macos-latest) / native-owner-gui (macos-latest)", labels: [L], conclusion }];

function deferredPair() {
  const head_sha = sha("d");
  const train = { id: 701, head_sha, head_branch: "main", event: "workflow_dispatch",
    status: "completed", conclusion: "success", run_attempt: 1, created_at: at("08:00:00") };
  const native = { name: "train-native / native (macos-latest)", head_sha, labels: ["self-hosted", L],
    runner_name: "owner", runner_group_name: "macs", status: "completed", conclusion: "success", run_attempt: 1 };
  return {
    history: [head_sha, sha("e")],
    queue: [queued(1, 11, head_sha, at("07:00:00")), queued(2, 12, sha("e"), at("07:30:00"))],
    trains: [train], jobs: { 701: [native] },
    nightly: [nightlyRun(900, "failure", sha("e"), at("07:30:00"), at("09:23:00"))],
  };
}

for (const [request, unavailable] of [["train list", "/train.yml/runs"], ["train jobs", "/runs/701/jobs"]]) {
  test("#3382: a 503 from the " + request + " still reports unverified PRs and tries the issue", (t) => {
    const { named, issue, out } = runAlert(t, { ...deferredPair(), unavailable });
    assert.deepEqual(named, [12, 11]);
    assert.match(issue.title, /unverified for #12, #11/);
    assert.match(out, /unverified.*evidence lookup is incomplete/i);
    assert.match(issue.body, /unverified.*evidence lookup is incomplete/i);
  });
}

test("#3382: train proof comes before 400 two-page queue runs exhaust the job budget", (t) => {
  const fixture = deferredPair();
  const firstPage = Array.from({ length: 100 }, (_, i) => ({ name: "job " + i }));
  const deferred = [...firstPage, { name: "gui-owner-deferral", conclusion: "success" }];
  const other = [...firstPage, { name: "gui-owner-deferral", conclusion: "skipped" }];
  const queue = [...fixture.queue, ...Array.from({ length: 398 }, (_, i) => queued(i + 3, i + 13, sha("c"), at("06:00:00")))];
  const { named, out } = runAlert(t, { ...fixture, queue, queueJobs: other, jobs: { ...fixture.jobs, 1: deferred, 2: deferred } });
  assert.deepEqual(named, [12]);
  assert.match(out, /^JOBS 701\nJOBS 2/m, "train jobs are read before queue jobs");
});

test("#3382: filter=all finds the owner GUI pass omitted from the latest partial rerun", (t) => {
  const fixture = deferredPair();
  fixture.trains[0].run_attempt = 2;
  const retry = { name: "train-native-headless / native-headless (macos-latest)", head_sha: sha("d"),
    status: "completed", conclusion: "success", run_attempt: 2 };
  fixture.jobs[701].push({ ...retry, conclusion: "failure", run_attempt: 1 }, retry);
  const { named } = runAlert(t, { ...fixture, latestJobs: { 701: [retry] } });
  assert.deepEqual(named, [12]);
});

test("#3382: a passing owner train clears only its own deferred commit before a hosted nightly fails", (t) => {
  const train = (id, head_sha) => ({ id, head_sha, head_branch: "main", event: "workflow_dispatch",
    status: "completed", conclusion: "success", run_attempt: 1, created_at: at("08:00:00") });
  const owner = { name: "train-native / native (macos-latest)", labels: ["self-hosted", L],
    runner_name: "owner", runner_group_name: "macs", status: "completed", conclusion: "success", run_attempt: 1 };
  const { named, issue, out } = runAlert(t, {
    history: [sha("d"), sha("e")],
    queue: [queued(1, 11, sha("d"), at("07:00:00")), queued(2, 12, sha("e"), at("07:30:00"))],
    trains: [train(701, sha("d")), train(702, sha("e")), train(703, sha("e"))],
    jobs: {
      701: [{ ...owner, head_sha: sha("d") }],
      702: [{ ...owner, head_sha: sha("e"), name: "train-native / native-hosted-gui (macos-15)", labels: ["macos-15"] }],
      703: [{ ...owner, head_sha: sha("d") }], // A job for the wrong SHA cannot clear the deferral.
    },
    nightly: [nightlyRun(900, "failure", sha("e"), at("07:30:00"), at("09:23:00"))],
  });
  assert.deepEqual(named, [12]);
  assert.match(issue.title, /#12/);
  assert.match(issue.body, /## Done when\n.*hosted nightly GUI job passes on main/);
  assert.doesNotMatch(out, /#11\b/);
});

test("#3382: a partial retry keeps a native pass unless the native job ran again and failed", (t) => {
  const head_sha = sha("d");
  const train = { id: 701, head_sha, head_branch: "main", event: "workflow_dispatch",
    status: "completed", conclusion: "success", run_attempt: 2, created_at: at("08:00:00") };
  const native = { name: "train-native / native (macos-latest)", head_sha, labels: ["self-hosted", L],
    runner_name: "owner", runner_group_name: "macs", status: "completed", conclusion: "success", run_attempt: 1 };
  const alert = (jobs) => runAlert(t, {
    history: [head_sha], queue: [queued(1, 11, head_sha, at("07:00:00"))],
    trains: [train], jobs: { 701: jobs },
    nightly: [nightlyRun(900, "failure", head_sha, at("07:00:00"), at("09:23:00"))],
  });
  const carried = alert([native, { name: "train-native-headless / native-headless (macos-latest)",
    head_sha, status: "completed", conclusion: "success", run_attempt: 2 }]);
  assert.equal(carried.issue, null, "retrying another job leaves the owner GUI pass in force");
  assert.deepEqual(alert([native, { ...native, run_attempt: 2, conclusion: "failure" }]).named, [11]);
});

test("#2245: a nightly with a green owner GUI job verifies its commit even when the run is red", (t) => {
  const { named } = runAlert(t, {
    history: [sha("a"), sha("c"), sha("d"), sha("e"), sha("f")],
    nightly: [
      nightlyRun(900, null, sha("f"), at("20:00:00"), "2026-12-04T09:23:00Z"),
      // Same commit again: the GUI leg is skipped, the run is green.
      nightlyRun(800, "success", sha("d"), at("08:00:00"), "2026-12-03T09:23:00Z"),
      // Owner GUI passed, the independent Linux budget job failed.
      nightlyRun(700, "failure", sha("d"), at("08:00:00"), at("09:23:00")),
    ],
    jobs: { 800: ownerJob("skipped"), 700: [...ownerJob("success"), { name: "budget", conclusion: "failure" }] },
    queue: [
      queued(6, 16, sha("f"), at("19:59:00")),
      // Built before the 09:23 nightly started, landed after the commit it checked out: not verified.
      queued(5, 15, sha("e"), at("09:00:00")),
      queued(4, 14, sha("d"), at("08:00:02")),
      // Built in the same batch as the nightly's commit, ahead of it.
      queued(3, 13, sha("c"), at("08:00:01")),
      queued(2, 12, sha("a"), at("07:00:00")),
      // A discarded group from before the verified commit.
      queued(1, 11, sha("b"), at("06:00:00")),
    ],
  });
  assert.deepEqual(named, [16, 15]);
});

test("#2245: a group whose commit cannot be compared stays named", (t) => {
  const { named } = runAlert(t, {
    history: [sha("d")],
    nightly: [nightlyRun(700, "failure", sha("d"), at("08:00:00"), at("09:23:00"))],
    jobs: { 700: ownerJob("success") },
    queue: [queued(1, 11, sha("b"), at("08:30:00"))],
  });
  assert.deepEqual(named, [11]);
});

test("#2245: unverified PRs beyond the first page of queue runs are still named", (t) => {
  const green = nightlyRun(700, "success", sha("d"), at("08:00:00"), at("09:23:00"));
  const newer = (count, prOf) => Array.from({ length: count }, (_, i) => queued(2000 - i, prOf(i), sha("e"), at("10:00:00")));
  const fixture = { history: [sha("d"), sha("e")], nightly: [green], jobs: { 700: ownerJob("success") } };
  const two = runAlert(t, { ...fixture, queue: newer(150, (i) => i + 1) });
  assert.deepEqual(two.named, Array.from({ length: 150 }, (_, i) => i + 1));
  assert.ok(two.issue.title.length <= 256 && two.issue.title.endsWith("..."), "GitHub refuses a longer title");
  assert.doesNotMatch(two.out, /may be missing/);
  const capped = runAlert(t, { ...fixture, queue: newer(801, () => 7) });
  assert.equal(capped.named.length, 800);
  assert.match(capped.out, /Only the newest 800 merge-queue runs were read; older deferred PRs may be missing\./);
});

test("#2312: the alert reads the ci.yml run of a group without its own desktop.yml run, within one request limit", (t) => {
  const sharedJobs = [...Array.from({ length: 100 }, (_, i) => ({ name: `job ${i}` })), { name: "desktop / gui-owner-deferral", conclusion: "success" }];
  const green = nightlyRun(700, "failure", sha("d"), at("08:00:00"), at("09:23:00"));
  const fixture = { history: [sha("d"), sha("e"), sha("f")], nightly: [green] };
  const mixed = runAlert(t, { ...fixture, jobs: { 700: ownerJob("success"), 31: sharedJobs, 32: sharedJobs },
    queue: [queued(21, 11, sha("e"), at("10:00:00"))],
    shared: [queued(32, 12, sha("f"), at("11:00:00")), queued(31, 11, sha("e"), at("10:00:00"))] });
  assert.deepEqual(mixed.named, [12, 11]);
  assert.doesNotMatch(mixed.out, /^JOBS 31$/m, "that group has its own desktop.yml run");
  // Two job pages per run: 800 requests read 400 runs, and the alert says so.
  const many = Array.from({ length: 401 }, (_, i) => queued(2000 - i, 7, sha("f"), at("10:00:00")));
  const capped = runAlert(t, { ...fixture, jobs: { 700: ownerJob("success") }, queueJobs: sharedJobs, queue: [], shared: many });
  assert.equal(capped.out.match(/^JOBS /gm).length, 801, "one for the nightly");
  assert.match(capped.out, /Only the newest 400 merge-queue runs were read/);
});

test("desktop.yml: the deferral job, the owner leg guard and the nightly alert", () => {
  const text = read(".github/workflows/desktop.yml");
  assert.ok(job_(text, "native-owner-gui").includes("needs.gui-pool.outputs.deferred != 'true'"));
  const def = job_(text, "gui-owner-deferral");
  assert.ok(def.includes("github.event_name == 'merge_group' && needs.gui-pool.outputs.pool == 'hosted' && needs.gui-pool.outputs.owner_gui == 'true' && needs.gui-pool.outputs.deferred == 'true'"));
  assert.match(def, /- name: Owner GUI leg deferred to the nightly main GUI run\n/);
  assert.match(def, /pr=.*head=.*classes=/);
  const pool = job_(text, "gui-pool");
  assert.match(pool, /EVENT_NAME: \$\{\{ github\.event_name \}\}/);
  const alert = job_(text, "gui-deferral-alert");
  assert.match(alert, /github\.event_name == 'schedule'/);
  assert.match(alert, /node scripts\/ci-pool\/deferrals\.mjs/);
  assert.match(read("scripts/merge-gates/rules.mjs"), /^export const GUI_OWNER_DEFER_MARKER = "D530-v1";$/m);
});

test("#2430: full hosted GUI capacity never selects a busy owner Mac", () => {
  const hosted = [hostedGui("in_progress", 5), hostedGui("queued", 6)];
  for (const [value, jobs] of [[inventory(0, 1), hosted], [inventory(0, 2), [...hosted, job("in_progress"), job("in_progress")]], [inventory(1, 1), [...hosted, job("queued")]]])
    assert.equal(decide({ ...base, inventory: value, jobs }).pool, "hosted");
  assert.equal(decide({ ...base, jobs: hosted }).pool, "owner-mac", "an idle one is");
  assert.match(read(".github/workflows/desktop.yml"), /HOSTED_CAP: \$\{\{ vars\.MAC_CI_HOSTED_GUI_CAP \|\| '2' \}\}/, "the concurrency groups keep their limit");
});

test("#2430: non-GUI work runs hosted first; an idle owner Mac needs a confirmed hosted shortage", async (t) => {
  const label = "modelplan-mac-nongui", annotated = async (id) => (id === 1 ? [NA] : ["Something else"]);
  const NA = "The job was not acquired by Runner of type hosted even after multiple attempts";
  const miss = (over = {}) => ({ id: 1, run_id: 2, status: "completed", conclusion: "cancelled", labels: ["macos-15"], runner_name: "", steps: [], completed_at: new Date(now - 60_000).toISOString(), ...over });
  const short = (jobs) => hostedShortage({ jobs, now, annotated });
  assert.equal(await short([]), null);
  assert.equal(await short(hostedLoad(HOSTED_MAC_LIMIT - 1)), null, "a free hosted slot");
  assert.match(await short(hostedLoad(HOSTED_MAC_LIMIT)), /all 5 hosted Mac slots/);
  assert.match(await short([miss()]), /did not assign a hosted Mac/);
  for (const [name, over] of [["not confirmed by GitHub", { id: 2 }], ["over an hour old", { completed_at: new Date(now - 61 * 60_000).toISOString() }], ["it ran", { runner_name: "GitHub Actions 1", steps: [{}] }],
    ["Linux", { labels: ["ubuntu-latest"] }], ["an owner Mac", { labels: ["self-hosted", "macOS"] }]]) assert.equal(await short([miss(over)]), null, name);
  assert.equal(await short(hostedLoad(9, { labels: ["ubuntu-latest"] })), null);

  // Through main(): the same idle inventory, with and without a shortage, and with a busy or offline Mac during one.
  t.mock.method(Date, "now", () => now);
  let jobs = [], annotation = NA;
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith("/annotations")) return annotation ? { ok: true, json: async () => [{ message: annotation }] } : { ok: false, status: 403 };
    return { ok: true, json: async () => (u.pathname.endsWith("/jobs") ? { jobs } : { workflow_runs: u.searchParams.get("status") === "in_progress" ? [{ id: 1 }] : [] }) };
  });
  const select = async (value = online) => (await main({ ...mainPush, LABEL: label, OWNER_NONGUI_RUNNER_MODE: "self-hosted", RUNNER_INVENTORY: JSON.stringify(value), GITHUB_REPOSITORY: "o/r" }));
  assert.match((await select()).reason, /GitHub-hosted first/);
  for (const load of [hostedLoad(5), [miss()]]) {
    jobs = load;
    assert.equal((await select()).pool, "owner", "shortage and idle");
    assert.equal((await select(inventory(0, 1))).pool, "hosted", "shortage, but the Mac is busy");
    assert.equal((await select(inventory(0, 0))).pool, "hosted", "shortage, but the Mac is offline");
  }
  annotation = null;
  assert.equal((await select()).pool, "hosted", "an unreadable annotation confirms nothing");
  assert.equal(decide({ ...base, label: "modelplan-compile", shortage: null }).pool, "owner-mac", "the compile pool keeps its own rule (D486)");
});

test("automatic GUI concurrency reserves at most two slots even from the same snapshot", () => {
  const running = [job("in_progress"), { name: "native-hosted-gui", status: "in_progress", run_id: 11 }];
  const ids = ["11", "12", "13"];
  assert.equal(decide({ ...base, ownRunId: "12", jobs: running, capacity: 1 }).pool, "hosted");
  assert.equal(decide({ ...base, ownRunId: "13", jobs: running, capacity: 1 }).pool, "hosted");
  assert.equal(new Set(ids.map(id => hostedSlot(id, false))).size, 2);
  assert.equal(hostedSlot("999900000000000003", false, 1), "0");
  assert.notEqual(hostedSlot("13", true), hostedSlot("13", false));
  assert.match(job_(read(".github/workflows/desktop.yml"), "native-hosted"), /group: desktop-hosted-gui-\$\{\{ needs\.gui-pool\.outputs\.hosted_slot \}\}\n      queue: max/);
});

test("default single GUI slot routes busy to hosted and idle to owner, compile ignores GUI load", () => {
  const options = { ...base, capacity: undefined };
  assert.equal(decide({ ...options, jobs: [] }).pool, "owner-mac");
  assert.equal(decide({ ...options, jobs: [job("in_progress")] }).pool, "hosted");
  const compile = "modelplan-compile", owner = { status: "in_progress", labels: [compile], run_id: 3 };
  const hosted = { name: "native-hosted-gui", status: "in_progress", run_id: 5 };
  assert.equal(decide({ label: compile, now, inventory: online, jobs: [owner, owner, hosted, hosted] }).pool, "hosted");
});

// #2264: the run list is read one status at a time, so a run can change status between two of those reads.
for (const [from, to] of [["queued", "in_progress"], ["in_progress", "queued"]]) {
  test(`#2264: a compile run that moves from ${from} to ${to} between the status reads still occupies the pool`, async (t) => {
    let status = from, jobReads = 0;
    t.mock.method(console, "log", () => {});
    t.mock.method(globalThis, "fetch", async (url) => {
      const u = new URL(url);
      if (u.pathname.endsWith("/jobs")) {
        jobReads++;
        const busy = { status, labels: ["self-hosted", "modelplan-compile"], created_at: new Date().toISOString(), run_id: 1 };
        return { ok: true, json: async () => ({ jobs: [busy, busy] }) };
      }
      const asked = u.searchParams.get("status");
      const workflow_runs = asked === status ? [{ id: 1 }] : [];
      if (asked === from || asked === to) status = to; // the run moves right after the first read of either status
      return { ok: true, json: async () => ({ workflow_runs }) };
    });
    const result = await main({ LABEL: "modelplan-compile", RUNNER_INVENTORY: live(), OWN_RUN_ID: "99", GITHUB_REPOSITORY: "o/r" });
    assert.equal(result.pool, "hosted", result.reason);
    assert.match(result.reason, /modelplan-compile is occupied/);
    assert.equal(jobReads, 1, "a run listed under two statuses is read once");
  });
}

const compilePick = () => ({ LABEL: "modelplan-compile", CAPACITY: "1", RUNNER_INVENTORY: live(), GITHUB_REPOSITORY: "o/r" });
const response = (body) => ({ ok: true, json: async () => body });

test("#4149: a stale active count clears on the first reread", async (t) => {
  const pages = [], pauses = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const query = new URL(url).searchParams;
    if (query.has("filter")) return response({ jobs: [] });
    if (query.get("status") !== "queued") return response({ workflow_runs: [] });
    pages.push(query.get("page"));
    if (query.get("page") !== "1") return response({ total_count: 2, workflow_runs: [] });
    return response({ total_count: pages.length === 1 ? 2 : 1, workflow_runs: [{ id: 1 }] });
  });
  const result = await main(compilePick(), (ms) => pauses.push(ms));
  assert.equal(result.pool, "owner", result.reason);
  assert.deepEqual(pages, ["1", "1"]);
  assert.deepEqual(pauses, [1000]);
});

test("#4149: four incomplete job lists select hosted with the original reason", async (t) => {
  const pages = [], pauses = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const query = new URL(url).searchParams;
    if (query.has("status")) return response({ workflow_runs: [{ id: 1 }] });
    pages.push(query.get("page"));
    return response({ total_count: 1, jobs: [] });
  });
  const result = await main(compilePick(), (ms) => pauses.push(ms));
  assert.deepEqual(result, { pool: "hosted", reason: "pool discovery failed, selecting hosted: incomplete jobs evidence" });
  assert.deepEqual(pages, ["1", "1", "1", "1"]);
  assert.deepEqual(pauses, [1000, 1000, 1000]);
});

test("#4149: a changing count on page two discards both pages before rereading", async (t) => {
  const pages = [], pauses = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const query = new URL(url).searchParams;
    if (query.has("status")) return response({ workflow_runs: [{ id: 1 }] });
    pages.push(query.get("page"));
    const busy = job("in_progress", 1, { labels: ["modelplan-compile"] });
    if (pages.length === 1) return response({ total_count: 103, jobs: [busy, ...hostedLoad(99)] });
    if (pages.length === 2) return response({ total_count: 102, jobs: [busy] });
    return response({ total_count: 0, jobs: [] });
  });
  const result = await main(compilePick(), (ms) => pauses.push(ms));
  assert.equal(result.pool, "owner", result.reason);
  assert.deepEqual(pages, ["1", "2", "1"]);
  assert.deepEqual(pauses, [1000]);
});

test("#4149: the pick shares a 60-second deadline across reads and pauses", async (t) => {
  const deadline = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  const fetch = t.mock.method(globalThis, "fetch", async () => response({ total_count: 1, workflow_runs: [] }));
  const result = await main(compilePick(), async (ms, value, { signal }) => {
    assert.equal(signal, deadline.signal);
    deadline.abort();
  });
  assert.equal(timeout.mock.callCount(), 1);
  assert.equal(timeout.mock.calls[0].arguments[0], 60_000);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0].arguments[1].signal, deadline.signal);
  assert.equal(result.pool, "hosted");
  assert.match(result.reason, /aborted/);
});

test("an Actions rate limit selects hosted and logs the failed read", async (t) => {
  const pauses = [];
  const fetch = t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 403 }));
  const log = t.mock.method(console, "log", () => {});
  const result = await main({
    LABEL: "modelplan-compile", RUNNER_INVENTORY: live(), OWN_RUN_ID: "99", GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_TOKEN: "synthetic-token",
  }, (ms) => pauses.push(ms));
  assert.deepEqual(pauses, []);
  assert.equal(result.pool, "hosted");
  assert.match(result.reason, /HTTP 403/);
  assert.match(log.mock.calls[0].arguments[0], /^pool=hosted .*HTTP 403/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("selector keeps forced hosted on discovery failure and vetoes deferral for a recent completed start", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-select-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, "output");
  const env = { LABEL: L, OWNER_VALUE: "owner-mac", OWNER_GUI_ELIGIBLE: "true", OWNER_GUI_RUNNER_MODE: "self-hosted", FORCE: "hosted", OWN_RUN_ID: "99", EVENT_NAME: "merge_group", GUI_CLASSES: "full", GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_TOKEN: "synthetic-token" };
  const split = JSON.parse(fs.readFileSync(new URL("../../desktop/native/tools/ci/native-test-partition.json", import.meta.url), "utf8"));
  env.PARTITION_MANIFEST = path.join(dir, "split-manifest.json");
  fs.writeFileSync(env.PARTITION_MANIFEST, JSON.stringify(split));
  const timestamp = Date.now();
  const stub = t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 503 }));
  await main(env);
  assert.match(fs.readFileSync(output, "utf8"), /^pool=hosted$/m);
  assert.match(fs.readFileSync(output, "utf8"), /^deferred=false$/m);
  fs.writeFileSync(output, "");
  let completedJobsRead = false, includeCompleted = true, rangeSplits = 0, ciGroupsRead = false;
  stub.mock.mockImplementation(async (url) => {
    const parsed = new URL(url);
    let body;
    if (parsed.pathname.endsWith("/rules.mjs")) body = { content: Buffer.from('export const GUI_OWNER_DEFER_MARKER = "D530-v1";').toString("base64") };
    else if (parsed.pathname.endsWith("/1/jobs")) body = { jobs: [job("queued", 40, { created_at: new Date(timestamp - 40 * 60000).toISOString() })] };
    else if (parsed.pathname.endsWith("/2/jobs")) {
      completedJobsRead = true;
      body = { jobs: [job("completed", 90, { run_id: 2, started_at: new Date(timestamp - 5 * 60000).toISOString() })] };
    } else if (parsed.searchParams.get("status") === "queued") body = { workflow_runs: [{ id: 1 }] };
    else if (parsed.searchParams.get("status") === "completed" && parsed.searchParams.get("event") === "merge_group") {
      const [from, to] = parsed.searchParams.get("created").split("..").map(Date.parse);
      if (to - from > 30 * 86400000) {
        if (parsed.pathname.includes("/desktop.yml/")) rangeSplits++;
        else ciGroupsRead = parsed.pathname.endsWith("/ci.yml/runs");
        body = { total_count: 1158, workflow_runs: [] };
      } else {
        // This run was created before the split and finished inside the outage window.
        const created = timestamp - 20 * 86400000;
        body = { workflow_runs: includeCompleted && created >= from && created <= to
          ? [{ id: 2, updated_at: new Date(timestamp).toISOString() }] : [] };
      }
    }
    else body = { workflow_runs: [] };
    return { ok: true, json: async () => body };
  });
  await main(env);
  assert.equal(completedJobsRead, true);
  assert.equal(ciGroupsRead, true, "#2312: ci.yml's merge groups hold desktop.yml's jobs");
  assert.equal(rangeSplits, 1);
  assert.match(fs.readFileSync(output, "utf8"), /^deferred=false$/m);
  fs.writeFileSync(output, "");
  includeCompleted = false;
  await main(env);
  assert.match(fs.readFileSync(output, "utf8"), /^deferred=true$/m);
});

test("owner classes stay required when the owner GUI runner is inadmissible", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-admission-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, "out"), manifest = path.join(dir, "partition.json");
  fs.writeFileSync(manifest, JSON.stringify({ packages: { gui: { ownerGui: ["OwnerOnlyTests"] } } }));
  const env = { LABEL: L, OWNER_VALUE: "owner-mac", FORCE: "hosted", EVENT_NAME: "push", GUI_CLASSES: "OwnerOnlyTests", PARTITION_MANIFEST: manifest, GITHUB_OUTPUT: output };
  for (const [eligible, mode, admitted] of [["true", "self-hosted", true], ["false", "self-hosted", false], ["true", "", false]]) {
    fs.writeFileSync(output, "");
    await main({ ...env, OWNER_GUI_ELIGIBLE: eligible, OWNER_GUI_RUNNER_MODE: mode });
    const result = fs.readFileSync(output, "utf8");
    assert.match(result, /^pool=hosted$/m);
    assert.match(result, /^owner_gui=true$/m);
    assert.match(result, new RegExp(`^owner_admitted=${admitted}$`, "m"));
    assert.match(result, /^deferred=false$/m);
  }
});

test("a targeted partition migration requires the whole owner leg", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-partition-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, "out"), manifest = path.join(dir, "partition.json");
  fs.writeFileSync(manifest, JSON.stringify({ packages: { gui: { ownerGui: [] } } }));
  const oldPartition = Buffer.from(JSON.stringify({ packages: { gui: { ownerGui: ["MigratingTests"] } } })).toString("base64");
  t.mock.method(globalThis, "fetch", async (url) => ({ ok: true, json: async () => new URL(url).pathname.endsWith(".json")
    ? { content: oldPartition }
    : new URL(url).pathname.endsWith("/jobs")
      ? { jobs: [job("in_progress")] }
      : { workflow_runs: [{ id: 1 }] } }));
  const env = { LABEL: L, OWNER_VALUE: "owner-mac", OWNER_GUI_ELIGIBLE: "true", OWNER_GUI_RUNNER_MODE: "self-hosted", GUI_CLASSES: "MigratingTests", PARTITION_MANIFEST: manifest, EVENT_NAME: "workflow_dispatch", GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "modelplan/modelplan", OWN_RUN_ID: "99" };
  await main({ ...env, RUNNER_INVENTORY: live(0, 1) });
  assert.match(fs.readFileSync(output, "utf8"), /^pool=hosted$/m, "#2430: online but busy: gui-pool fails the run instead of queueing it");
  for (const RUNNER_INVENTORY of [undefined, live(0, 0), JSON.stringify({ at: Date.now(), error: "HTTP 401" }), JSON.stringify(inventory(1, 1, Date.now() - 120_000))]) {
    fs.writeFileSync(output, "");
    await main({ ...env, RUNNER_INVENTORY });
    assert.match(fs.readFileSync(output, "utf8"), /^pool=hosted$/m, `#2430: ${RUNNER_INVENTORY} never routes the migration to the owner pool`);
    assert.match(fs.readFileSync(output, "utf8"), /^partition_aligned=false$/m, "gui-pool then fails the run");
  }
  fs.writeFileSync(output, "");
  await main({ ...env, FORCE: "hosted" });
  const forced = fs.readFileSync(output, "utf8");
  assert.match(forced, /^pool=hosted$/m);
  assert.match(forced, /^partition_aligned=false$/m);
  const desktop = read(".github/workflows/desktop.yml");
  assert.match(job_(desktop, "native-hosted"), /partition_aligned == 'true'/);
  assert.match(job_(desktop, "gui-pool"), /partition_aligned != 'true'/);
});

test("hosted GUI leg disabled in an older manifest: every non-empty selection needs the owner leg, so no GUI class is left unrun (macrevb-1485-6)", () => {
  const off = { hostedGuiLeg: "disabled", packages: { a: { ownerGui: ["S1GalleryTests"] } } };
  assert.equal(hostedGuiDisabled(off), true);
  assert.equal(hostedGuiDisabled({ packages: {} }), false);
  assert.equal(ownerGuiNeeded("SettingsWindowHostTests", off), true, "a hosted-share class now runs on the owner leg");
  assert.equal(ownerGuiNeeded("full", off), true);
  assert.equal(ownerGuiNeeded("none", off), false, "nothing selected, nothing to run");
  assert.equal(ownerGuiNeeded("SettingsWindowHostTests", { packages: off.packages }), false, "switch absent: the old split");
  const real = JSON.parse(fs.readFileSync(new URL("../../desktop/native/tools/ci/native-test-partition.json", import.meta.url), "utf8"));
  assert.equal(hostedGuiDisabled(real), false, "#3053: the repository manifest has no off switch");
});

test("hosted GUI leg disabled in an older manifest: the owner leg is never deferred (it is the only GUI coverage)", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-select-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, "output");
  const env = { LABEL: L, OWNER_VALUE: "owner-mac", OWNER_GUI_ELIGIBLE: "true", OWNER_GUI_RUNNER_MODE: "self-hosted", FORCE: "hosted", OWN_RUN_ID: "99", EVENT_NAME: "merge_group", GUI_CLASSES: "full", GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_TOKEN: "synthetic-token" };
  env.PARTITION_MANIFEST = path.join(dir, "older-manifest.json");
  fs.writeFileSync(env.PARTITION_MANIFEST, JSON.stringify({ hostedGuiLeg: "disabled", packages: { a: { ownerGui: ["S1GalleryTests"] } } }));
  const timestamp = Date.now();
  let jobsRead = false;
  t.mock.method(globalThis, "fetch", async (url) => {
    const parsed = new URL(url);
    let body = { workflow_runs: [] };
    if (parsed.pathname.endsWith("/rules.mjs")) body = { content: Buffer.from('export const GUI_OWNER_DEFER_MARKER = "D530-v1";').toString("base64") };
    else if (parsed.pathname.endsWith("/1/jobs")) { jobsRead = true; body = { jobs: [job("queued", 40, { created_at: new Date(timestamp - 40 * 60000).toISOString() })] }; }
    else if (parsed.searchParams.get("status") === "queued") body = { workflow_runs: [{ id: 1 }] };
    return { ok: true, json: async () => body };
  });
  await main(env);
  const out = fs.readFileSync(output, "utf8");
  assert.match(out, /^owner_gui=true$/m);
  assert.match(out, /^deferred=false$/m);
  assert.equal(jobsRead, false, "the deferral probe is not even run");
});


test("non-GUI pool defaults to one slot and counts waiting work", () => {
  const label = "modelplan-mac-nongui";
  const options = { label, now, inventory: online, shortage: "synthetic shortage", ownRunId: 99 };
  assert.equal(decide(options).pool, "owner");
  assert.equal(decide({ ...options, jobs: [job("in_progress")] }).pool, "owner", "GUI work is independent");
  for (const status of ["in_progress", "queued", "pending", "waiting", "requested"]) {
    assert.equal(decide({ ...options, jobs: [job(status, 1, { labels: [label] })] }).pool, "hosted", status);
  }
});

test("#4149: hosted Mac waits include the current run and start counting at three minutes", async (t) => {
  t.mock.method(Date, "now", () => now);
  const queued = (minutes, extra = {}) => job("queued", minutes, { labels: ["macos-15"], ...extra });
  const running = hostedLoad(4);
  let jobs = running;
  t.mock.method(globalThis, "fetch", async (url) => ({
    ok: true, json: async () => new URL(url).pathname.endsWith("/jobs") ? { jobs } : { workflow_runs: [{ id: 1 }] },
  }));
  const select = (over = {}) => main({ ...mainPush, LABEL: macPoolLabel, OWN_RUN_ID: "1", RUNNER_INVENTORY: sent,
    GITHUB_REPOSITORY: "modelplan/modelplan", OWNER_NONGUI_RUNNER_MODE: "self-hosted", ...over });
  assert.equal((await select()).pool, "hosted");
  jobs = [...running, queued(1), queued(1), queued(1)];
  assert.equal((await select()).pool, "hosted");
  jobs = [...running, queued(3, { created_at: null, started_at: new Date(now - 180_000).toISOString() }),
    queued(4, { labels: ["ubuntu-latest"] }), queued(4, { labels: ["self-hosted", "macos-15"] }),
    queued(4, { created_at: "invalid" }), queued(4, { status: "waiting" })];
  assert.match((await select()).reason, /1 hosted Mac job/);
  jobs = [...running, queued(4), queued(4), queued(4)];
  const result = await select();
  assert.equal(result.pool, "owner");
  assert.match(result.reason, /3 hosted Mac jobs/);
  for (const value of [inventory(0, 1), inventory(0, 0), inventory(1, 1, now - 91_000)])
    assert.equal((await select({ RUNNER_INVENTORY: JSON.stringify(value) })).pool, "hosted");
  const shortage = jobs;
  jobs = [...shortage, job("queued", 1, { labels: [macPoolLabel] })];
  assert.equal((await select()).pool, "hosted", "a sibling already reserved the owner slot");
  for (const event of ["pull_request", "merge_group", "schedule"]) {
    for (const load of [shortage, hostedLoad(5)]) {
      jobs = load;
      assert.equal((await select({ GITHUB_EVENT_NAME: event })).pool, "hosted", event);
    }
  }
  assert.equal((await select({ GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/topic" })).pool, "hosted");
  assert.equal((await select({ GITHUB_EVENT_NAME: "workflow_dispatch" })).pool, "owner");
});

test("non-GUI selector counts active jobs across workflows", async (t) => {
  t.mock.method(Date, "now", () => now);
  const label = "modelplan-mac-nongui";
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(url);
    assert.doesNotMatch(u.pathname, /\/workflows\//);
    const data = u.pathname.endsWith("/jobs")
      ? { jobs: [{ status: "in_progress", labels: [label], run_id: 123 }], total_count: 1 }
      : { workflow_runs: u.searchParams.get("status") === "in_progress" ? [{ id: 123 }] : [], total_count: u.searchParams.get("status") === "in_progress" ? 1 : 0 };
    return { ok: true, json: async () => data };
  });
  const result = await main({ ...mainPush, LABEL: label, RUNNER_INVENTORY: sent, OWN_RUN_ID: "99", GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_TOKEN: "synthetic-token" });
  assert.equal(result.pool, "hosted");
  assert.ok(fetch.mock.callCount() > 1);
});

const macPoolLabel = "modelplan-mac-nongui";
const pooledMacFamilies = [
  ["u4b-engine-client.yml", "transport", "push"],
  ["u6-engine-store-core.yml", "sequences", "workflow_dispatch"],
  ["desktop.yml", "native-headless", "workflow_dispatch"],
];

test("#4149: every non-GUI caller uses the protected main selector", () => {
  const callers = fs.readdirSync(new URL("../../.github/workflows/", import.meta.url))
    .filter((name) => name.endsWith(".yml") && read(".github/workflows/" + name).includes("uses: ./.github/workflows/nongui-pool.yml"));
  assert.deepEqual(callers.sort(), [...pooledMacFamilies.map(([name]) => name), "train.yml"].sort());
  const pick = parseWorkflowYaml(read(".github/workflows/nongui-pool.yml")).doc.jobs.pick;
  assert.match(pick.if, /github.ref == 'refs\/heads\/main' && github.ref_protected && \(github.event_name == 'push' \|\| github.event_name == 'workflow_dispatch'\)/);
  assert.doesNotMatch(pick.if, /pull_request|merge_group/);
  assert.match(pick.if, /github.workflow_ref == 'modelplan\/modelplan\/.github\/workflows\/train.yml@refs\/heads\/main'/);
  assert.match(pick.if, /github.actor_id == '11829005' && github.actor == 'guanbear' && github.triggering_actor == 'guanbear'/);
});

for (const [workflow, key, event] of pooledMacFamilies) {
  test(`#2130: ${workflow} ${key} uses the non-GUI pool on ${event}`, async (t) => {
    t.mock.method(Date, "now", () => now);
    const fetch = t.mock.method(globalThis, "fetch", async (url) => ({
      ok: true, json: async () => (new URL(url).pathname.endsWith("/jobs") ? { jobs: hostedLoad(5) } : { workflow_runs: [{ id: 1 }], total_count: 1 }),
    }));
    const env = { ...mainPush, LABEL: macPoolLabel, OWNER_NONGUI_RUNNER_MODE: "hosted", RUNNER_INVENTORY: sent, GITHUB_EVENT_NAME: event };
    assert.equal((await main(env)).pool, "hosted", "a disabled owner pool uses the hosted fallback");
    assert.equal(fetch.mock.callCount(), 0, "no occupancy read when the switch disables the owner route");
    assert.equal((await main({ ...env, OWNER_NONGUI_RUNNER_MODE: "self-hosted" })).pool, "owner");

    assert.equal(decide({ label: macPoolLabel, now, inventory: online, shortage: "synthetic shortage", jobs: [job("queued", 1, { labels: [macPoolLabel] })] }).pool, "hosted");

    const text = read(".github/workflows/" + workflow);
    const picker = job_(text, "nongui-pool");
    const caller = job_(text, key);
    assert.ok(picker.includes("uses: ./.github/workflows/nongui-pool.yml"));
    assert.ok(picker.includes(`github.event_name == '${event}'`));
    assert.match(caller, /needs: .*nongui-pool/);
    assert.match(caller, /needs\.nongui-pool\.outputs\.pool == 'owner'/);
    assert.doesNotMatch(caller, /modelplan-mac|self-hosted/);
  });
}

test("#2284: with the non-GUI runner offline and nothing queued or running, a dispatch keeps transport and sequences hosted", async (t) => {
  t.mock.method(Date, "now", () => now);
  let hosted = [];
  // The only Actions jobs are hosted ones: the owner pool has no queued or running job.
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(url);
    return { ok: true, json: async () => (u.pathname.endsWith("/jobs") ? { jobs: hosted } : { workflow_runs: hosted.length && u.searchParams.get("status") === "in_progress" ? [{ id: 1 }] : [] }) };
  });
  // What inventory.mjs makes of GitHub's runner list with this one non-GUI runner.
  const listed = async (status) => JSON.stringify(await readInventory({ token: "synthetic-token", now: () => now, fetch: async (url) => {
    const runners = url.includes("/runner-groups/3/") ? [{ status, busy: false, labels: POOLS[macPoolLabel].labels.map((name) => ({ name })) }] : [];
    return { ok: true, json: async () => ({ total_count: runners.length, runners }) };
  } }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-2284-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // The runner label each caller then passes to trusted-mac.yml: its own os expression over the selector's output.
  const callerOs = (workflow, key, pool) => {
    const expression = /^      os: \$\{\{ (.+) \}\}$/m.exec(job_(read(".github/workflows/" + workflow), key))[1];
    return new Function("needs", "github", `return (${expression.replaceAll("needs.nongui-pool", 'needs["nongui-pool"]')});`)({ "nongui-pool": { outputs: { pool, attempt: "1" } } }, { run_attempt: 1 });
  };
  const route = async (RUNNER_INVENTORY) => {
    const output = path.join(dir, "output");
    fs.writeFileSync(output, "");
    await main({ ...mainPush, GITHUB_EVENT_NAME: "workflow_dispatch", LABEL: macPoolLabel, OWNER_NONGUI_RUNNER_MODE: "self-hosted", RUNNER_INVENTORY, GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_OUTPUT: output });
    const pool = /^pool=(.*)$/m.exec(fs.readFileSync(output, "utf8"))[1];
    return [pool, callerOs("u4b-engine-client.yml", "transport", pool), callerOs("u6-engine-store-core.yml", "sequences", pool)];
  };
  const stayHosted = ["hosted", "macos-15", "macos-15"];
  // Quiet repository, then all hosted Mac slots full: the one case that may choose the owner Mac at all.
  for (const load of [[], hostedLoad(HOSTED_MAC_LIMIT)]) {
    hosted = load;
    assert.deepEqual(await route(await listed("offline")), stayHosted, `offline, ${load.length} hosted job(s)`);
    assert.deepEqual(await route(""), stayHosted, `no runner list (a branch dispatch), ${load.length} hosted job(s)`);
  }
  assert.deepEqual(await route(await listed("online")), ["owner", "macos-latest", "macos-latest"], "control: only the runner's status differs");
});

test("#2459: train native-headless selects idle owner capacity and falls back on offline or saturated evidence", async (t) => {
  t.mock.method(Date, "now", () => now);
  let activeJob, fiveJobs = null;
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    const endpoint = new URL(url);
    const body = endpoint.pathname.endsWith("/jobs")
      ? { jobs: fiveJobs ?? [activeJob] }
      : { workflow_runs: activeJob && endpoint.searchParams.get("status") === activeJob.status ? [{ id: 1 }] : [] };
    return { ok: true, json: async () => body };
  });
  const env = { ...mainPush, LABEL: macPoolLabel, OWNER_NONGUI_RUNNER_MODE: "self-hosted", GITHUB_REPOSITORY: "modelplan/modelplan" };
  for (const [value, description] of unavailable) {
    assert.equal((await main({ ...env, RUNNER_INVENTORY: value && JSON.stringify(value) })).pool, "hosted", description);
  }
  assert.equal(fetch.mock.callCount(), 0, "unavailable pools do not need an occupancy read");
  const healthy = { ...env, RUNNER_INVENTORY: sent };
  assert.equal((await main(healthy)).pool, "hosted", "online and idle, but hosted Macs are not short");
  activeJob = hostedLoad(1)[0];
  const five = activeJob; fiveJobs = [five, five, five, five, five];
  assert.equal((await main(healthy)).pool, "owner", "online and idle during a hosted shortage");
  fiveJobs = null;
  activeJob = job("in_progress", 1, { labels: [macPoolLabel] });
  assert.equal((await main(healthy)).pool, "hosted", "online but saturated");
  activeJob = job("waiting", 16, { labels: [macPoolLabel] });
  const waiting = await main(healthy);
  assert.equal(waiting.pool, "hosted");
  assert.equal(waiting.down, true, "online but a job exceeded the fallback window");

  const reusable = read(".github/workflows/nongui-pool.yml");
  assert.match(reusable, /run: node scripts\/ci-pool\/select\.mjs/);
  const workflow = read(".github/workflows/train.yml");
  const picker = job_(workflow, "nongui-pool");
  const headless = job_(workflow, "native-headless");
  assert.match(picker, /uses: \.\/.github\/workflows\/nongui-pool\.yml/);
  assert.match(headless, /needs: \[plan, nongui-pool\]/);
  assert.match(headless, /!cancelled\(\) && needs\.plan\.result == 'success'/);
  assert.match(headless, /fallback_attempt: .*needs\.nongui-pool\.result == 'success' && needs\.nongui-pool\.outputs\.pool == 'owner' && needs\.nongui-pool\.outputs\.attempt/);
  assert.match(headless, /fallback_attempt: .*github.run_attempt == 1/);
});

test("#3053: a hosted-only dispatch asks for no owner GUI Mac, and nightlies independently select hosted", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-select-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 503 }));
  const output = path.join(dir, "output"), gone = { at: Date.now(), pools: { [L]: { online: 0, idle: 0 } } };
  const run = async (over) => {
    fs.writeFileSync(output, "");
    await main({ LABEL: L, OWNER_VALUE: "owner-mac", OWNER_GUI_ELIGIBLE: "true", OWNER_GUI_RUNNER_MODE: "self-hosted", FORCE: "hosted", OWN_RUN_ID: "99", EVENT_NAME: "workflow_dispatch", HOSTED_ONLY: "true", GUI_CLASSES: "full", GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_TOKEN: "synthetic-token", ...over });
    const text = fs.readFileSync(output, "utf8");
    return ["pool", "owner_gui", "owner_gone", "partition_aligned"].map((key) => new RegExp(`^${key}=(.*)$`, "m").exec(text)?.[1]);
  };
  assert.deepEqual(await run({}), ["hosted", "false", "false", "true"]);
  assert.deepEqual(await run({ RUNNER_INVENTORY: JSON.stringify(gone) }), ["hosted", "false", "false", "true"], "an absent owner Mac is no failure of this run");
  assert.deepEqual(await run({ HOSTED_ONLY: "false" }), ["hosted", "true", "false", "true"]);
  for (const over of [{ EVENT_NAME: "merge_group" }, { FORCE: "owner-mac" }]) assert.equal((await run(over))[1], "true", JSON.stringify(over));
});
