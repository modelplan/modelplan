// SPDX-License-Identifier: MIT
// #2724: the lander submits a PR again by itself when only a hosted Mac was missing (scripts/auto-merge/mac-retry.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { run } from "../auto-merge/arm.mjs";
import { MAC_SUBMISSIONS, queueHold, RETRY_AFTER_MS } from "../auto-merge/decide.mjs";
import { MAC_PATHS, needsMac, recordSubmissions } from "../auto-merge/mac-retry.mjs";
import { queueEvidence } from "../auto-merge/admission.mjs";
import { NOT_ACQUIRED } from "../merge-gates/hosted-retry.mjs";
import { queueSmokeLayout } from "../merge-gates/queue-mac.mjs";
import { ciState } from "../merge-gates/rules.mjs";

const REPO = "modelplan/modelplan";
const MIN = 60_000, HOUR = 60 * MIN;
const HEAD = "a".repeat(40), BASE = "d".repeat(40);
const REMOVED = Date.parse("2026-12-22T14:31:16Z");
const iso = (ms) => new Date(ms).toISOString();
const sha = (n) => n.toString(16).padStart(40, "0");
const BOT = { login: "modelplan-gates[bot]", id: 364911924 };
const GREEN = { context: "modelplan-gates", state: "success", creator: BOT };
const VERDICT = "group native-smoke hosted Mac infrastructure: attempt limit reached";

// GitHub's records of a job that got no runner, of one that ran, and of one that failed.
const missingMac = (id) => ({ id, name: "native-smoke", status: "completed", conclusion: "cancelled", runner_id: 0, runner_name: "", runner_group_name: "", labels: ["macos-15"], steps: [] });
const ran = (id, name, conclusion = "success") => ({ id, name, status: "completed", conclusion, runner_id: 7, runner_name: "GitHub Actions 7", runner_group_name: "GitHub Actions",
  labels: ["ubuntu-latest"], steps: [{ name: "Run tests", conclusion }] });

// One removal of a PR and the merge group behind it. jobs: those of the desktop run, in every attempt that `attempts` (by
// attempt number) does not list.
function removal(n, { at = REMOVED, reason = "failed_checks", head = HEAD, group = sha(9000 + n), number = 7, jobs, attempts = {}, notes = [{ message: NOT_ACQUIRED }], description = VERDICT, statuses = [], runs = [], desktop = {} } = {}) {
  const id = 100 * n;
  return { event: { createdAt: iso(at), reason, beforeCommit: { oid: group } }, group, head, id, notes, number, attempts,
    jobs: jobs ?? [missingMac(id + 1), ran(id + 2, "queue-scope")],
    statuses: [{ context: "modelplan-gates", state: "failure", creator: BOT, description }, ...statuses],
    runs: [{ id, path: ".github/workflows/desktop.yml", status: "completed", conclusion: "failure", run_attempt: 2, ...desktop }, { id: id + 50, path: ".github/workflows/ci.yml", status: "completed", conclusion: "success", run_attempt: 1 }, ...runs]
      .map((r) => ({ head_sha: group, event: "merge_group", head_repository: { full_name: REPO }, head_branch: `gh-readonly-queue/main/pr-${number}-${BASE}`, ...r })) };
}
function pr(removals = [], over = {}) {
  const { number = 7, head = HEAD, labels = ["priority:P1"], committedDate = iso(REMOVED - 2 * HOUR), ...rest } = over;
  return { id: `PR_${number}`, number, state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: head, isCrossRepository: false, isInMergeQueue: false,
    stack: null, stackEntry: null, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, headRepository: { nameWithOwner: REPO },
    author: { login: "guanbear", databaseId: 11829005 }, labels: { nodes: labels.map((name) => ({ name })) }, autoMergeRequest: null,
    commits: { nodes: [{ commit: { oid: head, committedDate, statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false },
      nodes: [{ __typename: "StatusContext", context: "modelplan-gates", state: "SUCCESS" }] } } } }] },
    timelineItems: { nodes: removals.map((r) => r.event) }, releases: { nodes: [], pageInfo: { hasPreviousPage: false } }, ...rest };
}
// queue: the PR numbers in the merge queue; files: the changed paths by PR; earlier: the page of removal events before the PR's.
function github(prs, removals, { queue = [], files = {}, earlier = [], unreadable = () => false, onSubmit = () => {} } = {}) {
  const writes = [];
  const read = (path) => { if (unreadable(path)) throw new Error("HTTP 502 fixture"); };
  const find = (number) => prs.find((p) => p.number === number) ?? null;
  return {
    writes,
    async get(path) {
      read(path);
      if (path === "/rules/branches/main") return [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "modelplan-gates" }] } }];
      const commit = removals.find((r) => path === `/commits/${r.group}`);
      if (commit) return { parents: [{ sha: BASE }, { sha: commit.head }] };
      const job = /^\/check-runs\/(\d+)\/annotations$/.exec(path);
      if (job) return removals.find((r) => [r.jobs, ...Object.values(r.attempts)].flat().some((j) => j.id === Number(job[1]))).notes;
      throw new Error(`unexpected GET ${path}`);
    },
    async pages(path) {
      read(path);
      const page = (items) => ({ complete: true, items });
      const group = removals.find((r) => path.includes(r.group));
      if (path.startsWith("/actions/runs?")) return page(group.runs);
      if (path.endsWith("/statuses")) return page(group ? group.statuses : [GREEN]);
      const changed = /^\/pulls\/(\d+)\/files$/.exec(path);
      if (changed) return page((files[changed[1]] ?? ["docs/a.txt"]).map((filename) => ({ filename, status: "modified" })));
      throw new Error(`unexpected pages ${path}`);
    },
    async runJobs(r) {
      read(`/actions/runs/${r.id}/attempts/${r.run_attempt}/jobs`);
      const lost = removals.find((x) => x.id === r.id);
      return lost?.attempts[r.run_attempt] ?? lost?.jobs ?? [ran(r.id + 1, "Linux", r.conclusion)];
    },
    async graphql(query, { number } = {}) {
      if (query.includes("mergeQueue(")) { read("queue"); return { repository: { mergeQueue: { entries: { nodes: queue.map((n) => ({ pullRequest: { number: n } })) } } } }; }
      if (query.includes("disablePullRequestAutoMerge")) { writes.push("disarm"); return {}; }
      if (/query Open(Scope|Priorities)/.test(query)) return { repository: { pullRequests: { nodes: prs, pageInfo: { hasNextPage: false } } } };
      if (query.includes("before: $before")) return { repository: { pullRequest: { headRefOid: find(number).headRefOid,
        timelineItems: { nodes: earlier, pageInfo: { hasPreviousPage: false } } } } };
      return { repository: { pullRequest: find(number) } };
    },
    async put(path, body) { writes.push([path, body.sha]); onSubmit(path); return { status: "enqueued" }; },
  };
}
// One scheduled lander run at a time. The evidence reads the clock itself.
async function sweep(t, at, gh, env = {}) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: at });
  const lines = [];
  const result = await run({ GITHUB_REPOSITORY: REPO, AUTO_MERGE_ON_APPROVAL: "on", RELEASE_FREEZE: "", GITHUB_EVENT_NAME: "schedule", ...env }, { gh, now: at, out: (line) => lines.push(line) });
  assert.equal(result.failed, 0, lines.join("\n"));
  return { lines: lines.join("\n"), submitted: gh.writes.splice(0) };
}
const OTHER = "b".repeat(40);
// Two Mac PRs, #7 and #8, that lost their Mac at the same time.
const pair = (change = {}) => {
  const lost = [removal(1), removal(2, { head: OTHER, number: 8 })];
  return { lost, files: { 7: ["desktop/native/A.swift"], 8: ["desktop/native/B.swift"] }, world: [pr([lost[0]], change), pr([lost[1]], { number: 8, head: OTHER })] };
};
const SUBMIT = [["/pulls/7/merge-async", HEAD]];
const HELD = /#7: none \(merge queue checks failed at this head \(new head or dispatch with force\)\)/;

test("only a missing Mac: the same head is submitted once, 20 minutes after the removal", async (t) => {
  const lost = removal(1);
  const subject = pr([lost]);
  const gh = github([subject], [lost], { onSubmit: () => { subject.isInMergeQueue = true; } });
  const early = await sweep(t, REMOVED + RETRY_AFTER_MS - MIN, gh);
  assert.deepEqual(early.submitted, []);
  assert.match(early.lines, /#7: none \(no hosted Mac in the merge queue, next try in 1 min\)/);
  assert.deepEqual((await sweep(t, REMOVED + RETRY_AFTER_MS, gh)).submitted, SUBMIT);
  assert.deepEqual((await sweep(t, REMOVED + RETRY_AFTER_MS + 5 * MIN, gh)).submitted, []);
});

test("a missing Mac plus one real failure is held", async (t) => {
  for (const [name, change] of Object.entries({
    "in the same run": { jobs: [missingMac(101), ran(102, "cockpit-pins", "failure")] },
    "in another run": { runs: [{ id: 170, path: ".github/workflows/ci.yml", status: "completed", conclusion: "failure", run_attempt: 1 }] },
    "in a commit status": { statuses: [{ context: "mac-compile", state: "failure", creator: BOT }] },
    "named by the gate": { description: "#7: merge proof failed" },
    "a Mac job that started": { jobs: [{ ...missingMac(101), runner_id: 9, runner_name: "GitHub Actions 9", steps: [{ name: "Set up job", conclusion: "cancelled" }] }] },
    "a cancellation without GitHub's note": { notes: [{ message: "The run was canceled by @someone." }] },
  })) {
    const lost = removal(1, change);
    const { submitted, lines } = await sweep(t, REMOVED + HOUR, github([pr([lost])], [lost]));
    assert.deepEqual(submitted, [], name);
    assert.match(lines, HELD, name);
  }
  // One missing Mac does not excuse another removal of the same head.
  const both = [removal(1, { at: REMOVED - HOUR, jobs: [ran(101, "cockpit-pins", "failure")] }), removal(2)];
  const { submitted, lines } = await sweep(t, REMOVED + HOUR, github([pr(both)], both));
  assert.deepEqual(submitted, []);
  assert.match(lines, HELD);
});

test("#2790: a partial rerun: every job counts with its latest result across all attempts", async (t) => {
  const at = REMOVED + HOUR;
  const judge = async (attempts, options = {}) => {
    const lost = removal(1, { attempts, desktop: { run_attempt: Object.keys(attempts).length } });
    return sweep(t, at, github([pr([lost])], [lost], options));
  };
  // Only the Mac job was rerun; the real failure stays in the earlier attempt.
  for (const attempts of [
    { 1: [missingMac(101), ran(102, "cockpit-pins", "failure")], 2: [missingMac(103)] },
    { 1: [missingMac(101), ran(102, "cockpit-pins", "failure")], 2: [missingMac(103)], 3: [missingMac(104)] },
    // The later result of a job counts, also when it is the worse one.
    { 1: [missingMac(101), ran(102, "cockpit-pins")], 2: [missingMac(103), ran(104, "cockpit-pins", "failure")] },
    // One of two jobs with the same name was rerun: nobody can tell which.
    { 1: [missingMac(101), ran(102, "shard", "failure"), ran(103, "shard")], 2: [missingMac(104), ran(105, "shard")] },
  ]) {
    const { submitted, lines } = await judge(attempts);
    assert.deepEqual(submitted, [], JSON.stringify(attempts));
    assert.match(lines, HELD);
  }
  for (const attempts of [
    // The failure passed in its rerun, and the missing Mac is the latest result of its job, in whichever attempt that is.
    { 1: [missingMac(101), ran(102, "cockpit-pins", "failure")], 2: [missingMac(103), ran(104, "cockpit-pins")] },
    { 1: [missingMac(101), ran(102, "cockpit-pins", "failure")], 2: [ran(104, "cockpit-pins")] },
  ]) assert.deepEqual((await judge(attempts)).submitted, SUBMIT, JSON.stringify(attempts));
  // An earlier attempt that cannot be read is no evidence.
  const { submitted, lines } = await judge({ 1: [missingMac(101)], 2: [missingMac(103)] }, { unreadable: (path) => path.endsWith("/attempts/1/jobs") });
  assert.deepEqual(submitted, []);
  assert.match(lines, HELD);
});

test("a real failure on an earlier page of removals still holds the head", async (t) => {
  const miss = removal(2);
  const subject = pr([miss]);
  subject.timelineItems.pageInfo = { hasPreviousPage: true, startCursor: "page-2" };
  // A day later, so that the limit of submissions does not hold the head by itself.
  const at = REMOVED + 25 * HOUR;
  for (const [conclusion, expected] of [["failure", []], ["success", SUBMIT]]) {
    // With success the earlier group lost its Mac too: nothing but the real failure holds the head.
    const jobs = conclusion === "failure" ? [ran(101, "cockpit-pins", conclusion)] : [missingMac(101)];
    const old = removal(1, { at: REMOVED - HOUR, jobs });
    const { submitted, lines } = await sweep(t, at, github([subject], [old, miss], { earlier: [old.event] }));
    assert.deepEqual(submitted, expected, lines);
    if (!expected.length) assert.match(lines, HELD);
  }
});

test("evidence that cannot be read is held", async (t) => {
  const lost = removal(1);
  for (const part of ["/annotations", `/commits/${lost.group}/statuses`]) {
    const { submitted, lines } = await sweep(t, REMOVED + HOUR, github([pr([lost])], [lost], { unreadable: (path) => path.endsWith(part) }));
    assert.deepEqual(submitted, [], part);
    assert.match(lines, HELD, part);
  }
  for (const change of [{ desktop: { status: "in_progress", conclusion: null } }, { jobs: [] }, { statuses: [{ context: "mac-compile", state: "pending" }] }]) {
    const open = removal(1, change);
    const { submitted, lines } = await sweep(t, REMOVED + HOUR, github([pr([open])], [open]));
    assert.deepEqual(submitted, [], JSON.stringify(change));
    assert.match(lines, HELD);
  }
  // A removal whose merge group GitHub does not name has no evidence.
  const unnamed = pr([lost]);
  unnamed.timelineItems.nodes = [{ ...lost.event, beforeCommit: null }];
  assert.match((await sweep(t, REMOVED + HOUR, github([unnamed], [lost]))).lines, HELD);
});

test("a removal by hand is held, also next to a missing Mac", async (t) => {
  for (const events of [[removal(1, { reason: "manual" })], [removal(1), removal(2, { reason: "manual", at: REMOVED + MIN })], [removal(1, { reason: "manual" }), removal(2, { at: REMOVED + MIN })]]) {
    const { submitted, lines } = await sweep(t, REMOVED + HOUR, github([pr(events)], events));
    assert.deepEqual(submitted, []);
    assert.match(lines, /#7: none \(removed from the merge queue by hand/);
  }
});

test("the fifth attempt of a day is held, and the log names the next time", async (t) => {
  const lost = [0, 1, 2, 3].map((i) => removal(i + 1, { at: REMOVED + i * HOUR }));
  assert.equal(lost.length, MAC_SUBMISSIONS);
  const last = REMOVED + 3 * HOUR, next = REMOVED + 24 * HOUR;
  assert.deepEqual((await sweep(t, last, github([pr(lost.slice(0, 3))], lost))).submitted, SUBMIT, "the fourth submission");
  const gh = github([pr(lost)], lost);
  for (const at of [last + MIN, last + HOUR, next - MIN]) {
    const { submitted, lines } = await sweep(t, at, gh);
    assert.deepEqual(submitted, []);
    assert.ok(lines.includes(`#7: none (no hosted Mac, 4 submissions in 24 hours, next try after ${iso(next)})`), lines);
  }
  assert.deepEqual((await sweep(t, next, gh)).submitted, SUBMIT);
});

test("the day counts the submissions of the PR, not of the head", async (t) => {
  const old = "b".repeat(40);
  const lost = [0, 1, 2, 3].map((i) => removal(i + 1, { at: REMOVED + i * HOUR, head: i < 2 ? old : HEAD }));
  const at = REMOVED + 4 * HOUR;
  assert.deepEqual((await sweep(t, at, github([pr(lost)], lost))).submitted, []);
  // A new head is no retry: it follows the ordinary rules.
  const fresh = "c".repeat(40);
  assert.deepEqual((await sweep(t, at, github([pr(lost, { head: fresh })], lost))).submitted, [["/pulls/7/merge-async", fresh]]);
});

test("a second Mac PR in the queue: the retry waits, and other PRs do not stop it", async (t) => {
  const lost = removal(1);
  const at = REMOVED + HOUR;
  const world = [pr([lost]), pr([], { number: 8, isInMergeQueue: true })];
  const files = { 8: ["desktop/native/A.swift"] };
  const busy = await sweep(t, at, github(world, [lost], { queue: [8], files }));
  assert.deepEqual(busy.submitted, []);
  assert.match(busy.lines, /#7: none \(no hosted Mac before, waits for the Mac PR #8 in the merge queue\)/);
  assert.deepEqual((await sweep(t, at, github(world, [lost], { queue: [8] }))).submitted, SUBMIT);
  assert.deepEqual((await sweep(t, at, github(world, [lost]))).submitted, SUBMIT);
  for (const part of ["queue", "/files"]) {
    const unread = await sweep(t, at, github(world, [lost], { queue: [8], files, unreadable: (path) => path === part || (part === "/files" && path === "/pulls/8/files") }));
    assert.deepEqual(unread.submitted, [], part);
    assert.match(unread.lines, /the merge queue is unreadable now/, part);
  }
  // The wait applies to the retry alone. A first submission and a dispatch with force are as before.
  assert.deepEqual((await sweep(t, at, github([pr(), world[1]], [], { queue: [8], files }))).submitted, SUBMIT);
  assert.deepEqual((await sweep(t, at, github(world, [lost], { queue: [8], files }), { PR: "7", FORCE: "true", GITHUB_EVENT_NAME: "workflow_dispatch" })).submitted, SUBMIT);
});

test("two PRs whose Mac was missing go one run after the other", async (t) => {
  const { world, lost, files } = pair();
  const { submitted, lines } = await sweep(t, REMOVED + HOUR, github(world, lost, { files }));
  assert.deepEqual(submitted, SUBMIT);
  assert.match(lines, /#8: action dropped on fresh read \(no hosted Mac before, waits for the Mac PR #7 in the merge queue\)/);
  // So does a retry after the first submission of another Mac PR in the same run.
  const first = await sweep(t, REMOVED + HOUR, github([pr(), world[1]], lost, { files }));
  assert.deepEqual(first.submitted, SUBMIT);
});

test("a PR that cannot be submitted does not stop the next one, run after run", async (t) => {
  // The first case: green checks, but the gate was evaluated before the last release (#2545).
  const released = { releases: { nodes: [{ __typename: "UnlabeledEvent", id: "UE_1", label: { name: "hold" } }], pageInfo: { hasPreviousPage: false } } };
  for (const [change, reason] of [[released, /#7: none \(modelplan-gates was not evaluated after the last release\)/], [{ labels: ["priority:P1", "hold"] }, /label hold/],
    [{ labels: ["priority:P1", "overlap"] }, /overlap label/], [{ mergeable: "CONFLICTING" }, /merge conflict/]]) {
    const { world, lost, files } = pair(change);
    const gh = github(world, lost, { files });
    for (const at of [REMOVED + HOUR, REMOVED + HOUR + 5 * MIN]) {
      const { submitted, lines } = await sweep(t, at, gh);
      assert.deepEqual(submitted, [["/pulls/8/merge-async", OTHER]], lines);
      assert.match(lines, reason);
    }
  }
  // Nor does one outside the canary.
  const { world, lost, files } = pair();
  assert.deepEqual((await sweep(t, REMOVED + HOUR, github(world, lost, { files }), { AUTO_MERGE_ON_APPROVAL: "canary:8" })).submitted, [["/pulls/8/merge-async", OTHER]]);
});

test("a submission that GitHub refused does not count, one without an answer does", async () => {
  for (const [message, waits] of [["HTTP 422 refused", null], ["fetch failed", /#7/], ["HTTP 502 fixture", /#7/]]) {
    const { world, lost, files } = pair();
    const gh = github(world, lost, { files });
    const send = recordSubmissions(gh, async () => { throw new Error(message); });
    await assert.rejects(send("/pulls/7/merge-async", {}), { message });
    const { pr: judged } = await queueEvidence(gh, world[1], REPO, REMOVED + HOUR);
    waits ? assert.match(judged.macRetry.waits, waits, message) : assert.equal(judged.macRetry.waits, null, message);
  }
});

test("a wait for the queue is never carried to a later run as not-ready evidence", async (t) => {
  const lost = [removal(1), removal(2, { reason: "manual", number: 8, head: "b".repeat(40) })];
  // More candidates than one run evaluates, so the run keeps what it learned.
  const crowd = Array.from({ length: 25 }, (_, i) => pr([], { number: 100 + i, head: sha(100 + i), labels: ["priority:P3"], mergeStateStatus: "BLOCKED" }));
  const world = [pr([lost[0]]), pr([lost[1]], { number: 8, head: "b".repeat(40) }), pr([], { number: 9, isInMergeQueue: true }), ...crowd];
  const gh = github(world, lost, { queue: [9], files: { 9: ["clients/swift/A.swift"] } });
  const at = REMOVED + HOUR;
  t.mock.timers.enable({ apis: ["Date"], now: at });
  let kept = null;
  const store = { load: () => new Map(), save: (entries) => { kept = new Map(entries); } };
  await run({ GITHUB_REPOSITORY: REPO, AUTO_MERGE_ON_APPROVAL: "on", RELEASE_FREEZE: "", GITHUB_EVENT_NAME: "schedule" }, { gh, now: at, out: () => {}, store });
  assert.deepEqual([kept.has(8), kept.has(7)], [true, false]);
});

test("queueHold: without the confirmed evidence every failed check holds as before", () => {
  const event = { reason: "failed_checks", createdAt: iso(REMOVED), beforeCommit: { oid: HEAD } };
  const hold = (removals, now = REMOVED + HOUR) => queueHold(removals, null, now, false, HEAD);
  assert.equal(hold([{ ...event, onlyMacMissing: true }]), null);
  for (const value of [undefined, false, "true", 1]) assert.match(hold([{ ...event, onlyMacMissing: value }]), /checks failed at this head/);
  assert.match(hold([{ ...event, reason: "manual", onlyMacMissing: true }]), /by hand/);
  // Other reasons keep their single retry, whatever happened to a Mac.
  const unknown = { ...event, reason: "unknown" };
  assert.match(hold([{ ...event, onlyMacMissing: true }, unknown, unknown]), /2 times/);
});

test("the gate's own words for a missing Mac are recognised in both queue modes", async (t) => {
  const run = { id: 1, name: "desktop", path: ".github/workflows/desktop.yml", event: "merge_group", head_branch: `gh-readonly-queue/main/pr-7-${BASE}`, head_repository: { full_name: REPO }, status: "completed", conclusion: "failure",
    run_attempt: 2, created_at: iso(REMOVED - HOUR), updated_at: iso(REMOVED), jobs: [missingMac(1)], hostedCapacityOnly: true, nativeSmokeCapacity: true };
  const words = [queueSmokeLayout([run], HEAD, REMOVED).smokeRetry.why, ciState([run], [], { required: [], now: REMOVED }).why];
  for (const why of words) {
    const lost = removal(1, { description: `group ${why}` });
    assert.deepEqual((await sweep(t, REMOVED + HOUR, github([pr([lost])], [lost]))).submitted, SUBMIT, why);
  }
});

test("the lander's Mac paths are those of desktop.yml", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/desktop.yml", import.meta.url), "utf8");
  assert.equal(MAC_PATHS.source.replaceAll("\\/", "/"), /^ {2}MAC_PATHS: (.+)$/m.exec(text)[1].replaceAll("\\/", "/"));
  const file = (filename, more = {}) => ({ filename, status: "modified", ...more });
  assert.equal(needsMac([file("desktop/native/README.md"), file("scripts/a.mjs")]), false);
  assert.equal(needsMac([file("docs/a.txt", { previous_filename: "clients/swift/A.swift" })]), true);
  assert.equal(needsMac(Array(3000).fill(file("docs/a.txt"))), true);
});

// The records of 2026-12-22, read from GitHub: the head and its commit date, the removal, the group commit and its parents, both
// attempts of the desktop run (native-smoke had no runner and no steps), the note on the job, the gate's last status. The
// reason failed_checks is quoted from the issue. #2579, a Mac PR, was in the queue until it merged at 15:09:59Z.
test("replay of 2026-12-22: #2604 and #2549 are submitted again without a person", async (t) => {
  for (const { number, head, committedDate, group, removed, run: id, job, ahead } of [
    { number: 2604, head: "d04231c9b82efa6ca831a30cd5fe4f7b65fd2b03", committedDate: "2026-12-22T12:31:38Z", group: "87945fceaea4854956933e9143865c73eb31f2c7",
      removed: "2026-12-22T14:31:16Z", run: 51073945301, job: 157715878544, ahead: { number: 2579, until: "2026-12-22T15:09:59Z" } },
    { number: 2549, head: "8d2e95e0fa2d83a8b9f3fb14a778b0a55807fe0f", committedDate: "2026-12-22T13:58:00Z", group: "f0b3e33cab1629ee47607c4fca876cbf5f083bb8",
      removed: "2026-12-22T17:00:14Z", run: 51105084355, job: 157837131919 },
  ]) {
    const lost = removal(1, { at: Date.parse(removed), head, group, number, jobs: [missingMac(job), ran(job + 1, "queue-scope"), ran(job + 2, "desktop result")], desktop: { id },
      notes: [{ message: NOT_ACQUIRED }, { message: "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times." }] });
    lost.id = id;
    const subject = pr([lost], { number, head, committedDate });
    const submissions = [];
    for (let at = Date.parse(removed); at < Date.parse(removed) + 2 * HOUR && !submissions.length; at += 5 * MIN) {
      const queue = ahead && at < Date.parse(ahead.until) ? [ahead.number] : [];
      const { submitted } = await sweep(t, at, github([subject], [lost], { queue, files: { 2579: ["desktop/native/A.swift"] } }));
      submissions.push(...submitted.map((s) => ({ at: iso(at), s })));
    }
    const due = { 2604: "2026-12-22T15:11:16.000Z", 2549: "2026-12-22T17:20:14.000Z" }[number];
    assert.deepEqual(submissions, [{ at: due, s: [`/pulls/${number}/merge-async`, head] }]);
  }
});
