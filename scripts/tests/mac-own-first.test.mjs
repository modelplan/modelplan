// SPDX-License-Identifier: MIT
// #1436 (owner 2026-12-03): merge-queue non-GUI Mac jobs go to the owner non-GUI Macs first. Selector behaviour and the
// wiring in trusted-mac.yml and its callers.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { main } from "../ci-pool/select.mjs";

const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const L = "modelplan-mac-nongui";
const stepsOf = (jobText) => jobText.split(/^    steps:\n/m)[1].split(/^      - /m).slice(1);
const jobBody = (text, name) => text.split("\n  " + name + ":\n")[1].split(/\n  [a-z][a-z0-9-]*:\n/)[0];

const POOL = (minutesAgo, online) => `${Math.floor((Date.now() - minutesAgo * 60000) / 1000)}:${online}`;
async function pick(t, env, jobs, ok = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "own-first-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, "output");
  t.mock.method(globalThis, "fetch", async (url) => {
    if (!ok) return { ok: false, status: 503 };
    const u = new URL(url);
    if (u.pathname.endsWith("/runs/7/jobs")) return { ok: true, json: async () => ({ jobs }) };
    if (u.searchParams.get("status") === "queued") return { ok: true, json: async () => ({ total_count: 1, workflow_runs: [{ id: 7 }] }) };
    return { ok: true, json: async () => ({ total_count: 0, workflow_runs: [] }) };
  });
  await main({ LABEL: L, OWNER_VALUE: "owner", OWNER_ELIGIBLE: "true", OWNER_RUNNER_MODE: "self-hosted", CAPACITY: "2", FALLBACK_MINUTES: "20", POOL_STATE: POOL(1, 2), OWN_RUN_ID: "99", GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_TOKEN: "synthetic", ...env });
  return /^pool=(\w+)$/m.exec(fs.readFileSync(output, "utf8"))[1];
}
const j = (status, minutesAgo = 1) => ({ status, labels: ["self-hosted", L], created_at: new Date(Date.now() - minutesAgo * 60000).toISOString(), run_id: 7, runner_name: status === "queued" ? "" : "owner-mac-1" });

test("non-GUI pool: owner only when eligible, the owner mode is on, runners are verified online and a slot is free", async (t) => {
  assert.equal(await pick(t, {}, []), "owner");
  assert.equal(await pick(t, { OWNER_ELIGIBLE: "false" }, []), "hosted", "owner gate does not match");
  assert.equal(await pick(t, { OWNER_RUNNER_MODE: "" }, []), "hosted", "MAC_CI_RUNNER_V2 is not the owner route");
  assert.equal(await pick(t, { FORCE: "hosted" }, []), "hosted", "MAC_OWN_FIRST=off forces hosted");
  assert.equal(await pick(t, {}, [j("in_progress"), j("queued")]), "hosted", "both slots are taken");
});

test("non-GUI pool: a job queued over 20 minutes, or a selector error, means hosted, never a silent owner queue", async (t) => {
  assert.equal(await pick(t, {}, [j("queued", 25)]), "hosted");
  assert.equal(await pick(t, {}, [j("queued", 5)]), "owner", "a recent queue does not trip the fallback while a slot is free");
  assert.equal(await pick(t, {}, [], false), "hosted");
});

test("macrevc-1436-2: an owner pool that is unavailable or unverified is hosted, whatever its job history says", async (t) => {
  const history = [{ status: "completed", labels: ["self-hosted", L], created_at: new Date(Date.now() - 5 * 60000).toISOString(), started_at: new Date(Date.now() - 5 * 60000).toISOString(), run_id: 7, runner_name: "owner-mac-1" }];
  assert.equal(await pick(t, { POOL_STATE: "" }, history), "hosted", "no published availability");
  assert.equal(await pick(t, { POOL_STATE: "garbage" }, history), "hosted", "malformed");
  assert.equal(await pick(t, { POOL_STATE: POOL(1, 0) }, history), "hosted", "the pool reports no online runner (went offline after its last job)");
  assert.equal(await pick(t, { POOL_STATE: POOL(30, 2) }, history), "hosted", "a count older than 10 minutes is unverified");
  assert.equal(await pick(t, { POOL_STATE: POOL(30, 2), STATE_MAX_MINUTES: "60" }, history), "owner", "the limit is configurable");
  assert.equal(await pick(t, { POOL_STATE: POOL(1, 2) }, history), "owner", "a fresh count with an idle slot is owner");
  assert.equal(await pick(t, { POOL_STATE: POOL(1, 1) }, [j("in_progress")]), "hosted", "the published count replaces the configured capacity");
  assert.equal(await pick(t, { POOL_STATE: POOL(1, 2) }, [j("queued", 25)]), "hosted", "stale queue control");
});

test("trusted-mac.yml: merge-queue transport, sequences and native-headless take the non-GUI label behind MAC_OWN_FIRST, owner gate unchanged", () => {
  const route = /runs-on: (\$\{\{ .* \}\})\n/.exec(read(".github/workflows/trusted-mac.yml"))[1];
  const clause = "(vars.MAC_OWN_FIRST != 'off' && (inputs.task == 'transport' || inputs.task == 'sequences' || inputs.task == 'native-headless' || inputs.task == 'notices') && github.event_name == 'merge_group' && startsWith(github.ref, 'refs/heads/gh-readonly-queue/main/'))";
  assert.ok(route.includes(clause));
  assert.ok(route.includes("(inputs.task != 'native-headless' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main') || (vars.MAC_OWN_FIRST != 'off' && github.event_name == 'merge_group'))"));
  // The event clause sits inside the same conjunction as the owner identity gate and MAC_CI_RUNNER_V2.
  const owner = route.split("|| (inputs.os == 'ubuntu-latest'")[0];
  assert.ok(owner.indexOf("github.actor_id == '11829005'") < owner.indexOf(clause));
  assert.ok(owner.indexOf(clause) < owner.indexOf("vars.MAC_CI_RUNNER_V2 == 'self-hosted'"));
  assert.ok(!owner.includes("pull_request_target"));
  // Only the tasks named in the clause can take the non-GUI label in the queue; GUI tasks keep the GUI label.
  assert.ok(route.includes("(inputs.task == 'native' || inputs.task == 'native-owner-gui' || inputs.task == 'gui-probe') && '[\"self-hosted\",\"macOS\",\"ARM64\",\"modelplan-mac\",\"modelplan-mac-gui\"]'"));
  assert.ok(route.includes("macos-hosted") === false, "macos-hosted is simply an unmatched os: the final hosted branch");
  const text = read(".github/workflows/trusted-mac.yml");
  assert.match(jobBody(text, "native-headless"), /name: native-headless \(\$\{\{ inputs\.os == 'macos-hosted' && 'macos-latest' \|\| inputs\.os \}\}\)/);
  assert.equal(text.match(/if: \$\{\{ inputs\.os == 'macos-latest' \|\| inputs\.os == 'macos-hosted' \}\}/g).length, 2, "the macOS 14 runtime artifact is kept on the hosted branch");
});

test("callers: a mac-pool probe feeds os, hosted unless the pool says owner, one pin everywhere", () => {
  for (const [file, job, needs] of [["u4b-engine-client.yml", "transport", "queue-scope"], ["u6-engine-store-core.yml", "sequences", "queue-scope"], ["desktop.yml", "native-headless", "[queue-scope, gui-defer]"], ["repo-checks.yml", "notices-macos", "checks"]]) {
    const text = read(".github/workflows/" + file);
    const pool = jobBody(text, "mac-pool");
    assert.ok(pool.includes("needs: " + needs + "\n"), file);
    assert.match(pool, /runs-on: ubuntu-latest\n/);
    assert.match(pool, /LABEL: modelplan-mac-nongui\n/);
    assert.match(pool, /FALLBACK_MINUTES: \$\{\{ vars\.MAC_OWN_FIRST_FALLBACK_MINUTES \|\| '20' \}\}/);
    assert.match(pool, /POOL_STATE: \$\{\{ vars\.MAC_NONGUI_POOL_STATE \}\}/);
    assert.match(pool, /STATE_MAX_MINUTES: \$\{\{ vars\.MAC_OWN_FIRST_STATE_MAX_MINUTES \|\| '10' \}\}/);
    assert.doesNotMatch(pool, /^    continue-on-error:/m, "a job-level continue-on-error still reports a failed job to the queue gate");
    assert.match(pool, /timeout-minutes: 10\n/);
    assert.ok(stepsOf(pool).length === 3 && stepsOf(pool).every((s) => /^ {8}continue-on-error: true$/m.test(s) && /^ {8}timeout-minutes: \d+$/m.test(s)), "every probe step is advisory with its own timeout");
    assert.match(pool, /OWNER_ELIGIBLE: .*vars\.MAC_OWN_FIRST != 'off' && github\.actor_id == '11829005' && github\.actor == 'guanbear' && github\.triggering_actor == 'guanbear' && github\.event_name == 'merge_group'/);
    assert.doesNotMatch(pool, /secrets\./);
    assert.match(jobBody(text, job), /needs: \[[^\]]*mac-pool\]/);
  }
  assert.match(read(".github/workflows/u4b-engine-client.yml"), /os: \$\{\{ matrix\.os == 'macos-15' && needs\.mac-pool\.outputs\.pool == 'owner' && 'macos-latest' \|\| matrix\.os \}\}/);
  assert.match(read(".github/workflows/desktop.yml"), /os: \$\{\{ github\.event_name == 'merge_group' && needs\.mac-pool\.outputs\.pool != 'owner' && 'macos-hosted' \|\| 'macos-latest' \}\}/);
});

// macrevc-1436-1 gate replay: the queue gate reads every job's own conclusion (rules.mjs queueCheckState). A failed advisory probe
// must conclude success, so each probe step fails in turn here and the job conclusion is derived the way GitHub derives it
// (a failed step without continue-on-error fails the job).
test("macrevc-1436-1: a failed mac-pool probe step never gives the queue gate a failed job; a real verification failure still does", async () => {
  const R = await import("../merge-gates/rules.mjs");
  const repo = "modelplan/modelplan";
  const run = { id: 1, check_suite_id: 11, path: ".github/workflows/u4b-engine-client.yml", name: "u4b", status: "completed", conclusion: "success", event: "merge_group", head_branch: "gh-readonly-queue/main/pr-1-abc", head_repository: { full_name: repo }, created_at: new Date().toISOString() };
  const check = (name, conclusion) => ({ id: name.length, name, status: "completed", conclusion, check_suite: { id: 11 } });
  const jobConclusion = (pool, failing) => stepsOf(pool).some((s, i) => i === failing && !/^ {8}continue-on-error: true$/m.test(s)) ? "failure" : "success";
  for (const file of ["u4b-engine-client.yml", "u6-engine-store-core.yml", "desktop.yml", "repo-checks.yml"]) {
    const pool = jobBody(read(".github/workflows/" + file), "mac-pool");
    for (let step = 0; step < stepsOf(pool).length; step++) {
      const state = R.queueCheckState([run], [check("mac-pool", jobConclusion(pool, step)), check("transport", "success")], repo);
      assert.equal(state.state, "success", file + " step " + step + ": " + state.why);
      // Control: the same probe without the flag on that step would eject a healthy group.
      const unflagged = pool.replace(/^ {8}continue-on-error: true\n/m, "");
      assert.equal(R.queueCheckState([run], [check("mac-pool", jobConclusion(unflagged, 0)), check("transport", "success")], repo).state, "failure");
    }
    // A real verification failure still blocks the group.
    assert.equal(R.queueCheckState([run], [check("mac-pool", "success"), check("transport", "failure")], repo).state, "failure");
  }
});

// Owner 2026-12-04: the macOS notices check of repo-checks.yml joins the owner-first routing (task notices of trusted-mac.yml).
test("notices: repo-checks.yml notices-macos calls the pinned trusted-mac task notices, owner-first in the queue, hosted everywhere else", () => {
  const checks = read(".github/workflows/repo-checks.yml");
  const caller = jobBody(checks, "notices-macos");
  assert.match(caller, /^    needs: \[checks, mac-pool\]$/m);
  assert.match(caller, /^    name: notices-macos$/m);
  assert.match(caller, /uses: modelplan\/modelplan\/\.github\/workflows\/trusted-mac\.yml@[0-9a-f]{40}\n/);
  assert.match(caller, /task: notices\n/);
  assert.ok(caller.includes("os: ${{ github.event_name == 'merge_group' && needs.mac-pool.outputs.pool != 'owner' && 'macos-hosted' || 'macos-latest' }}"));
  // The old guard stays: never on a pull_request, ready or not (D508 pre-merge skip).
  assert.match(caller, /^    if: .*github\.event_name != 'pull_request' \}\}$/m);
  assert.doesNotMatch(caller, /runs-on:/, "the pinned workflow decides the runner");
  const pool = jobBody(checks, "mac-pool");
  assert.match(pool, /^    if: \$\{\{ github\.event_name == 'merge_group' \&\& needs\.checks\.outputs\.notices-mac == 'true' \}\}$/m);
  // The reusable job: only the notices task, same route expression as the other queue tasks, non-GUI refusal, scratch trap kept.
  const reusable = read(".github/workflows/trusted-mac.yml");
  const job = jobBody(reusable, "notices");
  assert.match(job, /^    if: \$\{\{ inputs\.task == 'notices' \}\}$/m);
  assert.match(job, /^    name: notices \(\$\{\{ inputs\.os == 'macos-hosted' && 'macos-latest' \|\| inputs\.os \}\}\)$/m);
  assert.equal(/runs-on: (\$\{\{ .* \}\})\n/.exec(job)[1], /runs-on: (\$\{\{ .* \}\})\n/.exec(reusable)[1], "one route for every task");
  assert.match(job, /\*gui\*\) echo "::error::this job must not run on the GUI Mac/);
  assert.match(job, /trap 'rm -rf -- "\$scratch"' EXIT/);
  assert.match(job, /python3 scripts\/third-party-notices\.py --swift-manifests/);
  assert.match(job, /python3 -m unittest discover -s scripts\/tests -p test_third_party_notices\.py -v/);
});

test("notices: the hosted-leg table names the called job, so the hosted run keeps its exemption and the owner run stays required", async () => {
  const Hs = await import("../merge-gates/hosted.mjs");
  const p = ".github/workflows/repo-checks.yml";
  const hosted = { name: "notices-macos / notices (macos-latest)", status: "completed", conclusion: "failure", runner_group_name: "GitHub Actions", labels: ["macos-latest"] };
  assert.equal(Hs.isHostedMacLeg(p, hosted), true);
  assert.equal(Hs.isHostedMacLeg(p, { ...hosted, runner_group_name: "modelplan-mac", labels: ["self-hosted", "macOS", "ARM64", "modelplan-mac-nongui"] }), false);
});
