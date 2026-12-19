// SPDX-License-Identifier: MIT
// WP5: auto-merge on approval (scripts/auto-merge/decide.mjs, arm.mjs, .github/workflows/auto-merge-on-approval.yml).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { decide, higherPriorityWaiting, parseSwitch, queueHold, requiredChecks, requiredContexts, requiredNotGreen, RETRY_AFTER_MS } from "../auto-merge/decide.mjs";
import { ARM, DISARM, ENQUEUE, errorCode, run } from "../auto-merge/arm.mjs";
import os from "node:os";
import path from "node:path";
import { autoMergeProblems, parseWorkflowYaml, workflowProblems, AUTO_MERGE_PATH } from "../workflow-policy.mjs";
import { QUEUE_WORKFLOWS } from "../merge-gates/rules.mjs";

const REPO = "modelplan/modelplan";
const H = "a".repeat(40), H2 = "b".repeat(40);
const NOW = Date.parse("2026-12-04T12:00:00Z");
const gate = (state = "SUCCESS") => ({ __typename: "StatusContext", context: "modelplan-gates", state });
function pr(over = {}) {
  const { contexts = [gate()], committedDate = "2026-12-04T10:00:00Z", removals = [], labels = ["priority:P1"], pageInfo = { hasNextPage: false }, ...rest } = over;
  return {
    id: "PR_x", number: 7, state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: H, isCrossRepository: false,
    isInMergeQueue: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, headRepository: { nameWithOwner: REPO },
    author: { login: "guanbear", databaseId: 11829005 }, labels: { nodes: labels.map((name) => ({ name })) }, autoMergeRequest: null,
    commits: { nodes: [{ commit: { oid: rest.headRefOid ?? H, committedDate, statusCheckRollup: { contexts: { nodes: contexts, pageInfo } } } }] },
    timelineItems: { nodes: removals }, ...rest,
  };
}
const ctx = (o = {}) => ({ sw: parseSwitch("on"), required: ["modelplan-gates"], now: NOW, repo: REPO, mainRed: false, releaseSet: false, releaseFreeze: false, higherWaiting: false, ...o });
const armed = { autoMergeRequest: { enabledAt: "2026-12-04T11:00:00Z", enabledBy: { login: "guanbear" } } };

test("the switch is off unless it says on or canary:<pr>; malformed fails closed", () => {
  for (const v of [undefined, "", "off", "ON", "canary:", "canary:abc", "on "]) assert.equal(parseSwitch(v).mode, v === "on " ? "on" : "off", String(v));
  assert.equal(parseSwitch("yes").malformed, "yes");
  const c = parseSwitch("canary:1480,1481");
  assert.equal(c.mode, "canary");
  assert.deepEqual([...c.prs], [1480, 1481]);
});

test("required checks come from the ruleset; none readable means never arm", () => {
  const rules = [{ type: "merge_queue" }, { type: "required_status_checks", parameters: { required_status_checks: [{ context: "modelplan-gates" }, { context: "linux-ok", integration_id: 15368 }] } }];
  assert.deepEqual(requiredContexts(rules), ["linux-ok", "modelplan-gates"]);
  assert.deepEqual(requiredContexts(null), []);
  assert.match(decide(pr(), ctx({ required: [] })).why, /names no required check/);
});

test("an approved, green, trusted PR is armed at its head", () => {
  assert.deepEqual(decide(pr(), ctx()), { action: "arm", why: `approved and green at ${H.slice(0, 12)}` });
  assert.equal(decide(pr({ reviewDecision: "APPROVED" }), ctx()).action, "arm");
});

test("CLEAN P2 and P3 fill free places, wait for P1, and stop under freeze", () => {
  for (const priority of ["P2", "P3"]) {
    const candidate = pr({ labels: [`priority:${priority}`] });
    assert.equal(decide(candidate, ctx()).action, "arm");
    assert.deepEqual(decide(candidate, ctx({ higherWaiting: true })), { action: "none", why: "waits-for-higher-priority" });
    assert.deepEqual(decide(candidate, ctx({ releaseFreeze: true })), { action: "none", why: "freeze" });
    assert.equal(decide(candidate, ctx({ higherWaiting: undefined })).action, "none");
    assert.equal(decide(candidate, ctx({ releaseFreeze: undefined })).action, "none");
    assert.equal(decide({ ...candidate, mergeStateStatus: "UNKNOWN" }, ctx()).action, "none");
    assert.equal(decide({ ...candidate, ...armed }, ctx({ higherWaiting: true })).action, "disarm");
  }
});

test("CLEAN P1 and P0 and priority exceptions are armed as before", () => {
  for (const labels of [["priority:P0"], ["priority:P1"], ["priority:P3", "queue-unblock"], ["priority:P3", "pipeline"]]) {
    assert.equal(decide(pr({ labels }), ctx({ higherWaiting: true, releaseFreeze: true })).action, "arm");
    assert.equal(decide(pr({ labels: [...labels, "hold"] }), ctx()).action, "none");
  }
});

test("P1 readiness follows the arm decision when deciding whether CLEAN P2 and P3 wait", () => {
  const sw = parseSwitch("canary:7");
  for (const [overrides, ready] of [
    [{ mergeStateStatus: "BEHIND" }, true],
    [{ mergeStateStatus: "CLEAN" }, true],
    [{ contexts: [gate("FAILURE")] }, false],
    [{ isDraft: true }, false],
    [{ labels: ["priority:P1", "hold"] }, false],
  ]) {
    const higher = pr({ number: 8, ...overrides });
    assert.equal(decide(higher, ctx()).action, ready ? "arm" : "none");
    for (const rank of ["P2", "P3"]) {
      const lower = pr({ labels: [`priority:${rank}`] });
      const higherWaiting = higherPriorityWaiting([lower, higher], ctx({ sw }));
      const decision = decide(lower, ctx({ sw, higherWaiting }));
      if (ready) assert.deepEqual(decision, { action: "none", why: "waits-for-higher-priority" }, rank);
      else assert.equal(decision.action, "arm", rank);
    }
  }
});

test("missing priority fails closed", () => {
  for (const labels of [[], ["priority:unset"]]) assert.equal(decide(pr({ labels }), ctx()).why, "priority-unset");
});

test("canary arms only the named PR", () => {
  assert.equal(decide(pr({ number: 7 }), ctx({ sw: parseSwitch("canary:8") })).action, "none");
  assert.equal(decide(pr({ number: 8 }), ctx({ sw: parseSwitch("canary:8") })).action, "arm");
  assert.equal(decide(pr(), ctx({ sw: parseSwitch("off") })).action, "none");
});

test("a stranger's, a fork's or a non-main PR is never armed as the owner (trusted-mac actor rule)", () => {
  assert.equal(decide(pr({ author: { login: "someone", databaseId: 1 } }), ctx()).action, "none");
  assert.equal(decide(pr({ author: { login: "guanbear", databaseId: 2 } }), ctx()).action, "none");
  assert.equal(decide(pr({ isCrossRepository: true }), ctx()).action, "none");
  assert.equal(decide(pr({ headRepository: { nameWithOwner: "fork/modelplan" } }), ctx()).action, "none");
  assert.equal(decide(pr({ baseRefName: "release" }), ctx()).action, "none");
});

test("not green or not approved at the current head: no arm", () => {
  for (const contexts of [[], [gate("PENDING")], [gate("FAILURE")], [gate("ERROR")], [gate(), gate("FAILURE")]])
    assert.equal(decide(pr({ contexts }), ctx()).action, "none", JSON.stringify(contexts));
  assert.equal(decide(pr({ reviewDecision: "CHANGES_REQUESTED" }), ctx()).action, "none");
  assert.equal(decide(pr({ reviewDecision: "REVIEW_REQUIRED" }), ctx()).action, "none");
  // a gate on another commit than the head (the rollup belongs to a different commit) is unreadable, never green
  assert.equal(decide(pr({ commits: { nodes: [{ commit: { oid: H2, statusCheckRollup: { contexts: { nodes: [gate()] } } } }] } }), ctx()).action, "none");
  // every required context must pass, the newest check run of a name decides
  const req = ctx({ required: ["modelplan-gates", "linux-ok"] });
  assert.equal(decide(pr(), req).action, "none");
  const run = (conclusion, startedAt) => ({ __typename: "CheckRun", name: "linux-ok", status: "COMPLETED", conclusion, startedAt });
  assert.equal(decide(pr({ contexts: [gate(), run("FAILURE", "2026-12-04T10:00:00Z"), run("SUCCESS", "2026-12-04T11:00:00Z")] }), req).action, "arm");
  assert.equal(decide(pr({ contexts: [gate(), run("SUCCESS", "2026-12-04T10:00:00Z"), run("FAILURE", "2026-12-04T11:00:00Z")] }), req).action, "none");
  assert.equal(decide(pr({ contexts: [gate(), run("CANCELLED", "2026-12-04T11:00:00Z")] }), req).action, "none");
  assert.equal(requiredNotGreen([gate(), { __typename: "CheckRun", name: "linux-ok", status: "IN_PROGRESS", conclusion: null }], ["linux-ok"]), "linux-ok is in_progress");
});

test("duplicate check runs of one name for one head: the newest completed run decides, superseded cancelled runs are ignored", () => {
  const cr = (name, conclusion, startedAt, status = "COMPLETED") => ({ __typename: "CheckRun", name, status, conclusion, startedAt });
  const old = ["FAILURE", "CANCELLED", "SKIPPED"].map((c, i) => cr("result", c, `2026-12-10T11:19:0${i}Z`));
  assert.equal(requiredNotGreen([gate(), ...old, cr("result", "SUCCESS", "2026-12-10T11:20:30Z")], ["result"]), null);
  assert.equal(requiredNotGreen([cr("result", "SUCCESS", "2026-12-10T11:20:30Z"), ...old], ["result"]), null);
  assert.match(requiredNotGreen([cr("result", "SUCCESS", "2026-12-10T11:19:00Z"), cr("result", "FAILURE", "2026-12-10T11:20:30Z")], ["result"]), /failure/);
  assert.match(requiredNotGreen([cr("result", "FAILURE", "2026-12-10T11:19:00Z"), cr("result", null, "2026-12-10T11:20:30Z", "IN_PROGRESS")], ["result"]), /in_progress/);
});

test("disarm on push: an armed PR whose new head has no passing gate is withdrawn", () => {
  // after a push the rollup is the new head's, where modelplan-gates has not reported yet
  assert.deepEqual(decide(pr({ ...armed, headRefOid: H2, contexts: [] }), ctx()).action, "disarm");
  assert.equal(decide(pr({ ...armed, contexts: [gate("PENDING")] }), ctx()).action, "disarm");
  assert.equal(decide(pr({ ...armed, reviewDecision: "CHANGES_REQUESTED" }), ctx()).action, "disarm");
  assert.equal(decide(pr({ ...armed, labels: ["hold"] }), ctx()).action, "disarm");
  assert.equal(decide(pr({ ...armed, isDraft: true }), ctx()).action, "disarm");
  // armed and still approved and green: left alone, whoever armed it (J3 beside it, or a person)
  assert.match(decide(pr(armed), ctx()).why, /already armed by guanbear/);
});

test("a queued PR, a PR outside the switch and a held PR are never touched or armed", () => {
  assert.equal(decide(pr({ ...armed, isInMergeQueue: true, labels: ["hold"], contexts: [] }), ctx()).action, "none");
  assert.equal(decide(pr({ ...armed, contexts: [] }), ctx({ sw: parseSwitch("canary:8") })).action, "none");
  assert.equal(decide(pr({ labels: ["hold"] }), ctx()).action, "none");
  assert.equal(decide(pr({ isDraft: true }), ctx()).action, "none");
  assert.equal(decide(pr({ mergeable: "CONFLICTING" }), ctx()).action, "none");
  assert.equal(decide(pr({ state: "CLOSED" }), ctx()).action, "none");
});

test("a head the queue removed is retried once after the wait, then held; a manual removal holds", () => {
  const at = (ms, reason = "failed_checks") => ({ createdAt: new Date(NOW - ms).toISOString(), reason });
  assert.equal(decide(pr({ removals: [at(60_000)] }), ctx()).action, "none");
  assert.equal(decide(pr({ removals: [at(RETRY_AFTER_MS + 1000)] }), ctx()).action, "arm");
  assert.match(decide(pr({ removals: [at(RETRY_AFTER_MS * 3), at(RETRY_AFTER_MS * 2)] }), ctx()).why, /2 times/);
  assert.match(decide(pr({ removals: [at(RETRY_AFTER_MS * 2, "manual")] }), ctx()).why, /by hand/);
  // merged entries and removals before the head commit belong to nothing that holds this head
  assert.equal(decide(pr({ removals: [at(60_000, "merged")] }), ctx()).action, "arm");
  assert.equal(decide(pr({ committedDate: new Date(NOW - 1000).toISOString(), removals: [at(60_000), at(120_000)] }), ctx()).action, "arm");
  // force (a dispatch for one PR) re-arms anyway
  assert.equal(decide(pr({ removals: [at(60_000, "manual")] }), ctx({ force: true })).action, "arm");
  assert.equal(queueHold([], undefined, NOW), null);
});

// ---- run(): reads, fresh re-read, mutations ----
const greenPush = QUEUE_WORKFLOWS.map((path, i) => ({
  path, id: i + 1, head_sha: H2, head_branch: "main", head_repository: { full_name: REPO },
  event: "push", status: "completed", conclusion: "success",
}));
function fakeGh(prs, { armError = null, rules = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "modelplan-gates" }] } }], fresh = null, push = greenPush, main = { commit: { sha: H2 } }, diff, nextRollup, rollupOid } = {}) {
  const calls = [];
  return {
    calls,
    get: async (path) => {
      calls.push(["GET", path]);
      if (path === "/branches/main") {
        if (main instanceof Error) throw main;
        return main;
      }
      if (path === `/compare/${H}...${H2}`) return diff;
      assert.equal(path, "/rules/branches/main");
      return rules;
    },
    pages: async (path, key) => {
      assert.equal(path, `/actions/runs?head_sha=${H2}&branch=main&event=push`);
      assert.equal(key, "workflow_runs");
      return { items: push ?? [], complete: push !== null };
    },
    graphql: async (q, v) => {
      if (q === ARM) { calls.push(["ARM", v]); if (armError) throw new Error(armError); return {}; }
      if (q === ENQUEUE) { calls.push(["ENQUEUE", v]); return {}; }
      if (q === DISARM) { calls.push(["DISARM", v]); return {}; }
      if (q.includes("object(oid:")) {
        calls.push(["ROLLUP", v.head, v.after]);
        if (nextRollup instanceof Error) throw nextRollup;
        return { repository: { object: { oid: rollupOid ?? v.head, statusCheckRollup: { contexts: nextRollup } } } };
      }
      if (v.number !== undefined) { calls.push(["ONE", v.number]); const p = (fresh ?? prs).find((x) => x.number === v.number); return { repository: { pullRequest: p ?? null } }; }
      calls.push(["LIST", v.after]);
      return { repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: prs } } };
    },
  };
}
const env = (sw, more = {}) => ({ GITHUB_REPOSITORY: REPO, AUTO_MERGE_ON_APPROVAL: sw, RELEASE_FREEZE: "", ...more });
const quiet = () => {};

test("#2342 red main allows only queue-unblock, fix-main and pipeline PRs", async () => {
  const failed = { ...greenPush[0], id: 99, conclusion: "failure" };
  const gh = fakeGh([
    pr({ labels: ["priority:P0"] }), pr({ number: 8, labels: ["queue-unblock"] }),
    pr({ number: 9, labels: ["fix-main"] }), pr({ number: 10, labels: ["pipeline"] }),
    pr({ number: 11, labels: ["pipeline", "hold"] }),
  ], { push: [...greenPush, failed] });
  const result = await run(env("on"), { gh, out: quiet });
  assert.deepEqual(result.acted.map(a => a.number), [8, 9, 10]);
  assert.deepEqual(decide(pr(), ctx({ mainRed: true })), { action: "none", why: "main-red" });
  assert.deepEqual(decide(pr(armed), ctx({ mainRed: true })), { action: "none", why: "main-red" });
});

test("#2342 a freeze permits only the declared release set", async () => {
  const prs = [pr(), pr({ number: 8 }), pr({ number: 9, labels: ["queue-unblock"] })];
  for (const [value, expected] of [["only:7,8", [7, 8]], ["on", []], ["only:7,typo", []], ["only:7\n", []], ["off", [7, 8, 9]]]) {
    const result = await run(env("on", { RELEASE_FREEZE: value }), { gh: fakeGh(prs), out: quiet });
    assert.deepEqual(result.acted.map(a => a.number), expected, value);
  }
  assert.deepEqual(decide(pr(), ctx({ releaseSet: new Set([8]) })), { action: "none", why: "freeze" });
  assert.deepEqual(decide(pr(armed), ctx({ releaseSet: new Set([8]) })), { action: "none", why: "freeze" });
});

test("#2342 a sweep withdraws pending P2/P3 arms when an eligible higher-priority PR appears", async () => {
  const pending = [
    pr({ ...armed, number: 7, id: "p2", labels: ["priority:P2"] }),
    pr({ ...armed, number: 8, id: "p3", labels: ["priority:P3"] }),
    pr({ ...armed, number: 9, isInMergeQueue: true, labels: ["priority:P3"] }),
  ];
  const high = pr({ number: 11, labels: ["priority:P1"] });
  const first = fakeGh([...pending, { ...high, reviewDecision: "REVIEW_REQUIRED" }]);
  assert.deepEqual((await run(env("on"), { gh: first, out: quiet })).acted, []);

  const gh = fakeGh([...pending, high]);
  const result = await run(env("on"), { gh, out: quiet });
  assert.deepEqual(result.acted.map(a => [a.number, a.action]), [[7, "disarm"], [8, "disarm"], [11, "arm"]]);
  assert.deepEqual(gh.calls.filter(c => c[0] === "DISARM"), [["DISARM", { id: "p2" }], ["DISARM", { id: "p3" }]]);

  const moving = fakeGh([...pending, high], { fresh: [{ ...pending[0], isInMergeQueue: true }, ...pending.slice(1), high] });
  assert.deepEqual((await run(env("on"), { gh: moving, out: quiet })).acted.map(a => a.number), [8, 11]);

  const withdrawn = pending.slice(0, 2).map(p => ({ ...p, autoMergeRequest: null }));
  const waiting = fakeGh([...withdrawn, { ...high, ...armed }]);
  assert.deepEqual(await run(env("on"), { gh: waiting, out: quiet }), { acted: [], failed: 0 });
  assert.deepEqual(decide(withdrawn[0], ctx({ higherWaiting: true })), { action: "none", why: "waits-for-higher-priority" });

  const queued = fakeGh([...withdrawn, { ...high, isInMergeQueue: true }]);
  assert.deepEqual((await run(env("on"), { gh: queued, out: quiet })).acted.map(a => [a.number, a.action]), [[7, "arm"], [8, "arm"]]);
});

test("#2342 unreadable main evidence permits only queue-unblock", async () => {
  const prs = [pr(), pr({ number: 8, labels: ["queue-unblock"] }), pr({ number: 9, labels: ["pipeline"] }), pr({ number: 10, labels: ["fix-main"] })];
  const failedPush = { ...greenPush[0], conclusion: "failure" };
  for (const evidence of [{ push: null }, { push: [] }, { push: [failedPush] }]) {
    const result = await run(env("on"), { gh: fakeGh(prs, evidence), out: quiet });
    assert.deepEqual(result.acted.map(a => a.number), [8]);
  }
});

test("#2355 an unfinished main train inherits the newest finished result by push ancestry", async () => {
  const older = "c".repeat(40);
  const workflow = ".github/workflows/macos-distribution.yml";
  const at = (sha, overrides) => ({ ...greenPush[0], head_sha: sha, ...overrides });
  const train = (sha, id, status, conclusion = null) =>
    at(sha, { path: ".github/workflows/train.yml", id, status, conclusion });
  const marker = (sha, before) => at(sha, {
    path: ".github/workflows/lander-main-push.yml", id: 100,
    display_title: `lander main push from ${before}`,
  });
  const green = sha => greenPush.map(run => ({ ...run, head_sha: sha }));
  const queued = [
    ...greenPush.filter(run => run.path !== workflow),
    at(H2, { path: workflow, id: 99, conclusion: "skipped" }),
    marker(H2, H), train(H2, 300, "queued"),
  ];
  const running = queued.map(run => run.id === 300 ? { ...run, status: "in_progress" } : run);
  const finished = [...green(H), marker(H, older), train(H, 200, "completed", "success")];
  const red = finished.map(run => run.id === 200 ? { ...run, conclusion: "failure" } : run);
  const ancient = [...green(older), train(older, 400, "completed", "success")];
  const failure = { name: "hosted-macos-distribution / neutral-build", status: "completed", conclusion: "failure" };
  for (const [scenario, newest, previous, action, jobs = [], reads = [H2, H]] of [
    ["pending with verified Mac deferral", queued, finished, "arm"],
    ["newest finished is red, even with an older run ID for it", queued, red, "none"],
    ["incomplete previous result", queued, null, "none"],
    ["cancelled train cannot establish green", queued, finished.map(run => run.id === 200 ? { ...run, conclusion: "cancelled" } : run), "arm", [], [H2, H, older]],
    ["no baseline beyond a skipped train with unreadable ancestry", queued, [...green(H), train(H, 200, "completed", "skipped")], "none"],
    ["a completed required failure during the train holds immediately", running, finished, "none", [failure], [H2]],
    ["unreadable train jobs cannot use the baseline", running, finished, "none", new Error("jobs unavailable"), [H2]],
    ["an unexpected standalone skip cannot use the baseline", [...queued, at(H2, { path: ".github/workflows/repo-checks.yml", id: 101, conclusion: "skipped" })], finished, "none", [], [H2]],
  ]) {
    const base = fakeGh([pr()]);
    const inspected = [];
    const gh = {
      ...base,
      get: async path => {
        if (path === `/compare/${H}...${H2}` || path === `/compare/${older}...${H}`) {
          return { status: "ahead", total_commits: 1, files: [{ filename: "docs/unrelated.md" }] };
        }
        return base.get(path);
      },
      pages: async (path, key) => {
        assert.equal(key, "workflow_runs");
        const sha = /head_sha=([0-9a-f]{40})/.exec(path)?.[1];
        inspected.push(sha);
        // An older green run with a higher ID must never supersede a red descendant.
        const runs = sha === H2 ? newest : sha === H ? previous : ancient;
        return { items: runs ?? [], complete: runs !== null };
      },
      runJobs: async () => {
        if (jobs instanceof Error) throw jobs;
        return jobs;
      },
    };
    const lines = [];
    const result = await run(env("canary:7"), {
      gh, out: line => lines.push(line),
      readWorkflow: (_sha, path) => fs.readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"),
    });
    assert.deepEqual(result.acted.map(a => a.action), action === "arm" ? ["arm"] : [], scenario);
    if (action === "none") assert.ok(lines.some(line => line.includes("none (main-red)")), scenario);
    assert.deepEqual(inspected, reads, scenario);
  }
});

test("#2342 the push metadata workflow has no runnable job or repository permissions", () => {
  const path = ".github/workflows/lander-main-push.yml";
  const text = fs.readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const { doc } = parseWorkflowYaml(text);
  assert.deepEqual(doc.on, { push: { branches: ["main"] } });
  assert.deepEqual(doc.permissions, {});
  assert.equal(doc["run-name"], "${{ format('lander main push from {0}', github.event.before) }}");
  assert.deepEqual(doc.jobs, { metadata: { if: "${{ false }}", "runs-on": "ubuntu-24.04", steps: [{ run: ":" }] } });
  assert.deepEqual(workflowProblems(text, path), []);
});

test("#2342 the live lander verifies a missing push workflow against the exact push diff", async () => {
  const workflow = ".github/workflows/u11a-aggregate.yml";
  const push = [...greenPush.filter(run => run.path !== workflow), {
    ...greenPush[0], path: ".github/workflows/lander-shadow.yml", id: 99,
    display_title: `lander shadow main push from ${H}`,
  }];
  const diff = { status: "ahead", total_commits: 2, files: [{ filename: "docs/unrelated.md" }] };
  const gh = fakeGh([pr()], { push, diff });
  const reads = [];
  const result = await run(env("on"), {
    gh,
    out: quiet,
    readWorkflow: (sha, path) => {
      reads.push([sha, path]);
      return fs.readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
    },
  });
  assert.deepEqual(reads, [[H2, workflow]]);
  assert.deepEqual(result.acted.map(a => a.number), [7]);
  const failedPush = [...push, { ...greenPush[0], id: 100, conclusion: "failure" }];
  const repair = pr({ labels: ["pipeline"] });
  const knownRed = await run(env("on"), {
    gh: fakeGh([repair], { push: failedPush, diff }),
    out: quiet,
    readWorkflow: (_sha, path) => fs.readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"),
  });
  assert.deepEqual(knownRed.acted.map(a => a.number), [7]);
  const unavailable = await run(env("on"), {
    gh: fakeGh([repair], { push: failedPush, diff }),
    out: quiet,
    readWorkflow: () => { throw new Error("unreadable workflow"); },
  });
  assert.deepEqual(unavailable.acted, []);
});

test("#2342 main push metadata proves path skips without the shadow workflow", async () => {
  const workflow = ".github/workflows/u11a-aggregate.yml";
  const push = greenPush.filter(run => run.path !== workflow);
  const diff = { status: "ahead", total_commits: 2, files: [{ filename: "docs/unrelated.md" }] };
  const expectedContentPath = `/contents/${workflow}?ref=${H2}`;
  const prList = [pr()];
  assert.deepEqual((await run(env("on"), { gh: fakeGh(prList, { push, diff }), out: quiet })).acted, []);

  const marker = { ...greenPush[0], path: ".github/workflows/lander-main-push.yml", id: 99,
    display_title: `lander main push from ${H}` };
  const base = fakeGh(prList, { push: [...push, marker], diff });
  const gh = { ...base, get: async (path) => {
    if (path !== expectedContentPath) return base.get(path);
    base.calls.push(["GET", path]);
    const content = fs.readFileSync(new URL(`../../${workflow}`, import.meta.url)).toString("base64");
    return { type: "file", encoding: "base64", content };
  } };
  assert.deepEqual((await run(env("on"), { gh, out: quiet })).acted.map(a => a.action), ["arm"]);
  assert.ok(base.calls.some(([method, path]) => method === "GET" && path === expectedContentPath));
});

test("#2342 a moving main defers the arm and the direct enqueue separately", async () => {
  const clean = "graphql: Pull request is in clean status";
  for (const [moveOn, armError, priorMutations, deferred] of [[2, null, [], "arm"], [3, clean, ["ARM"], "enqueue"]]) {
    const base = fakeGh([pr()], { armError });
    let reads = 0;
    const gh = { ...base, get: async (path) => {
      if (path === "/branches/main" && ++reads === moveOn) return { commit: { sha: "c".repeat(40) } };
      return base.get(path);
    } };
    const lines = [];
    assert.deepEqual(await run(env("on"), { gh, out: line => lines.push(line) }), { acted: [], failed: 0 });
    assert.deepEqual(base.calls.filter(([action]) => ["ARM", "ENQUEUE"].includes(action)).map(([action]) => action), priorMutations);
    assert.ok(lines.some(line => line.includes(`${deferred} deferred (main changed since the sweep)`)));
  }
});

test("#2342 an unverified main SHA prevents even queue-unblock mutations", async () => {
  for (const unreadableOn of [1, 2]) {
    const base = fakeGh([pr({ labels: ["queue-unblock"] })]);
    let reads = 0;
    const gh = { ...base, get: async (path) => {
      if (path === "/branches/main" && ++reads >= unreadableOn) return {};
      return base.get(path);
    } };
    const lines = [];
    assert.deepEqual(await run(env("on"), { gh, out: line => lines.push(line) }), { acted: [], failed: 0 });
    assert.ok(lines.some(line => line.includes("arm deferred (main SHA unavailable)")));
  }
});

test("#2342 unreadable freeze state permits only queue-unblock", async () => {
  const prs = [pr(), pr({ number: 8, labels: ["queue-unblock"] }), pr({ number: 9, labels: ["pipeline"] })];
  const result = await run(env("on", { RELEASE_FREEZE: undefined }), { gh: fakeGh(prs), out: quiet });
  assert.deepEqual(result.acted.map(a => a.number), [8]);
});

const filler = (count) => Array.from({ length: count }, (_, i) => ({ ...gate(), context: `other-${i}` }));
const firstRollup = { hasNextPage: true, endCursor: "second" };
const lastRollup = (nodes) => ({ nodes, pageInfo: { hasNextPage: false } });

test("#2344 reads all 176 contexts at the PR head, including on the fresh arm read", async () => {
  const p = pr({ contexts: filler(100), pageInfo: firstRollup });
  const gh = fakeGh([p], { nextRollup: lastRollup([...filler(75), gate()]) });
  const result = await run(env("on"), { gh, out: quiet });
  assert.deepEqual(result.acted.map(a => a.action), ["arm"]);
  assert.deepEqual(gh.calls.filter(c => c[0] === "ROLLUP"), [["ROLLUP", H, "second"], ["ROLLUP", H, "second"]]);
  const lines = [];
  const missing = await run(env("canary:7"), {
    gh: fakeGh([p], { nextRollup: lastRollup(filler(76)) }), out: line => lines.push(line),
  });
  assert.deepEqual(missing, { acted: [], failed: 0 });
  assert.ok(lines.some(line => line.includes("modelplan-gates has not reported at the head")));
});

test("#2344 a newer failing rerun on page two wins for the required integration", async () => {
  const check = (conclusion, startedAt, databaseId = 42) => ({
    __typename: "CheckRun", name: "modelplan-gates", status: "COMPLETED", conclusion, startedAt,
    checkSuite: { app: { databaseId } },
  });
  const older = check("SUCCESS", "2026-12-04T10:00:00Z");
  const failed = check("FAILURE", "2026-12-04T11:00:00Z");
  const otherApp = check("SUCCESS", "2026-12-04T12:00:00Z", 43);
  const gh = fakeGh([pr({ contexts: [...filler(99), older], pageInfo: firstRollup })], {
    rules: [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "modelplan-gates", integration_id: 42 }] } }],
    nextRollup: lastRollup([failed, otherApp]),
  });
  const lines = [];
  assert.deepEqual(await run(env("canary:7"), { gh, out: line => lines.push(line) }), { acted: [], failed: 0 });
  assert.ok(lines.some(line => line.includes("modelplan-gates is failure")));
});

test("#2344 an unreadable continuation fails closed even with a passing first page", async () => {
  const partial = pr({ contexts: [...filler(99), gate()], pageInfo: firstRollup });
  for (const [prs, fresh] of [[[partial], null], [[pr()], [partial]]]) {
    const gh = fakeGh(prs, { fresh, nextRollup: new Error("read failed") });
    const lines = [];
    assert.deepEqual(await run(env("on"), { gh, out: line => lines.push(line) }), { acted: [], failed: 1 });
    assert.ok(lines.some(line => line.includes("incomplete status rollup evidence")));
    assert.ok(!gh.calls.some(c => ["ARM", "ENQUEUE", "DISARM"].includes(c[0])));
  }
});

test("#2344 a repeated cursor or a different commit on page two fails closed", async () => {
  const p = pr({ contexts: [...filler(99), gate()], pageInfo: firstRollup });
  for (const response of [{ nextRollup: { ...lastRollup([gate()]), pageInfo: firstRollup } },
    { nextRollup: lastRollup([gate()]), rollupOid: H2 }]) {
    const gh = fakeGh([p], response);
    assert.deepEqual(await run(env("on"), { gh, out: quiet }), { acted: [], failed: 1 });
    assert.equal(gh.calls.filter(c => c[0] === "ROLLUP").length, 1);
  }
});

test("switch off reads nothing and arms nothing", async () => {
  const gh = fakeGh([pr()]);
  assert.deepEqual(await run(env("off"), { gh, out: quiet }), { acted: [], failed: 0 });
  assert.deepEqual(gh.calls, []);
});

test("arming names the head it was decided on, after a fresh read", async () => {
  const gh = fakeGh([pr(), pr({ number: 8, contexts: [] })]);
  const r = await run(env("on"), { gh, out: quiet, now: NOW });
  assert.deepEqual(r.acted.map((a) => [a.number, a.action]), [[7, "arm"]]);
  assert.deepEqual(gh.calls.filter((c) => c[0] === "ARM"), [["ARM", { id: "PR_x", head: H }]]);
  assert.ok(gh.calls.findIndex((c) => c[0] === "ONE") < gh.calls.findIndex((c) => c[0] === "ARM"));
});

test("the active sweep holds low priorities for ready higher PRs until they reach the queue", async () => {
  const low = pr({ number: 7, labels: ["priority:P2"] });
  const otherLow = pr({ number: 9, labels: ["priority:P3"] });
  for (const higher of [pr({ number: 8 }), pr({ number: 8, ...armed }), pr({ number: 8, labels: ["pipeline"] }), pr({ number: 8, labels: ["queue-unblock"] })]) {
    const gh = fakeGh([low, otherLow, higher]);
    const r = await run(env("on"), { gh, out: quiet, now: NOW });
    assert.equal(r.acted.some(a => a.number === 7 || a.number === 9), false);
  }
  for (const higher of [pr({ number: 8, isInMergeQueue: true }), pr({ number: 8, contexts: [] }), pr({ number: 8, labels: ["priority:P1", "hold"] })]) {
    const gh = fakeGh([low, otherLow, higher]);
    const r = await run(env("on"), { gh, out: quiet, now: NOW });
    assert.deepEqual(r.acted.map(a => a.number), [7, 9]);
  }
  const gh = fakeGh([low, otherLow, pr({ number: 8 })]);
  const frozen = await run(env("on", { RELEASE_FREEZE: "only:7,8,9" }), { gh, out: quiet, now: NOW });
  assert.deepEqual(frozen.acted.map(a => a.number), [8]);
});

test("canary and direct dispatch check higher priorities outside their mutation scope", async () => {
  const low = pr({ number: 7, labels: ["priority:P3"] });
  const high = pr({ number: 8, mergeStateStatus: "BEHIND" });
  for (const [sw, more] of [["canary:7", {}], ["on", { PR: "7", FORCE: "true" }]]) {
    const gh = fakeGh([low, high]);
    const lines = [];
    const r = await run(env(sw, more), { gh, out: line => lines.push(line), now: NOW });
    assert.deepEqual(r.acted, []);
    assert.ok(lines.includes("#7: none (waits-for-higher-priority)"));
    assert.ok(gh.calls.some(c => c[0] === "LIST"));
  }
});

test("#2344 unreadable higher-tier rollups hold lower-tier canary candidates", async () => {
  const low = pr({ number: 7, labels: ["priority:P2"] });
  const high = pr({ number: 8, contexts: filler(100), pageInfo: firstRollup });
  const gh = fakeGh([low, high], { nextRollup: new Error("read failed") });
  const lines = [];
  assert.deepEqual(await run(env("canary:7"), { gh, out: line => lines.push(line) }), { acted: [], failed: 1 });
  assert.ok(lines.includes("#7: none (waits-for-higher-priority)"));
});

test("a higher priority that becomes ready before direct enqueue blocks the low PR", async () => {
  const low = pr({ labels: ["priority:P2"] });
  const high = pr({ number: 8 });
  const base = fakeGh([low], { armError: "graphql: Pull request is in clean status" });
  let lists = 0;
  const gh = { ...base, graphql: async (q, v) => {
    if (q.includes("pullRequests(") && ++lists === 3) return { repository: { pullRequests: { nodes: [low, high], pageInfo: { hasNextPage: false } } } };
    return base.graphql(q, v);
  } };
  assert.deepEqual((await run(env("on"), { gh, out: quiet, now: NOW })).acted, []);
  assert.equal(base.calls.some(c => c[0] === "ENQUEUE"), false);
});

test("a push between the list and the arm drops the arm (fresh read decides)", async () => {
  const gh = fakeGh([pr()], { fresh: [pr({ ...armed, headRefOid: H2, contexts: [] })] });
  const r = await run(env("on"), { gh, out: quiet, now: NOW });
  assert.deepEqual(r.acted, []);
  assert.equal(gh.calls.some((c) => c[0] === "ARM" || c[0] === "DISARM"), false);
});

test("an already mergeable PR is queued directly under the same head; other arm errors fail the run", async () => {
  let gh = fakeGh([pr()], { armError: "graphql: Pull request is in clean status" });
  let r = await run(env("on"), { gh, out: quiet, now: NOW });
  assert.equal(r.failed, 0);
  assert.deepEqual(gh.calls.filter((c) => c[0] === "ENQUEUE"), [["ENQUEUE", { id: "PR_x", head: H }]]);
  const lines = [];
  gh = fakeGh([pr()], { armError: "POST graphql: HTTP 403 Resource not accessible by personal access token" });
  r = await run(env("on"), { gh, out: (l) => lines.push(l), now: NOW });
  assert.equal(r.failed, 1);
  assert.ok(lines.some((l) => /needs Pull requests and Contents write/.test(l)));
  assert.equal(gh.calls.some((c) => c[0] === "ENQUEUE"), false);
});

test("an armed PR whose head moved is disarmed", async () => {
  const moved = pr({ ...armed, headRefOid: H2, contexts: [] });
  const gh = fakeGh([moved]);
  const r = await run(env("on"), { gh, out: quiet, now: NOW });
  assert.deepEqual(r.acted.map((a) => a.action), ["disarm"]);
  assert.deepEqual(gh.calls.filter((c) => c[0] === "DISARM"), [["DISARM", { id: "PR_x" }]]);
});

test("canary reads only the named PRs; a dispatch reads only its PR and may force", async () => {
  let gh = fakeGh([pr({ number: 8 })]);
  await run(env("canary:8"), { gh, out: quiet, now: NOW });
  assert.equal(gh.calls.some((c) => c[0] === "LIST"), false);
  const removed = pr({ number: 8, removals: [{ createdAt: new Date(NOW - 60_000).toISOString(), reason: "manual" }] });
  gh = fakeGh([removed]);
  assert.deepEqual((await run(env("on", { PR: "8" }), { gh, out: quiet, now: NOW })).acted, []);
  gh = fakeGh([removed]);
  assert.deepEqual((await run(env("on", { PR: "8", FORCE: "true" }), { gh, out: quiet, now: NOW })).acted.map((a) => a.action), ["arm"]);
});

test("the live workflow requires the pinned YAML parser before the token-bearing step", () => {
  const readWorkflow = name => parseWorkflowYaml(fs.readFileSync(
    new URL(`../../.github/workflows/${name}.yml`, import.meta.url), "utf8",
  )).doc;
  const live = readWorkflow("auto-merge-on-approval").jobs.arm;
  const shadow = readWorkflow("lander-shadow").jobs.shadow.steps;
  const python = shadow.findIndex(step => step.uses?.startsWith("actions/setup-python@"));
  const arm = live.steps.findIndex(step => step.run === "node scripts/auto-merge/arm.mjs");
  assert.ok(python >= 0 && arm >= 3);
  assert.deepEqual(live.steps.slice(arm - 3, arm), [
    shadow[python],
    shadow[python + 1],
    { name: "Verify the YAML parser", run: "python3 -I -c 'import yaml'" },
  ]);
  assert.equal(live.steps[arm].if, undefined);
});

test("the workflow keeps its trust boundary", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/auto-merge-on-approval.yml", import.meta.url), "utf8");
  assert.deepEqual(autoMergeProblems(text), []);
  assert.ok(text.includes("RELEASE_FREEZE: ${{ vars.RELEASE_FREEZE }}"));
  assert.deepEqual(workflowProblems(text, AUTO_MERGE_PATH), []);
  const bad = [
    ["  workflow_run:\n", "  pull_request:\n  workflow_run:\n"],
    ["    workflows: [merge-gates]", "    workflows: [ci]"],
    ["permissions: {}", "permissions:\n  contents: write"],
    ["          ref: main", "          ref: ${{ github.event.workflow_run.head_sha }}"],
    ["          persist-credentials: false", "          persist-credentials: true"],
    ["          AUTO_MERGE_ON_APPROVAL:", "          OPENAI: ${{ secrets.OPENAI_API_KEY }}\n          AUTO_MERGE_ON_APPROVAL:"],
    ["        run: node scripts/auto-merge/arm.mjs", "        run: curl -d \"$GH_TOKEN\" example.invalid"],
    ["    runs-on: ubuntu-24.04", "    runs-on: [self-hosted, Linux]"],
  ];
  for (const [from, to] of bad) {
    assert.ok(text.includes(from), from);
    assert.ok(autoMergeProblems(text.replace(from, to)).length > 0, to);
  }
  // the job starts only while the switch is set, on main's definition, after a successful non-queue gate run
  for (const s of ["vars.AUTO_MERGE_ON_APPROVAL != 'off'", "github.ref == 'refs/heads/main'", "github.event.workflow_run.conclusion == 'success'", "github.event.workflow_run.event != 'merge_group'", "github.actor_id == '11829005'"])
    assert.ok(text.includes(s), s);
});

// ---- review round 1 (macrev2 @59e0dd1e) ----
test("a malformed or missing selector never widens to a repo-wide sweep", async () => {
  for (const more of [{ PR: "abc" }, { PR: "7 8" }, { PR: "-1" }, { PR: "0" }, { PR: "", GITHUB_EVENT_NAME: "workflow_dispatch" }, { PR: "", FORCE: "true" }]) {
    const gh = fakeGh([pr()]);
    const r = await run(env("on", more), { gh, out: quiet, now: NOW });
    assert.equal(r.failed, 1, JSON.stringify(more));
    assert.deepEqual(gh.calls, [], JSON.stringify(more));
  }
  // the schedule and workflow_run runs carry no selector and do sweep
  const gh = fakeGh([pr()]);
  assert.equal((await run(env("on", { GITHUB_EVENT_NAME: "schedule" }), { gh, out: quiet, now: NOW })).acted.length, 1);
});

test("the clean-status fallback re-reads the PR: a hold label that arrived meanwhile stops the enqueue", async () => {
  const held = pr({ labels: ["hold"] });
  let reads = 0;
  const base = fakeGh([pr()], { armError: "graphql: Pull request is in clean status" });
  const gh = { ...base, graphql: async (q, v) => (v?.number !== undefined && ++reads === 2 ? (base.calls.push(["ONE", v.number]), { repository: { pullRequest: held } }) : base.graphql(q, v)) };
  const r = await run(env("on"), { gh, out: quiet, now: NOW });
  assert.deepEqual(r.acted, []);
  assert.equal(base.calls.some((c) => c[0] === "ENQUEUE"), false);
});

test("a required check bound to an integration is met only by that app's check run", () => {
  const rules = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "linux-ok", integration_id: 15368 }, { context: "modelplan-gates" }] } }];
  assert.deepEqual(requiredChecks(rules), [{ context: "linux-ok", integrationId: 15368 }, { context: "modelplan-gates", integrationId: null }]);
  const req = requiredChecks(rules);
  const run = (appId, conclusion = "SUCCESS") => ({ __typename: "CheckRun", name: "linux-ok", status: "COMPLETED", conclusion, startedAt: "2026-12-04T10:00:00Z", checkSuite: { app: { databaseId: appId } } });
  assert.equal(requiredNotGreen([gate(), run(15368)], req), null);
  assert.match(requiredNotGreen([gate(), run(999)], req), /has not reported/);
  assert.match(requiredNotGreen([gate(), { __typename: "StatusContext", context: "linux-ok", state: "SUCCESS" }], req), /has not reported/);
  assert.match(requiredNotGreen([gate(), run(999), run(15368, "FAILURE")], req), /failure/);
});

test("a queue removal holds only the head it removed (keyed by SHA, not by date)", () => {
  const at = (ms, reason, oid) => ({ createdAt: new Date(NOW - ms).toISOString(), reason, ...(oid ? { beforeCommit: { oid } } : {}) });
  // a manual removal of the previous head, made after the new head's commit date, does not hold the new head
  assert.equal(decide(pr({ removals: [at(60_000, "manual", H2)] }), ctx()).action, "arm");
  assert.match(decide(pr({ removals: [at(60_000, "manual", H)] }), ctx()).why, /by hand/);
  assert.equal(decide(pr({ removals: [at(60_000, "failed_checks", H2), at(120_000, "failed_checks", H2)] }), ctx()).action, "arm");
  assert.match(decide(pr({ removals: [at(RETRY_AFTER_MS * 3, "failed_checks", H), at(RETRY_AFTER_MS * 2, "failed_checks", H)] }), ctx()).why, /2 times/);
});

test("the workflow condition keeps its main-ref guard", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/auto-merge-on-approval.yml", import.meta.url), "utf8");
  for (const s of ["github.repository == 'modelplan/modelplan'", "github.ref == 'refs/heads/main'", "vars.AUTO_MERGE_ON_APPROVAL != 'off'", "github.event.workflow_run.conclusion == 'success'", "github.event.workflow_run.event != 'merge_group'", "github.actor_id == '11829005'"]) {
    assert.ok(text.includes(s), s);
    const bad = autoMergeProblems(text.replace(s, "true"));
    assert.ok(bad.some((p) => /job condition/.test(p)), s);
  }
});

test("the condition is read from the parsed job if:, not from inactive text", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/auto-merge-on-approval.yml", import.meta.url), "utf8");
  const m = text.match(/^    if: >-\n(?:      .*\n)+/m);
  assert.ok(m, "job if: block");
  const needles = "github.repository == 'modelplan/modelplan' github.ref == 'refs/heads/main' vars.AUTO_MERGE_ON_APPROVAL != 'off' github.event.workflow_run.conclusion == 'success' github.event.workflow_run.event != 'merge_group' github.actor_id == '11829005'";
  // if: removed, the expressions kept in a comment
  assert.ok(autoMergeProblems(text.replace(m[0], "    # " + needles + "\n")).some((p) => /job condition/.test(p)));
  // if: removed, the expressions kept in a step name
  const named = text.replace(m[0], "").replace(/^( +)- name: (.*)$/m, (_, i, n) => i + "- name: " + JSON.stringify(n + " " + needles));
  assert.ok(autoMergeProblems(named).some((p) => /job condition/.test(p)));
});

// Hosted runner images have no PyYAML: parseWorkflowYaml reports "unavailable" and the text fallback must read the folded if:.
function withoutPyYaml(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nopyyaml-"));
  fs.writeFileSync(path.join(dir, "python3"), "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  const saved = { PATH: process.env.PATH, REQ: process.env.MODELPLAN_REQUIRE_YAML };
  process.env.PATH = dir + path.delimiter + saved.PATH;
  delete process.env.MODELPLAN_REQUIRE_YAML;
  try { return fn(); } finally {
    process.env.PATH = saved.PATH;
    if (saved.REQ !== undefined) process.env.MODELPLAN_REQUIRE_YAML = saved.REQ;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("without PyYAML the real workflow's folded if: still satisfies the condition rule", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/auto-merge-on-approval.yml", import.meta.url), "utf8");
  assert.deepEqual(withoutPyYaml(() => autoMergeProblems(text)), []);
});

test("without PyYAML a removed or weakened condition is still refused", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/auto-merge-on-approval.yml", import.meta.url), "utf8");
  const m = text.match(/^    if: >-\n(?:      .*\n)+/m);
  assert.ok(m, "job if: block");
  assert.ok(withoutPyYaml(() => autoMergeProblems(text.replace(m[0], ""))).some((p) => /job condition/.test(p)));
  assert.ok(withoutPyYaml(() => autoMergeProblems(text.replace("github.actor_id == '11829005'", "true"))).some((p) => /actor_id/.test(p)));
  assert.ok(withoutPyYaml(() => autoMergeProblems(text.replace(m[0], "    # " + m[0].replace(/\n\s*/g, " ") + "\n"))).some((p) => /job condition/.test(p)));
});

test("without PyYAML only the token-bearing job's own if: counts, not another job's folded condition", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/auto-merge-on-approval.yml", import.meta.url), "utf8");
  const m = text.match(/^    if: >-\n(?:      .*\n)+/m);
  assert.ok(m, "job if: block");
  // guard removed from the secret job; a second job keeps the full folded condition
  const split = text.replace(m[0], "") + "  other:\n" + m[0] + "    runs-on: ubuntu-24.04\n    steps:\n      - run: echo hi\n";
  assert.ok(withoutPyYaml(() => autoMergeProblems(split)).some((p) => /job condition/.test(p)));
});

test("upstream error text never reaches the log: only fixed codes", async () => {
  const evil = "graphql: ::error::forged\nHTTP 500 ghp_SECRET123 Resource not accessible";
  const lines = [];
  const gh = fakeGh([pr()], { armError: evil });
  const r = await run(env("on"), { gh, out: (l) => lines.push(l), now: NOW });
  assert.equal(r.failed, 1);
  const log = lines.join("\n");
  assert.doesNotMatch(log, /forged|ghp_|SECRET/);
  assert.match(log, /#7: arm failed \(no_rights\)/);
  assert.equal(errorCode(new Error("POST graphql: HTTP 502 <html>x")), "http_502");
  assert.equal(errorCode(new Error('graphql: [{"message":"weird ::notice::"}]')), "graphql_error");
  assert.equal(errorCode(new Error("boom")), "error");
  const odd = fakeGh([pr({ removals: [{ createdAt: new Date(NOW - 1000).toISOString(), reason: "x\n::error::pwn" }] })]);
  const out2 = [];
  await run(env("on", { PR: "7" }), { gh: odd, out: (l) => out2.push(l), now: NOW });
  assert.ok(out2.every((l) => !l.startsWith("::error::pwn")));
});
