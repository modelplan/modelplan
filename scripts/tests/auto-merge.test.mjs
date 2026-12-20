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
const ctx = (o = {}) => ({ sw: parseSwitch("on"), required: ["modelplan-gates"], now: NOW, repo: REPO, releaseFreeze: false, higherWaiting: false, ...o });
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
    assert.equal(decide(pr({ labels }), ctx({ higherWaiting: true })).action, "arm");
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

test("other queue removals retain a single delayed retry and manual removals hold", () => {
  const at = (ms, reason = "unknown") => ({ createdAt: new Date(NOW - ms).toISOString(), reason });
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
function fakeGh(prs, { armError = null, rules = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "modelplan-gates" }] } }], fresh = null, nextRollup, rollupOid } = {}) {
  const calls = [];
  return {
    calls,
    get: async (path) => {
      calls.push(["GET", path]);
      assert.equal(path, "/rules/branches/main");
      return rules;
    },
    graphql: async (q, v) => {
      if (q === ARM) { calls.push(["ARM", v]); if (armError && v.id === "PR_x") throw new Error(armError); return {}; }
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

test("08:00Z rollback replay: a scheduled sweep holds #2370's manually removed head and admits its replacement", async () => {
  // #2357 rollback, lander run 50592491164 and merge-group run 50557796301.
  const head = "a22cfe9540d323ecb89e1dfd975574fac8e235c5";
  const group = "3f7abfa10a1ca1989e292ad37b90eeea50f80872";
  const base = "6a9daec4f0178c003c22adf95998de5e2896bdf6";
  const removal = { createdAt: "2026-12-20T00:11:51Z", reason: "manual", beforeCommit: { oid: group } };
  const lines = [];
  const next = pr({ number: 2370, headRefOid: H2, removals: [removal] });
  // Simulate a later delivery of the same timeline event, including after a new head.
  for (const candidate of [pr({ number: 2370, headRefOid: head, removals: [removal] }), next]) {
    const gh = fakeGh([candidate]);
    const get = gh.get;
    gh.get = path => path === `/commits/${group}` ? { parents: [{ sha: base }, { sha: head }] } : get(path);
    gh.pages = async path => {
      assert.equal(path, `/actions/runs?head_sha=${group}`);
      return { complete: true, items: [{ head_sha: group, event: "merge_group", head_repository: { full_name: REPO },
        head_branch: `gh-readonly-queue/main/pr-2370-${base}` }] };
    };
    const result = await run(env("on", { GITHUB_EVENT_NAME: "schedule" }), {
      gh, now: Date.parse("2026-12-20T08:00:42Z"), out: line => lines.push(line),
    });
    assert.deepEqual(result.acted.map(action => action.head), candidate === next ? [H2] : []);
    assert.equal(result.failed, 0);
    assert.equal(gh.calls.filter(([action]) => action === "ARM").length, candidate === next ? 1 : 0);
  }
  assert.equal(lines.filter(line => line === "LANDER_SWEEP completed").length, 2);
});

test("a manual hold survives newer timeline pages and an unreadable older page fails closed", async () => {
  for (const unreadable of [false, true]) {
    const candidate = pr({ timelineItems: { nodes: [], pageInfo: { hasPreviousPage: true, startCursor: "older" } } });
    const gh = fakeGh([candidate]);
    const graphql = gh.graphql;
    gh.graphql = async (query, variables) => {
      if (!query.includes("before:")) return graphql(query, variables);
      assert.deepEqual(variables, { owner: "modelplan", name: "modelplan", number: 7, before: "older" });
      if (unreadable) throw new Error("HTTP 504");
      return { repository: { pullRequest: { headRefOid: H, timelineItems: { pageInfo: { hasPreviousPage: false },
        nodes: [{ reason: "manual", beforeCommit: { oid: H }, createdAt: "2026-12-04T11:00:00Z" }] } } } };
    };
    const result = await run(env("on"), { gh, out: quiet, now: NOW });
    assert.deepEqual(result, { acted: [], failed: Number(unreadable) });
    assert.equal(gh.calls.some(([action]) => action === "ARM"), false);
  }
});

test("a run-level HTTP 504 on required checks is recorded without creating a decision", async () => {
  const gh = fakeGh([pr()]);
  gh.get = async () => { throw new Error("HTTP 504 fixture-secret"); };
  const lines = [];
  const result = await run(env("on", { GITHUB_EVENT_NAME: "schedule" }), { gh, out: line => lines.push(line) });
  assert.deepEqual(result, { acted: [], failed: 1 });
  assert.deepEqual(gh.calls, []);
  assert.deepEqual(lines, ["::error::auto-merge required-check read failed (http_504) [repository, HTTP 504]"]);
});

test("a 504 after an arm attempt records its exact head and leaves other decisions intact", async () => {
  const gh = fakeGh([pr(), pr({ number: 8, id: "PR_8" })]);
  const graphql = gh.graphql;
  let attempts = 0;
  gh.graphql = async (query, variables, options) => {
    if (query === ARM) {
      assert.deepEqual(options, { retry: false });
      if (variables.id === "PR_x") {
        attempts++;
        throw new Error("HTTP 504 is in clean status");
      }
    }
    return graphql(query, variables);
  };
  const lines = [];
  const result = await run(env("on"), { gh, out: line => lines.push(line) });
  assert.equal(attempts, 1);
  assert.equal(gh.calls.some(([action]) => action === "ENQUEUE"), false);
  assert.deepEqual(result.acted.map(action => action.number), [8]);
  assert.equal(result.failed, 1);
  assert.ok(lines.some(line => line.startsWith("::error::#7: arm failed (http_504)") && line.endsWith(`[head ${H}]`)));
});

test("legacy sweep never re-arms a failed queue head, but a new head or force can arm", async () => {
  const group = "c".repeat(40);
  const removals = [{ reason: "failed_checks", createdAt: new Date(NOW - 3600_000).toISOString(), beforeCommit: { oid: group } }];
  for (const [candidate, force, expected] of [
    [pr({ removals }), {}, []],
    [pr({ removals, ...armed }), {}, ["disarm"]],
    [pr({ removals, headRefOid: H2 }), {}, ["arm"]],
    [pr({ removals }), { PR: "7", FORCE: "true" }, ["arm"]],
  ]) {
    const gh = fakeGh([candidate]);
    const get = gh.get;
    gh.get = async path => path === `/commits/${group}` ? { parents: [{ sha: "d".repeat(40) }, { sha: H }] } : get(path);
    gh.pages = async path => {
      assert.equal(path, `/actions/runs?head_sha=${group}`);
      return { complete: true, items: [{ head_sha: group, event: "merge_group", head_repository: { full_name: REPO },
        head_branch: `gh-readonly-queue/main/pr-7-${"d".repeat(40)}` }] };
    };
    const result = await run(env("on", force), { gh, out: quiet, now: NOW });
    assert.equal(result.failed, 0);
    assert.deepEqual(result.acted.map(a => a.action), expected);
    assert.deepEqual(gh.calls.filter(([action]) => ["ARM", "ENQUEUE"].includes(action)).map(([, args]) => args.head),
      expected.includes("arm") ? [candidate.headRefOid] : []);
  }
});

test("pending and red newest main trains are irrelevant to the live sweep", async () => {
  for (const train of [{ status: "in_progress" }, { status: "completed", conclusion: "failure" }]) {
    const gh = fakeGh([pr()]);
    const get = gh.get;
    gh.get = async path => {
      if (path === "/branches/main") {
        assert.fail(`read main with a ${train.conclusion ?? train.status} train`);
      }
      return get(path);
    };
    gh.pages = async () => ({ items: [train], complete: true });
    assert.deepEqual((await run(env("on"), { gh, out: quiet })).acted.map(a => a.action), ["arm"]);
  }
});

test("every active freeze marker withdraws pending arms without new submissions", async () => {
  const candidates = [pr(armed), pr({ number: 8, labels: ["queue-unblock"] }), pr({ ...armed, number: 9, isInMergeQueue: true })];
  for (const marker of ["on", "only:7,8", "unrecognized"]) {
    const gh = fakeGh(candidates);
    const result = await run(env("on", { RELEASE_FREEZE: marker }), { gh, out: quiet });
    assert.deepEqual(result.acted.map(a => [a.number, a.action]), [[7, "disarm"]]);
    assert.equal(gh.calls.some(([action]) => action === "ARM" || action === "ENQUEUE"), false);
  }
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
  const missing = await run(env("on", { PR: "7" }), {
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
  assert.deepEqual(await run(env("on", { PR: "7" }), { gh, out: line => lines.push(line) }), { acted: [], failed: 0 });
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
  assert.deepEqual(frozen.acted, []);
});

test("direct dispatch checks higher priorities outside its mutation scope", async () => {
  const low = pr({ number: 7, labels: ["priority:P3"] });
  const high = pr({ number: 8, mergeStateStatus: "BEHIND" });
  {
    const gh = fakeGh([low, high]);
    const lines = [];
    const r = await run(env("on", { PR: "7", FORCE: "true" }), { gh, out: line => lines.push(line), now: NOW });
    assert.deepEqual(r.acted, []);
    assert.ok(lines.includes("#7: none (waits-for-higher-priority)"));
    assert.ok(gh.calls.some(c => c[0] === "LIST"));
  }
});

test("#2344 unreadable higher-tier rollups hold lower-tier dispatch candidates", async () => {
  const low = pr({ number: 7, labels: ["priority:P2"] });
  const high = pr({ number: 8, contexts: filler(100), pageInfo: firstRollup });
  const gh = fakeGh([low, high], { nextRollup: new Error("read failed") });
  const lines = [];
  assert.deepEqual(await run(env("on", { PR: "7" }), { gh, out: line => lines.push(line) }), { acted: [], failed: 1 });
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

test("one GraphQL arm failure is logged and the next PR is armed", async () => {
  const lines = [];
  const error = 'graphql: [{"type":"UNPROCESSABLE","message":"Arm refused secret-test-token Headers: private-value"}]';
  const gh = fakeGh([pr(), pr({ number: 8, id: "PR_8" })], { armError: error });
  const result = await run(env("on", { GH_TOKEN: "secret-test-token" }), { gh, out: line => lines.push(line) });
  assert.deepEqual(result.acted.map(a => a.number), [8]);
  assert.equal(result.failed, 1);
  assert.match(lines.join("\n"), /graphql_error\/UNPROCESSABLE.*Arm refused/);
  assert.doesNotMatch(lines.join("\n"), /secret-test-token|private-value|Headers:/);
  assert.equal(lines.at(-1), "::error::auto-merge failed for #7");
});

test("an armed PR whose head moved is disarmed", async () => {
  const moved = pr({ ...armed, headRefOid: H2, contexts: [] });
  const gh = fakeGh([moved]);
  const r = await run(env("on"), { gh, out: quiet, now: NOW });
  assert.deepEqual(r.acted.map((a) => a.action), ["disarm"]);
  assert.deepEqual(gh.calls.filter((c) => c[0] === "DISARM"), [["DISARM", { id: "PR_x" }]]);
});

test("a direct dispatch reads only its PR and may force", async () => {
  const removed = pr({ number: 8, removals: [{ createdAt: new Date(NOW - 60_000).toISOString(), reason: "manual" }] });
  const gh = fakeGh([removed]);
  assert.deepEqual((await run(env("on", { PR: "8" }), { gh, out: quiet, now: NOW })).acted, []);
  assert.deepEqual(gh.calls.filter(([action]) => action === "LIST"), []);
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

test("eligible lander jobs share a serialized queue that retains pending scheduled sweeps", () => {
  const workflow = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/auto-merge-on-approval.yml", import.meta.url), "utf8")).doc;
  assert.equal(workflow.concurrency, undefined);
  assert.deepEqual(workflow.on.schedule, [{ cron: "*/5 * * * *" }]);
  assert.deepEqual(workflow.jobs.arm.concurrency, { group: "auto-merge-on-approval", queue: "max", "cancel-in-progress": false });
});

test("the author-token workflow keeps its trust boundary", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/auto-merge-on-approval.yml", import.meta.url), "utf8");
  assert.deepEqual(autoMergeProblems(text), []);
  assert.ok(text.includes("RELEASE_FREEZE: ${{ vars.RELEASE_FREEZE }}"));
  assert.deepEqual(workflowProblems(text, AUTO_MERGE_PATH), []);
  assert.ok(workflowProblems(text, ".github/workflows/other-review.yml").some(p => p.includes("status is reserved")));
  const bad = [
    ["  schedule:\n", "  pull_request:\n  schedule:\n"],
    ["    workflows: [ci, repo checks]", "    workflows: [ci, repo checks, merge-gates]"],
    ["    types: [completed]", "    types: [completed, requested]"],
    ["permissions: {}", "permissions:\n  contents: write"],
    ["          ref: main", "          ref: ${{ github.event.workflow_run.head_sha }}"],
    ["          persist-credentials: false", "          persist-credentials: true"],
    ["          AUTO_MERGE_ON_APPROVAL:", "          OPENAI: ${{ secrets.OPENAI_API_KEY }}\n          AUTO_MERGE_ON_APPROVAL:"],
    ["        run: node scripts/auto-merge/arm.mjs", "        run: curl -d \"$GH_TOKEN\" example.invalid"],
    ["    runs-on: ubuntu-24.04", "    runs-on: [self-hosted, Linux]"],
    ["&& (github.event_name != 'status' || github.event.context == 'modelplan-gates')",
      "&& (true || (github.event_name != 'status' || github.event.context == 'modelplan-gates'))"],
  ];
  for (const [from, to] of bad) {
    assert.ok(text.includes(from), from);
    assert.ok(autoMergeProblems(text.replace(from, to)).length > 0, to);
  }
  for (const s of ["vars.AUTO_MERGE_ON_APPROVAL != 'off'", "github.ref == 'refs/heads/main'", "github.actor_id == '11829005'"])
    assert.ok(text.includes(s), s);
});

test("gate status transitions reconcile live eligibility without any scheduled delivery", async () => {
  const text = fs.readFileSync(new URL(`../../${AUTO_MERGE_PATH}`, import.meta.url), "utf8");
  const workflow = parseWorkflowYaml(text).doc;
  assert.ok(Object.hasOwn(workflow.on, "status"));
  assert.ok(Object.hasOwn(workflow.on, "schedule"));
  assert.ok(Object.hasOwn(workflow.on, "workflow_dispatch"));
  assert.equal(workflow.concurrency, undefined, "filtered events cannot displace the pending job");
  assert.equal(workflow.jobs.arm.concurrency["cancel-in-progress"], false);
  const admitted = new Function("github", "vars", `return (${workflow.jobs.arm.if.trim().slice(3, -2)});`);
  const github = { repository: REPO, ref: "refs/heads/main", event_name: "status" };
  const deliver = async (event, gh) => {
    if (admitted({ ...github, event }, { AUTO_MERGE_ON_APPROVAL: "on" }))
      await run(env("on", { GITHUB_EVENT_NAME: github.event_name }), { gh, out: quiet, now: NOW });
    return gh.calls.map(([action]) => action);
  };
  // Replay the pending -> success status sequence recorded on PR #2432, with no schedule event.
  const headRefOid = "54381bb8fc56167476fa83dfced93040b6e4c03e";
  const success = { context: "modelplan-gates", state: "success", sha: headRefOid };
  const pending = pr({ headRefOid, contexts: [gate("PENDING")] });
  const green = pr({ headRefOid });
  assert.deepEqual(await deliver({ ...success, context: "mac-compile" }, fakeGh([green])), []);
  assert.deepEqual(await deliver({ ...success, state: "pending" }, fakeGh([pending])), ["GET", "LIST"]);
  assert.deepEqual(await deliver(success, fakeGh([green])), ["GET", "LIST", "ONE", "ARM"]);
  assert.deepEqual(await deliver(success, fakeGh([green], { fresh: [pending] })), ["GET", "LIST", "ONE"]);
  const armedPending = pr({ ...armed, headRefOid, contexts: [gate("PENDING")] });
  assert.deepEqual(await deliver(success, fakeGh([armedPending])), ["GET", "LIST", "ONE", "DISARM"]);
  assert.deepEqual(await deliver(success, fakeGh([armedPending], { fresh: [pr({ ...armed, headRefOid })] })), ["GET", "LIST", "ONE"]);
});

test("the final native PR check wakes the lander after an already-green gate without a schedule", async () => {
  const text = fs.readFileSync(new URL(`../../${AUTO_MERGE_PATH}`, import.meta.url), "utf8");
  const workflow = parseWorkflowYaml(text).doc;
  assert.deepEqual(workflow.on.workflow_run, { workflows: ["ci", "repo checks"], types: ["completed"] });
  const admitted = new Function("github", "vars", `return (${workflow.jobs.arm.if.trim().slice(3, -2)});`);
  const github = { repository: REPO, ref: "refs/heads/main" };
  const deliver = async (event_name, event, gh) => {
    if (admitted({ ...github, event_name, event }, { AUTO_MERGE_ON_APPROVAL: "on" }))
      await run(env("on", { GITHUB_EVENT_NAME: event_name }), { gh, out: quiet, now: NOW });
    return gh.calls.map(([action]) => action);
  };
  for (const [name, checkName] of [["ci", "ci result"], ["repo checks", "repo-checks result"]]) {
    const rules = [{ type: "required_status_checks", parameters: { required_status_checks: [
      { context: "modelplan-gates" }, { context: checkName },
    ] } }];
    const check = { __typename: "CheckRun", name: checkName, startedAt: new Date(NOW).toISOString() };
    const waiting = pr({ contexts: [gate(), { ...check, status: "IN_PROGRESS", conclusion: null }] });
    const green = pr({ contexts: [gate(), { ...check, status: "COMPLETED", conclusion: "SUCCESS" }] });
    const completion = { name, event: "pull_request", conclusion: "success", head_branch: "feature/7", head_repository: { full_name: REPO } };
    assert.deepEqual(await deliver("status", { context: "modelplan-gates", state: "success" }, fakeGh([waiting], { rules })), ["GET", "LIST"]);
    for (const other of [{ event: "push" }, { event: "workflow_dispatch" }, { event: "merge_group" }, { head_branch: "main" }]) {
      assert.deepEqual(await deliver("workflow_run", { workflow_run: { ...completion, ...other } }, fakeGh([green], { rules })), []);
    }
    assert.deepEqual(await deliver("workflow_run", { workflow_run: completion }, fakeGh([green], { rules })), ["GET", "LIST", "ONE", "ARM"]);
    assert.deepEqual(await deliver("workflow_run", { workflow_run: completion }, fakeGh([green], { rules, fresh: [waiting] })), ["GET", "LIST", "ONE"]);
  }
});

// ---- review round 1 (macrev2 @59e0dd1e) ----
test("a malformed or missing selector never widens to a repo-wide sweep", async () => {
  for (const more of [{ PR: "abc" }, { PR: "7 8" }, { PR: "-1" }, { PR: "0" }, { PR: "", GITHUB_EVENT_NAME: "workflow_dispatch" }, { PR: "", FORCE: "true" }]) {
    const gh = fakeGh([pr()]);
    const r = await run(env("on", more), { gh, out: quiet, now: NOW });
    assert.equal(r.failed, 1, JSON.stringify(more));
    assert.deepEqual(gh.calls, [], JSON.stringify(more));
  }
  // the scheduled runs carry no selector and do sweep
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
  assert.match(decide(pr({ removals: [at(RETRY_AFTER_MS * 3, "failed_checks", H)] }), ctx()).why, /checks failed at this head/);
});

test("the workflow condition keeps its main-ref guard", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/auto-merge-on-approval.yml", import.meta.url), "utf8");
  for (const s of ["github.repository == 'modelplan/modelplan'", "github.ref == 'refs/heads/main'", "vars.AUTO_MERGE_ON_APPROVAL != 'off'", "github.actor_id == '11829005'", "github.event.context == 'modelplan-gates'"]) {
    assert.ok(text.includes(s), s);
    const bad = autoMergeProblems(text.replace(s, "true"));
    assert.ok(bad.some((p) => /job condition/.test(p)), s);
  }
});

test("the condition is read from the parsed job if:, not from inactive text", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/auto-merge-on-approval.yml", import.meta.url), "utf8");
  const m = text.match(/^    if: >-\n(?:      .*\n)+/m);
  assert.ok(m, "job if: block");
  const needles = "github.repository == 'modelplan/modelplan' github.ref == 'refs/heads/main' vars.AUTO_MERGE_ON_APPROVAL != 'off' github.actor_id == '11829005'";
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

test("upstream workflow commands and tokens cannot enter diagnostics", async () => {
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
