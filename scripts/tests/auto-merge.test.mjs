// SPDX-License-Identifier: MIT
// WP5: auto-merge on approval (scripts/auto-merge/decide.mjs, arm.mjs, async.mjs, .github/workflows/auto-merge-on-approval.yml).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { decide, GATE_APP, LANDING_BLOCKERS, parseSwitch, queueHold, requiredChecks, requiredContexts, requiredNotGreen, RETRY_AFTER_MS, unfinishedRun } from "../auto-merge/decide.mjs";
import { GATE_CREATOR } from "../auto-merge/admission.mjs";
import { errorCode, FREEZE_WAIT_MS, HEAD_ROLLUP, run } from "../auto-merge/arm.mjs";
import { EVIDENCE_TTL, evidenceFile, formatEvidence, parseEvidence, readinessMark, requiredEvidence } from "../auto-merge/evidence.mjs";
import { REMOVAL_FIELDS } from "../auto-merge/queue-removals.mjs";
import os from "node:os";
import path from "node:path";
import resultNames from "../ci-ok/results.json" with { type: "json" };
import { autoMergeProblems, parseWorkflowYaml, workflowProblems, AUTO_MERGE_PATH } from "../workflow-policy.mjs";

const REPO = "modelplan/modelplan";
const H = "a".repeat(40), H2 = "b".repeat(40);
const NOW = Date.parse("2026-12-04T12:00:00Z");
const gate = (state = "SUCCESS") => ({ __typename: "StatusContext", context: "modelplan-gates", state });
function pr(over = {}) {
  const { contexts = [gate()], committedDate = "2026-12-04T10:00:00Z", removals = [], labels = ["priority:P1"], pageInfo = { hasNextPage: false }, ...rest } = over;
  return {
    id: "PR_x", number: 7, state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: H, isCrossRepository: false,
    isInMergeQueue: false, stack: null, stackEntry: null, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, headRepository: { nameWithOwner: REPO },
    author: { login: "guanbear", databaseId: 11829005 }, labels: { nodes: labels.map((name) => ({ name })) }, autoMergeRequest: null,
    commits: { nodes: [{ commit: { oid: rest.headRefOid ?? H, committedDate, statusCheckRollup: { contexts: { nodes: contexts, pageInfo } } } }] },
    timelineItems: { nodes: removals }, releases: { nodes: [], pageInfo: { hasPreviousPage: false } }, ...rest,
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

test("P2 and P3 submit with failed or pending advisory checks and respect required checks and holds", async () => {
  for (const priority of ["P2", "P3"]) {
    const labels = [`priority:${priority}`];
    for (const advisory of [checkRun("advisory", "FAILURE"), { ...checkRun("advisory", null), status: "IN_PROGRESS" }]) {
      const candidate = pr({ labels, mergeStateStatus: "UNSTABLE", contexts: [gate(), checkRun("linux", "SUCCESS"), advisory] });
      const { gh } = await lander([candidate], "on", {}, { rules: LINUX });
      assert.deepEqual(submissions(gh), [["/pulls/7/merge-async", H]], `${priority} ${advisory.status}`);
    }
    const candidate = pr({ labels, mergeStateStatus: "UNKNOWN" });
    assert.equal(decide(candidate, ctx()).action, "arm");
    const failed = pr({ labels, contexts: [gate(), checkRun("linux", "FAILURE")] });
    assert.match(decide(failed, ctx({ required: ["modelplan-gates", "linux"] })).why, /linux/);
    assert.equal(decide({ ...candidate, mergeable: "CONFLICTING" }, ctx()).why, "merge conflict with main");
    assert.equal(decide(pr({ labels: [...labels, "hold"] }), ctx()).why, "label hold");
    assert.deepEqual(decide(candidate, ctx({ higherWaiting: true })), { action: "none", why: "waits-for-higher-priority" });
    assert.deepEqual(decide(candidate, ctx({ releaseFreeze: true })), { action: "none", why: "freeze" });
    assert.equal(decide(candidate, ctx({ higherWaiting: undefined })).action, "none");
    assert.equal(decide(candidate, ctx({ releaseFreeze: undefined })).action, "none");
    assert.equal(decide({ ...candidate, ...armed }, ctx({ higherWaiting: true })).action, "disarm");
  }
});

test("CLEAN P1 and P0 and priority exceptions are armed as before", () => {
  for (const labels of [["priority:P0"], ["priority:P1"], ["priority:P3", "queue-unblock"], ["priority:P3", "pipeline"]]) {
    assert.equal(decide(pr({ labels }), ctx({ higherWaiting: true })).action, "arm");
    assert.equal(decide(pr({ labels: [...labels, "hold"] }), ctx()).action, "none");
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

// ---- run(): one asynchronous submission path for "on" and "canary" (#2469) ----
const TRUSTED_GATE = { context: "modelplan-gates", state: "success", creator: { login: "modelplan-gates[bot]", id: 364911924 }, created_at: "2026-12-04T11:00:00Z" };
const RULES = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "modelplan-gates" }] } }];
const MAIN_SHA = "e".repeat(40);
const branch = p => p.headRefName ?? `branch-${p.number}`;
const stackNumber = p => Number(p.stack.id.split("_")[1]);
const ordinaryFiles = [{ filename: "scripts/route-selectors.mjs", status: "modified", additions: 1, deletions: 0, patch: "+ordinary" }];
// The REST shape the native-stack resolver reads, derived from the same GraphQL fixtures.
function restPull(p, list) {
  return {
    number: p.number, state: p.state === "OPEN" ? "open" : "closed", draft: !!p.isDraft,
    merged_at: p.state === "MERGED" ? "2026-12-04T11:00:00Z" : null,
    head: { sha: p.headRefOid, ref: branch(p), repo: { full_name: REPO } },
    base: { ref: p.baseRefName, sha: p.baseSha ?? (["main", "release"].includes(p.baseRefName) ? MAIN_SHA : list.find(q => branch(q) === p.baseRefName)?.headRefOid),
      repo: { full_name: REPO } },
    // GitHub omits the field on a PR outside a stack.
    labels: p.labels.nodes, ...(p.stack ? { stack: { number: stackNumber(p) } } : {}),
  };
}
const headRunsOf = path => /^\/actions\/runs\?head_sha=([0-9a-f]{40})&event=pull_request$/.exec(path)?.[1];
// One completed run of every workflow behind a required check, as GitHub lists them for a head. more: runs beside them.
const headRuns = (head, more = []) => [...more.map(run => ({ head_sha: head, event: "pull_request", ...run })),
  ...Object.keys(resultNames).map(path => ({ head_sha: head, event: "pull_request", path, status: "completed", conclusion: "success" }))];
// headRunPage(head, calls): the page of workflow runs at a PR head; an error it throws is a failed read.
// prs: the PRs as the first reads see them. fresh: what every read sees from the first fresh read on (a push or a
// label in between). afterPut: what GitHub reports once a merge request was accepted. statuses: REST statuses by head.
function fakeGh(prs, { rules = RULES, fresh = null, afterPut = null, nextRollup, rollupOid, statuses = {}, commits = {}, runs = {},
  stacks = null, reviews = {}, atCandidate = null, putError = null, response = { status: "enqueued" }, before = null, compare = {}, listing = p => p, trialFiles = {},
  headRunPage = head => ({ complete: true, items: headRuns(head) }) } = {}) {
  const calls = [];
  let world = prs;
  const find = (list, number) => list.find(p => p.number === number) ?? null;
  const open = list => list.filter(p => p.state === "OPEN");
  return {
    calls,
    async get(path) {
      calls.push(["GET", path]);
      if (path === "/rules/branches/main") return rules;
      if (commits[path]) return commits[path];
      const pull = /^\/pulls\/(\d+)$/.exec(path);
      if (pull) {
        const p = find(world, Number(pull[1]));
        const files = trialFiles[p.headRefOid] ?? ordinaryFiles;
        return { ...restPull(p, world), changed_files: files instanceof Error ? 1 : files.items?.length ?? files.length };
      }
      // compare: GitHub's verdict by "parent...child"; by default the child contains the parent.
      const cmp = /^\/compare\/([0-9a-f]{40}\.\.\.[0-9a-f]{40})\?per_page=1$/.exec(path);
      if (cmp) return compare[cmp[1]] ?? { status: "ahead", ahead_by: 1, behind_by: 0 };
      throw new Error(`unexpected GET ${path}`);
    },
    async pages(path) {
      calls.push(["PAGES", path]);
      const files = /^\/pulls\/(\d+)\/files$/.exec(path);
      if (files) {
        const p = find(world, Number(files[1]));
        const list = trialFiles[p.headRefOid] ?? ordinaryFiles;
        if (list instanceof Error) throw list;
        return Array.isArray(list) ? { items: list, complete: true } : list;
      }
      const status = /^\/commits\/([0-9a-f]{40})\/statuses$/.exec(path);
      if (status) return { complete: true, items: statuses[status[1]] ?? [TRUSTED_GATE] };
      if (runs[path]) return { complete: true, items: runs[path] };
      if (headRunsOf(path)) return headRunPage(headRunsOf(path), calls);
      const review = /^\/pulls\/(\d+)\/reviews$/.exec(path);
      if (review) {
        if (reviews instanceof Error) throw reviews;
        return { complete: true, items: reviews[review[1]] ?? [] };
      }
      const ofBranch = /^\/pulls\?state=open&head=(.+)$/.exec(path);
      if (ofBranch) {
        const [, name] = /^modelplan:(.+)$/.exec(decodeURIComponent(ofBranch[1]));
        return { complete: true, items: open(world).map(p => listing(restPull(p, world))).filter(p => p.head.ref === name) };
      }
      if (path === "/pulls?state=open") return { complete: true, items: open(world).map(p => listing(restPull(p, world))) };
      const stack = /^\/stacks\?pull_request=(\d+)$/.exec(path);
      if (stack) {
        const own = find(world, Number(stack[1]))?.stack;
        const members = open(world).filter(p => p.stack && p.stack.id === own?.id).sort((a, b) => a.number - b.number);
        const listed = stacks ?? (own
          ? [{ id: stackNumber({ stack: own }), number: stackNumber({ stack: own }), open: true, base: { ref: "main" }, pull_requests: members.map(p => restPull(p, world)) }] : []);
        return { complete: true, items: listed };
      }
      throw new Error(`unexpected pages ${path}`);
    },
    async graphql(q, v, options) {
      if (q.includes("disablePullRequestAutoMerge")) { calls.push(["DISARM", v, options]); return {}; }
      if (q.includes("object(oid:")) {
        calls.push(["ROLLUP", v.head, v.after]);
        if (nextRollup instanceof Error) throw nextRollup;
        return { repository: { object: { oid: rollupOid ?? v.head, statusCheckRollup: { contexts: typeof nextRollup === "function" ? nextRollup(v, calls) : nextRollup } } } };
      }
      if (q.includes("before:")) return before(v);
      const page = nodes => ({ repository: { pullRequests: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } });
      if (q.includes("query OpenScope")) { calls.push(["LIST"]); return page(open(world)); }
      if (q.includes("query OpenPriorities")) { calls.push(["PRIORITIES"]); return page(open(world).filter(p => p.baseRefName === "main")); }
      if (q.includes("query ScopedOutcome")) { calls.push(["SCOPE", v.number]); return { repository: { pullRequest: find(world, v.number) } }; }
      // atCandidate: what GitHub reports from the first candidate read on, after the scope listing.
      if (atCandidate && world === prs && q.includes("query Candidate")) world = atCandidate;
      if (q.includes("query Candidate")) { calls.push(["CANDIDATE", v.number]); return { repository: { pullRequest: find(world, v.number) } }; }
      if (q.includes("query Readiness")) { calls.push(["MARK", v.number]); return { repository: { pullRequest: find(world, v.number) } }; }
      calls.push(["ONE", v.number]);
      if (fresh && world === prs) world = fresh;
      return { repository: { pullRequest: find(world, v.number) } };
    },
    async put(path, body, options) {
      calls.push(["PUT", path, body, options]);
      if (putError && path === "/pulls/7/merge-async") throw new Error(putError);
      if (afterPut) world = afterPut;
      return response;
    },
  };
}
const env = (sw, more = {}) => ({ GITHUB_REPOSITORY: REPO, AUTO_MERGE_ON_APPROVAL: sw, RELEASE_FREEZE: "", ...more });
const quiet = () => {};
const writes = gh => gh.calls.filter(([kind]) => kind === "PUT" || kind === "DISARM");
const submissions = gh => gh.calls.filter(([kind]) => kind === "PUT").map(([, path, body]) => [path, body.sha]);
async function lander(prs, sw, more = {}, options = {}) {
  const gh = fakeGh(prs, options);
  const lines = [];
  const result = await run(env(sw, more), { gh, now: NOW, out: line => lines.push(line) });
  return { gh, lines, result };
}

test("#2469 on and canary:<every open PR> take identical decisions through the one async path", async () => {
  const untrusted = "c".repeat(40);
  const set = [
    pr({ number: 7, id: "PR_7" }),
    pr({ number: 8, labels: ["priority:P1", "hold"] }),
    pr({ number: 9, contexts: [gate("FAILURE")] }),
    pr({ number: 10, labels: ["priority:P2"] }),
    pr({ number: 11, isDraft: true }),
    pr({ number: 12, removals: [{ createdAt: new Date(NOW - 60_000).toISOString(), reason: "manual", beforeCommit: { oid: H } }] }),
    pr({ number: 13, id: "PR_13", ...armed }),
    pr({ number: 14, isInMergeQueue: true }),
    pr({ number: 15, headRefOid: untrusted }),
    pr({ number: 16, labels: ["priority:P1", "overlap"] }),
  ];
  const statuses = { [untrusted]: [{ ...TRUSTED_GATE, creator: { login: "someone", id: 1 } }] };
  for (const more of [{}, { GITHUB_EVENT_NAME: "schedule" }, { RELEASE_FREEZE: "on" }, { PR: "7" }, { PR: "12", FORCE: "true" }]) {
    const on = await lander(set, "on", more, { statuses });
    const canary = await lander(set, "canary:16,15,14,13,12,11,10,9,8,7", more, { statuses });
    assert.deepEqual(on.result, canary.result, JSON.stringify(more));
    assert.deepEqual(on.lines, canary.lines, JSON.stringify(more));
    assert.deepEqual(writes(on.gh), writes(canary.gh), JSON.stringify(more));
    // Only the listing differs: "on" reads the open PR numbers, a canary names them.
    assert.equal(on.gh.calls.some(([kind]) => kind === "LIST"), !more.PR);
    assert.equal(canary.gh.calls.some(([kind]) => kind === "LIST"), false);
    assert.equal(on.gh.calls.some(([kind]) => kind === "SCOPE"), !!more.PR);
  }
  const { gh, lines, result } = await lander(set, "on", {}, { statuses });
  assert.deepEqual(submissions(gh), [["/pulls/7/merge-async", H]]);
  assert.deepEqual(result, { acted: [{ number: 7, action: "submitted", head: H, why: `approved and green at ${H.slice(0, 12)}` }], failed: 0 });
  for (const expected of ["#8: none (label hold)", "#9: none (modelplan-gates is failure)", "#10: action dropped on fresh read (waits-for-higher-priority)",
    "#11: none (draft)", "#13: none (legacy auto-merge already active)", "#14: none (in the merge queue)",
    "#15: none (modelplan-gates missing trusted success)", "#16: none (overlap label)"])
    assert.ok(lines.includes(expected), expected);
  assert.ok(lines.some(line => /^#12: none \(removed from the merge queue by hand/.test(line)));
  const frozen = await lander(set, "on", { RELEASE_FREEZE: "on" }, { statuses });
  assert.deepEqual(writes(frozen.gh).map(([kind, v]) => [kind, v.id]), [["DISARM", "PR_13"]]);
});

test("#2469 off and unknown switch values start nothing", async () => {
  for (const value of ["off", "", undefined, "ON", "yes", "canary:", "on,canary:7"]) {
    const gh = fakeGh([pr()]);
    assert.deepEqual(await run(env(value), { gh, out: quiet, now: NOW }), { acted: [], failed: 0 }, String(value));
    assert.deepEqual(gh.calls, [], String(value));
  }
});

test("08:00Z rollback replay: a scheduled sweep holds #2370's manually removed head and admits its replacement", async () => {
  // #2357 rollback, lander run 50592491164 and merge-group run 50557796301.
  const head = "a22cfe9540d323ecb89e1dfd975574fac8e235c5";
  const group = "3f7abfa10a1ca1989e292ad37b90eeea50f80872";
  const base = "6a9daec4f0178c003c22adf95998de5e2896bdf6";
  const removal = { createdAt: "2026-12-20T00:11:51Z", reason: "manual", beforeCommit: { oid: group } };
  const next = pr({ number: 2370, headRefOid: H2, removals: [removal] });
  const lines = [];
  // Simulate a later delivery of the same timeline event, including after a new head.
  for (const candidate of [pr({ number: 2370, headRefOid: head, removals: [removal] }), next]) {
    const gh = fakeGh([candidate], {
      commits: { [`/commits/${group}`]: { parents: [{ sha: base }, { sha: head }] } },
      runs: { [`/actions/runs?head_sha=${group}`]: [{ head_sha: group, event: "merge_group", head_repository: { full_name: REPO },
        head_branch: `gh-readonly-queue/main/pr-2370-${base}` }] },
    });
    const result = await run(env("on", { GITHUB_EVENT_NAME: "schedule" }), { gh, now: Date.parse("2026-12-20T08:00:42Z"), out: line => lines.push(line) });
    assert.deepEqual(result.acted.map(action => action.head), candidate === next ? [H2] : []);
    assert.equal(result.failed, 0);
    assert.deepEqual(submissions(gh), candidate === next ? [["/pulls/2370/merge-async", H2]] : []);
  }
  assert.ok(lines.some(line => /^#2370: none \(removed from the merge queue by hand/.test(line)));
  assert.equal(lines.filter(line => line === "LANDER_SWEEP completed").length, 2);
});

test("#2598 a head that the gate's invalidation dequeued is admitted again; a person's dequeue still holds it", async () => {
  const group = "3".repeat(40), base = "6".repeat(40);
  const bot = { __typename: "Bot", databaseId: 41898282 };
  const by = (actor, minutes = 60) => ({ createdAt: new Date(NOW - minutes * 60_000).toISOString(), reason: "manual", beforeCommit: { oid: group }, ...(actor === undefined ? {} : { actor }) });
  const mergeGroup = { head_sha: group, event: "merge_group", head_repository: { full_name: REPO }, head_branch: `gh-readonly-queue/main/pr-7-${base}` };
  const land = async (removals, over = {}, runs = [mergeGroup]) => {
    const gh = fakeGh([pr({ removals, ...over })], { commits: { [`/commits/${group}`]: { parents: [{ sha: base }, { sha: H }] } }, runs: { [`/actions/runs?head_sha=${group}`]: runs } });
    const lines = [];
    const result = await run(env("on"), { gh, now: NOW, out: line => lines.push(line) });
    return { sent: submissions(gh).length, failed: result.failed, lines: lines.join("\n") };
  };
  // Admitted at once and however often it happened, also when the PR left the queue before its group had a run.
  for (const [removals, runs] of [[[by(bot, 1)]], [[by(bot, 90), by(bot, 60), by(bot, 1)]], [[by(bot, 1)], []]]) {
    const { sent, failed, lines } = await land(removals, {}, runs);
    assert.deepEqual([sent, failed], [1, 0], lines);
  }
  // The blocker itself still holds the head while it is there.
  for (const over of [{ labels: ["priority:P1", "hold"] }, { labels: ["priority:P1", "overlap"] }, { isDraft: true }]) assert.equal((await land([by(bot)], over)).sent, 0);
  // A person, another app, an actor of another kind with that ID, and an unreadable actor hold, also next to a removal by the gate.
  for (const actor of [{ __typename: "User" }, { __typename: "Bot", databaseId: 118344674 }, { __typename: "User", databaseId: 41898282 }, null, undefined])
    for (const removals of [[by(actor)], [by(actor), by(bot, 1)]]) {
      const { sent, lines } = await land(removals);
      assert.equal(sent, 0, JSON.stringify(removals));
      assert.match(lines, /removed from the merge queue by hand/);
    }
  // Only the recorded reason "manual" is exempt.
  assert.match(queueHold([{ ...by(bot), reason: "failed_checks" }], undefined, NOW, false, group), /checks failed/);
  // The lander can only tell the two apart if it asks for the actor.
  assert.match(REMOVAL_FIELDS, /RemovedFromMergeQueueEvent \{ createdAt reason actor \{ __typename \.\.\. on Bot \{ databaseId \} \}/);
  // The exemption stands on the invalidation job dequeuing with the workflow token.
  const invalidate = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/merge-gates-probe.yml", import.meta.url), "utf8")).doc.jobs.invalidate;
  const step = invalidate.steps.find(s => s.run?.includes("dequeuePullRequest"));
  assert.equal(step.env.GH_TOKEN, "${{ github.token }}");
});

test("a manual hold survives newer timeline pages and an unreadable older page fails closed", async () => {
  for (const unreadable of [false, true]) {
    const candidate = pr({ timelineItems: { nodes: [], pageInfo: { hasPreviousPage: true, startCursor: "older" } } });
    const gh = fakeGh([candidate], { before: variables => {
      assert.deepEqual(variables, { owner: "modelplan", name: "modelplan", number: 7, before: "older" });
      if (unreadable) throw new Error("HTTP 504");
      return { repository: { pullRequest: { headRefOid: H, timelineItems: { pageInfo: { hasPreviousPage: false },
        nodes: [{ reason: "manual", beforeCommit: { oid: H }, createdAt: "2026-12-04T11:00:00Z" }] } } } };
    } });
    const result = await run(env("on"), { gh, out: quiet, now: NOW });
    assert.deepEqual(result, { acted: [], failed: Number(unreadable) });
    assert.deepEqual(writes(gh), []);
  }
});

test("a run-level HTTP 504 on required checks is recorded without creating a decision", async () => {
  const gh = fakeGh([pr()]);
  gh.get = async () => { throw new Error("HTTP 504 fixture-secret"); };
  const lines = [];
  const result = await run(env("on", { GITHUB_EVENT_NAME: "schedule" }), { gh, out: line => lines.push(line) });
  assert.deepEqual(result, { acted: [], failed: 1 });
  assert.deepEqual(writes(gh), []);
  assert.deepEqual(lines, ["::error::auto-merge required-check read failed (http_504) [repository, HTTP 504]"]);
});

test("a failed queue head is never resubmitted, but a new head or force can be", async () => {
  const group = "c".repeat(40);
  const removals = [{ reason: "failed_checks", createdAt: new Date(NOW - 3600_000).toISOString(), beforeCommit: { oid: group } }];
  for (const [candidate, more, expected] of [
    [pr({ removals }), {}, []],
    [pr({ removals, ...armed }), {}, ["disarm"]],
    [pr({ removals, headRefOid: H2 }), {}, ["submitted"]],
    [pr({ removals }), { PR: "7", FORCE: "true" }, ["submitted"]],
  ]) {
    const { gh, result } = await lander([candidate], "on", more, {
      commits: { [`/commits/${group}`]: { parents: [{ sha: "d".repeat(40) }, { sha: H }] } },
      runs: { [`/actions/runs?head_sha=${group}`]: [{ head_sha: group, event: "merge_group", head_repository: { full_name: REPO },
        head_branch: `gh-readonly-queue/main/pr-7-${"d".repeat(40)}` }] },
    });
    assert.equal(result.failed, 0);
    assert.deepEqual(result.acted.map(a => a.action), expected);
    assert.deepEqual(submissions(gh).map(([, sha]) => sha), expected.includes("submitted") ? [candidate.headRefOid] : []);
  }
});

test("every active freeze marker withdraws pending arms without new submissions", async () => {
  const candidates = [pr(armed), pr({ number: 8, labels: ["queue-unblock"] }), pr({ ...armed, number: 9, isInMergeQueue: true })];
  for (const marker of ["on", "only:7,8", "unrecognized"]) {
    const { gh, result } = await lander(candidates, "on", { RELEASE_FREEZE: marker });
    assert.deepEqual(result.acted.map(a => [a.number, a.action]), [[7, "disarm"]]);
    assert.deepEqual(submissions(gh), []);
  }
});

const filler = (count) => Array.from({ length: count }, (_, i) => ({ ...gate(), context: `other-${i}` }));
const firstRollup = { hasNextPage: true, endCursor: "second" };
const lastRollup = (nodes) => ({ nodes, pageInfo: { hasNextPage: false } });

test("#2344 reads all 176 contexts at the PR head, including on the fresh read", async () => {
  const p = pr({ contexts: filler(100), pageInfo: firstRollup });
  const { gh, result } = await lander([p], "on", {}, { nextRollup: lastRollup([...filler(75), gate()]) });
  assert.deepEqual(result.acted.map(a => a.action), ["submitted"]);
  assert.deepEqual(gh.calls.filter(c => c[0] === "ROLLUP"), [["ROLLUP", H, "second"], ["ROLLUP", H, "second"], ["ROLLUP", H, "second"]]);
  const missing = await lander([p], "on", { PR: "7" }, { nextRollup: lastRollup(filler(76)) });
  assert.deepEqual(missing.result, { acted: [], failed: 0 });
  assert.ok(missing.lines.includes("#7: none (modelplan-gates has not reported at the head)"));
});

test("#2344 a newer failing rerun on page two wins for the required integration", async () => {
  const check = (conclusion, startedAt, databaseId = 42) => ({
    __typename: "CheckRun", name: "modelplan-gates", status: "COMPLETED", conclusion, startedAt,
    checkSuite: { app: { databaseId } },
  });
  const older = check("SUCCESS", "2026-12-04T10:00:00Z");
  const failed = check("FAILURE", "2026-12-04T11:00:00Z");
  const otherApp = check("SUCCESS", "2026-12-04T12:00:00Z", 43);
  const { result, lines } = await lander([pr({ contexts: [...filler(99), older], pageInfo: firstRollup })], "on", { PR: "7" }, {
    rules: [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "modelplan-gates", integration_id: 42 }] } }],
    nextRollup: lastRollup([failed, otherApp]),
  });
  assert.deepEqual(result, { acted: [], failed: 0 });
  assert.ok(lines.includes("#7: none (modelplan-gates is failure)"));
});

test("#2344 an unreadable continuation fails closed even with a passing first page", async () => {
  const partial = pr({ contexts: [...filler(99), gate()], pageInfo: firstRollup });
  for (const [prs, fresh] of [[[partial], null], [[pr()], [partial]]]) {
    const { gh, result } = await lander(prs, "on", {}, { fresh, nextRollup: new Error("read failed") });
    assert.deepEqual(result, { acted: [], failed: 1 });
    assert.deepEqual(writes(gh), []);
  }
});

test("#2344 a repeated cursor or a different commit on page two fails closed", async () => {
  const p = pr({ contexts: [...filler(99), gate()], pageInfo: firstRollup });
  for (const response of [{ nextRollup: { ...lastRollup([gate()]), pageInfo: firstRollup } },
    { nextRollup: lastRollup([gate()]), rollupOid: H2 }]) {
    const { gh, result } = await lander([p], "on", {}, response);
    assert.deepEqual(result, { acted: [], failed: 1 });
    assert.equal(gh.calls.filter(c => c[0] === "ROLLUP").length, 1);
  }
});

test("a submission names the head it was decided on, after a fresh read", async () => {
  const { gh, result } = await lander([pr(), pr({ number: 8, contexts: [] })], "on");
  assert.deepEqual(result.acted.map(a => [a.number, a.action]), [[7, "submitted"]]);
  assert.deepEqual(gh.calls.filter(c => c[0] === "PUT"), [["PUT", "/pulls/7/merge-async", { sha: H, merge_action: "merge_queue", bypass_rules: false }, { retry: false }]]);
  assert.ok(gh.calls.findIndex(c => c[0] === "ONE") < gh.calls.findIndex(c => c[0] === "PUT"));
});

test("lower priorities wait for a ready higher PR until it reaches the queue", async () => {
  const low = pr({ number: 7, labels: ["priority:P2"] });
  const otherLow = pr({ number: 9, labels: ["priority:P3"] });
  for (const higher of [pr({ number: 8 }), pr({ number: 8, labels: ["pipeline"] }), pr({ number: 8, labels: ["queue-unblock"] })]) {
    const { gh } = await lander([low, otherLow, higher], "on");
    assert.deepEqual(submissions(gh).map(([path]) => path), ["/pulls/8/merge-async"]);
  }
  for (const higher of [pr({ number: 8, isInMergeQueue: true }), pr({ number: 8, contexts: [] }), pr({ number: 8, labels: ["priority:P1", "hold"] })]) {
    const { gh } = await lander([low, otherLow, higher], "on");
    assert.deepEqual(submissions(gh).map(([path]) => path), ["/pulls/7/merge-async", "/pulls/9/merge-async"]);
  }
  const frozen = await lander([low, otherLow, pr({ number: 8 })], "on", { RELEASE_FREEZE: "only:7,8,9" });
  assert.deepEqual(frozen.result.acted, []);
  assert.deepEqual(writes(frozen.gh), []);
});

test("direct dispatch checks higher priorities outside its mutation scope", async () => {
  const low = pr({ number: 7, labels: ["priority:P3"] });
  const high = pr({ number: 8, mergeStateStatus: "BEHIND" });
  const { gh, lines, result } = await lander([low, high], "on", { PR: "7", FORCE: "true" });
  assert.deepEqual(result.acted, []);
  assert.ok(lines.includes("#7: action dropped on fresh read (waits-for-higher-priority)"));
  assert.ok(gh.calls.some(c => c[0] === "PRIORITIES"));
  assert.deepEqual(writes(gh), []);
});

test("#2344 unreadable higher-tier rollups hold lower-tier dispatch candidates", async () => {
  const low = pr({ number: 7, labels: ["priority:P2"] });
  const high = pr({ number: 8, contexts: filler(100), pageInfo: firstRollup });
  const { gh, lines, result } = await lander([low, high], "on", { PR: "7" }, { nextRollup: new Error("read failed") });
  assert.deepEqual(result, { acted: [], failed: 1 });
  assert.ok(lines.includes("#7: action dropped on fresh read (waits-for-higher-priority)"));
  assert.deepEqual(writes(gh), []);
});

test("a push between the list and the submission drops it (fresh read decides)", async () => {
  const { gh, result } = await lander([pr()], "on", {}, { fresh: [pr({ ...armed, headRefOid: H2, contexts: [] })] });
  assert.deepEqual(result.acted, []);
  assert.deepEqual(writes(gh), []);
});

test("an armed PR whose head moved is disarmed", async () => {
  const { gh, result } = await lander([pr({ ...armed, headRefOid: H2, contexts: [] })], "on");
  assert.deepEqual(result.acted.map(a => a.action), ["disarm"]);
  assert.deepEqual(writes(gh).map(([kind, v]) => [kind, v]), [["DISARM", { id: "PR_x" }]]);
});

test("a direct dispatch reads only its PR and may force", async () => {
  const removed = pr({ number: 8, removals: [{ createdAt: new Date(NOW - 60_000).toISOString(), reason: "manual" }] });
  const held = await lander([removed], "on", { PR: "8" });
  assert.deepEqual(held.result.acted, []);
  assert.deepEqual(held.gh.calls.filter(([kind]) => kind === "LIST" || kind === "PRIORITIES"), []);
  const forced = await lander([removed], "on", { PR: "8", FORCE: "true" });
  assert.deepEqual(forced.result.acted.map(a => a.action), ["submitted"]);
});

test("a rejected submission is logged without its secrets and the next PR is still submitted", async () => {
  const error = 'graphql: [{"type":"UNPROCESSABLE","message":"Submit refused secret-test-token Headers: private-value"}]';
  const { result, lines } = await lander([pr({ id: "PR_7" }), pr({ number: 8, id: "PR_8" })], "on", { GH_TOKEN: "secret-test-token" }, { putError: error });
  assert.deepEqual(result.acted.map(a => a.number), [8]);
  assert.equal(result.failed, 1);
  assert.match(lines.join("\n"), /#7: submit failed \(graphql_error\/UNPROCESSABLE\).*Submit refused/);
  assert.doesNotMatch(lines.join("\n"), /secret-test-token|private-value|Headers:/);
  assert.equal(lines.at(-1), "::error::auto-merge failed for #7");
});

const EXPECTED_CHECK = 'Pull request could not be added to the merge queue: Required status check "repo-checks result" is expected.';
// #2705: the wording of runs 51140773167 and 51142168392, whose log masks the quote characters.
const ASYNC_EXPECTED_CHECK = 'Pull request could not be added to the merge queue: Pull request Required status check "repo-checks result" is expected.';
const MERGE_UUID = "12345678-1234-1234-1234-123456789abc";
function refusedMerge(prs, path, message = EXPECTED_CHECK) {
  const gh = fakeGh(prs);
  const put = gh.put;
  const get = gh.get;
  gh.put = async (...args) => {
    const response = await put(...args);
    if (args[0] === "/pulls/7/merge-async") {
      if (path === "submit") throw new Error(`HTTP 405 ${message}`);
      return { status: "pending", details: { uuid: MERGE_UUID } };
    }
    throw new Error("HTTP 405 Merge conflict");
  };
  gh.get = async path => path === `/pulls/7/merge-async/${MERGE_UUID}`
    ? { status: "failed", details: { type: "FAILED", message } } : get(path);
  return gh;
}

for (const path of ["submit", "async"]) {
  test(`#2625 ${path}: an expected required check ends the sweep green`, async () => {
    const gh = refusedMerge([pr()], path);
    const { result, lines } = await deliver("status", { context: "modelplan-gates", sha: H }, gh);
    assert.deepEqual(result, { acted: [], failed: 0 });
    assert.ok(lines.some(line => line.startsWith("::warning::#7:")));
    assert.ok(!lines.some(line => line.startsWith("::error::")));
    assert.equal(lines.at(-1), "LANDER_SWEEP completed");
  });

  test(`#2705 ${path}: the refusal in the wording of the async merge is a warning and a wait`, async () => {
    for (const [open, close] of ['""', "''", "``", "\u201c\u201d", "\u2018\u2019"]) {
      const message = ASYNC_EXPECTED_CHECK.replace('"repo-checks result"', `${open}repo-checks result${close}`);
      const { result, lines } = await deliver("status", { context: "modelplan-gates", sha: H }, refusedMerge([pr()], path, message));
      assert.deepEqual(result, { acted: [], failed: 0 }, message);
      assert.ok(lines.includes("::warning::#7: awaiting a required status check; will reconsider on a later run"));
      assert.ok(!lines.some(line => line.startsWith("::error::")));
      assert.equal(lines.at(-1), "LANDER_SWEEP completed");
    }
  });

  test(`#2625 ${path}: the same head is submitted on the next event`, async () => {
    const gh = refusedMerge([pr()], path);
    const first = await deliver("status", { context: "modelplan-gates", sha: H }, gh);
    const next = await deliver("status", { context: "modelplan-gates", sha: H }, gh);
    assert.deepEqual(submissions(gh), [["/pulls/7/merge-async", H], ["/pulls/7/merge-async", H]]);
    assert.deepEqual([first.result, next.result], [{ acted: [], failed: 0 }, { acted: [], failed: 0 }]);
  });

  test(`#2625 ${path}: an expected check beside a real failure stays red`, async () => {
    const gh = refusedMerge([pr(), pr({ number: 8, headRefOid: H2 })], path);
    const { result, lines } = await deliver("status", { context: "modelplan-gates", sha: H }, gh);
    assert.equal(result.failed, 1);
    assert.ok(lines.includes("::error::auto-merge failed for #8"));
    assert.ok(!lines.includes("LANDER_SWEEP completed"));

    // The expected-check exception must not also suppress other required-check refusals.
    for (const message of [
      EXPECTED_CHECK.replace("is expected", "has failed"),
      EXPECTED_CHECK.replace("is expected", "was cancelled"),
      EXPECTED_CHECK + " Merge conflict.",
      "Merge conflict. " + EXPECTED_CHECK,
      // #2705: the same for the wording of the async merge.
      ASYNC_EXPECTED_CHECK.replace("is expected", "has failed"),
      ASYNC_EXPECTED_CHECK + " Merge conflict.",
      ASYNC_EXPECTED_CHECK + "\nMerge conflict.",
      ASYNC_EXPECTED_CHECK.replace("Pull request Required", "Pull request Merge conflict. Required"),
      ASYNC_EXPECTED_CHECK.replace(" is expected.", ' is expected. Required status check "ci result" has failed.'),
      ASYNC_EXPECTED_CHECK.replace(" is expected.", ' has failed. Required status check "ci result" is expected.'),
    ]) {
      const gh = refusedMerge([pr()], path, message);
      const { result } = await deliver("status", { context: "modelplan-gates", sha: H }, gh);
      assert.equal(result.failed, 1, message);
    }
  });
}

test("gate status transitions reconcile live eligibility without any scheduled delivery", async () => {
  const text = fs.readFileSync(new URL(`../../${AUTO_MERGE_PATH}`, import.meta.url), "utf8");
  const workflow = parseWorkflowYaml(text).doc;
  assert.ok(Object.hasOwn(workflow.on, "status"));
  assert.ok(Object.hasOwn(workflow.on, "schedule"));
  assert.ok(Object.hasOwn(workflow.on, "workflow_dispatch"));
  assert.equal(workflow.jobs.arm.concurrency["cancel-in-progress"], false);
  const admitted = new Function("github", "vars", `return (${workflow.jobs.arm.if.trim().slice(3, -2)});`);
  const github = { repository: REPO, ref: "refs/heads/main", event_name: "status" };
  const deliver = async (event, gh) => {
    if (admitted({ ...github, event }, { AUTO_MERGE_ON_APPROVAL: "on" }))
      await run(env("on", { GITHUB_EVENT_NAME: github.event_name }), { gh, out: quiet, now: NOW });
    return writes(gh).map(([kind]) => kind);
  };
  // Replay the pending -> success status sequence recorded on PR #2432, with no schedule event.
  const headRefOid = "54381bb8fc56167476fa83dfced93040b6e4c03e";
  const success = { context: "modelplan-gates", state: "success", sha: headRefOid };
  const pending = pr({ headRefOid, contexts: [gate("PENDING")] });
  const green = pr({ headRefOid });
  assert.deepEqual(await deliver({ ...success, context: "mac-compile" }, fakeGh([green])), []);
  assert.deepEqual(await deliver({ ...success, state: "pending" }, fakeGh([pending])), []);
  assert.deepEqual(await deliver(success, fakeGh([green])), ["PUT"]);
  assert.deepEqual(await deliver(success, fakeGh([green], { fresh: [pending] })), []);
  const armedPending = pr({ ...armed, headRefOid, contexts: [gate("PENDING")] });
  assert.deepEqual(await deliver(success, fakeGh([armedPending])), ["DISARM"]);
  assert.deepEqual(await deliver(success, fakeGh([armedPending], { fresh: [pr({ ...armed, headRefOid })] })), []);
});

test("the final native PR check wakes the lander after an already-green gate without a schedule", async () => {
  const text = fs.readFileSync(new URL(`../../${AUTO_MERGE_PATH}`, import.meta.url), "utf8");
  const workflow = parseWorkflowYaml(text).doc;
  assert.deepEqual(workflow.on.workflow_run, { workflows: ["ci", "repo checks", "merge-gates probe"], types: ["completed"] });
  const admitted = new Function("github", "vars", `return (${workflow.jobs.arm.if.trim().slice(3, -2)});`);
  const github = { repository: REPO, ref: "refs/heads/main" };
  const deliver = async (event_name, event, gh) => {
    if (admitted({ ...github, event_name, event }, { AUTO_MERGE_ON_APPROVAL: "on" }))
      await run(env("on", { GITHUB_EVENT_NAME: event_name }), { gh, out: quiet, now: NOW });
    return gh.calls.length ? writes(gh).map(([kind]) => kind) : null;
  };
  for (const [name, checkName] of [["ci", "ci result"], ["repo checks", "repo-checks result"]]) {
    const rules = [{ type: "required_status_checks", parameters: { required_status_checks: [
      { context: "modelplan-gates" }, { context: checkName },
    ] } }];
    const check = { __typename: "CheckRun", name: checkName, startedAt: new Date(NOW).toISOString() };
    const waiting = pr({ contexts: [gate(), { ...check, status: "IN_PROGRESS", conclusion: null }] });
    const green = pr({ contexts: [gate(), { ...check, status: "COMPLETED", conclusion: "SUCCESS" }] });
    const completion = { name, event: "pull_request", conclusion: "success", head_branch: "feature/7", head_repository: { full_name: REPO } };
    assert.deepEqual(await deliver("status", { context: "modelplan-gates", state: "success" }, fakeGh([waiting], { rules })), []);
    for (const other of [{ event: "push" }, { event: "workflow_dispatch" }, { event: "merge_group" }, { head_branch: "main" }]) {
      assert.equal(await deliver("workflow_run", { workflow_run: { ...completion, ...other } }, fakeGh([green], { rules })), null);
    }
    assert.deepEqual(await deliver("workflow_run", { workflow_run: completion }, fakeGh([green], { rules })), ["PUT"]);
    assert.deepEqual(await deliver("workflow_run", { workflow_run: completion }, fakeGh([green], { rules, fresh: [waiting] })), []);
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

// ---- native stacks (#2469, architecture answer 73) ----
const P = "1".repeat(40), P2 = "4".repeat(40), C = "2".repeat(40), C2 = "3".repeat(40);
const parent = (o = {}) => pr({ number: 20, id: "PR_20", headRefOid: P, headRefName: "feat-a", stack: { id: "ST_1" }, stackEntry: { id: "SE_20" }, ...o });
const child = (o = {}) => pr({ number: 21, id: "PR_21", headRefOid: C, headRefName: "feat-b", baseRefName: "feat-a",
  stack: { id: "ST_1" }, stackEntry: { id: "SE_21" }, ...o });
const stacked = (more = {}) => ({ AUTO_MERGE_STACKS: "on", GITHUB_EVENT_NAME: "schedule", ...more });

function layers(count, overrides = {}, id = 1) {
  return Array.from({ length: count }, (_, i) => {
    const number = 100 * id + i;
    return pr({ number, id: `PR_${number}`, headRefOid: sha(number), headRefName: `layer-${number}`,
      baseRefName: i ? `layer-${number - 1}` : "main", stack: { id: `ST_${id}` }, stackEntry: { id: `SE_${number}` },
      ...overrides[number] });
  });
}

test("#3949 two held eleven-layer stacks leave the P2 its first turn and step aside on subsequent sweeps", async () => {
  const held = { labels: ["priority:P1", "hold"] };
  const prs = [...layers(11, { 100: held }), ...layers(11, { 200: held }, 2), pr({ labels: ["priority:P2"] })];
  const store = memory();
  for (let turn = 0; turn < 25; turn++) {
    const gh = fakeGh(prs);
    await run(env("on", stacked()), { gh, now: NOW + turn * 300_000, out: quiet, store });
    assert.deepEqual(submissions(gh), [["/pulls/7/merge-async", H]]);
    assert.ok(reads(gh, "CANDIDATE").every(n => [7, 100, 200].includes(n)));
    if (turn === 0) assert.deepEqual(reads(gh, "CANDIDATE"), [100, 200, 7]);
    if (turn === 1) assert.deepEqual(reads(gh, "CANDIDATE"), [7]);
  }
});

test("#3949 a stack longer than the evaluation budget resumes after its prefix lands", async () => {
  const prs = layers(25);
  const queued = prs.map((p, i) => ({ ...p, isInMergeQueue: i < 20 }));
  const first = await lander(prs, "on", stacked(), { afterPut: queued });
  assert.deepEqual(submissions(first.gh), [["/pulls/119/merge-async", sha(119)]]);
  assert.deepEqual(first.result.acted[0].members, prs.slice(0, 20).map(p => p.number));
  assert.deepEqual(reads(first.gh, "CANDIDATE"), prs.slice(0, 20).map(p => p.number));
  assert.deepEqual(writes((await lander(queued, "on", stacked())).gh), []);
  const landed = prs.map((p, i) => i < 20 ? { ...p, state: "MERGED" } : i === 20 ? { ...p, baseRefName: "main" } : p);
  const stacks = [{ id: 1, number: 1, open: true, base: { ref: "main" }, pull_requests: landed.map(p => restPull(p, landed)) }];
  const second = await lander(landed, "on", stacked(), { stacks });
  assert.deepEqual(submissions(second.gh), [["/pulls/124/merge-async", sha(124)]]);
  assert.deepEqual(second.result.acted[0].members, prs.slice(20).map(p => p.number));
});

test("#3949 a long stack submits its ready prefix and leaves a slot for a lower tier", async () => {
  const stack = layers(25, { 104: { labels: ["priority:P2", "hold"] } });
  for (const member of stack.slice(0, 4)) member.labels = pr({ labels: ["priority:P2"] }).labels;
  const low = pr({ labels: ["priority:P3"] });
  const { gh, result } = await lander([...stack, low], "on", stacked());
  assert.deepEqual(submissions(gh), [["/pulls/103/merge-async", sha(103)], ["/pulls/7/merge-async", H]]);
  assert.deepEqual(result.acted[0].members, [100, 101, 102, 103]);
  assert.deepEqual(reads(gh, "CANDIDATE"), [100, 101, 102, 103, 104, 7]);
});

test("#3949 a lower tier uses the last two evaluations beside a long stack", async () => {
  const high = Array.from({ length: 18 }, (_, i) => pr({ number: i + 1, headRefOid: sha(i + 1), labels: ["priority:P0", "hold"] }));
  const stack = layers(25, { 100: { labels: ["priority:P2"] } });
  const { gh } = await lander([...high, ...stack], "on", stacked());
  assert.deepEqual(submissions(gh), [["/pulls/101/merge-async", sha(101)]]);
  assert.equal(reads(gh, "CANDIDATE").length, 20);
});

test("#3949 an earlier request above the prefix blocks a duplicate and still gets checked for withdrawal", async () => {
  const active = layers(21, { 120: armed });
  assert.deepEqual(writes((await lander(active, "on", stacked())).gh), []);
  const held = layers(21, { 100: { labels: ["priority:P1", "hold"] }, 120: { ...armed, labels: ["priority:P1", "hold"] } });
  const { gh } = await lander(held, "on", stacked());
  assert.deepEqual(reads(gh, "CANDIDATE"), [100, 120]);
  assert.deepEqual(disarms(gh), ["PR_120"]);
  assert.deepEqual(submissions(gh), []);
});

test("#3949 a disappearing request never lets a long stack exceed the evaluation budget", async () => {
  const { gh } = await lander(layers(21, { 100: armed }), "on", stacked(), { atCandidate: layers(21) });
  assert.deepEqual(submissions(gh), [["/pulls/119/merge-async", sha(119)]]);
});

test("#3949 a full-budget stack with a P2 bottom and a P0 child gives an independent P1 the first turn", async () => {
  const stack = layers(20, { 100: { labels: ["priority:P2"] }, 101: { labels: ["priority:P0"] } });
  const store = memory();
  const submitted = [];
  for (let turn = 0; turn < 3; turn++) {
    const gh = fakeGh([...stack, pr()]);
    await run(env("on", stacked()), { gh, now: NOW + turn * 300_000, out: quiet, store });
    submitted.push(...submissions(gh));
  }
  assert.deepEqual(submitted, Array(3).fill(["/pulls/7/merge-async", H]));
});

test("#3949 three seven-layer stacks with P2 bottoms and P1 children make progress across sweeps", async () => {
  const prs = [1, 2, 3].flatMap(id => layers(7, { [100 * id]: { labels: ["priority:P2"] } }, id));
  const store = memory();
  for (let turn = 0; turn < 3; turn++) {
    const gh = fakeGh(prs);
    const result = await run(env("on", stacked()), { gh, now: NOW + turn * 300_000, out: quiet, store });
    assert.match(submissions(gh)[0][0], /^\/pulls\/[123]06\/merge-async$/);
    assert.deepEqual(result.acted.map(a => a.members.length), [7, 7, 6]);
    assert.equal(new Set(result.acted.map(a => a.why)).size, 3);
  }
});

test("#3949 an eleven-layer stack withdraws a lower request only on a fresh ready prefix", async () => {
  const low = pr({ ...armed, id: "PR_7", labels: ["priority:P2"] });
  const stack = layers(11);
  const ready = await lander([low, ...stack], "on", stacked());
  assert.deepEqual(disarms(ready.gh), ["PR_7"]);
  const held = layers(11, { 100: { labels: ["priority:P1", "hold"] } });
  const changed = await lander([low, ...stack], "on", stacked(), { fresh: [low, ...held] });
  assert.deepEqual(disarms(changed.gh), []);
});

test("#3949 eight green layers land together and each layer needs its own green gate", async () => {
  const prs = layers(8);
  const ready = await lander(prs, "on", stacked());
  assert.deepEqual(ready.result.acted[0].members, prs.map(p => p.number));
  const red = await lander(prs, "on", stacked(), { statuses: { [sha(101)]: [{ ...TRUSTED_GATE, state: "failure" }] } });
  assert.deepEqual(submissions(red.gh), [["/pulls/100/merge-async", sha(100)]]);
  assert.deepEqual(reads(red.gh, "CANDIDATE"), [100, 101]);
  for (const [i, member] of prs.entries()) {
    const { result, gh } = await lander(prs, "on", stacked(), { statuses: { [member.headRefOid]: [] } });
    assert.deepEqual(result.acted.flatMap(a => a.members), prs.slice(0, i).map(p => p.number));
    assert.deepEqual(reads(gh, "CANDIDATE"), prs.slice(0, i + 1).map(p => p.number));
  }
});

test("#3949 a held, failed, moved or closed middle layer stops exactly the suffix", async () => {
  const prs = layers(5);
  const snapshot = [{ id: 1, number: 1, open: true, base: { ref: "main" }, pull_requests: prs.map(p => restPull(p, prs)) }];
  for (const change of [{ labels: ["priority:P1", "hold"] }, { contexts: [gate("FAILURE")] },
    { headRefOid: H2 }, { state: "CLOSED" }]) {
    const live = layers(5, { 102: change });
    const options = change.headRefOid ? { stacks: snapshot } : {};
    if (change.contexts) options.statuses = { [prs[2].headRefOid]: [{ ...TRUSTED_GATE, state: "failure" }] };
    if (change.state) {
      options.stacks = [{ ...snapshot[0], pull_requests: live.map(p => restPull(p, live)) }];
    }
    const { gh, result } = await lander(live, "on", stacked(), options);
    assert.deepEqual(submissions(gh), [["/pulls/101/merge-async", sha(101)]], JSON.stringify(change));
    assert.deepEqual(result.acted[0].members, [100, 101]);
  }
});

test("#3949 a dispatch with only the child in scope names its blocking parent once", async () => {
  for (const [bottom, why] of [[parent({ labels: ["priority:P1", "hold"] }), "label hold"],
    [parent({ contexts: [gate("FAILURE")] }), "modelplan-gates is failure"]]) {
    const { gh, lines } = await lander([bottom, child()], "canary:21", stacked({ PR: "21" }));
    assert.deepEqual(writes(gh), []);
    assert.deepEqual(lines.filter(line => line.startsWith("#")), [`#21: none (#20 below it: ${why})`]);
  }
});

test("#3949 a request above a closed middle layer leaves the bottom eligible on the first sweep", async () => {
  for (const top of [armed, { ...armed, labels: ["priority:P1", "hold"] }]) {
    const prs = layers(3, { 101: { state: "CLOSED" }, 102: top });
    const stacks = [{ id: 1, number: 1, open: true, base: { ref: "main" }, pull_requests: prs.map(p => restPull(p, prs)) }];
    const { gh, result } = await lander(prs, "on", stacked(), { stacks });
    assert.deepEqual(disarms(gh), []);
    assert.deepEqual(submissions(gh), [["/pulls/100/merge-async", sha(100)]]);
    assert.deepEqual(result.acted.map(a => a.members), [[100]]);
  }
});

test("#3949 a dispatch only submits the requested prefix when it fits the evaluation budget", async () => {
  const held = layers(8, { 100: { labels: ["priority:P1", "hold"] } });
  const blocked = await lander(held, "on", stacked({ PR: "107" }));
  assert.deepEqual(writes(blocked.gh), []);
  assert.deepEqual(reads(blocked.gh, "CANDIDATE"), [100]);
  for (const count of [1, 10, 11, 20, 21]) {
    const prs = layers(count);
    const { gh, lines } = await lander(prs, "on", stacked({ PR: String(prs.at(-1).number) }));
    if (count <= 20) {
      assert.deepEqual(submissions(gh), [[`/pulls/${prs.at(-1).number}/merge-async`, prs.at(-1).headRefOid]]);
    } else {
      assert.deepEqual(writes(gh), []);
      assert.deepEqual(lines.filter(line => line.startsWith("#")), ["#120: none (not looked at in this run)"]);
    }
  }
});

test("#3949 rotation shares evaluations between a competing PR and a long stack", async () => {
  const prs = [pr(), ...layers(20)];
  for (const turn of [0, 1]) {
    const gh = fakeGh(prs);
    const lines = [];
    await run(env("on", stacked()), { gh, now: turn * 300_000, out: line => lines.push(line) });
    assert.deepEqual(submissions(gh), turn ? [["/pulls/119/merge-async", sha(119)]] : [["/pulls/7/merge-async", H], ["/pulls/118/merge-async", sha(118)]]);
    assert.ok(lines.some(line => line.includes("stack #1 submits")));
  }
});

test("#2469 an eligible stack is one submission of its top member, and each member is reconciled", async () => {
  const queued = [parent({ isInMergeQueue: true }), child({ isInMergeQueue: true })];
  for (const sw of ["on", "canary:20,21"]) {
    const { gh, lines, result } = await lander([parent(), child()], sw, stacked(), { afterPut: queued });
    assert.deepEqual(submissions(gh), [["/pulls/21/merge-async", C]], sw);
    assert.deepEqual(result, { acted: [{ number: 21, action: "submitted", head: C, why: "stack #1", members: [20, 21] }], failed: 0 }, sw);
    assert.ok(lines.includes("#21: stack #1 submits #20, #21"), sw);
    assert.ok(lines.includes("#20: observed enqueued") && lines.includes("#21: observed enqueued"), sw);
    assert.ok(lines.includes("LANDER_SWEEP completed"), sw);
    // The membership was read through the trusted resolver, twice before the write.
    assert.equal(gh.calls.filter(([kind, path]) => kind === "PAGES" && path === "/stacks?pull_request=21").length, 2, sw);
  }
});

test("#2469 a held parent holds the whole stack; the eligible child is never submitted alone", async () => {
  for (const held of [parent({ labels: ["priority:P1", "hold"] }), parent({ isDraft: true }), parent({ contexts: [gate("PENDING")] })]) {
    const { gh, result } = await lander([held, child()], "on", stacked());
    assert.deepEqual(submissions(gh), []);
    assert.deepEqual(result, { acted: [], failed: 0 });
  }
});

test("#2469 a failed child lands the bottom alone at its own head", async () => {
  for (const failed of [child({ contexts: [gate("FAILURE")] }), child({ labels: ["priority:P1", "hold"] })]) {
    const { gh, lines } = await lander([parent(), failed], "on", stacked());
    assert.deepEqual(submissions(gh), [["/pulls/20/merge-async", P]]);
    assert.ok(lines.includes("#20: stack #1 submits #20"));
  }
  // A child outside the stack canary is excluded the same way.
  const { gh } = await lander([parent(), child()], "on", stacked({ AUTO_MERGE_STACKS: "canary:20" }));
  assert.deepEqual(submissions(gh), [["/pulls/20/merge-async", P]]);
});

test("#2469 a predecessor that changes before the write drops the whole submission", async () => {
  const moved = [parent({ headRefOid: P2 }), child()];
  const { gh, lines, result } = await lander([parent(), child()], "on", stacked(), { fresh: moved });
  assert.deepEqual(submissions(gh), []);
  assert.deepEqual(result, { acted: [], failed: 0 });
  assert.ok(lines.some(line => /^#21: stack #1 submission dropped/.test(line)));
  // A label arriving on the parent between the evidence reads and the final snapshot also stops it.
  const late = await lander([parent(), child()], "on", stacked(), { fresh: [parent({ labels: ["priority:P1", "hold"] }), child()] });
  assert.deepEqual(submissions(late.gh), []);
  // A layer joining the stack during the evidence reads changes the membership at the final read.
  const grown = pr({ number: 22, id: "PR_22", headRefOid: "5".repeat(40), headRefName: "feat-c", baseRefName: "feat-b", stack: { id: "ST_1" }, stackEntry: { id: "SE_22" } });
  const joined = await lander([parent(), child()], "on", stacked(), { fresh: [parent(), child(), grown] });
  assert.deepEqual(submissions(joined.gh), []);
  assert.ok(joined.lines.includes("#21: stack #1 submission dropped (stack membership changed)"));
});

test("#2469 SHA-bound evidence is read again at the rebased heads", async () => {
  // The parent is pushed and the child rebased onto it after the first reads.
  const rebased = [parent({ headRefOid: P2 }), child({ headRefOid: C2 })];
  assert.deepEqual(submissions((await lander([parent(), child()], "on", stacked(), { fresh: rebased })).gh), []);
  // The old child head's gate success does not carry over: without a trusted gate at C2 only the parent lands.
  const pending = await lander(rebased, "on", stacked(), { statuses: { [C]: [TRUSTED_GATE], [C2]: [] } });
  assert.deepEqual(submissions(pending.gh), [["/pulls/20/merge-async", P2]]);
  assert.ok(pending.lines.includes("#21: none (modelplan-gates missing trusted success)"));
  const ready = await lander(rebased, "on", stacked());
  assert.deepEqual(submissions(ready.gh), [["/pulls/21/merge-async", C2]]);
});

test("#2469 cascading ejection: a parent removed from the queue keeps both members out until a new head", async () => {
  const failedAt = (head) => [{ reason: "failed_checks", createdAt: new Date(NOW - 600_000).toISOString(), beforeCommit: { oid: head } }];
  for (const prs of [[parent({ removals: failedAt(P) }), child({ removals: failedAt(C) })], [parent({ removals: failedAt(P) }), child()]]) {
    const { gh, lines, result } = await lander(prs, "on", stacked());
    assert.deepEqual(submissions(gh), []);
    assert.equal(result.failed, 0);
    assert.ok(lines.some(line => /^#20: none \(merge queue checks failed at this head/.test(line)));
  }
  // The child's own ejection alone still lands the parent.
  const { gh } = await lander([parent(), child({ removals: failedAt(C) })], "on", stacked());
  assert.deepEqual(submissions(gh), [["/pulls/20/merge-async", P]]);
});

test("#2469 a queued bottom or a pending earlier request is never submitted twice", async () => {
  for (const prs of [[parent({ isInMergeQueue: true }), child()], [parent(armed), child()], [parent(), child(armed)]]) {
    const { gh } = await lander(prs, "on", stacked());
    assert.deepEqual(submissions(gh), [], JSON.stringify(prs.map(p => [p.number, p.isInMergeQueue, !!p.autoMergeRequest])));
  }
  // Both members already queued together by an earlier submission.
  const { gh } = await lander([parent({ isInMergeQueue: true }), child({ isInMergeQueue: true })], "on", stacked());
  assert.deepEqual(submissions(gh), []);
});

test("#2469 stacks stay untouched while their switch is off, and unresolved membership fails closed", async () => {
  for (const more of [{ AUTO_MERGE_STACKS: undefined }, { AUTO_MERGE_STACKS: "off" }, { AUTO_MERGE_STACKS: "yes" }, { RELEASE_FREEZE: "on" }]) {
    const { gh, lines } = await lander([parent(), child()], "on", stacked(more));
    assert.deepEqual(submissions(gh), [], JSON.stringify(more));
    assert.ok(!gh.calls.some(([kind, path]) => kind === "GET" && /^\/pulls\//.test(path)), JSON.stringify(more));
    assert.ok(lines.includes("#21: none (base is outside main)"), JSON.stringify(more));
  }
  const off = await lander([parent(), child()], "on", { GITHUB_EVENT_NAME: "schedule" });
  assert.ok(off.lines.includes("#20: none (stacked PR outside AUTO_MERGE_STACKS)"));
  // GitHub's stack API disagrees with the GraphQL membership, or names a stack on another trunk.
  for (const stacks of [[], [{ id: 1, number: 1, open: true, base: { ref: "release" }, pull_requests: [] }]]) {
    const { gh, result } = await lander([parent(), child()], "on", stacked(), { stacks });
    assert.deepEqual(submissions(gh), []);
    assert.equal(result.failed, 0);
  }
});

// ---- architecture review round 1 (answer 74) ----
test("#2471 a manual dispatch submits exactly the prefix that ends at the requested member", async () => {
  // Dispatching the parent never carries its eligible child along.
  const bottom = await lander([parent(), child()], "on", stacked({ PR: "20" }));
  assert.deepEqual(submissions(bottom.gh), [["/pulls/20/merge-async", P]]);
  assert.ok(bottom.lines.includes("#20: stack #1 submits #20"));
  // Dispatching the child submits both members at the child's head.
  const both = await lander([parent(), child()], "on", stacked({ PR: "21" }));
  assert.deepEqual(submissions(both.gh), [["/pulls/21/merge-async", C]]);
  // An ineligible child is never replaced by a parent-only submission.
  for (const failed of [child({ contexts: [gate("FAILURE")] }), child({ labels: ["priority:P1", "hold"] })]) {
    const { gh, lines, result } = await lander([parent(), failed], "on", stacked({ PR: "21" }));
    assert.deepEqual(submissions(gh), []);
    assert.deepEqual(result, { acted: [], failed: 0 });
    assert.ok(lines.includes("#21: stack #1 submission dropped (a dispatch submits only the prefix ending at #21)"));
  }
  // The child alone outside the stack canary cannot be submitted either.
  const outside = await lander([parent(), child()], "on", stacked({ PR: "21", AUTO_MERGE_STACKS: "canary:20" }));
  assert.deepEqual(submissions(outside.gh), []);
});

test("#2471 a P0 parent lands alone past an independent P1 while its P2 child waits", async () => {
  const set = [parent({ labels: ["priority:P0"] }), child({ labels: ["priority:P2"] }), pr({ number: 7, id: "PR_7", labels: ["priority:P1"] })];
  const { gh, lines, result } = await lander(set, "on", stacked());
  assert.deepEqual(submissions(gh), [["/pulls/20/merge-async", P]]);
  assert.deepEqual(result.acted.map(a => [a.number, a.members]), [[20, [20]]]);
  assert.ok(lines.includes("#20: stack #1 submits #20"));
  assert.ok(lines.includes("#21: none (waits-for-higher-priority)"));
  assert.ok(lines.includes("#7: action dropped on fresh read (higher priority eligible head first)"));
  // Once the parent is queued, the P1 goes next; the child keeps waiting for it.
  const next = await lander([set[0], set[1], set[2]].map(p => p.number === 20 ? parent({ labels: ["priority:P0"], isInMergeQueue: true }) : p), "on", stacked());
  assert.deepEqual(submissions(next.gh), [["/pulls/7/merge-async", H]]);
  // A P2 parent under a P0 child presses others only as P2: the independent P1 is not held by the stack.
  const inverted = await lander([parent({ labels: ["priority:P2"] }), child({ labels: ["priority:P0"] }), set[2]], "on", stacked());
  assert.deepEqual(submissions(inverted.gh), [["/pulls/7/merge-async", H]]);
  assert.ok(inverted.lines.includes("#20: none (waits-for-higher-priority)"));
});

// ---- architecture review round 2 (answer 75) ----
test("#2471 a manually dispatched P2 does not pass an eligible independent P0 stack", async () => {
  const set = [parent({ labels: ["priority:P0"] }), child({ labels: ["priority:P0"] }), pr({ number: 7, id: "PR_7", labels: ["priority:P2"] })];
  for (const more of [{ PR: "7" }, { PR: "7", FORCE: "true" }]) {
    const { gh, lines, result } = await lander(set, "on", stacked(more));
    assert.deepEqual(submissions(gh), [], JSON.stringify(more));
    assert.deepEqual(result.acted, [], JSON.stringify(more));
    assert.ok(lines.includes("#7: action dropped on fresh read (waits-for-higher-priority)"), JSON.stringify(more));
  }
  // The dispatch still restricts the mutation to its own target: the P0 stack is not submitted by it.
  const alone = await lander([parent(), child(), pr({ number: 7, id: "PR_7", labels: ["priority:P2"] })], "on", stacked({ PR: "20" }));
  assert.deepEqual(submissions(alone.gh), [["/pulls/20/merge-async", P]]);
});

// ---- automatic review at 162c2f669 ----
test("#2471 a ready PR with an earlier auto-merge request still holds lower priorities back", async () => {
  const low = pr({ number: 7, id: "PR_7", labels: ["priority:P2"] });
  const held = "#7: action dropped on fresh read (waits-for-higher-priority)";
  // Listed by "on", outside a canary, and outside a dispatch: the armed P1 is neither resubmitted nor passed.
  for (const [sw, more] of [["on", {}], ["canary:7", {}], ["on", { PR: "7" }], ["on", { PR: "7", FORCE: "true" }]]) {
    const { gh, lines, result } = await lander([low, pr({ number: 8, ...armed })], sw, more);
    assert.deepEqual(writes(gh), [], `${sw} ${JSON.stringify(more)}`);
    assert.deepEqual(result, { acted: [], failed: 0 }, `${sw} ${JSON.stringify(more)}`);
    assert.ok(lines.includes(held), `${sw} ${JSON.stringify(more)}`);
  }
  // An armed ready stack parent presses the same way.
  const stack = await lander([low, parent(armed), child()], "on", stacked());
  assert.deepEqual(writes(stack.gh), []);
  assert.ok(stack.lines.includes(held));
  // An armed PR that is not ready, was removed from the queue by hand, conflicts, or is queued already holds nobody back.
  const manual = [{ createdAt: new Date(NOW - 60_000).toISOString(), reason: "manual", beforeCommit: { oid: H } }];
  for (const over of [{ contexts: [gate("FAILURE")] }, { labels: ["priority:P1", "hold"] }, { removals: manual }, { mergeable: "CONFLICTING" }, { isInMergeQueue: true }]) {
    const { gh } = await lander([low, pr({ number: 8, ...armed, ...over })], "canary:7");
    assert.deepEqual(submissions(gh), [["/pulls/7/merge-async", H]], JSON.stringify(over));
  }
});

test("#2471 an armed P2 or P3 loses its earlier request while a higher priority waits", async () => {
  const disarmed = gh => gh.calls.filter(([kind]) => kind === "DISARM").map(([, v]) => v.id);
  for (const label of ["priority:P2", "priority:P3"]) {
    const low = pr({ number: 7, id: "PR_7", labels: [label], ...armed });
    // The sweep submits the P1 and withdraws the lower request; a canary or a dispatch of the lower PR withdraws it too.
    const sweep = await lander([low, pr({ number: 8 })], "on");
    assert.deepEqual(disarmed(sweep.gh), ["PR_7"], label);
    assert.deepEqual(submissions(sweep.gh), [["/pulls/8/merge-async", H]], label);
    for (const [sw, more] of [["canary:7", {}], ["on", { PR: "7" }], ["on", { PR: "7", FORCE: "true" }]]) {
      const { gh, result } = await lander([low, pr({ number: 8 })], sw, more);
      assert.deepEqual(writes(gh).map(([kind, v]) => [kind, v.id]), [["DISARM", "PR_7"]], `${label} ${sw} ${JSON.stringify(more)}`);
      assert.deepEqual(result.acted.map(a => a.why), ["armed but waits-for-higher-priority"]);
    }
    // Nothing ready above it, or the higher PR already queued: the request stays.
    for (const higher of [pr({ number: 8, contexts: [gate("FAILURE")] }), pr({ number: 8, isInMergeQueue: true })])
      assert.deepEqual(writes((await lander([low, higher], "on")).gh), [], label);
    // A dispatch of the P1 does not touch the lower PR.
    assert.deepEqual(disarmed((await lander([low, pr({ number: 8 })], "on", { PR: "8" })).gh), [], label);
    // A request that is gone, or a head that moved, by the fresh read is left alone.
    for (const later of [{ autoMergeRequest: null }, { headRefOid: "e".repeat(40) }]) {
      const { gh } = await lander([low, pr({ number: 8 })], "canary:7", {}, { fresh: [pr({ number: 7, id: "PR_7", labels: [label], ...armed, ...later }), pr({ number: 8 })] });
      assert.deepEqual(writes(gh), [], JSON.stringify(later));
    }
  }
  // An armed P1 keeps its request under a waiting P0, as before.
  const p1 = await lander([pr({ number: 7, id: "PR_7", ...armed }), pr({ number: 8, labels: ["priority:P0"] })], "on");
  assert.deepEqual(disarmed(p1.gh), []);
  // The same withdrawal applies to an armed stack member, under another unit's pressure only.
  const p2 = { labels: ["priority:P2"] };
  const member = await lander([parent({ ...p2, ...armed }), child(p2), pr({ number: 8 })], "on", stacked());
  assert.deepEqual(disarmed(member.gh), ["PR_20"]);
  assert.deepEqual(submissions(member.gh), [["/pulls/8/merge-async", H]]);
  assert.deepEqual(writes((await lander([parent(), child({ ...p2, ...armed })], "on", stacked())).gh), []);
});

test("#2471 a stack withdrawal touches only members that both switches and the dispatch cover", async () => {
  const disarmed = gh => gh.calls.filter(([kind]) => kind === "DISARM").map(([, v]) => v.id);
  const set = [parent(), child({ labels: ["priority:P1", "hold"], ...armed })];
  // Outside the dispatch, the stack switch or the lander switch the armed, held child keeps its request, and the
  // pending request still stops a submission of the parent.
  for (const [sw, more] of [["on", { PR: "20" }], ["on", { AUTO_MERGE_STACKS: "canary:20" }], ["canary:20", {}]]) {
    const { gh, result } = await lander(set, sw, stacked(more));
    assert.deepEqual(writes(gh), [], `${sw} ${JSON.stringify(more)}`);
    assert.deepEqual(result, { acted: [], failed: 0 }, `${sw} ${JSON.stringify(more)}`);
  }
  for (const more of [{}, { PR: "21" }, { AUTO_MERGE_STACKS: "canary:20,21" }]) {
    const { gh } = await lander(set, "on", stacked(more));
    assert.deepEqual(disarmed(gh), ["PR_21"], JSON.stringify(more));
    assert.deepEqual(submissions(gh), [], JSON.stringify(more));
  }
});

test("#2471 a stack whose parent the stack switch excludes does not press another stack", async () => {
  const p0 = { labels: ["priority:P0"] };
  const D = "6".repeat(40), E = "7".repeat(40);
  const other = [parent({ number: 30, id: "PR_30", headRefOid: D, headRefName: "feat-x", stack: { id: "ST_2" } }),
    child({ number: 31, id: "PR_31", headRefOid: E, headRefName: "feat-y", baseRefName: "feat-x", stack: { id: "ST_2" } })];
  const set = [parent(p0), child(p0), ...other];
  const layer = (number, members) => ({ id: number, number, open: true, base: { ref: "main" }, pull_requests: members.map(p => restPull(p, set)) });
  const sweep = async (selector) => {
    const gh = fakeGh(set);
    const { get, pages } = gh;
    gh.get = async path => {
      const pull = await get(path);
      return /^\/pulls\/3[01]$/.test(path) ? { ...pull, stack: { number: 2 } } : pull;
    };
    gh.pages = async path => {
      const stack = /^\/stacks\?pull_request=(\d+)$/.exec(path);
      if (stack) return { complete: true, items: [Number(stack[1]) < 30 ? layer(1, set.slice(0, 2)) : layer(2, other)] };
      const page = await pages(path);
      return path === "/pulls?state=open" ? { ...page, items: page.items.map(p => p.number >= 30 ? { ...p, stack: { number: 2 } } : p) } : page;
    };
    await run(env("on", stacked({ AUTO_MERGE_STACKS: selector })), { gh, now: NOW, out: quiet });
    return submissions(gh);
  };
  assert.deepEqual(await sweep("canary:21,30,31"), [["/pulls/31/merge-async", E]]);
  // With its parent covered, the P0 stack goes first.
  assert.deepEqual(await sweep("canary:20,21,30,31"), [["/pulls/21/merge-async", C]]);
});

test("#2471 an eligible P0 stack outside the lander canary holds a P2 inside it back", async () => {
  const p0 = { labels: ["priority:P0"] };
  const low = pr({ number: 7, id: "PR_7", labels: ["priority:P2"] });
  // The canary covers no member, or only the child, which can never be submitted without its parent.
  for (const sw of ["canary:7", "canary:7,21"]) {
    const { gh, lines, result } = await lander([low, parent(p0), child(p0)], sw, stacked());
    assert.deepEqual(writes(gh), [], sw);
    assert.deepEqual(result, { acted: [], failed: 0 }, sw);
    assert.ok(lines.includes("#7: action dropped on fresh read (waits-for-higher-priority)"), sw);
  }
  // The selector still limits the write: with only the parent in the canary, the parent lands alone.
  const bottom = await lander([low, parent(p0), child(p0)], "canary:7,20", stacked());
  assert.deepEqual(submissions(bottom.gh), [["/pulls/20/merge-async", P]]);
  // A stack that cannot land (held parent), or that the stack switch does not cover, holds nobody back.
  for (const [bottomPr, more] of [[parent({ labels: ["priority:P0", "hold"] }), {}], [parent(p0), { AUTO_MERGE_STACKS: "off" }]]) {
    const { gh } = await lander([low, bottomPr, child(p0)], "canary:7", stacked(more));
    assert.deepEqual(submissions(gh), [["/pulls/7/merge-async", H]], JSON.stringify(more));
  }
});

test("#2471 a child approval counts for its parent only when GitHub's compare API verifies the exact SHA pair", async () => {
  const diverged = { status: "diverged", ahead_by: 1, behind_by: 1 };
  const compares = gh => gh.calls.filter(([kind, path]) => kind === "GET" && path.startsWith("/compare/")).map(([, path]) => path);
  // The parent went P -> P2 -> P again; the child's trusted success is newer than every parent status but was approved on
  // P2, so its head does not contain P. Timestamps would accept it; the ancestry pair does not.
  const at = (state, created_at) => ({ ...TRUSTED_GATE, state, created_at });
  const statuses = { [P]: [at("success", "2026-12-04T11:00:00Z")], [C]: [at("success", "2026-12-04T11:40:00Z")] };
  const back = await lander([parent(), child()], "on", stacked(), { statuses, compare: { [`${P}...${C}`]: diverged } });
  assert.deepEqual(submissions(back.gh), [["/pulls/20/merge-async", P]]);
  assert.ok(back.lines.includes("#21: none (head is not verified to contain the current head of parent #20)"));
  for (const verdict of [{ status: "identical", ahead_by: 0, behind_by: 0 }, { status: "behind", ahead_by: 0, behind_by: 1 }]) {
    const { gh } = await lander([parent(), child()], "on", stacked(), { compare: { [`${P}...${C}`]: verdict } });
    assert.deepEqual(submissions(gh), [["/pulls/20/merge-async", P]], verdict.status);
  }
  // A verified pair lands both; the immutable pair is asked once although it is checked again right before the write.
  const verified = await lander([parent(), child()], "on", stacked(), { statuses });
  assert.deepEqual(submissions(verified.gh), [["/pulls/21/merge-async", C]]);
  assert.deepEqual(compares(verified.gh), [`/compare/${P}...${C}?per_page=1`]);
  // No compare read without a trusted child success, and an unreadable compare fails closed.
  const untrusted = await lander([parent(), child()], "on", stacked(), { statuses: { [C]: [{ ...TRUSTED_GATE, creator: { login: "x", id: 1 } }] } });
  assert.deepEqual(compares(untrusted.gh), []);
  const broken = fakeGh([parent(), child()]);
  const get = broken.get;
  broken.get = async path => path.startsWith("/compare/") ? Promise.reject(new Error("HTTP 502")) : get(path);
  const result = await run(env("on", stacked()), { gh: broken, now: NOW, out: quiet });
  assert.deepEqual(submissions(broken), []);
  assert.ok(result.failed >= 1);
});

test("#2471 unarmed drafts and queued entries are skipped from the cheap listing", async () => {
  const set = [pr({ number: 11, isDraft: true }), pr({ number: 14, isInMergeQueue: true }), pr({ number: 12, id: "PR_12", isDraft: true, ...armed })];
  const { gh, lines, result } = await lander(set, "on");
  assert.deepEqual(gh.calls.filter(([kind]) => kind === "CANDIDATE").map(([, n]) => n), [12]);
  assert.deepEqual(gh.calls.filter(([kind, path]) => kind === "PAGES" && /statuses$/.test(path)).length, 2);
  assert.deepEqual(result.acted.map(a => [a.number, a.action]), [[12, "disarm"]]);
  assert.ok(lines.includes("#11: none (draft)") && lines.includes("#14: none (in the merge queue)"));
  assert.ok(!gh.calls.some(([kind]) => kind === "PRIORITIES"));
});

test("#2471 at most twenty candidates are evaluated per run, priority-first with rotation; withdrawals are never deferred", async () => {
  const high = [130, 131, 132].map(number => pr({ number, id: `PR_${number}`, headRefOid: number.toString(16).padStart(40, "0"), labels: ["priority:P0"] }));
  const low = Array.from({ length: 25 }, (_, i) => pr({ number: 100 + i, headRefOid: (100 + i).toString(16).padStart(40, "0"), labels: ["priority:P3"] }));
  const withdrawn = pr({ number: 99, id: "PR_99", ...armed, headRefOid: "9".repeat(40), labels: ["priority:P3"], contexts: [gate("PENDING")] });
  const evaluated = async now => {
    const gh = fakeGh([...low, ...high, withdrawn]);
    const lines = [];
    const result = await run(env("on"), { gh, now, out: line => lines.push(line) });
    return { gh, lines, result, read: gh.calls.filter(([kind]) => kind === "CANDIDATE").map(([, n]) => n) };
  };
  const check = ({ read, lines }) => {
    // Twenty evaluations, plus the withdrawal when the budget was spent before it came up.
    assert.ok(read.includes(99));
    assert.ok(read.length === 20 || (read.length === 21 && read.at(-1) === 99), JSON.stringify(read));
    assert.equal(lines.filter(line => / deferred to a later run \(evaluation budget 20\)$/.test(line)).length, 29 - read.length);
  };
  const first = await evaluated(NOW);
  check(first);
  assert.deepEqual(first.read.slice(0, 3), [130, 131, 132]);
  assert.deepEqual(first.result.acted.map(a => [a.number, a.action]), [[130, "submitted"], [131, "submitted"], [132, "submitted"], [99, "disarm"]]);
  // The next reconciliation starts the cut tier elsewhere; over a few runs every P3 is evaluated.
  const seen = new Set(first.read);
  let previous = first.read;
  for (let turn = 1; turn <= 9; turn++) {
    const next = await evaluated(NOW + turn * 5 * 60 * 1000);
    check(next);
    assert.notDeepEqual(next.read, previous);
    next.read.forEach(n => seen.add(n));
    previous = next.read;
  }
  assert.ok(low.every(p => seen.has(p.number)));
});

test("#2471 rotation starves no candidate: a tier of 20 behind five higher evaluations is covered within bounded sweeps", async () => {
  const high = Array.from({ length: 5 }, (_, i) => pr({ number: 200 + i, id: `PR_${200 + i}`, headRefOid: (200 + i).toString(16).padStart(40, "0"), labels: ["priority:P0"] }));
  const tier = Array.from({ length: 20 }, (_, i) => pr({ number: 100 + i, id: `PR_${100 + i}`, headRefOid: (100 + i).toString(16).padStart(40, "0"), labels: ["priority:P3"] }));
  const sweeps = 40;
  const lastSeen = new Map(tier.map(p => [p.number, -1]));
  let longestWait = 0;
  for (let turn = 0; turn < sweeps; turn++) {
    const gh = fakeGh([...high, ...tier]);
    await run(env("on"), { gh, now: NOW + turn * 5 * 60 * 1000, out: quiet });
    const read = gh.calls.filter(([kind]) => kind === "CANDIDATE").map(([, n]) => n);
    assert.equal(read.length, 20);
    assert.deepEqual(read.slice(0, 5), high.map(p => p.number));
    for (const n of read.slice(5)) lastSeen.set(n, turn);
    for (const [, seen] of lastSeen) longestWait = Math.max(longestWait, turn - seen);
  }
  // Fifteen of twenty fit per sweep; moving one position per sweep defers each candidate for at most five sweeps in a row.
  assert.ok(longestWait <= 6, `longest wait ${longestWait} sweeps`);
  assert.ok([...lastSeen.values()].every(seen => seen >= sweeps - 6));
});

test("#2553 every automatic event reconciles every open PR; nothing in the environment narrows it", async () => {
  const set = [pr({ number: 7 }), pr({ number: 8, headRefOid: H2 })];
  for (const event of ["status", "workflow_run", "schedule"]) {
    for (const stray of [{}, { WAKE_HEAD: H2 }, { WAKE_HEAD: "abc", WAKE_RUN_EVENT: "pull_request_review", WAKE_BRANCH: "gone" }]) {
      const { gh, lines, result } = await lander(set, "on", { GITHUB_EVENT_NAME: event, ...stray });
      assert.deepEqual(submissions(gh), [["/pulls/7/merge-async", H], ["/pulls/8/merge-async", H2]]);
      assert.equal(result.failed, 0);
      assert.equal(lines.at(-1), "LANDER_SWEEP completed");
    }
  }
  const held = await lander([pr({ number: 7 }), pr({ number: 8, headRefOid: H2, labels: ["priority:P2"] })], "on", { GITHUB_EVENT_NAME: "status" });
  assert.deepEqual(submissions(held.gh), [["/pulls/7/merge-async", H]]);
  // A dispatch is no sweep and stays with its PR.
  const one = await lander(set, "on", { GITHUB_EVENT_NAME: "workflow_dispatch", PR: "8" });
  assert.deepEqual(submissions(one.gh), [["/pulls/8/merge-async", H2]]);
  assert.ok(!one.lines.includes("LANDER_SWEEP completed"));
});

// ---- wakes when the last blocker clears (#2499) ----
// Delivers one webhook event the way GitHub does: the live job condition, then arm.mjs, which gets nothing from the event.
const LANDER = parseWorkflowYaml(fs.readFileSync(new URL(`../../${AUTO_MERGE_PATH}`, import.meta.url), "utf8")).doc;
function expression(source, github) {
  const contains = (list, value) => list.includes(value);
  // A missing property reads as empty in an Actions expression.
  const optional = source.trim().slice(3, -2).replace(/\.(?=[a-z_])/g, "?.");
  const format = (text, value) => text.replace("{0}", value);
  return new Function("github", "vars", "contains", "fromJSON", "format", `return (${optional});`)(github, { AUTO_MERGE_ON_APPROVAL: "on" }, contains, JSON.parse, format);
}
async function deliver(event_name, event, gh, more = {}) {
  const github = { repository: REPO, ref: "refs/heads/main", event_name, event };
  if (!expression(LANDER.jobs.arm.if, github)) return null;
  const lines = [];
  const result = await run(env("on", { GITHUB_EVENT_NAME: event_name, ...more }), { gh, now: NOW, out: line => lines.push(line) });
  return { result, lines, gh };
}
const reviewRun = (head_sha, over = {}) => ({ action: "completed", workflow_run: { name: "merge-gates probe", event: "pull_request_review",
  conclusion: "success", head_sha, head_branch: "branch-7", head_repository: { full_name: REPO }, ...over } });
// The probe run of a PR event (ready_for_review, a removed label); null when the live probe condition starts no job for it.
const PROBE = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/merge-gates-probe.yml", import.meta.url), "utf8")).doc;
const prRun = (action, head_sha, label, over = {}) => expression(PROBE.jobs.probe.if, { event_name: "pull_request",
  event: { action, ...(label ? { label: { name: label } } : {}) } }) ? reviewRun(head_sha, { event: "pull_request", ...over }) : null;
const approval = (commit_id, state = "APPROVED") => ({ state, commit_id });
const H2417 = "0a1db18dd0c624f41f0dbc52749837ae0bb768b3", H2478 = "bd00a107c373e0ffb22631c4138cd9f893e06e8d";

test("D914 #2499 replay #2417: the hold comes off a green, approved head and the PR is submitted", async () => {
  const held = pr({ number: 2417, headRefOid: H2417, labels: ["priority:P1", "priority-pin", "hold"] });
  const free = pr({ number: 2417, headRefOid: H2417, labels: ["priority:P1", "priority-pin"] });
  // The last check completion found the hold, and nothing reported afterwards.
  const before = await deliver("status", { context: "modelplan-gates", sha: H2417 }, fakeGh([held]));
  assert.deepEqual(writes(before.gh), []);
  const after = await deliver("workflow_run", prRun("unlabeled", H2417, "hold"), fakeGh([free]));
  assert.deepEqual(submissions(after.gh), [["/pulls/2417/merge-async", H2417]]);
  assert.equal(after.result.failed, 0);
});

test("D914 #2499 replay #2478: the approval of a green head submits the PR while the gate status is unchanged", async () => {
  const green = pr({ number: 2478, headRefOid: H2478, labels: ["priority:P2", "priority-pin"] });
  const { gh, result } = await deliver("workflow_run", reviewRun(H2478, { head_branch: "branch-2478" }), fakeGh([green], { reviews: { 2478: [approval(H2478)] } }));
  assert.deepEqual(submissions(gh), [["/pulls/2478/merge-async", H2478]]);
  assert.equal(result.failed, 0);
});

test("#2499 ready_for_review and the removal of every landing blocker submit a green head", async () => {
  const wakes = [["ready_for_review"], ...LANDING_BLOCKERS.map(label => ["unlabeled", label])];
  assert.equal(wakes.length, 3);
  for (const [action, label] of wakes) {
    const { gh } = await deliver("workflow_run", prRun(action, H, label), fakeGh([pr()]));
    assert.deepEqual(submissions(gh), [["/pulls/7/merge-async", H]], label ?? action);
  }
  // Each listed label really blocks.
  for (const label of LANDING_BLOCKERS) assert.deepEqual(writes((await lander([pr({ labels: ["priority:P1", label] })], "on")).gh), [], label);
});

test("#2499 other labels and actions, forks and other probe runs start no job", async () => {
  const none = async (name, event) => assert.equal(await deliver(name, event, fakeGh([pr()])), null, JSON.stringify(event));
  assert.equal(prRun("unlabeled", H, "priority:P1"), null);
  for (const conclusion of ["skipped", "cancelled", "failure"]) await none("workflow_run", prRun("unlabeled", H, "hold", { conclusion }));
  await none("workflow_run", prRun("ready_for_review", H, undefined, { head_repository: { full_name: "someone/modelplan" } }));
  await none("workflow_run", reviewRun(H, { conclusion: "skipped" }));
  await none("workflow_run", reviewRun(H, { event: "issue_comment" }));
  await none("workflow_run", reviewRun(H, { name: "ci" }));
  await none("workflow_run", reviewRun(H, { head_repository: { full_name: "someone/modelplan" } }));
  // A fork's PR that reached the script would still be refused by the trust rule.
  const fork = await lander([pr({ isCrossRepository: true, headRepository: { nameWithOwner: "someone/modelplan" } })], "on",
    { GITHUB_EVENT_NAME: "workflow_run" });
  assert.deepEqual(writes(fork.gh), []);
});

test("#2553 a stale event acts on the live head only, at the state that was judged", async () => {
  // The head moved from H to H2 after the event. What the event says about H, a review included, is never read.
  const moved = pr({ headRefOid: H2 });
  for (const event of [["workflow_run", prRun("unlabeled", H, "hold")], ["workflow_run", prRun("ready_for_review", H)], ["workflow_run", reviewRun(H)], ["status", { context: "modelplan-gates", sha: H }]]) {
    const live = await deliver(...event, fakeGh([moved]));
    assert.deepEqual(submissions(live.gh), [["/pulls/7/merge-async", H2]]);
    assert.ok(!live.gh.calls.some(([, path]) => String(path).includes("/reviews")), "no review is read as evidence");
    for (const over of [{ contexts: [gate("PENDING")] }, { reviewDecision: "REVIEW_REQUIRED" }]) {
      assert.deepEqual(writes((await deliver(...event, fakeGh([{ ...pr({ headRefOid: H2, ...over }) }]))).gh), [], JSON.stringify(over));
    }
    // A push between the judgement and the submission drops it.
    assert.deepEqual(writes((await deliver(...event, fakeGh([pr()], { fresh: [moved] }))).gh), []);
  }
});

test("#2499 a wake on a red, pending, still-held or draft head submits nothing", async () => {
  for (const over of [{ contexts: [gate("FAILURE")] }, { contexts: [gate("PENDING")] }, { contexts: [] }, { labels: ["priority:P1", "hold"] },
    { labels: ["priority:P1", "overlap"] }, { isDraft: true }, { reviewDecision: "CHANGES_REQUESTED" }]) {
    for (const event of [["workflow_run", prRun("unlabeled", H, "hold")], ["workflow_run", prRun("ready_for_review", H)], ["workflow_run", reviewRun(H)]]) {
      const { gh, result } = await deliver(...event, fakeGh([pr(over)], { reviews: { 7: [approval(H)] } }));
      assert.deepEqual([writes(gh), result], [[], { acted: [], failed: 0 }], JSON.stringify(over));
    }
  }
});

test("#2553 one PR's approval is no evidence for another PR, at the same head or of the same branch", async () => {
  // #7 was reviewed; #8 has the same head and still needs a review of its own.
  const needs = { reviewDecision: "REVIEW_REQUIRED" }, has = { reviewDecision: "APPROVED" };
  const twins = [pr({ number: 7, headRefName: "one", ...has }), pr({ number: 8, headRefName: "one", ...needs })];
  const both = await deliver("workflow_run", reviewRun(H, { head_branch: "one" }), fakeGh(twins, { reviews: { 7: [approval(H)] } }));
  assert.deepEqual(submissions(both.gh), [["/pulls/7/merge-async", H]]);
  // #7 was closed and #8 opened from its branch: #7's delayed approval submits nothing.
  const reopened = [{ ...twins[0], state: "CLOSED" }, twins[1]];
  const foreign = await deliver("workflow_run", reviewRun(H, { head_branch: "one" }), fakeGh(reopened, { reviews: { 7: [approval(H)] } }));
  assert.deepEqual(writes(foreign.gh), []);
  // The intended change from #2521: when GitHub asks #8 for no review, #8 lands on its own state, as in every scheduled run.
  const own = [reopened[0], { ...twins[1], reviewDecision: null }];
  for (const event of [["workflow_run", reviewRun(H, { head_branch: "one" })], ["schedule", {}]])
    assert.deepEqual(submissions((await deliver(...event, fakeGh(own, { reviews: { 7: [approval(H)] } }))).gh), [["/pulls/8/merge-async", H]]);
});

test("#2499 duplicate wakes submit once", async () => {
  const queued = [pr({ isInMergeQueue: true })];
  const gh = fakeGh([pr()], { afterPut: queued, reviews: { 7: [approval(H)] } });
  for (const event of [["workflow_run", prRun("ready_for_review", H)], ["workflow_run", prRun("unlabeled", H, "hold")], ["workflow_run", reviewRun(H)], ["workflow_run", reviewRun(H)]])
    assert.equal((await deliver(...event, gh)).result.failed, 0);
  assert.deepEqual(submissions(gh), [["/pulls/7/merge-async", H]]);
});

test("#2553 an event run keeps global priority and the withdrawal of lower requests", async () => {
  const event = ["workflow_run", reviewRun(H2, { head_branch: "branch-8" })];
  const waits = await deliver(...event, fakeGh([pr({ number: 7 }), pr({ number: 8, headRefOid: H2, labels: ["priority:P2"] })]));
  assert.deepEqual([submissions(waits.gh), waits.result.failed], [[["/pulls/7/merge-async", H]], 0]);
  assert.ok(waits.lines.includes("#8: action dropped on fresh read (waits-for-higher-priority)"));
  const low = pr({ number: 7, id: "PR_7", labels: ["priority:P2"], ...armed });
  const first = await deliver(...event, fakeGh([low, pr({ number: 8, headRefOid: H2 })]));
  assert.deepEqual([disarms(first.gh), submissions(first.gh)], [["PR_7"], [["/pulls/8/merge-async", H2]]]);
});

test("#2521 a higher priority held again before the final read withdraws no other request, on every path", async () => {
  const low = pr({ number: 7, id: "PR_7", labels: ["priority:P2"], ...armed });
  const target = pr({ number: 8, headRefOid: H2 });
  const reviews = { 8: [approval(H2)] };
  // The hold comes back after the collection, before the first fresh read of a write.
  const paths = [
    ["PR event", gh => deliver("workflow_run", prRun("unlabeled", H2, "hold"), gh)],
    ["approval", gh => deliver("workflow_run", reviewRun(H2, { head_branch: "branch-8" }), gh)],
    ["gate status", gh => deliver("status", { context: "modelplan-gates", sha: H2 }, gh)],
    ["schedule", gh => run(env("on", { GITHUB_EVENT_NAME: "schedule" }), { gh, now: NOW, out: quiet }).then(() => ({ gh }))],
    ["dispatch", gh => run(env("on", { GITHUB_EVENT_NAME: "workflow_dispatch", PR: "7" }), { gh, now: NOW, out: quiet }).then(() => ({ gh }))],
  ];
  for (const [name, wake] of paths) {
    for (const back of [{ labels: ["priority:P1", "hold"] }, { isDraft: true }, { contexts: [gate("PENDING")] }]) {
      const { gh } = await wake(fakeGh([low, target], { reviews, fresh: [low, pr({ number: 8, headRefOid: H2, ...back })] }));
      assert.deepEqual([disarms(gh), submissions(gh)], [[], []], `${name} ${JSON.stringify(back)}`);
    }
    // Still ready on the fresh read: the request is withdrawn as before.
    const { gh } = await wake(fakeGh([low, target], { reviews }));
    assert.deepEqual(disarms(gh), ["PR_7"], name);
    // An unreadable fresh read of the higher priority withdraws nothing.
    const unread = fakeGh([low, target], { reviews });
    const { graphql } = unread;
    let reads = 0;
    unread.graphql = (q, v, o) => q.includes("query Candidate") && v.number === 8 && ++reads > 1 ? Promise.reject(new Error("HTTP 502")) : graphql(q, v, o);
    await wake(unread);
    assert.deepEqual(disarms(unread), [], `${name} unreadable`);
  }
  // A P1 stack woken at its child: the parent is held again, so the stack no longer presses, and a stack member's
  // own request below a held parent is not withdrawn for a priority that no longer presses either.
  const stack = await deliver("workflow_run", prRun("unlabeled", C, "hold"),
    fakeGh([parent(), child(), low], { fresh: [parent({ labels: ["priority:P1", "hold"] }), child(), low] }), { AUTO_MERGE_STACKS: "on" });
  assert.deepEqual([disarms(stack.gh), submissions(stack.gh)], [[], []]);
  assert.ok(stack.lines.includes("#7: withdrawal dropped (no higher priority is ready on a fresh read)"), stack.lines.join("\n"));
  const p2 = { labels: ["priority:P2"] };
  const members = [parent(p2), child({ ...p2, id: "PR_21", ...armed })];
  const pressed = await run(env("on", stacked()), { gh: fakeGh([...members, target], { fresh: [...members, pr({ number: 8, headRefOid: H2, isDraft: true })] }), now: NOW, out: quiet });
  assert.deepEqual(pressed.acted.filter(a => a.action === "disarm"), []);
});

test("#2521 a withdrawal needs a higher priority that was itself read again, not another one from the collection", async () => {
  const low = pr({ number: 7, id: "PR_7", labels: ["priority:P2"], ...armed });
  const high = (number, over = {}) => pr({ number, headRefOid: sha(number), ...over });
  const held = { labels: ["priority:P1", "hold"] };
  for (const more of [{ GITHUB_EVENT_NAME: "schedule" }, { GITHUB_EVENT_NAME: "workflow_dispatch", PR: "7" }]) {
    // Both P1s are ready at the collection. After it, both are held again, or only one of them, in either order.
    for (const [eight, nine, withdrawn] of [[held, held, []], [held, {}, ["PR_7"]], [{}, held, ["PR_7"]]]) {
      const { gh, lines } = await lander([low, high(8), high(9)], "on", more, { fresh: [low, high(8, eight), high(9, nine)] });
      assert.deepEqual(disarms(gh), withdrawn, `${JSON.stringify([more, eight, nine])} ${lines.join("\n")}`);
    }
  }
});

test("#2553 a head that moves after the listing is judged and submitted as what it is, never as the old one", async () => {
  const on = { AUTO_MERGE_STACKS: "on" };
  const event = ["status", { context: "modelplan-gates", sha: H }];
  for (const [over, expected] of [[{}, [["/pulls/7/merge-async", H2]]], [{ contexts: [gate("PENDING")] }, []]]) {
    const { gh, result } = await deliver(...event, fakeGh([pr()], { atCandidate: [pr({ headRefOid: H2, ...over })] }));
    assert.deepEqual([submissions(gh), result.failed], [expected, 0]);
  }
  // A stack member that moves during its evaluation stops the submission.
  for (const fresh of [[parent(), child({ headRefOid: C2 })], [parent({ headRefOid: P2 }), child()]]) {
    const { gh, result } = await deliver(...event, fakeGh([parent(), child()], { fresh }), on);
    assert.deepEqual([submissions(gh), result.failed], [[], 0]);
  }
});

test("#2553 an event run submits each stack's ready prefix under global priority", async () => {
  const on = { AUTO_MERGE_STACKS: "on" };
  const other = pr({ number: 7 });
  const red = { contexts: [gate("FAILURE")] };
  const p2 = { labels: ["priority:P2"] };
  const p0 = { labels: ["priority:P0"] };
  const stackTop = ["/pulls/21/merge-async", C], bottom = ["/pulls/20/merge-async", P], single = ["/pulls/7/merge-async", H];
  for (const [name, set, expected] of [
    ["the child with the parent below it", [parent(), child()], [stackTop]],
    ["the parent below a red child", [parent(), child(red)], [bottom]],
    ["no child of a red parent", [parent(red), child()], []],
    ["a P1 goes before a P2 stack", [other, parent(p2), child(p2)], [single]],
    ["a P0 stack goes before a P1", [other, parent(p0), child(p0)], [stackTop]],
    ["the same priority", [other, parent(), child()], [single, stackTop]],
  ]) {
    const { gh, result } = await deliver("workflow_run", reviewRun(P, { head_branch: "feat-a" }), fakeGh(set), on);
    assert.deepEqual([submissions(gh).sort(), disarms(gh), result.failed], [expected.sort(), [], 0], name);
  }
});

test("#2553 only a ready P1 withdraws lower requests, in a stack only with every member below it ready", async () => {
  const on = { AUTO_MERGE_STACKS: "on" };
  const red = { contexts: [gate("FAILURE")] };
  const low = pr({ number: 9, id: "PR_9", headRefOid: "c".repeat(40), labels: ["priority:P2"], ...armed });
  for (const [name, set, withdrawn, submitted] of [
    ["green child, red P1 parent", [parent(red), child(), low], [], []],
    ["red stack", [parent(red), child(red), low], [], []],
    ["ready parent, red child", [parent(), child(red), low], ["PR_9"], [["/pulls/20/merge-async", P]]],
    ["ready child and parent", [parent(), child(), low], ["PR_9"], [["/pulls/21/merge-async", C]]],
  ]) {
    const { gh, result } = await deliver("workflow_run", reviewRun(C, { head_branch: "feat-b" }), fakeGh(set), on);
    assert.deepEqual([disarms(gh), submissions(gh), result.failed], [withdrawn, submitted, 0], name);
  }
});

// ---- coalesced automatic runs (#2553) ----
// GitHub's concurrency, driven by the live workflow: a group has one holder; a waiting run is replaced by a newer one unless the
// group queues. The workflow's group is taken first, then the job condition decides, then the job's group. Hosted runners
// take `wait` before a job starts, which is when it reads live state.
const MIN = 60_000;
function landerRuns(events, { wait = () => MIN, work = 26_000 } = {}) {
  const groups = new Map(), timers = [], executed = [], replaced = [];
  const unfinished = new Set();
  let now = 0, most = 0;
  const enter = (name, queue, run, go) => {
    const group = groups.get(name) ?? { holder: null, line: [] };
    groups.set(name, group);
    if (!group.holder) { group.holder = run; go(); return; }
    if (queue !== "max") for (const { run: old } of group.line.splice(0)) { replaced.push(old); unfinished.delete(old); }
    group.line.push({ run, go });
  };
  const leave = name => {
    const group = groups.get(name), next = group.line.shift();
    group.holder = next?.run ?? null;
    next?.go();
  };
  const arrive = (event, run_id) => {
    const github = { repository: REPO, ref: "refs/heads/main", actor_id: "11829005", run_id, event_name: event.name, event: event.event ?? {} };
    const admitted = !!expression(LANDER.jobs.arm.if, github), run = { ...event, run_id };
    if (admitted && event.name !== "workflow_dispatch") unfinished.add(run);
    const outer = LANDER.concurrency ? expression(LANDER.concurrency.group, github) : `run-${run_id}`;
    const { group: inner, queue } = LANDER.jobs.arm.concurrency;
    enter(outer, LANDER.concurrency?.queue, run, () => {
      if (!admitted) { leave(outer); return; }
      enter(inner, queue, run, () => {
        run.start = now + wait(run);
        run.end = run.start + work;
        timers.push({ at: run.end, fire: () => { executed.push(run); unfinished.delete(run); leave(inner); leave(outer); } });
      });
    });
    most = Math.max(most, unfinished.size);
  };
  const arrivals = events.map((event, i) => ({ at: event.at, fire: () => arrive(event, i + 1) }));
  timers.push(...arrivals);
  while (timers.length) {
    timers.sort((a, b) => a.at - b.at);
    const next = timers.shift();
    now = next.at;
    next.fire();
  }
  return { executed, replaced, most };
}
const gateStatus = head => ({ name: "status", event: { context: "modelplan-gates", sha: head } });
const probeRun = event => ({ name: "workflow_run", event });
const names = runs => runs.map(run => run.tag);

test("#2553 100 events an hour with busy runners: at most two unfinished automatic runs, and no wake waits for a line", () => {
  // Three hours of status, CI, probe, unrelated and scheduled events, for different heads.
  const events = [];
  for (let i = 0; i < 300; i++) {
    const at = i * 36_000, head = sha(i % 17 + 1);
    const kind = i % 5;
    events.push({ at, tag: `e${i}`, ...(kind < 2 ? gateStatus(head)
      : kind === 2 ? probeRun(reviewRun(head, { name: "ci", event: "pull_request" }))
        : kind === 3 ? probeRun(reviewRun(head)) : gateStatus(head)) });
    events.push({ at: at + 1000, tag: `x${i}`, unrelated: true, ...(i % 2 ? { name: "status", event: { context: "mac-compile", sha: head } } : probeRun(reviewRun(head, { conclusion: "skipped" }))) });
    if (i % 8 === 0) events.push({ at: at + 2000, tag: `s${i}`, name: "schedule" });
  }
  // The measured waits for a hosted runner: one to six minutes.
  const waits = [1, 2, 6, 3, 1, 4, 6, 6, 2, 5].map(m => m * MIN);
  const { executed, replaced, most } = landerRuns(events, { wait: run => waits[run.run_id % waits.length] });
  assert.equal(most, 2);
  const automatic = events.filter(e => !e.unrelated);
  assert.equal(executed.length + replaced.length, automatic.length, "every admitted event ran or was replaced");
  assert.ok(![...executed, ...replaced].some(run => run.unrelated), "an event that starts no job neither runs nor is in the group");
  // A PR that turns green with an event is seen by the first run that starts after it.
  const latency = automatic.map(e => Math.min(...executed.filter(run => run.start >= e.at).map(run => run.end)) - e.at).sort((a, b) => a - b);
  assert.ok(latency.at(-1) <= 2 * (6 * MIN + 26_000), `worst ${latency.at(-1) / MIN} min`);
  assert.ok(latency[Math.floor(latency.length * 0.9)] <= 10 * MIN, `90 % within ${latency[Math.floor(latency.length * 0.9)] / MIN} min`);
  assert.ok(executed.length < 100, "far fewer runs than events");
});

test("#2553 a replaced approval still lands its PR, on its own evidence", async () => {
  const { executed, replaced } = landerRuns([{ at: 0, tag: "busy", ...gateStatus(sha(1)) }, { at: 1000, tag: "A approved", ...probeRun(reviewRun(H)) },
    { at: 2000, tag: "B done", ...probeRun(reviewRun(H2, { name: "ci", event: "pull_request" })) }]);
  assert.deepEqual([names(executed), names(replaced)], [["busy", "B done"], ["A approved"]]);
  const survivor = executed.at(-1);
  const approved = { reviewDecision: "APPROVED" }, needs = { reviewDecision: "REVIEW_REQUIRED" };
  for (const [name, set, expected] of [
    ["A is approved, B needs its own review", [pr(approved), pr({ number: 8, headRefOid: H2, ...needs })], [["/pulls/7/merge-async", H]]],
    ["B at A's head needs its own review", [pr(approved), pr({ number: 8, ...needs })], [["/pulls/7/merge-async", H]]],
    ["A was closed", [pr({ ...approved, state: "CLOSED" }), pr({ number: 8, ...needs })], []],
    ["A was pushed: GitHub asks for a new review", [pr({ headRefOid: sha(9), ...needs })], []],
  ]) assert.deepEqual(submissions((await deliver(survivor.name, survivor.event, fakeGh(set, { reviews: { 7: [approval(H)] } }))).gh), expected, name);
});

test("#2553 a replaced hold release: an old green neither lands nor withdraws, the green after the release lands", async () => {
  const released = history([unheld()]);
  const p2 = pr({ number: 8, id: "PR_8", headRefOid: H2, labels: ["priority:P2"], ...armed });
  const { executed, replaced } = landerRuns([{ at: 0, tag: "busy", ...gateStatus(sha(1)) }, { at: 1000, tag: "released", ...probeRun(prRun("unlabeled", H, "hold")) },
    { at: 2000, tag: "other", ...gateStatus(sha(2)) }, { at: 10 * MIN, tag: "gate after release", ...gateStatus(H) }]);
  assert.deepEqual([names(executed), names(replaced)], [["busy", "other", "gate after release"], ["released"]]);
  const [, other, fresh] = executed;
  const old = await deliver(other.name, other.event, fakeGh([pr(released), p2]));
  assert.deepEqual([writes(old.gh), old.result], [[], { acted: [], failed: 0 }]);
  const landed = await deliver(fresh.name, fresh.event, fakeGh([pr(released), p2], { statuses: { [H]: [evaluatedAfter("UE_2"), TRUSTED_GATE] } }));
  assert.deepEqual([submissions(landed.gh), disarms(landed.gh)], [[["/pulls/7/merge-async", H]], ["PR_8"]]);
  // A PR that is held again when the surviving run starts is not touched.
  assert.deepEqual(writes((await deliver(other.name, other.event, fakeGh([pr({ labels: ["priority:P1", "hold"] })]))).gh), []);
});

test("#2553 a replaced push: the armed PR is withdrawn although more than twenty candidates compete", async () => {
  const { executed, replaced } = landerRuns([{ at: 0, tag: "busy", ...gateStatus(sha(1)) },
    { at: 1000, tag: "pushed", ...probeRun(reviewRun(sha(50), { name: "ci", event: "pull_request" })) }, { at: 2000, tag: "other", ...gateStatus(sha(2)) }]);
  assert.deepEqual(names(replaced), ["pushed"]);
  const survivor = executed.at(-1);
  const crowd = Array.from({ length: 25 }, (_, i) => pr({ number: 100 + i, headRefOid: sha(100 + i), contexts: [gate("FAILURE")] }));
  const pushed = pr({ number: 50, id: "PR_50", headRefOid: sha(50), labels: ["priority:P3"], contexts: [], ...armed });
  const { gh, lines, result } = await deliver(survivor.name, survivor.event, fakeGh([...crowd, pushed]));
  assert.deepEqual([disarms(gh), submissions(gh), result.failed], [["PR_50"], [], 0]);
  assert.ok(lines.some(line => line.includes("deferred to a later run")), "the budget was exceeded");
});

test("#2553 a forced dispatch survives automatic wakes, keeps its scope and never overlaps another run", async () => {
  const force = { name: "workflow_dispatch", inputs: { pr: "7", force: "true" } };
  const events = [{ at: 0, tag: "a0", ...gateStatus(sha(1)) }, { at: 1000, tag: "a1", ...gateStatus(sha(2)) }, { at: 2000, tag: "force 7", ...force },
    { at: 3000, tag: "force 8", ...force, inputs: { pr: "8", force: "true" } },
    ...Array.from({ length: 12 }, (_, i) => ({ at: 4000 + i * 20_000, tag: `b${i}`, ...gateStatus(sha(i + 3)) }))];
  const { executed, replaced, most } = landerRuns(events);
  assert.equal(most, 2);
  for (const tag of ["force 7", "force 8"]) assert.equal(names(executed).filter(t => t === tag).length, 1, tag);
  assert.ok(!names(replaced).some(tag => tag.startsWith("force")));
  // A dispatch replaces no automatic wake either: the newest one always runs.
  assert.equal(names(executed).at(-1), "b11");
  const byStart = [...executed].sort((a, b) => a.start - b.start);
  byStart.forEach((run, i) => assert.ok(i === 0 || run.start >= byStart[i - 1].end, `${run.tag} overlaps ${byStart[i - 1]?.tag}`));
  // Only the dispatch overrides the removal, and only for its PR; an automatic run respects it.
  const removals = [{ createdAt: new Date(NOW - MIN).toISOString(), reason: "manual", beforeCommit: { oid: H } }];
  const set = [pr({ removals }), pr({ number: 8, headRefOid: H2, removals: [{ ...removals[0], beforeCommit: { oid: H2 } }] })];
  const { inputs } = executed.find(run => run.tag === "force 7");
  const manual = await lander(set, "on", { GITHUB_EVENT_NAME: "workflow_dispatch", PR: inputs.pr, FORCE: inputs.force });
  assert.deepEqual(submissions(manual.gh), [["/pulls/7/merge-async", H]]);
  assert.deepEqual(writes((await deliver("status", gateStatus(H).event, fakeGh(set))).gh), []);
});

test("#2553 the requests of one automatic run are bounded by its candidates and their queue removals", async () => {
  const cost = async (set, options) => {
    const gh = fakeGh(set, options);
    const { result } = await deliver("status", gateStatus(H).event, gh);
    assert.deepEqual([writes(gh), result.failed], [[], 0]);
    const rest = gh.calls.filter(([kind]) => ["GET", "PAGES"].includes(kind)).length;
    return { rest, graphql: gh.calls.length - rest };
  };
  // The repository on 2026-12-22: 59 drafts, one queued PR and four others, two of them held; nothing ready.
  const quietSet = [...Array.from({ length: 59 }, (_, i) => pr({ number: 200 + i, headRefOid: sha(200 + i), isDraft: true })), pr({ number: 300, headRefOid: sha(300), isInMergeQueue: true }),
    ...[1, 2, 3, 4].map(i => pr({ number: i, headRefOid: sha(i), ...(i < 3 ? { labels: ["priority:P1", "hold"] } : { contexts: [gate("PENDING")] }) }))];
  assert.deepEqual(await cost(quietSet), { rest: 1 + 4, graphql: 1 + 4 });
  // Each removal costs its group commit and that group's runs.
  const commits = {}, runs = {};
  const removed = [1, 2, 3, 4].map(i => pr({ number: i, headRefOid: sha(i), contexts: [gate("PENDING")], removals: [1, 2, 3, 4, 5].map(k => {
    const group = sha(1000 * i + k);
    commits[`/commits/${group}`] = { parents: [{ sha: sha(1) }, { sha: sha(i) }] };
    runs[`/actions/runs?head_sha=${group}`] = [];
    return { createdAt: new Date(NOW - k * MIN).toISOString(), reason: "failed_checks", beforeCommit: { oid: group } };
  }) }));
  assert.deepEqual(await cost(removed, { commits, runs }), { rest: 1 + 4 + 4 * 5 * 2, graphql: 1 + 4 });
  // With more candidates than the budget, twenty are evaluated whatever started the run.
  const crowd = Array.from({ length: 60 }, (_, i) => pr({ number: 100 + i, headRefOid: sha(100 + i), contexts: [gate("PENDING")] }));
  assert.deepEqual(await cost(crowd), { rest: 1 + 20, graphql: 1 + 20 });
});

// ---- a gate verdict from before the last release (#2545) ----
// The waiver came off while the PR was held, so TRUSTED_GATE, evaluated before the hold, says nothing about it.
const unheld = (id = "UE_2", name = "hold") => ({ __typename: "UnlabeledEvent", id, label: { name } });
const history = (nodes, hasPreviousPage = false) => ({ releases: { nodes, pageInfo: { hasPreviousPage } } });
// A status names the release that its evaluation read first; its own time never counts.
const evaluatedAfter = (id, over = {}) => ({ ...TRUSTED_GATE, target_url: `https://github.com/${REPO}/actions/runs/1#release-${id}`, ...over });
const RELEASE_WAKES = [["workflow_run", prRun("unlabeled", H, "hold")], ["status", { context: "modelplan-gates", sha: H }], ["schedule", {}]];

test("#2545 a released PR is submitted only on a gate evaluated after the release, whenever it was published", async () => {
  for (const events of [[unheld()], [unheld("UE_1"), unheld()], [unheld("UE_1"), { __typename: "ReadyForReviewEvent", id: "UE_2" }], [{ __typename: "ReopenedEvent", id: "UE_2" }]]) {
    for (const event of RELEASE_WAKES) {
      for (const stale of [TRUSTED_GATE, { ...TRUSTED_GATE, created_at: "2026-12-04T11:59:00Z" }, evaluatedAfter("UE_1", { created_at: "2026-12-04T11:59:00Z" })]) {
        const old = await deliver(...event, fakeGh([pr(history(events))], { statuses: { [H]: [stale] } }));
        assert.deepEqual([writes(old.gh), old.result], [[], { acted: [], failed: 0 }], JSON.stringify([events, event[0], stale]));
        assert.ok(old.lines.some(line => line.includes("modelplan-gates was not evaluated after the last release")), old.lines.join("\n"));
      }
      const fresh = await deliver(...event, fakeGh([pr(history(events))], { statuses: { [H]: [evaluatedAfter("UE_2"), TRUSTED_GATE] } }));
      assert.deepEqual(submissions(fresh.gh), [["/pulls/7/merge-async", H]]);
    }
  }
  // Other labels are no release. With events beyond the page, its oldest one stands for a release before it.
  for (const [events, more, status, expected] of [[[unheld("UE_1", "priority:P2")], false, TRUSTED_GATE, 1], [[unheld("UE_1", "x"), unheld("UE_2", "x")], true, TRUSTED_GATE, 0],
    [[unheld("UE_1", "x"), unheld("UE_2", "x")], true, evaluatedAfter("UE_1"), 1]]) {
    const { gh } = await lander([pr(history(events, more))], "on", {}, { statuses: { [H]: [status] } });
    assert.equal(submissions(gh).length, expected, JSON.stringify(events));
  }
  // An unreadable history never lands.
  assert.deepEqual(writes((await lander([pr({ releases: undefined })], "on")).gh), []);
});

test("#2545 a released P1 with an older verdict does not take the auto-merge request of an armed P2", async () => {
  const p1 = pr(history([unheld()]));
  const p2 = pr({ number: 8, id: "PR_8", headRefOid: H2, labels: ["priority:P2"], ...armed });
  for (const event of RELEASE_WAKES) {
    const old = await deliver(...event, fakeGh([p1, p2]));
    assert.deepEqual([writes(old.gh), old.result], [[], { acted: [], failed: 0 }], event[0]);
    // The evaluation after the release finds the missing waiver: the P2 still keeps its request.
    const red = await deliver(...event, fakeGh([pr({ ...history([unheld()]), contexts: [gate("FAILURE")] }), p2], { statuses: { [H]: [evaluatedAfter("UE_2", { state: "failure" }), TRUSTED_GATE] } }));
    assert.deepEqual(writes(red.gh), [], event[0]);
    // It finds the P1 ready: the P1 goes first, as before.
    const green = await deliver(...event, fakeGh([p1, p2], { statuses: { [H]: [evaluatedAfter("UE_2"), TRUSTED_GATE] } }));
    assert.deepEqual([submissions(green.gh), disarms(green.gh)], [[["/pulls/7/merge-async", H]], ["PR_8"]], event[0]);
  }
  // The P1's own earlier request is not withdrawn while its evaluation is outstanding.
  assert.deepEqual(writes((await lander([{ ...p1, ...armed }], "on")).gh), []);
});

test("#2545 a P1 held, stripped of its waiver and released during the sweep leaves an armed P2 its request", async () => {
  // Both were read as ready. The P1's status is still the green one from before the hold when the writes are confirmed.
  const p2 = pr({ number: 8, id: "PR_8", headRefOid: H2, labels: ["priority:P2"], ...armed });
  const waived = pr({ labels: ["priority:P1", "reference-none-ok"] });
  for (const event of RELEASE_WAKES) {
    const { gh, lines, result } = await deliver(...event, fakeGh([waived, p2], { fresh: [pr(history([unheld()])), p2] }));
    assert.deepEqual([writes(gh), result], [[], { acted: [], failed: 0 }], `${event[0]}: ${lines.join("\n")}`);
    assert.ok(lines.includes("#8: withdrawal dropped (no higher priority is ready on a fresh read)"), lines.join("\n"));
  }
});

test("#2545 a stack member needs its own verdict after its release", async () => {
  const stack = async statuses => submissions((await lander([parent(), child(history([unheld()]))], "on", { AUTO_MERGE_STACKS: "on" }, { statuses })).gh);
  assert.deepEqual(await stack({}), [["/pulls/20/merge-async", P]]);
  assert.deepEqual(await stack({ [C]: [evaluatedAfter("UE_2")] }), [["/pulls/21/merge-async", C]]);
});

test("#2545 a wait for a fresh verdict is not kept as evidence; a red one stays bound to its status", async () => {
  const sweep = async statuses => {
    const waiting = Array.from({ length: 21 }, (_, i) => pr({ number: 100 + i, id: `PR_${100 + i}`, headRefOid: sha(100 + i), ...history([unheld()]) }));
    let saved = null;
    await run(env("on", { GITHUB_EVENT_NAME: "schedule" }), { gh: fakeGh(waiting, { statuses: Object.fromEntries(waiting.map(p => [p.headRefOid, statuses])) }),
      now: NOW, out: quiet, store: { load: () => new Map(), save: entries => { saved = entries; } } });
    assert.ok(saved, "the sweep was over budget and saved its evidence");
    return [...saved.values()];
  };
  assert.deepEqual(await sweep([TRUSTED_GATE]), []);
  const red = await sweep([evaluatedAfter("UE_2", { state: "pending" })]);
  assert.ok(red.length > 0 && red.every(e => /^[0-9a-f]{64}$/.test(e.gate)), JSON.stringify(red));
});

// ---- priority ordering follow-ups (#2480) ----
const held2480 = why => `#7: submission dropped on final read (${why})`;
const memory = () => {
  let saved = null;
  return { load: at => saved === null ? new Map() : parseEvidence(saved, at), save: entries => { saved = formatEvidence(entries); }, raw: () => saved };
};
const sha = number => number.toString(16).padStart(40, "0");
const disarms = gh => gh.calls.filter(([kind]) => kind === "DISARM").map(([, v]) => v.id);
const reads = (gh, wanted) => gh.calls.filter(([kind]) => kind === wanted).map(([, n]) => n);

test("#2480 a higher priority that becomes ready before the submission blocks the low PR", async () => {
  const low = pr({ number: 7, labels: ["priority:P2"] });
  const waiting = [pr({ number: 8, contexts: [gate("PENDING")] }), pr({ number: 8, isDraft: true }), pr({ number: 8, labels: ["priority:P3"], contexts: [] })];
  for (const [sw, more] of [["on", {}], ["canary:7", {}], ["on", { PR: "7" }]]) {
    for (const before of [[low], ...waiting.map(p => [low, p])]) {
      const { gh, lines, result } = await lander(before, sw, more, { fresh: [low, pr({ number: 8 })] });
      assert.deepEqual(submissions(gh), [], `${sw} ${before.length}`);
      assert.deepEqual(result, { acted: [], failed: 0 });
      assert.ok(lines.includes(held2480("waits-for-higher-priority")), lines.join("\n"));
    }
  }
  // A P1 yields to a P0 the same way, and to a PR that is still not ready nobody yields; its verdict is not read again.
  const p1 = await lander([pr()], "on", {}, { fresh: [pr(), pr({ number: 8, labels: ["priority:P0"] })] });
  assert.deepEqual(submissions(p1.gh), []);
  assert.ok(p1.lines.includes(held2480("higher priority eligible head first")));
  const still = await lander([low, waiting[0]], "on");
  assert.deepEqual(submissions(still.gh), [["/pulls/7/merge-async", H]]);
  assert.deepEqual([reads(still.gh, "CANDIDATE"), reads(still.gh, "MARK")], [[8, 7], [8]]);
});

test("#2480 a stack submission also yields to a higher priority that becomes ready before the write", async () => {
  const p2 = { labels: ["priority:P2"] };
  const { gh, lines } = await lander([parent(p2), child(p2)], "on", stacked(), { fresh: [parent(p2), child(p2), pr({ number: 8 })] });
  assert.deepEqual(submissions(gh), []);
  assert.ok(lines.includes("#21: stack #1 submission dropped (waits-for-higher-priority)"));
});

test("#2480 an unreadable priority refresh stops the submission and fails the run", async () => {
  for (const broken of ["query OpenPriorities", "query Candidate"]) {
    const gh = fakeGh([pr({ labels: ["priority:P2"] })], { fresh: [pr({ labels: ["priority:P2"] }), pr({ number: 8 })] });
    const { graphql } = gh;
    gh.graphql = async (q, v, o) => q.includes(broken) && v.number !== 7 ? Promise.reject(new Error("HTTP 504")) : graphql(q, v, o);
    const result = await run(env("on"), { gh, now: NOW, out: quiet });
    assert.deepEqual(result, { acted: [], failed: 1 }, broken);
    assert.deepEqual(writes(gh), [], broken);
  }
});

test("#2480 a P1 wake withdraws the earlier merge requests of P2 and P3 at other heads", async () => {
  const lows = [pr({ number: 7, id: "PR_7", labels: ["priority:P2"], ...armed }), pr({ number: 9, id: "PR_9", labels: ["priority:P3"], ...armed })];
  const quietLow = pr({ number: 10, labels: ["priority:P2"] });
  const wake = { GITHUB_EVENT_NAME: "status" };
  const woken = pr({ number: 8, headRefOid: H2 });
  const { gh, lines, result } = await lander([...lows, quietLow, woken], "on", wake);
  assert.deepEqual(disarms(gh), ["PR_7", "PR_9"]);
  assert.deepEqual(submissions(gh), [["/pulls/8/merge-async", H2]]);
  assert.equal(result.failed, 0);
  assert.ok(lines.some(line => line.startsWith("#10: ") && line.includes("waits-for-higher-priority")), lines.join("\n"));
  // The switch still limits the withdrawal, and a run that finds nothing ready or only a P2 withdraws nothing.
  assert.deepEqual(disarms((await lander([...lows, woken], "canary:8,9", wake)).gh), ["PR_9"]);
  for (const over of [{ contexts: [gate("PENDING")] }, { labels: ["priority:P2"] }])
  {
    const none = await lander([...lows, pr({ number: 8, headRefOid: H2, ...over })], "on", wake);
    assert.deepEqual(disarms(none.gh), [], JSON.stringify(over));
  }
});

test("#4654 a pushed, conflicting P1 with a lagging draft child leaves the green P2 free", async () => {
  const low = pr({ number: 4396, labels: ["priority:P2"] });
  const stack = { id: "ST_4598" };
  const bottom = parent({ number: 4594, stack, headRefOid: P2, labels: ["priority:P1"], mergeable: "CONFLICTING" });
  const lagging = child({ number: 4596, stack, baseSha: P, isDraft: true });
  for (const sw of ["on", "canary:4396"]) {
    const { gh, result } = await lander([bottom, lagging, low], sw, stacked());
    assert.equal(result.failed, 0);
    assert.deepEqual(submissions(gh), [["/pulls/4396/merge-async", H]], sw);
  }
  const ready = await lander([{ ...bottom, mergeable: "MERGEABLE" }, lagging, low], "on", stacked());
  assert.deepEqual(submissions(ready.gh), [["/pulls/4594/merge-async", P2]]);
  assert.deepEqual(ready.result.acted[0].members, [4594]);
  const rewritten = await lander([{ ...bottom, mergeable: "UNKNOWN" }, lagging, low], "on", stacked(),
    { compare: { [`${P}...${P2}`]: { status: "diverged", ahead_by: 1, behind_by: 1 } } });
  assert.deepEqual(writes(rewritten.gh), []);
  assert.ok(rewritten.lines.includes("::warning::#4594: stack membership is unresolved; lower priorities wait"));
});

test("#4654 an unreadable stack holds P2 only if its bottom could land", async () => {
  const low = pr({ labels: ["priority:P2"] });
  for (const sw of ["on", "canary:7"]) {
    for (const over of [{ mergeable: "CONFLICTING", ...armed }, { isDraft: true, ...armed }, { mergeable: "UNKNOWN" }]) {
      const { gh } = await lander([parent(over), child(), low], sw, stacked(), { stacks: [] });
      assert.deepEqual(submissions(gh), over.mergeable === "UNKNOWN" ? [] : [["/pulls/7/merge-async", H]], sw);
    }
  }
});

test("#2480 a P0 stack whose membership cannot be read holds lower priorities back", async () => {
  const p0 = { labels: ["priority:P0"] };
  const set = [parent(p0), child(p0), pr({ number: 7, labels: ["priority:P2"] }), pr({ number: 9 })];
  const sweep = async (membership, sw = "on", prs = set) => {
    const gh = fakeGh(prs);
    const { pages } = gh;
    gh.pages = async path => path.startsWith("/stacks?") ? membership() : pages(path);
    const lines = [];
    const result = await run(env(sw, stacked()), { gh, now: NOW, out: line => lines.push(line) });
    return { gh, lines, result };
  };
  for (const sw of ["on", "canary:7,9"]) {
    for (const unread of [() => Promise.reject(new Error("HTTP 504")), () => ({ complete: false, items: [] }), () => ({ complete: true, items: [] })]) {
      const { gh, lines } = await sweep(unread, sw);
      assert.deepEqual(writes(gh), [], sw);
      assert.ok(lines.includes("::warning::#20: stack membership is unresolved; lower priorities wait"));
    }
    // A stack that every read reports on another trunk is settled: it cannot land, so it holds nobody back.
    const outside = [parent({ ...p0, baseRefName: "release" }), ...set.slice(1)];
    const release = { id: 1, number: 1, open: true, base: { ref: "release" }, pull_requests: outside.slice(0, 2).map(p => restPull(p, outside)) };
    const settled = await sweep(() => ({ complete: true, items: [release] }), sw, outside);
    assert.deepEqual(submissions(settled.gh).map(([path]) => path), ["/pulls/9/merge-async"], sw);
  }
});

test("#2480 persistent higher-priority PRs do not starve an eligible lower one across sweeps", async () => {
  for (const count of [20, 45]) {
    const high = Array.from({ length: count }, (_, i) => pr({ number: 100 + i, headRefOid: sha(100 + i), contexts: [gate("FAILURE")] }));
    const low = pr({ number: 7, labels: ["priority:P2"] });
    // on, a canary of the low PR alone, and an event run all reach it.
    for (const [sw, more] of [["on", {}], ["canary:7", {}], ["on", { GITHUB_EVENT_NAME: "status" }]]) {
      const store = memory();
      const bound = Math.ceil((count + 1) / 20) + 1;
      let landed = null;
      for (let turn = 0; turn < 24; turn++) {
        const gh = fakeGh([...high, low]);
        await run(env(sw, more), { gh, now: NOW + turn * 5 * 60 * 1000, out: quiet, store });
        assert.ok(reads(gh, "CANDIDATE").length <= 21, "the evaluation budget still holds");
        if (submissions(gh).length) landed ??= turn;
        // Every sweep renews evidence with the evaluations that are left.
        if (landed !== null && sw === "on") assert.ok(reads(gh, "CANDIDATE").some(n => n >= 100));
      }
      assert.ok(landed !== null && landed < bound, `${count} ${sw} ${JSON.stringify(more)}: landed in sweep ${landed}`);
    }
  }
});

test("#2480 carried evidence is dropped when the PR changes, and never outlives its hour", async () => {
  const high = Array.from({ length: 20 }, (_, i) => pr({ number: 100 + i, headRefOid: sha(100 + i), contexts: [gate("FAILURE")] }));
  const low = pr({ number: 7, labels: ["priority:P2"] });
  const store = memory();
  const sweep = async (set, at) => { const gh = fakeGh(set); await run(env("on"), { gh, now: at, out: quiet, store }); return gh; };
  assert.deepEqual(submissions(await sweep([...high, low], NOW)), []);
  const saved = store.raw();
  // The last P1 turns green, is or is pushed green: it is evaluated first and goes ahead of the P2.
  for (const change of [{ contexts: [gate()] }, { contexts: [gate()], headRefOid: H2 }]) {
    store.save(parseEvidence(saved, NOW));
    const gh = await sweep([...high.slice(0, -1), pr({ number: 119, headRefOid: sha(119), ...change }), low], NOW + 5 * 60 * 1000);
    assert.equal(reads(gh, "CANDIDATE")[0], 119);
    assert.deepEqual(submissions(gh).map(([path]) => path), ["/pulls/119/merge-async"]);
  }
  store.save(parseEvidence(saved, NOW));
  assert.deepEqual(submissions(await sweep([...high, low], NOW + 60 * 60 * 1000)), [], "expired evidence is evaluated again");
  // A run that can evaluate everything needs no evidence and saves none.
  const small = memory();
  await run(env("on"), { gh: fakeGh([high[0], low]), now: NOW, out: quiet, store: small });
  assert.equal(small.raw(), null);
});

test("#2480 a delayed queue retry is not carried past its end", async () => {
  const removals = [{ createdAt: new Date(NOW - RETRY_AFTER_MS + 8 * 60_000).toISOString(), reason: "unknown", beforeCommit: { oid: H2 } }];
  const retry = pr({ number: 8, headRefOid: H2, removals });
  const high = Array.from({ length: 20 }, (_, i) => pr({ number: 100 + i, headRefOid: sha(100 + i), contexts: [gate("FAILURE")] }));
  const store = memory();
  await run(env("on"), { gh: fakeGh([retry, ...high]), now: NOW, out: quiet, store });
  assert.equal(parseEvidence(store.raw(), NOW).get(8).until, NOW + 5 * 60 * 1000);
  assert.equal(parseEvidence(store.raw(), NOW).get(100).until, NOW + EVIDENCE_TTL);
});

test("#2480 malformed, foreign or future evidence is ignored and the file is consumed by the read", () => {
  const entry = { number: 8, mark: "a".repeat(64), by: 8, stack: null, gate: null, at: NOW, until: NOW + EVIDENCE_TTL, why: "label hold" };
  const parse = over => parseEvidence(JSON.stringify({ version: 7, entries: [{ ...entry, ...over }] }), NOW).size;
  assert.equal(parse({}), 1);
  for (const over of [{ number: "8" }, { number: 0 }, { mark: "x" }, { at: NOW + 1 }, { until: NOW }, { until: NOW + EVIDENCE_TTL + 1 }, { at: null }, { why: 1 },
    { by: undefined }, { by: 0 }, { by: 7 }, { stack: "x" }, { stack: undefined }, { gate: "x" }, { gate: undefined }])
    assert.equal(parse(over), 0, JSON.stringify(over));
  for (const raw of ["", "null", "[]", JSON.stringify({ version: 5, entries: [entry] }), JSON.stringify({ version: 6, entries: [entry] }), '{"version":7}'])
    assert.equal(parseEvidence(raw, NOW).size, 0, raw);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lander-readiness-"));
  try {
    const file = path.join(dir, "evidence.json");
    const store = evidenceFile(file);
    assert.equal(store.load(NOW).size, 0);
    store.save(new Map([[8, { mark: entry.mark, by: 8, stack: null, gate: null, at: entry.at, until: entry.until, why: entry.why }]]));
    assert.deepEqual([...store.load(NOW).keys()], [8]);
    assert.equal(fs.existsSync(file), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.equal(evidenceFile(undefined), null);
});

test("#2480 a readiness mark follows every input that can make a PR ready", () => {
  const linux = [{ context: "linux", integrationId: null }];
  const base = pr({ contexts: [gate("FAILURE"), { __typename: "CheckRun", name: "linux", status: "COMPLETED", conclusion: "FAILURE" }] });
  const mark = (p, rules = linux) => readinessMark(p, rules, true);
  assert.match(mark(base), /^[0-9a-f]{64}$/);
  assert.equal(mark({ ...base }), mark(base));
  const other = over => pr({ contexts: base.commits.nodes[0].commit.statusCheckRollup.contexts.nodes, ...over });
  for (const over of [{ headRefOid: H2 }, { labels: ["priority:P0"] }, { labels: ["priority:P1", "hold"] }, { reviewDecision: "APPROVED" }, { mergeable: "CONFLICTING" },
    { stack: { id: "ST_1" } }, { isDraft: true }, { contexts: [gate(), { __typename: "CheckRun", name: "linux", conclusion: "FAILURE" }] },
    { contexts: [gate("FAILURE"), { __typename: "CheckRun", name: "linux", conclusion: "SUCCESS" }] }, { isInMergeQueue: true },
    { contexts: [{ ...gate("FAILURE"), creator: { login: "someone" } }, { __typename: "CheckRun", name: "linux", status: "COMPLETED", conclusion: "FAILURE" }] },
    { contexts: [gate("FAILURE"), { __typename: "CheckRun", name: "linux", status: "COMPLETED", conclusion: "FAILURE", checkSuite: { app: { databaseId: 5 } } }] },
    { contexts: [gate("FAILURE"), { __typename: "CheckRun", name: "linux", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-12-04T11:00:00Z" }] }])
    assert.notEqual(mark(other(over)), mark(base), JSON.stringify(over));
  assert.notEqual(mark(base, [{ context: "other", integrationId: 1 }]), mark(base));
  // An advisory check changes nothing.
  assert.equal(mark(other({ contexts: [...base.commits.nodes[0].commit.statusCheckRollup.contexts.nodes, { __typename: "CheckRun", name: "advisory", conclusion: "FAILURE" }] })), mark(base));
  for (const priority of ["P2", "P3"]) {
    const labels = [`priority:${priority}`];
    const contexts = [gate(), checkRun("linux", "SUCCESS")];
    const green = pr({ labels, contexts: [...contexts, checkRun("advisory", "SUCCESS")] });
    const red = pr({ labels, mergeStateStatus: "UNSTABLE", contexts: [...contexts, checkRun("advisory", "FAILURE")] });
    assert.equal(mark(red), mark(green));
  }
  assert.notEqual(readinessMark(other({ stack: { id: "ST_1" } }), linux, false), readinessMark(other({ stack: { id: "ST_1" } }), linux, true));
  // Missing or mismatched inputs give no mark, so such a PR is always evaluated.
  assert.equal(mark(other({ pageInfo: firstRollup })), null, "incomplete check pages");
  assert.equal(mark({ ...base, commits: { nodes: [] } }), null);
  assert.equal(mark({ ...base, headRefOid: H2 }), null);
});

// ---- architecture review round 1 on #2482 ----
const LINUX = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "modelplan-gates" }, { context: "linux", integration_id: 15368 }] } }];
const checkRun = (name, conclusion) => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion, startedAt: "2026-12-04T11:00:00Z", checkSuite: { app: { databaseId: 15368 } } });

test("#2482 a required check that turns green while an advisory one fails reopens the higher priority", async () => {
  const red = [gate(), checkRun("linux", "FAILURE"), checkRun("advisory", "SUCCESS")];
  const green = [gate(), checkRun("linux", "SUCCESS"), checkRun("advisory", "FAILURE")];
  const low = pr({ number: 7, labels: ["priority:P2"], contexts: green });
  // Within one run, between the collection and the write.
  const within = await lander([low, pr({ number: 8, contexts: red })], "on", {}, { rules: LINUX, fresh: [low, pr({ number: 8, contexts: green })] });
  assert.deepEqual(submissions(within.gh), []);
  assert.ok(within.lines.includes(held2480("waits-for-higher-priority")));
  // Between two runs, on the first or the second check page, for a sweep, a canary and a wake.
  for (const paged of [false, true]) {
    for (const [sw, more] of [["on", {}], ["canary:7", {}], ["on", { GITHUB_EVENT_NAME: "status" }]]) {
      const store = memory();
      const high = Array.from({ length: 21 }, (_, i) => pr({ number: 100 + i, headRefOid: sha(100 + i), contexts: red }));
      const last = contexts => paged ? pr({ number: 120, headRefOid: sha(120), contexts: filler(100), pageInfo: firstRollup })
        : pr({ number: 120, headRefOid: sha(120), contexts });
      const runs = [red, red, green].map(contexts => fakeGh([...high.slice(0, -1), last(contexts), low], { rules: LINUX, nextRollup: lastRollup(contexts) }));
      for (const [turn, gh] of runs.entries()) await run(env(sw, more), { gh, now: NOW + turn * 5 * 60 * 1000, out: quiet, store });
      assert.ok(!submissions(runs[2]).some(([path]) => path === "/pulls/7/merge-async"), `${sw} ${JSON.stringify(more)} paged ${paged}`);
      assert.ok(reads(runs[2], "CANDIDATE").includes(120));
    }
  }
});

test("#2482 contradictory or ambiguous stack membership holds lower priorities; only an established violation releases them", async () => {
  const p0 = { labels: ["priority:P0"] };
  const set = [parent(p0), child(p0), pr({ number: 7, labels: ["priority:P2"] })];
  const [bottom, top] = set.slice(0, 2).map(p => restPull(p, set));
  const stack = (members, over = {}) => [{ id: 1, number: 1, open: true, base: { ref: "main" }, pull_requests: members, ...over }];
  const moved = { ...top, head: { ...top.head, sha: C2 } };
  const third = { ...restPull(pr({ number: 22, headRefOid: "5".repeat(40), headRefName: "feat-c", baseRefName: "feat-b", stack: { id: "ST_1" } }), set) };
  const unresolved = [[], stack([bottom, moved]), stack([{ ...bottom, head: { ...bottom.head, sha: P2 } }, top]), stack([bottom], { open: false }), stack([]),
    [...stack([bottom, top]), ...stack([bottom, top])], stack([bottom, { ...top, state: "closed" }]), stack([bottom, bottom]), stack([bottom, { number: 21 }]),
    stack([top]), stack([bottom, top], { number: 2 }), stack([bottom, top, third]), stack([bottom, top], { base: { ref: "release" } })];
  for (const sw of ["on", "canary:7"]) {
    for (const [i, stacks] of unresolved.entries()) {
      const { gh, lines } = await lander(set, sw, stacked(), { stacks });
      assert.deepEqual(writes(gh), [], `${sw} case ${i}`);
      assert.ok(lines.includes("::warning::#20: stack membership is unresolved; lower priorities wait"), `${sw} case ${i}`);
    }
    const outside = [parent({ ...p0, baseRefName: "release" }), ...set.slice(1)];
    const violation = await lander(outside, sw, stacked(), { stacks: stack(outside.slice(0, 2).map(p => restPull(p, outside)), { base: { ref: "release" } }) });
    assert.deepEqual(submissions(violation.gh), [["/pulls/7/merge-async", H]], sw);
  }
});

test("#2517 a three-layer stack holds lower priorities and requires every member to match its live PR", async () => {
  const p0 = { labels: ["priority:P0"] };
  const top = (over = {}) => pr({ number: 22, id: "PR_22", headRefOid: "5".repeat(40), headRefName: "feat-c", baseRefName: "feat-b", stack: { id: "ST_1" }, stackEntry: { id: "SE_22" }, ...p0, ...over });
  const world = third => [parent(p0), child(p0), third, pr({ number: 7, labels: ["priority:P2"] })];
  const before = world(top());
  const snapshot = [{ id: 1, number: 1, open: true, base: { ref: "main" }, pull_requests: before.slice(0, 3).map(p => restPull(p, before)) }];
  // The third member left the stack, moved to another one or was pushed; it is still open and the stack read is older.
  const left = { stack: null, stackEntry: null, isDraft: true };
  for (const sw of ["on", "canary:7"]) {
    for (const over of [{ ...left, baseRefName: "main" }, { ...left, baseRefName: "feat-a" }, { stack: { id: "ST_2" }, isDraft: true }, { headRefOid: C2 }]) {
      const { gh, lines } = await lander(world(top(over)), sw, stacked(), { stacks: snapshot });
      assert.deepEqual(writes(gh), [], `${sw} ${JSON.stringify(over)}`);
      assert.ok(lines.includes("::warning::#20: stack membership is unresolved; lower priorities wait"), lines.join("\n"));
    }
    // It left with the same head and base: only the stack field of the open PR list shows it, absent or null.
    for (const listing of [p => p, p => p.number === 22 ? { ...p, stack: null } : p]) {
      const { gh, lines } = await lander(world(top(left)), sw, stacked(), { stacks: snapshot, listing });
      assert.deepEqual(writes(gh), [], sw);
      assert.ok(lines.includes("::warning::#20: stack membership is unresolved; lower priorities wait"), lines.join("\n"));
    }
    // Consistent reads allow the stack to press at P0.
    const { gh } = await lander(before, sw, stacked(), { stacks: snapshot });
    assert.deepEqual(submissions(gh), sw === "on" ? [["/pulls/22/merge-async", top().headRefOid]] : [], sw);
  }
});

const layered = (count, bottom, top = {}) => Array.from({ length: count }, (_, i) => [
  parent({ number: 100 + 2 * i, id: `PR_${100 + 2 * i}`, headRefOid: sha(100 + 2 * i), headRefName: `base-${i}`, stack: { id: `ST_${i + 1}` }, ...bottom }),
  child({ number: 101 + 2 * i, id: `PR_${101 + 2 * i}`, headRefOid: sha(101 + 2 * i), headRefName: `top-${i}`, baseRefName: `base-${i}`, stack: { id: `ST_${i + 1}` }, ...top }),
]).flat();

test("#2482 persistent higher-priority stacks do not starve an eligible lower PR", async () => {
  const low = pr({ number: 7, labels: ["priority:P2"] });
  const red = { contexts: [gate("FAILURE")] };
  const cases = [["unready parents", layered(10, red)], ["unready parents and children", layered(25, red, red)], ["queued parents", layered(21, { isInMergeQueue: true })],
    ["draft parents", layered(21, { isDraft: true })], ["stack switch without the parents", layered(10, {}), `canary:${layered(10).filter((_, i) => i % 2).map(p => p.number).join(",")}`]];
  for (const [name, high, stacks = "on"] of cases) {
    const store = memory();
    let landed = null;
    for (let turn = 0; turn < 8; turn++) {
      const gh = fakeGh([...high, low]);
      await run(env("on", stacked({ AUTO_MERGE_STACKS: stacks })), { gh, now: NOW + turn * 5 * 60 * 1000, out: quiet, store });
      assert.ok(gh.calls.filter(([kind, path]) => kind === "PAGES" && /statuses$/.test(path)).length <= 22, `${name}: budget`);
      if (submissions(gh).some(([path]) => path === "/pulls/7/merge-async")) landed ??= turn;
    }
    assert.ok(landed !== null && landed <= Math.ceil(high.length / 20) + 1, `${name}: landed in sweep ${landed}`);
  }
});

test("#2482 stack evidence ends when the parent becomes ready or the membership changes", async () => {
  const low = pr({ number: 7, labels: ["priority:P2"] });
  const high = layered(11, { contexts: [gate("FAILURE")] });
  const store = memory();
  const sweep = async (set, turn) => { const gh = fakeGh([...set, low]); await run(env("on", stacked()), { gh, now: NOW + turn * 5 * 60 * 1000, out: quiet, store }); return gh; };
  await sweep(high, 0);
  await sweep(high, 1);
  const saved = store.raw();
  const known = parseEvidence(saved, NOW + 2 * 5 * 60 * 1000);
  // Both members share the refusal of the parent, bound to the verified membership.
  assert.equal(known.get(121).by, 120);
  assert.equal(known.get(121).mark, known.get(120).mark);
  assert.match(known.get(121).stack, /^[0-9a-f]{64}$/);
  const green = layered(11, {}).slice(-2);
  const ready = await sweep([...high.slice(0, -2), ...green], 2);
  assert.deepEqual(submissions(ready), [["/pulls/121/merge-async", sha(121)]]);
  // A pushed child changes the membership: its unit is evaluated again before any evidence is renewed.
  store.save(known);
  const pushed = await sweep([...high.slice(0, -1), { ...high.at(-1), headRefOid: C2, commits: child({ headRefOid: C2 }).commits }], 2);
  assert.ok(reads(pushed, "CANDIDATE").slice(0, 2).includes(120), JSON.stringify(reads(pushed, "CANDIDATE")));
  assert.ok(!reads(pushed, "CANDIDATE").includes(121));
  assert.notEqual(store.load(NOW + 2 * 5 * 60 * 1000).get(121).stack, known.get(121).stack);
});

test("#2482 a required check on a later page that turns red during the priority refresh stops the submission", async () => {
  // The later page is green until the priority refresh has listed the open PRs, then red, pending, republished or gone.
  const paged = o => ({ contexts: filler(100), pageInfo: firstRollup, ...o });
  const after = later => (v, calls) => lastRollup(calls.some(([kind]) => kind === "PRIORITIES") && (!later.head || v.head === later.head)
    ? later.nodes : [gate(), checkRun("linux", "SUCCESS")]);
  const later = [[gate(), checkRun("linux", "FAILURE")], [gate(), { ...checkRun("linux", null), status: "IN_PROGRESS" }], [gate("PENDING"), checkRun("linux", "SUCCESS")],
    [{ ...gate(), creator: { login: "someone" } }, checkRun("linux", "SUCCESS")], [gate()]];
  for (const nodes of later) {
    const alone = await lander([pr(paged())], "on", {}, { rules: LINUX, nextRollup: after({ nodes }) });
    assert.deepEqual(submissions(alone.gh), [], JSON.stringify(nodes));
    assert.ok(alone.lines.includes("#7: submission dropped on final read (required checks changed)"));
    // Every included member of a stack is confirmed, not only the submitted one.
    for (const [head, number] of [[P, 20], [C, 21]]) {
      const { gh, lines } = await lander([parent(paged()), child(paged())], "on", stacked(), { rules: LINUX, nextRollup: after({ nodes, head }) });
      assert.deepEqual(submissions(gh), [], `${number} ${JSON.stringify(nodes)}`);
      assert.ok(lines.includes(`#21: stack #1 submission dropped (#${number} required checks changed)`), lines.join("\n"));
    }
  }
  // Unchanged required checks still land, whatever an advisory check on that page does; an unreadable page does not.
  const advisory = [gate(), checkRun("linux", "SUCCESS"), checkRun("advisory", "FAILURE")];
  assert.deepEqual(submissions((await lander([pr(paged())], "on", {}, { rules: LINUX, nextRollup: after({ nodes: advisory }) })).gh), [["/pulls/7/merge-async", H]]);
  assert.deepEqual(submissions((await lander([parent(paged()), child(paged())], "on", stacked(), { rules: LINUX, nextRollup: after({ nodes: advisory }) })).gh), [["/pulls/21/merge-async", C]]);
  const unreadable = await lander([pr(paged())], "on", {}, { rules: LINUX, nextRollup: after({ nodes: [] }) });
  assert.deepEqual([submissions(unreadable.gh), unreadable.result.failed], [[], 1]);
});

// The GraphQL check rollup already shows the gate green while the REST status of the same head still differs.
const restGate = over => [{ ...TRUSTED_GATE, ...over }];
const statusReads = (gh, head) => gh.calls.filter(([kind, path]) => kind === "PAGES" && path === `/commits/${head}/statuses`).length;

test("#2517 a REST gate status that recovers before the submission reopens the higher priority", async () => {
  const p2 = { labels: ["priority:P2"] };
  const low = pr({ number: 7, ...p2 });
  const sweep = async (set, sw, more, head, first, later) => {
    const gh = fakeGh(set);
    const { pages } = gh;
    // The first read of that head is the evaluation, every later one the priority refresh.
    gh.pages = async path => {
      const page = await pages(path);
      return path === `/commits/${head}/statuses` ? { complete: true, items: statusReads(gh, head) > 1 ? later : first } : page;
    };
    const lines = [];
    await run(env(sw, more), { gh, now: NOW, out: line => lines.push(line) });
    return { gh, lines };
  };
  for (const first of [restGate({ state: "pending" }), restGate({ state: "failure" }), restGate({ creator: { login: "someone", id: 1 } }), []]) {
    for (const [sw, more] of [["on", {}], ["canary:7", {}], ["on", { PR: "7" }]]) {
      const set = [low, pr({ number: 8, headRefOid: H2 })];
      const { gh, lines } = await sweep(set, sw, more, H2, first, [TRUSTED_GATE]);
      assert.deepEqual(submissions(gh), [], `${sw} ${JSON.stringify(first)}`);
      assert.ok(lines.includes(held2480("waits-for-higher-priority")), lines.join("\n"));
      // An unchanged status still settles the P1: one status read, no second evaluation.
      const still = await sweep(set, sw, more, H2, first, first);
      assert.deepEqual(submissions(still.gh), [["/pulls/7/merge-async", H]]);
      assert.deepEqual([reads(still.gh, "CANDIDATE").filter(n => n === 8).length, statusReads(still.gh, H2)], [1, 2]);
    }
    // A stack is refused by its parent, so the parent's status decides for both members.
    const stack = await sweep([parent(), child(), low], "on", stacked(), P, first, [TRUSTED_GATE]);
    assert.deepEqual(submissions(stack.gh), []);
    assert.ok(stack.lines.includes(held2480("waits-for-higher-priority")), stack.lines.join("\n"));
  }
  // A refusal that the REST status cannot lift is settled without reading it.
  const red = await sweep([low, pr({ number: 8, headRefOid: H2, contexts: [gate("FAILURE")] })], "on", {}, H2, restGate({ state: "pending" }), [TRUSTED_GATE]);
  assert.deepEqual([submissions(red.gh), statusReads(red.gh, H2)], [[["/pulls/7/merge-async", H]], 1]);
});

test("#2517 carried evidence ends when the REST gate status changes between runs", async () => {
  const high = Array.from({ length: 21 }, (_, i) => pr({ number: 100 + i, headRefOid: sha(100 + i) }));
  const low = pr({ number: 7, labels: ["priority:P2"] });
  const pending = Object.fromEntries(high.map(p => [p.headRefOid, restGate({ state: "pending" })]));
  const store = memory();
  const sweep = async (statuses, turn) => { const gh = fakeGh([...high, low], { statuses }); await run(env("on"), { gh, now: NOW + turn * 5 * 60 * 1000, out: quiet, store }); return gh; };
  await sweep(pending, 0);
  await sweep(pending, 1);
  const saved = parseEvidence(store.raw(), NOW + 2 * 5 * 60 * 1000);
  const last = [...saved].sort(([, a], [, b]) => b.at - a.at)[0][0];
  const ready = await sweep({ ...pending, [sha(last)]: [TRUSTED_GATE] }, 2);
  assert.equal(reads(ready, "CANDIDATE")[0], last);
  assert.deepEqual(submissions(ready).map(([path]) => path), [`/pulls/${last}/merge-async`]);
  // A delayed queue retry that ends within the lifetime leaves the REST status as the only hold: it is bound as well.
  const removals = [{ createdAt: new Date(NOW - RETRY_AFTER_MS + 8 * 60_000).toISOString(), reason: "unknown", beforeCommit: { oid: H2 } }];
  const retry = memory();
  await run(env("on"), { gh: fakeGh([pr({ number: 8, headRefOid: H2, removals }), ...high], { statuses: { ...pending, [H2]: restGate({ state: "pending" }) } }), now: NOW, out: quiet, store: retry });
  assert.match(parseEvidence(retry.raw(), NOW).get(8).gate, /^[0-9a-f]{64}$/);
});

test("#2480 the workflow carries readiness evidence between runs without a token", () => {
  const { steps } = parseWorkflowYaml(fs.readFileSync(new URL(`../../${AUTO_MERGE_PATH}`, import.meta.url), "utf8")).doc.jobs.arm;
  const land = steps.findIndex(s => s.run === "node scripts/auto-merge/arm.mjs");
  const restore = steps.findIndex(s => s.uses?.startsWith("actions/cache/restore@"));
  const save = steps.findIndex(s => s.uses?.startsWith("actions/cache/save@"));
  assert.ok(restore >= 0 && restore < land && land < save);
  for (const step of [steps[restore], steps[save]]) {
    assert.equal(step.with.path, steps[land].env.LANDER_READINESS_FILE);
    assert.equal(step["continue-on-error"], true);
    assert.equal(step.env, undefined);
  }
  assert.ok(steps[restore].with.key.startsWith(steps[restore].with["restore-keys"].trim()));
});

test("#2471 each run logs its REST and GraphQL request counts", async () => {
  const gh = fakeGh([pr()]);
  const counts = new Map();
  const count = (family, fn) => async (...args) => { counts.set(family, (counts.get(family) ?? 0) + 1); return fn(...args); };
  Object.assign(gh, { get: count("pulls", gh.get), pages: count("statuses", gh.pages), graphql: count("graphql", gh.graphql), put: count("pulls", gh.put) });
  const lines = [];
  await run(env("on", { GITHUB_EVENT_NAME: "schedule" }), { gh, now: NOW, out: line => lines.push(line), requestCounts: counts });
  const rest = counts.get("pulls") + counts.get("statuses");
  assert.deepEqual(lines.slice(-2), [`LANDER_API rest=${rest} graphql=${counts.get("graphql")}`, "LANDER_SWEEP completed"]);
  assert.ok(rest > 0 && counts.get("graphql") > 0);
});

test("the live workflow requires the pinned YAML parser before the token-bearing step", () => {
  const live = parseWorkflowYaml(fs.readFileSync(new URL(`../../${AUTO_MERGE_PATH}`, import.meta.url), "utf8")).doc.jobs.arm;
  const arm = live.steps.findIndex(step => step.run === "node scripts/auto-merge/arm.mjs");
  assert.ok(arm >= 3);
  assert.deepEqual(live.steps.slice(arm - 3, arm), [
    { uses: "actions/setup-python@a26af69be951a213d495a4c3e4e4022e16d87065", with: { "python-version": "3.12" } },
    { run: "python3 -m pip install --disable-pip-version-check pyyaml==6.0.2" },
    { name: "Verify the YAML parser", run: "python3 -I -c 'import yaml'" },
  ]);
  assert.equal(live.steps[arm].if, undefined);
});

test("#2553 automatic runs coalesce at the workflow; the job keeps one writer lock that queues manual runs", () => {
  assert.deepEqual(LANDER.on.schedule, [{ cron: "*/5 * * * *" }]);
  assert.deepEqual(LANDER.jobs.arm.concurrency, { group: "auto-merge-on-approval", queue: "max", "cancel-in-progress": false });
  assert.deepEqual(Object.keys(LANDER.concurrency), ["group", "cancel-in-progress"], "GitHub's default replaces the waiting run");
  assert.equal(LANDER.concurrency["cancel-in-progress"], false);
  const group = (event_name, event = {}, more = {}) => expression(LANDER.concurrency.group, { repository: REPO, ref: "refs/heads/main", run_id: 5, actor_id: "11829005", event_name, event, ...more });
  const shared = "auto-merge-on-approval-wake", own = "auto-merge-on-approval-run-5";
  assert.notEqual(shared, LANDER.jobs.arm.concurrency.group, "a run must not wait for the group it holds itself");
  assert.deepEqual([group("schedule"), group("status", { context: "modelplan-gates" }), group("workflow_run", reviewRun(H))], [shared, shared, shared]);
  assert.deepEqual([group("workflow_dispatch"), group("status", { context: "mac-compile" }), group("workflow_run", reviewRun(H, { conclusion: "skipped" })),
    group("schedule", {}, { ref: "refs/heads/x" }), group("schedule", {}, { repository: "someone/modelplan" })], [own, own, own, own, own]);
});

test("the author-token workflow keeps its trust boundary", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/auto-merge-on-approval.yml", import.meta.url), "utf8");
  assert.deepEqual(autoMergeProblems(text), []);
  assert.ok(text.includes("RELEASE_FREEZE: ${{ vars.RELEASE_FREEZE }}"));
  assert.deepEqual(workflowProblems(text, AUTO_MERGE_PATH), []);
  assert.ok(workflowProblems(text, ".github/workflows/other-review.yml").some(p => p.includes("status is reserved")));
  const bad = [
    ["  schedule:\n", "  pull_request:\n  schedule:\n"],
    ["    workflows: [ci, repo checks, merge-gates probe]", "    workflows: [ci, repo checks, merge-gates probe, merge-gates]"],
    ["  schedule:\n", "  pull_request_target:\n    types: [ready_for_review, unlabeled]\n  schedule:\n"],
    ["  schedule:\n", "  pull_request_review:\n  schedule:\n"],
    ["(github.event.workflow_run.head_repository.full_name == github.repository", "(github.repository == github.repository"],
    ["[\"pull_request\",\"pull_request_review\"]", "[\"pull_request\",\"pull_request_review\",\"issue_comment\"]"],
    ["          PR: ${{ inputs.pr }}", "          WAKE_HEAD: ${{ github.event.workflow_run.head_sha }}\n          PR: ${{ inputs.pr }}"],
    // Concurrency (#2553): no shared group for manual runs, no filter that differs from the job's, one queued writer lock.
    ["    && github.event_name != 'workflow_dispatch' && 'auto", "    && 'auto"],
    ["    && (github.event_name != 'status' || github.event.context == 'modelplan-gates')\n    &&", "    &&"],
    ["format('auto-merge-on-approval-run-{0}', github.run_id)", "'auto-merge-on-approval-run'"],
    ["github.run_id) }}\n  cancel-in-progress: false", "github.run_id) }}\n  cancel-in-progress: true"],
    ["github.run_id) }}\n  cancel-in-progress: false", "github.run_id) }}\n  queue: max\n  cancel-in-progress: false"],
    ["      queue: max\n", ""],
    ["      group: auto-merge-on-approval\n", "      group: auto-merge-on-approval-wake\n"],
    ["pyyaml==6.0.2", "pyyaml==6.0.2 ${{ github.head_ref }}"],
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
    // The job condition is repeated in the concurrency group: one copy changed is refused, and so are both changed alike.
    for (const changed of [text.replace(from, to), text.replaceAll(from, to)]) assert.ok(autoMergeProblems(changed).length > 0, to);
  }
  for (const s of ["vars.AUTO_MERGE_ON_APPROVAL != 'off'", "github.ref == 'refs/heads/main'", "github.actor_id == '11829005'"])
    assert.ok(text.includes(s), s);
});

test("a required check bound to an integration without a status publisher is met only by that app's check run", () => {
  const rules = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "linux-ok", integration_id: 15368 }, { context: "modelplan-gates" }] } }];
  assert.deepEqual(requiredChecks(rules), [{ context: "linux-ok", integrationId: 15368 }, { context: "modelplan-gates", integrationId: null }]);
  const req = requiredChecks(rules);
  const run = (appId, conclusion = "SUCCESS") => ({ __typename: "CheckRun", name: "linux-ok", status: "COMPLETED", conclusion, startedAt: "2026-12-04T10:00:00Z", checkSuite: { app: { databaseId: appId } } });
  assert.equal(requiredNotGreen([gate(), run(15368)], req), null);
  assert.match(requiredNotGreen([gate(), run(999)], req), /has not reported/);
  assert.match(requiredNotGreen([gate(), { __typename: "StatusContext", context: "linux-ok", state: "SUCCESS" }], req), /has not reported/);
  assert.match(requiredNotGreen([gate(), run(999), run(15368, "FAILURE")], req), /failure/);
});

// Main's ruleset as GET /rules/branches/main returned it on 2026-12-22, with modelplan-gates bound to the gate App as it
// was while the queue stalled (#2598). Every other check is bound to GitHub Actions.
const ACTIONS_CHECKS = ["ci result", "repo-checks result", "official-visuals result", "transport-fuzz result", "u11-cockpit result", "u11a-aggregate result",
  "u14-harness result", "desktop result", "u10-candidate result", "u14-engine-drive result", "u4-swift-wire result", "u4b-engine-client result", "u6-engine-store-core result"];
const boundRules = (gateApp = 6060975) => [{ type: "merge_queue", parameters: { merge_method: "MERGE" } }, { type: "required_status_checks", ruleset_id: 26672630, parameters: {
  strict_required_status_checks_policy: false, do_not_enforce_on_create: false, required_status_checks: [{ context: "modelplan-gates", ...(gateApp ? { integration_id: gateApp } : {}) },
    ...ACTIONS_CHECKS.map(context => ({ context, integration_id: 15368 }))] } }];
const actionsRuns = (over = {}) => ACTIONS_CHECKS.map(name => ({ ...checkRun(name, "SUCCESS"), ...over[name] }));
// The creator as GraphQL reports it: the App's bot user, whose login has no [bot] suffix there.
const appGate = (state = "SUCCESS", creator = { login: "modelplan-gates", databaseId: 364911924 }) => ({ ...gate(state), creator });

test("#2598 a gate requirement bound to its App is met by that App's commit status, on the whole submission path", async () => {
  assert.equal(GATE_APP.botId, GATE_CREATOR.id);
  const green = [appGate(), ...actionsRuns()];
  for (const rules of [boundRules(), boundRules(null)]) {
    const landed = await lander([pr({ contexts: green })], "on", {}, { rules });
    assert.deepEqual(submissions(landed.gh), [["/pulls/7/merge-async", H]], landed.lines.join("\n"));
  }
  const pair = await lander([parent({ contexts: green }), child({ contexts: green })], "on", stacked(), { rules: boundRules() });
  assert.deepEqual(submissions(pair.gh), [["/pulls/21/merge-async", C]]);
  // The query must ask for the numeric id that this decision needs.
  assert.match(HEAD_ROLLUP, /creator \{ login \.\.\. on Bot \{ databaseId \} \}/);
});

test("#2598 an app-bound requirement fails closed for every other status and keeps its check runs", async () => {
  const none = "#7: none (modelplan-gates has not reported at the head)";
  const cases = [
    [[appGate("PENDING"), ...actionsRuns()], "#7: none (modelplan-gates is pending)"], [[appGate("FAILURE"), ...actionsRuns()], "#7: none (modelplan-gates is failure)"],
    [actionsRuns(), none],
    // Another bot, a person, the right name with another or no id, and no creator at all.
    ...[{ login: "github-actions", databaseId: 41898282 }, { login: "guanbear" }, { login: "modelplan-gates", databaseId: 1 }, { login: "modelplan-gates" }, { login: "modelplan-gates[bot]" }, null]
      .map(creator => [[appGate("SUCCESS", creator), ...actionsRuns()], none]),
    [[gate(), ...actionsRuns()], none],
    // The gate App's status meets only a requirement bound to that App.
    [[appGate(), ...actionsRuns().slice(1), { ...appGate(), context: "ci result" }], "#7: none (ci result has not reported at the head)"],
    [[appGate(), ...actionsRuns({ "ci result": { conclusion: "FAILURE" } })], "#7: none (ci result is failure)"],
    [[appGate(), ...actionsRuns({ "ci result": { checkSuite: { app: { databaseId: 6060975 } } } })], "#7: none (ci result has not reported at the head)"],
  ];
  for (const [contexts, line] of cases) {
    const { gh, lines } = await lander([pr({ contexts })], "on", {}, { rules: boundRules() });
    assert.deepEqual(writes(gh), [], line);
    assert.ok(lines.includes(line), `${line}\n${lines.join("\n")}`);
  }
  const other = await lander([pr({ contexts: [appGate(), ...actionsRuns()] })], "on", {}, { rules: boundRules(15368) });
  assert.deepEqual(writes(other.gh), []);
});

// ---- #2705: a workflow run that has not reported its required check yet ----
const REPO_CHECKS = ".github/workflows/repo-checks.yml";
const greenPr = (over = {}) => pr({ contexts: [appGate(), ...actionsRuns()], ...over });
const runReads = gh => gh.calls.filter(([kind, path]) => kind === "PAGES" && headRunsOf(path)).length;
const withRuns = (...more) => ({ rules: boundRules(), headRunPage: head => ({ complete: true, items: headRuns(head, more) }) });

test("#2705 an older success with a newer unfinished run of the same required check is not submitted", async () => {
  for (const status of ["queued", "in_progress", "waiting", "pending", "requested"]) {
    const { gh, lines, result } = await lander([greenPr()], "on", {}, withRuns({ path: REPO_CHECKS, status, conclusion: null }));
    assert.deepEqual(writes(gh), [], status);
    assert.equal(result.failed, 0);
    assert.ok(lines.includes(`#7: none (a workflow run of repo-checks result is ${status} at the head)`), lines.join("\n"));
  }
  // An unfinished run that reports no required check holds nobody.
  const other = await lander([greenPr()], "on", {}, withRuns({ path: ".github/workflows/review-label.yml", status: "queued", conclusion: null }));
  assert.deepEqual(submissions(other.gh), [["/pulls/7/merge-async", H]]);
  assert.equal(runReads(other.gh), 3, "collection, fresh read, final read");
});

test("#2705 an unreadable list of workflow runs waits and is not an error", async () => {
  const without = headRuns(H).filter(r => r.path !== REPO_CHECKS);
  const pages = [
    () => { throw new Error("HTTP 502"); }, () => ({ complete: false, items: headRuns(H) }), () => ({ complete: true, items: null }), () => null,
    ...[{ status: undefined }, { status: null }, { path: undefined }, { head_sha: H2 }, { event: undefined }]
      .map(over => () => ({ complete: true, items: headRuns(H, [{ path: REPO_CHECKS, status: "completed", ...over }]) })),
  ];
  for (const headRunPage of pages) {
    const { gh, lines, result } = await lander([greenPr()], "on", {}, { rules: boundRules(), headRunPage });
    assert.deepEqual(writes(gh), []);
    assert.equal(result.failed, 0);
    assert.ok(lines.includes("#7: none (workflow runs at the head are unreadable)"), lines.join("\n"));
  }
  for (const items of [[], without]) {
    const { gh } = await lander([greenPr()], "on", {}, { rules: boundRules(), headRunPage: () => ({ complete: true, items }) });
    assert.deepEqual(writes(gh), [], "a green check without any run of its workflow");
  }
});

test("#2705 a run that is queued after the PR was judged stops the submission on the fresh and on the final read", async () => {
  for (const [from, line] of [[2, /action dropped on fresh read \(a workflow run of repo-checks result is queued/], [3, /submission dropped on final read \(a workflow run of repo-checks result is queued/]]) {
    let reads = 0;
    const headRunPage = head => ({ complete: true, items: headRuns(head, ++reads >= from ? [{ path: REPO_CHECKS, status: "queued" }] : []) });
    const { gh, lines } = await lander([greenPr()], "on", {}, { rules: boundRules(), headRunPage });
    assert.deepEqual(writes(gh), []);
    assert.match(lines.join("\n"), line);
  }
});

test("#2705 a waiting PR keeps an earlier auto-merge request, holds no lower priority and leaves no evidence", async () => {
  const queued = { rules: boundRules(), headRunPage: head => ({ complete: true, items: headRuns(head, head === H ? [{ path: REPO_CHECKS, status: "queued" }] : []) }) };
  assert.deepEqual(writes((await lander([greenPr(armed)], "on", {}, queued)).gh), []);
  const low = greenPr({ number: 8, headRefOid: H2, labels: ["priority:P2"] });
  assert.deepEqual(submissions((await lander([greenPr(), low], "on", {}, queued)).gh), [["/pulls/8/merge-async", H2]]);
  const store = memory();
  const red = Array.from({ length: 20 }, (_, i) => greenPr({ number: 100 + i, headRefOid: sha(100 + i), contexts: [appGate("FAILURE"), ...actionsRuns()] }));
  // The waiting PR is evaluated first; the sweep that cannot evaluate everything saves its evidence.
  await run(env("on"), { gh: fakeGh([greenPr({ labels: ["priority:P0"] }), ...red], queued), now: NOW, out: quiet, store });
  const kept = parseEvidence(store.raw(), NOW);
  assert.ok(kept.size > 0);
  assert.ok(!kept.has(7));
});

test("#2705 a stack waits for an unfinished run of any included member", async () => {
  const green = [appGate(), ...actionsRuns()];
  const stack = [parent({ contexts: green }), child({ contexts: green })];
  const at = held => ({ rules: boundRules(), headRunPage: head => ({ complete: true, items: headRuns(head, head === held ? [{ path: REPO_CHECKS, status: "queued" }] : []) }) });
  assert.deepEqual(submissions((await lander(stack, "on", stacked(), at(stack[0].headRefOid))).gh), []);
  // The verified parent below a waiting child still lands alone.
  assert.deepEqual(submissions((await lander(stack, "on", stacked(), at(C))).gh), [[`/pulls/${stack[0].number}/merge-async`, stack[0].headRefOid]]);
});

test("#2705 the workflow runs are read only for a PR that nothing else holds back, and only for checks that a workflow reports", async () => {
  const held = await lander([greenPr({ labels: ["priority:P1", "hold"] })], "on", {}, { rules: boundRules() });
  assert.equal(runReads(held.gh), 0);
  const gateOnly = await lander([pr()], "on");
  assert.deepEqual([runReads(gateOnly.gh), submissions(gateOnly.gh).length], [0, 1]);
  const required = requiredChecks(boundRules());
  assert.equal(unfinishedRun(headRuns(H), required, H), null);
  assert.equal(unfinishedRun(undefined, required, H), "workflow runs at the head are unreadable");
  // A required check whose workflow is not known waits for every run at the head.
  const probe = { path: ".github/workflows/merge-gates-probe.yml", status: "in_progress" };
  assert.match(unfinishedRun(headRuns(H, [probe]), ["new result"], H), /new result is in_progress/);
  assert.equal(unfinishedRun(headRuns(H, [probe]), required, H), null);
  // A check of another app is not reported by a workflow run.
  assert.equal(unfinishedRun([], [{ context: "other", integrationId: 1 }], H), null);
});

test("#2598 the proof before a write covers the bound gate status and its publisher", async () => {
  const rules = boundRules();
  const required = requiredChecks(rules);
  const proof = status => JSON.parse(requiredEvidence([status, ...actionsRuns()], required)).find(([name, app]) => name === "modelplan-gates" && app === 6060975)[2];
  assert.equal(proof(appGate()).length, 1);
  assert.notDeepEqual(proof(appGate()), proof(appGate("PENDING")));
  assert.deepEqual(proof(appGate("SUCCESS", { login: "modelplan-gates", databaseId: 1 })), []);
  // On a later check page the status is republished by someone else, or turns pending, after the PR was judged.
  for (const later of [appGate("SUCCESS", { login: "modelplan-gates", databaseId: 1 }), appGate("PENDING")]) {
    const nextRollup = (_, calls) => lastRollup([calls.some(([kind]) => kind === "PRIORITIES") ? later : appGate(), ...actionsRuns()]);
    const { gh, lines } = await lander([pr({ contexts: filler(100), pageInfo: firstRollup })], "on", {}, { rules, nextRollup });
    assert.deepEqual(submissions(gh), []);
    assert.ok(lines.includes("#7: submission dropped on final read (required checks changed)"), lines.join("\n"));
  }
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
  assert.ok(withoutPyYaml(() => autoMergeProblems(text.replaceAll("github.actor_id == '11829005'", "true"))).some((p) => /actor_id/.test(p)));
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
  const gh = fakeGh([pr()], { putError: evil });
  const r = await run(env("on"), { gh, out: (l) => lines.push(l), now: NOW });
  assert.equal(r.failed, 1);
  const log = lines.join("\n");
  assert.doesNotMatch(log, /forged|ghp_|SECRET/);
  assert.match(log, /#7: submit failed \(no_rights\)/);
  assert.equal(errorCode(new Error("POST graphql: HTTP 502 <html>x")), "http_502");
  assert.equal(errorCode(new Error('graphql: [{"message":"weird ::notice::"}]')), "graphql_error");
  assert.equal(errorCode(new Error("boom")), "error");
  const odd = fakeGh([pr({ removals: [{ createdAt: new Date(NOW - 1000).toISOString(), reason: "x\n::error::pwn" }] })]);
  const out2 = [];
  await run(env("on", { PR: "7" }), { gh: odd, out: (l) => out2.push(l), now: NOW });
  assert.ok(out2.every((l) => !l.startsWith("::error::pwn")));
});

for (const number of [2224, 2308, 2548, 2228, 1908]) {
  test(`#2565 excludes #${number} from standalone submissions and withdrawals`, async () => {
    const candidate = over => pr({ number, id: `PR_${number}`, ...over });
    const removed = [{ reason: "manual", createdAt: new Date(NOW - 60_000).toISOString(), beforeCommit: { oid: H } }];
    const retry = [{ ...removed[0], reason: "unknown", createdAt: new Date(NOW - RETRY_AFTER_MS - 1000).toISOString() }];
    for (const [sw, more] of [["on", {}], [`canary:${number}`, {}], ["on", { PR: String(number), GITHUB_EVENT_NAME: "workflow_dispatch" }]]) {
      for (const over of [{}, { removals: retry }, { ...armed, removals: removed }, { ...armed, labels: ["hold"] },
        { ...armed, isDraft: true }, { ...armed, contexts: [gate("PENDING")] }, { ...armed, isInMergeQueue: true }]) {
        const { gh, result } = await lander([candidate(over)], sw, more);
        assert.deepEqual(writes(gh), [], JSON.stringify({ sw, more, over }));
        assert.deepEqual(result, { acted: [], failed: 0 });
      }
      const frozen = await lander([candidate(armed)], sw, { ...more, RELEASE_FREEZE: "on" });
      assert.deepEqual(disarms(frozen.gh), [`PR_${number}`]);
      assert.deepEqual(submissions(frozen.gh), []);
      assert.equal(frozen.result.failed, 0);
      for (const over of [{}, { ...armed, isInMergeQueue: true }]) {
        const held = await lander([candidate(over)], sw, { ...more, RELEASE_FREEZE: "on" });
        assert.deepEqual(writes(held.gh), []);
        assert.equal(held.result.failed, 0);
      }
      const higher = pr({ number: 8, id: "PR_8", headRefOid: H2 });
      const low = candidate({ ...armed, labels: ["priority:P2"] });
      const { gh } = await lander([low, higher], sw, more);
      assert.deepEqual(gh.calls.filter(([kind, v]) => kind === "DISARM" && v.id === low.id), []);
    }
    assert.deepEqual(writes((await lander([candidate({ removals: removed })], "on",
      { PR: String(number), FORCE: "true", GITHUB_EVENT_NAME: "workflow_dispatch" })).gh), []);
  });

  test(`#2565 excludes #${number} from stack submissions and withdrawals`, async () => {
    const bottom = parent({ number, id: `PR_${number}` });
    const top = child({ number: 3000, id: "PR_3000" });
    const trialTop = child({ number, id: `PR_${number}` });
    for (const [sw, more] of [["on", stacked()], [`canary:${number},3000`, stacked()],
      ["on", stacked({ PR: "3000", GITHUB_EVENT_NAME: "workflow_dispatch" })]]) {
      assert.deepEqual(writes((await lander([bottom, top], sw, more)).gh), []);
    }
    for (const [sw, more] of [["on", stacked()], [`canary:20,${number}`, stacked()]]) {
      assert.deepEqual(submissions((await lander([parent(), trialTop], sw, more)).gh), [["/pulls/20/merge-async", P]]);
      for (const over of [{ ...armed, labels: ["hold"] }, { ...armed, contexts: [gate("PENDING")] },
        { ...armed, isDraft: true }, { ...armed, labels: ["priority:P2"] },
        { ...armed, removals: [{ reason: "manual", createdAt: new Date(NOW - 60_000).toISOString() }] }]) {
        const higher = pr({ number: 8, id: "PR_8", headRefOid: H2 });
        for (const prs of [[parent({ number, id: bottom.id, ...over }), top, higher],
          [parent(), child({ number, id: trialTop.id, ...over }), higher]]) {
          const scope = sw === "on" ? sw : `canary:${prs.map(p => p.number).join(",")}`;
          const { gh, result, lines } = await lander(prs, scope, more);
          assert.equal(result.failed, 0, lines.join("\n"));
          assert.deepEqual(gh.calls.filter(([kind, v]) => kind === "DISARM" && v.id === `PR_${number}`), []);
          const dispatch = await lander(prs, "on", stacked({ PR: String(number), GITHUB_EVENT_NAME: "workflow_dispatch" }));
          assert.deepEqual(writes(dispatch.gh), []);
          assert.equal(dispatch.result.failed, 0);
        }
      }
    }
    assert.deepEqual(writes((await lander([parent(), trialTop], "on",
      stacked({ PR: String(number), FORCE: "true", GITHUB_EVENT_NAME: "workflow_dispatch" }))).gh), []);
  });
}

test("#2565 ordinary PRs still submit and withdraw beside excluded PRs", async () => {
  const { gh, result } = await lander([pr(), pr({ number: 8, id: "PR_8", headRefOid: H2, ...armed, labels: ["hold"] }),
    pr({ number: 2224, id: "PR_2224", labels: ["priority:P0"] })], "on");
  assert.deepEqual(submissions(gh), [["/pulls/7/merge-async", H]]);
  assert.deepEqual(disarms(gh), ["PR_8"]);
  assert.equal(result.failed, 0);
});

test("#2565 a later sensitive head takes a trial PR back and withdraws native auto-merge", async () => {
  const old = pr({ number: 2224, id: "PR_2224", ...armed });
  const next = pr({ number: 2224, id: "PR_2224", headRefOid: H2, ...armed });
  const trialFiles = { [H]: ordinaryFiles, [H2]: [{ filename: "cli/internal/consent/consent.go", status: "modified", additions: 1, deletions: 0, patch: "+change" }] };
  const first = await lander([old], "on", {}, { trialFiles });
  assert.deepEqual(writes(first.gh), []);
  for (const more of [{}, { PR: "2224", FORCE: "true", GITHUB_EVENT_NAME: "workflow_dispatch" }]) {
    const result = await lander([next], "on", more, { trialFiles });
    assert.deepEqual(disarms(result.gh), ["PR_2224"]);
    assert.deepEqual(submissions(result.gh), []);
    assert.equal(result.result.failed, 0);
  }
  const ordinary = await lander([{ ...next, autoMergeRequest: null }], "on", {}, { trialFiles });
  assert.deepEqual(submissions(ordinary.gh), [["/pulls/2224/merge-async", H2]]);
});

test("#2603 leaves a queued, ineligible trial PR alone", async () => {
  const p = pr({ number: 2224, id: "PR_2224", ...armed, isInMergeQueue: true });
  const trialFiles = { [H]: [{ filename: "cli/internal/consent/consent.go", status: "modified", additions: 1, deletions: 0, patch: "+change" }] };
  for (const more of [{}, { RELEASE_FREEZE: "on" }, { PR: "2224", FORCE: "true", GITHUB_EVENT_NAME: "workflow_dispatch" }]) {
    const { gh, result } = await lander([p], "on", more, { trialFiles });
    assert.deepEqual(writes(gh), []);
    assert.equal(result.failed, 0);
  }
});

test("#2565 visual renames and incomplete or unreadable trial file lists withdraw native auto-merge", async () => {
  const p = pr({ number: 2224, id: "PR_2224", ...armed });
  for (const files of [
    [{ filename: "scripts/new.mjs", previous_filename: "schema/app-cli/app-server.json", status: "renamed", additions: 0, deletions: 0 }],
    { items: ordinaryFiles, complete: false },
    [{ filename: ".github/workflows/ci.yml", status: "modified", additions: 2, deletions: 0, patch: "+ordinary: true" }],
    new Error("file read failed"),
    [],
    [{ filename: "scripts/new.mjs", status: "renamed", additions: 0, deletions: 0 }],
  ]) {
    const { gh, result } = await lander([p], "on", {}, { trialFiles: { [H]: files } });
    assert.deepEqual(disarms(gh), ["PR_2224"]);
    assert.deepEqual(submissions(gh), []);
    assert.equal(result.failed, 0);
  }
});

test("#2565 revoked stack member withdraws its own request even if stack landing is disabled", async () => {
  const trial = child({ number: 2224, id: "PR_2224", ...armed });
  const trialFiles = { [C]: [{ filename: "schema/app-cli/app-server.json", status: "modified", additions: 1, deletions: 0, patch: "+change" }] };
  for (const more of [stacked(), stacked({ AUTO_MERGE_STACKS: "off" }), stacked({ PR: "2224" }), stacked({ PR: "2224", FORCE: "true" })]) {
    const { gh, result } = await lander([parent(), trial], "on", more, { trialFiles });
    assert.deepEqual(disarms(gh), ["PR_2224"]);
    assert.deepEqual(submissions(gh), []);
    assert.equal(result.failed, 0);
  }
});

const iso = ms => new Date(ms).toISOString();
const FREEZE_VARIABLE = "/actions/variables/RELEASE_FREEZE";
const SEEN = "unresolved submissions: none";
// GitHub's Actions side of a freeze: the variable with its change time, and the finished lander runs. Time moves only in
// wait. A run's start is relative to NOW, when the variable is set. tick(n): called after the nth wait.
function landerActions({ runs = [frozenRun()], value = "off", changedAt = NOW - 3_600_000, tick = () => {} } = {}) {
  let time = NOW, waits = 0;
  return {
    runs, waits: () => waits, clock: () => time,
    variable: () => ({ name: "RELEASE_FREEZE", value, updated_at: iso(changedAt) }),
    set(next) { value = next; changedAt = time; },
    async wait(ms) { time += ms; await tick(++waits); },
    async get(path) {
      if (path === FREEZE_VARIABLE) {
        if (value instanceof Error) throw value;
        return this.variable();
      }
      const [, kind, id] = /^\/(actions\/runs|check-runs)\/(\d+)\/(?:jobs|annotations)$/.exec(path) ?? [];
      const of = runs.find(r => r.id === Number(id));
      if (kind === "actions/runs") return { jobs: [{ id: of.id, status: "completed", started_at: iso(NOW + of.start) }] };
      if (kind) return of.report ? [{ title: "Release freeze seen", message: of.report }] : [];
      assert.equal(path, "/actions/workflows/auto-merge-on-approval.yml/runs?branch=main&status=completed&per_page=100");
      return { workflow_runs: runs.map(r => ({ id: r.id, run_attempt: 1, conclusion: r.conclusion ?? "success", updated_at: iso(NOW + r.start + 50_000) })) };
    },
  };
}
function frozenRun(over = {}) { return { id: 1, start: 1000, report: SEEN, ...over }; }

// The operator's freeze command uses the live repository and PR state, independent of the lander switch.
function freezeFixture(over = {}) {
  const candidates = [2224, 2308, 2548, 2228, 1908].map(number => pr({ number, id: `PR_${number}`, ...armed, ...over[number] }));
  const calls = [], lines = [];
  const actions = landerActions(over);
  let allowAutoMerge = true;
  const gh = {
    async get(path) {
      if (path !== "") return actions.get(path);
      assert.equal(path, "");
      calls.push(["settings read", allowAutoMerge]);
      return { allow_auto_merge: allowAutoMerge };
    },
    async post(path, body) {
      calls.push(["post", path, body]);
      actions.set(body.value);
      return null;
    },
    async patch(path, body) {
      calls.push(["patch", path, body]);
      if (path === "") allowAutoMerge = body.allow_auto_merge;
      else { assert.equal(path, FREEZE_VARIABLE); actions.set(body.value); }
    },
    async graphql(query, vars) {
      if (query.includes("disablePullRequestAutoMerge")) {
        calls.push(["withdraw", vars.id]);
        const p = candidates.find(p => p.id === vars.id);
        if (!over.keepArmed) p.autoMergeRequest = null;
        return {};
      }
      const p = candidates.find(p => p.number === vars.number);
      calls.push(["read", p.number, !!p.autoMergeRequest]);
      return { repository: { pullRequest: structuredClone(p) } };
    },
  };
  const activate = sw => run(env(sw), { gh, activateFreeze: true, out: line => lines.push(line), clock: actions.clock, wait: actions.wait });
  return { activate, calls, lines, actions };
}

test("#2603 freeze activation withdraws and reads back every trial before setting the variable", async () => {
  for (const sw of ["off", "canary:7"]) {
    const { activate, calls } = freezeFixture();
    assert.equal((await activate(sw)).failed, 0);
    assert.deepEqual(calls.filter(([kind]) => kind === "withdraw").map(([, id]) => id), [2224, 2308, 2548, 2228, 1908].map(n => `PR_${n}`));
    const set = calls.findIndex(([, path]) => path === FREEZE_VARIABLE);
    assert.deepEqual(calls[set], ["patch", FREEZE_VARIABLE, { name: "RELEASE_FREEZE", value: "on" }]);
    const unarmed = list => list.filter(([kind, , armed]) => kind === "read" && !armed).map(([, n]) => n);
    assert.deepEqual(unarmed(calls.slice(0, set)), [2224, 2308, 2548, 2228, 1908]);
    // #2648: and once more after a lander run has reported the freeze.
    assert.deepEqual([...new Set(unarmed(calls.slice(set)))], [2224, 2308, 2548, 2228, 1908]);
  }
  const { activate, calls } = freezeFixture({ keepArmed: true });
  assert.notEqual((await activate("off")).failed, 0);
  assert.ok(!calls.some(([, path]) => path === "/actions/variables/RELEASE_FREEZE"));
});

test("#2603 freeze activation reports queued trial numbers and waits for the queue", async () => {
  const { activate, calls, lines } = freezeFixture({ 2224: { isInMergeQueue: true }, 2308: { isInMergeQueue: true } });
  assert.notEqual((await activate("off")).failed, 0);
  for (const n of [2224, 2308]) {
    assert.ok(lines.some(line => line.includes(`#${n}`) && line.includes("queue")));
    assert.ok(!calls.some(([kind, id]) => kind === "withdraw" && id === `PR_${n}`));
  }
  assert.ok(!calls.some(([, path]) => path === "/actions/variables/RELEASE_FREEZE"));
});

test("#2603 freeze activation disables native arming before draining trial requests", async () => {
  const { activate, calls } = freezeFixture();
  assert.equal((await activate("off")).failed, 0);
  assert.deepEqual(calls.slice(0, 2), [["patch", "", { allow_auto_merge: false }], ["settings read", false]]);
});

test("#2565 removed #2511 is an ordinary lander candidate again", async () => {
  const original = pr({ number: 2511, id: "PR_2511" });
  assert.deepEqual(submissions((await lander([original], "on")).gh), [["/pulls/2511/merge-async", H]]);
  assert.deepEqual(disarms((await lander([pr({ number: 2511, id: "PR_2511", ...armed, labels: ["hold"] })], "on")).gh), ["PR_2511"]);
});

const lostEligibility = { [H]: [{ filename: "schema/app-cli/app-server.json", status: "modified", additions: 1, deletions: 0, patch: "+change" }] };
const active = lines => lines.some(line => line.startsWith("Release freeze active"));

test("#2648 a hidden sweep that submits while the freeze is activated ends before activation reports success", async () => {
  for (const number of [2224, 7]) {
    const candidate = pr({ number, id: `PR_${number}` });
    const others = [2224, 2308, 2548, 2228, 1908].filter(n => n !== number).map(n => pr({ number: n, id: `PR_${n}`, state: "CLOSED" }));
    const base = fakeGh([candidate, ...others], { trialFiles: lostEligibility });
    const lines = [];
    let landed = false, submitting, release, sweep;
    const atSubmit = new Promise(ok => { submitting = ok; }), released = new Promise(ok => { release = ok; });
    // No listing ever shows the running sweep. The concurrency group lets a frozen run finish only after it.
    const runs = [];
    const actions = landerActions({ runs, async tick(n) {
      if (n !== 2) return;
      release();
      await sweep;
      runs.push(frozenRun());
    } });
    let allowAutoMerge = true;
    const gh = { ...base,
      get: async path => path === "" ? { allow_auto_merge: allowAutoMerge } : path === FREEZE_VARIABLE || /^\/(actions|check-runs)\//.test(path) ? actions.get(path) : base.get(path),
      async patch(path, body) { if (path === "") allowAutoMerge = body.allow_auto_merge; else actions.set(body.value); },
      async put(...args) {
        submitting();
        await released;
        candidate.isInMergeQueue = landed = true;
        return base.put(...args);
      },
    };
    // The sweep started with freeze off and stops right at its submission; then the freeze is activated.
    sweep = run(env("on"), { gh, now: NOW, out: quiet });
    await Promise.race([atSubmit, sweep.then(() => assert.fail("the sweep ended without a submission"))]);
    const result = await run(env("on"), { gh, activateFreeze: true, out: line => lines.push(line), clock: actions.clock, wait: actions.wait });
    const landedFirst = landed;
    release();
    await sweep;
    assert.ok(landedFirst, `#${number}: activation ended before the submission did`);
    assert.deepEqual(submissions(base), [[`/pulls/${number}/merge-async`, H]]);
    // A trial PR that this submission queued stops the confirmation; an ordinary queued PR belongs to GitHub.
    assert.deepEqual([result.failed > 0, active(lines)], number === 2224 ? [true, false] : [false, true], lines.join("\n"));
    if (number === 2224) assert.ok(lines.some(line => line.includes("#2224: in the merge queue")));
  }
});

test("#2648 an absent RELEASE_FREEZE variable is off: sweeps land and never read it", async () => {
  // GitHub gives the workflow an empty string for a variable that does not exist; fakeGh refuses any read of it.
  for (const [prs, more, path] of [[[pr()], {}, "/pulls/7/merge-async"], [[parent(), child()], stacked(), "/pulls/21/merge-async"]]) {
    const { gh, lines, result } = await lander(prs, "on", { ...more, RELEASE_FREEZE: "" });
    assert.deepEqual(submissions(gh).map(([p]) => p), [path], lines.join("\n"));
    assert.equal(result.failed, 0);
    assert.ok(!lines.some(line => line.includes("Release freeze seen")));
  }
});

test("#2648 activation creates the variable when it does not exist, and stops on any other error", async () => {
  const absent = freezeFixture({ value: new Error("GET /actions/variables/RELEASE_FREEZE: HTTP 404 Not Found") });
  assert.equal((await absent.activate("on")).failed, 0, absent.lines.join("\n"));
  assert.deepEqual(absent.calls.filter(([, path]) => path?.startsWith?.("/actions/")), [["post", "/actions/variables", { name: "RELEASE_FREEZE", value: "on" }]]);
  assert.equal(absent.actions.variable().value, "on");
  const denied = freezeFixture({ value: new Error("GET /actions/variables/RELEASE_FREEZE: HTTP 403 Forbidden") });
  assert.notEqual((await denied.activate("on")).failed, 0);
  assert.ok(denied.lines.some(line => line.startsWith("Release freeze not confirmed")) && !active(denied.lines));
  assert.ok(!denied.calls.some(([, path]) => path?.startsWith?.("/actions/")));
});

test("#2648 only a run that started after the freeze was set and reported it confirms activation", async () => {
  for (const [label, over] of [["started before", { start: -1000 }], ["started in the same second", { start: 0 }], ["did not see it", { report: null }], ["skipped", { conclusion: "skipped" }]]) {
    const { activate, actions, lines } = freezeFixture({ runs: [frozenRun(over)] });
    assert.notEqual((await activate("on")).failed, 0, label);
    assert.equal(actions.waits() * 60_000, FREEZE_WAIT_MS);
    assert.equal(actions.variable().value, "on");
    assert.ok(!active(lines) && lines.some(line => line.startsWith("Release freeze NOT confirmed")), label);
  }
  // A retry keeps the change time of the first attempt.
  const retry = freezeFixture({ value: "on", changedAt: NOW - 120_000, runs: [frozenRun({ start: -60_000 })] });
  assert.equal((await retry.activate("on")).failed, 0);
  assert.ok(!retry.calls.some(([, path]) => path === FREEZE_VARIABLE));
});

test("#2648 a submission without a known outcome is carried until GitHub settles it, and stops the freeze", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lander-submissions-"));
  try {
    const file = path.join(dir, "record.json");
    const sweep = async (more = {}, change = () => {}, candidate = pr(), at = NOW) => {
      const gh = fakeGh([candidate]), lines = [];
      change(gh);
      await run(env("on", { LANDER_READINESS_FILE: file, ...more }), { gh, now: at, out: line => lines.push(line) });
      return { gh, notice: lines.find(line => line.startsWith("::notice"))?.split("::").at(-1) };
    };
    const frozen = (...args) => sweep({ RELEASE_FREEZE: "on" }, ...args);
    const saved = () => JSON.parse(fs.readFileSync(file, "utf8")).submissions;
    const seed = (...submissions) => fs.writeFileSync(file, JSON.stringify({ submissions }));
    const lost = { number: 7, head: H, uuid: null, state: "response lost" }, pending = { ...lost, uuid: MERGE_UUID, state: "pending" };
    const answer = status => gh => { const get = gh.get; gh.get = async p => p.endsWith(MERGE_UUID) ? { status } : get(p); };

    // Not restored: the run says so, and leaves a record that the next run can restore.
    const unavailable = (await frozen()).notice;
    assert.equal(unavailable, "submission record unavailable");
    assert.equal((await frozen()).notice, SEEN);

    // The record exists before the request leaves, so a sweep that dies in it leaves it behind. Time settles nothing.
    seed();
    await sweep({}, gh => { gh.put = async () => { assert.deepEqual(saved(), [lost]); throw new Error("socket closed"); }; });
    assert.equal((await frozen(undefined, pr({ isInMergeQueue: true }), NOW + 24 * 3_600_000)).notice, "unresolved submissions: #7 (response lost)");
    for (const settled of [{ state: "MERGED" }, { state: "CLOSED" }, { headRefOid: H2 }]) {
      seed(lost, pending);
      assert.equal((await frozen(undefined, pr(settled))).notice, SEEN);
      // The emptied list is left to be saved over the older cache.
      assert.deepEqual(saved(), []);
    }

    // A second submission of the same PR never replaces the first, whatever becomes of it.
    const both = "unresolved submissions: #7 (pending), #7 (response lost)";
    for (const [put, open] of [
      [async () => ({ status: "enqueued" }), [pending]],
      [async () => { throw new Error("HTTP 409 already pending"); }, [pending]],
      [async () => { throw new Error("HTTP 502 Bad Gateway"); }, [pending, lost]],
    ]) {
      seed(pending);
      const { gh } = await sweep({}, gh => { answer("pending")(gh); gh.put = async (...args) => { gh.calls.push(["PUT", ...args]); return put(); }; });
      assert.equal(submissions(gh).length, 1);
      assert.deepEqual(saved(), open);
    }
    // Evidence in the same file does not replace the record.
    const store = evidenceFile(file);
    store.load(NOW); store.save(new Map());
    const open = (await frozen(answer("pending"))).notice;
    assert.equal(open, both);
    assert.equal((await frozen(answer("enqueued"))).notice, "unresolved submissions: #7 (response lost)");

    for (const report of [open, unavailable]) {
      const { activate, lines, actions } = freezeFixture({ runs: [frozenRun({ report })] });
      assert.notEqual((await activate("on")).failed, 0);
      assert.ok(!active(lines) && lines.includes(`Release freeze not confirmed: ${report}`), lines.join("\n"));
      actions.runs.unshift(frozenRun({ id: 2, start: 200_000 }));
      assert.equal((await activate("on")).failed, 0);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("#2648 every lander job holds the one concurrency group that the freeze relies on", () => {
  const jobs = Object.values(LANDER.jobs);
  assert.deepEqual(jobs.map(job => job.concurrency.group), ["auto-merge-on-approval"]);
  assert.equal(jobs[0].concurrency["cancel-in-progress"], false);
});
