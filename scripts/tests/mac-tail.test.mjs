// SPDX-License-Identifier: MIT
// D547 (owner 2026-12-03): merge-queue macOS legs run once per window (the last entry that needs them); every other entry's
// legs are covered by a later group the gate re-verifies.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as R from "../merge-gates/rules.mjs";
import * as M from "../merge-gates/mac-tail.mjs";

const root = new URL("../..", import.meta.url).pathname;
const REPO = "modelplan/modelplan";
const WF = ".github/workflows/u14-engine-drive.yml";
const SHA1 = "1".repeat(40), SHA2 = "2".repeat(40), SHA3 = "3".repeat(40);
const job = (name, conclusion, steps = []) => ({ name, conclusion, steps });
const ranJobs = [job(R.MAC_TAIL_JOB, "success", [{ name: R.MAC_RAN_STEP, conclusion: "success" }])];
const coveredJobs = [job(R.MAC_TAIL_JOB, "success", [{ name: R.MAC_COVERED_STEP, conclusion: "success" }])];
const coverRun = (over = {}) => ({ id: 902, path: WF, event: "merge_group", head_sha: SHA3, status: "completed", conclusion: "success",
  head_branch: `gh-readonly-queue/main/pr-1306-${SHA2}`, head_repository: { full_name: REPO }, created_at: "2026-12-03T09:33:00Z", ...over });
const entry = (pr, position, state = "AWAITING_CHECKS", oid = null) => ({ pullRequest: { number: pr }, position, state, headCommit: oid ? { oid } : null });
const REF = `refs/heads/gh-readonly-queue/main/pr-1302-${SHA2}`;

test("rules: the cover is the covered step of the defer job, nothing else", () => {
  assert.equal(R.macCovered(coveredJobs), true);
  assert.equal(R.macCovered(ranJobs), false);
  assert.equal(R.macRan(ranJobs), true);
  assert.equal(R.macCovered([job(R.MAC_TAIL_JOB, "failure", [{ name: R.MAC_COVERED_STEP, conclusion: "success" }])]), false, "failed defer job");
  assert.equal(R.macCovered([job(R.MAC_TAIL_JOB, "success", [{ name: R.MAC_COVERED_STEP, conclusion: "skipped" }])]), false, "skipped step");
  assert.equal(R.macCovered(null), false);
});

test("rules: a deferred run passes only with a verified later run of the same workflow that ran its macOS legs green", () => {
  const cover = { run: coverRun(), jobs: ranJobs, contains: true };
  const st = (c, over = {}) => R.macCoverState(c, { workflow: WF, groupSha: SHA1, runId: 901, repo: REPO, ...over });
  assert.equal(st(cover).state, R.SUCCESS);
  assert.match(st(cover).why, /covered by #1306 merge_group run 902/);
  for (const [why, c] of [
    ["no cover", null],
    ["not containing", { ...cover, contains: false }],
    ["containment unproven", { ...cover, contains: undefined }],
    ["another workflow", { ...cover, run: coverRun({ path: ".github/workflows/u14-macos.yml" }) }],
    ["not a merge_group run", { ...cover, run: coverRun({ event: "workflow_dispatch" }) }],
    ["another repository", { ...cover, run: coverRun({ head_repository: { full_name: "fork/x" } }) }],
    ["not a queue branch", { ...cover, run: coverRun({ head_branch: "feature/x" }) }],
    ["the run itself", { ...cover, run: coverRun({ id: 901 }) }],
    ["the same commit", { ...cover, run: coverRun({ head_sha: SHA1 }) }],
    ["cover failed", { ...cover, run: coverRun({ conclusion: "failure" }) }],
    ["cover unfinished", { ...cover, run: coverRun({ status: "in_progress", conclusion: null }) }],
    ["cover ran no macOS legs", { ...cover, jobs: coveredJobs }],
    ["cover jobs unread", { ...cover, jobs: null }],
  ]) assert.notEqual(st(c).state, R.SUCCESS, why);
});

test("rules: a queue commit with a deferred run needs the verified cover; unreadable jobs keep it pending", () => {
  const qrun = (over = {}) => ({ id: 901, workflow_id: 1, path: WF, name: "u14", status: "completed", conclusion: "success", event: "merge_group",
    head_sha: SHA1, head_branch: `gh-readonly-queue/main/pr-1302-${SHA2}`, head_repository: { full_name: REPO }, jobs: coveredJobs, ...over });
  const cover = { run: coverRun(), jobs: ranJobs, contains: true };
  assert.equal(R.macCoversState([qrun({ macCover: cover })], { groupSha: SHA1, repo: REPO }).state, R.SUCCESS);
  assert.equal(R.macCoversState([qrun({ macCover: null })], { groupSha: SHA1, repo: REPO }).state, R.FAILURE, "claim without a cover");
  assert.equal(R.macCoversState([qrun({ jobs: ranJobs })], { groupSha: SHA1, repo: REPO }).state, R.SUCCESS, "ran its own legs: nothing to verify");
  assert.equal(R.macCoversState([qrun({ jobs: undefined, jobsUnreadable: true })], { groupSha: SHA1, repo: REPO }).state, R.PENDING);
  assert.equal(R.macCoversState([qrun({ path: ".github/workflows/ci-other.yml", macCover: null })], { groupSha: SHA1, repo: REPO }).state, R.SUCCESS, "other workflows are not judged here");
  const q = R.queueCommitState({ queueRuns: [qrun({ macCover: null })], queueCheckRuns: [], groupSha: SHA1, repo: REPO });
  assert.notEqual(q.state, R.SUCCESS);
});

function stub({ queues = [[]], runs = () => [], compare = {}, jobs = {}, mainRules = `${M.COVER_MARKER_LINE}\n`, files = {}, graphqlFail = 0 } = {}) {
  let poll = 0, qi = 0, fails = graphqlFail;
  const calls = [];
  const rules = mainRules;
  return {
    calls,
    graphql: async () => {
      calls.push("graphql");
      if (fails > 0) { fails--; throw new Error("graphql down"); }
      const nodes = queues[Math.min(qi++, queues.length - 1)];
      return { repository: { mergeQueue: { entries: { nodes } } } };
    },
    all: async (path) => {
      calls.push(path);
      if (/\/workflows\/[^/]+\/runs\?event=merge_group/.test(path)) { poll++; return runs(poll); }
      const m = /\/runs\/(\d+)\/jobs/.exec(path);
      if (m) { const j = jobs[m[1]]; if (!j) throw new Error("404"); return typeof j === "function" ? j(poll) : j; }
      const f = /\/pulls\/(\d+)\/files/.exec(path);
      if (f) { if (!files[f[1]]) throw new Error("404"); return files[f[1]]; }
      throw new Error(`unexpected ${path}`);
    },
    get: async (path) => {
      calls.push(path);
      if (path === "/contents/scripts/merge-gates/rules.mjs?ref=main") {
        if (rules == null) throw new Error("HTTP 404");
        return { content: Buffer.from(rules, "utf8").toString("base64") };
      }
      const m = /\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(path);
      if (m && compare[m[2]]) return compare[m[2]];
      throw new Error(`404 ${path}`);
    },
  };
}
const AHEAD = { [SHA3]: { status: "ahead", ahead_by: 1, behind_by: 0 } };
const touching = (n) => ({ [n]: [{ filename: "cli/x.go" }] });
async function runDefer(gh, over = {}) {
  let t = Date.parse("2026-12-03T09:33:30Z");
  const slept = [];
  const r = await M.defer({ gh, repo: REPO, sha: SHA1, runId: 901, ref: REF, workflow: WF, readOwn: async () => true,
    prTouches: async (n) => (await gh.all(`/pulls/${n}/files`)).some((f) => /^cli\//.test(f.filename)),
    now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; }, deadlineMs: 10 * 60000, intervalMs: 90000, settleMs: 60000, ...over });
  return { ...r, polls: slept.length };
}

test("defer: an entry whose own diff touches no watched path runs nothing", async () => {
  const gh = stub();
  const r = await runDefer(gh, { readOwn: async () => false });
  assert.equal(r.mac, false);
  assert.equal(gh.calls.length, 0, "no API call needed");
});

test("defer: the last entry that needs the legs runs them after the settle time; doubt runs them too", async () => {
  const tail = await runDefer(stub({ queues: [[entry(1234, 1, "MERGEABLE"), entry(1302, 2)]] }));
  assert.equal(tail.mac, true, tail.why);
  assert.equal(tail.polls, 1, "waits out the settle before deciding");
  // Later entries that touch nothing watched (or are outside the build window) do not cover it.
  const quiet = await runDefer(stub({ queues: [[entry(1302, 1), entry(1306, 2), entry(1307, 3, "QUEUED")]], files: { 1306: [{ filename: "docs/a.md" }], 1307: touching(1307)[1307] && touching(1307) } }));
  assert.equal(quiet.mac, true, quiet.why);
  // An unreadable file list counts as "does not cover": this entry runs its own legs.
  assert.equal((await runDefer(stub({ queues: [[entry(1302, 1), entry(1306, 2)]] }))).mac, true);
  // Queue unreadable three times, not a queue branch, own diff unreadable: today's behaviour, own legs.
  const down = await runDefer(stub({ queues: [[]], graphqlFail: 9 }));
  assert.equal(down.mac, true); assert.match(down.why, /unreadable/);
  assert.equal((await runDefer(stub(), { ref: "refs/heads/main" })).mac, true);
  assert.equal((await runDefer(stub({ queues: [[entry(1302, 1)]] }), { readOwn: async () => { throw new Error("no base"); } })).mac, true);
});

test("defer: an earlier entry is covered by a later group that contains it and ran its legs green", async () => {
  const later = coverRun({ status: "in_progress", conclusion: null });
  const gh = stub({ queues: [[entry(1302, 1), entry(1306, 2, "AWAITING_CHECKS", SHA3)]], files: touching(1306),
    runs: (poll) => [poll >= 3 ? coverRun() : later], compare: AHEAD, jobs: { 902: ranJobs } });
  const r = await runDefer(gh);
  assert.equal(r.mac, false, r.why);
  assert.equal(r.covered, true);
  assert.equal(r.cover.id, 902);
  assert.equal(gh.calls.filter((c) => c.startsWith("/compare/")).length, 1, "containment is asked once per commit");
  // Not containing: never covered, still waiting on a pending later entry: fails at the deadline.
  const apart = await runDefer(stub({ queues: [[entry(1302, 1), entry(1306, 2, "AWAITING_CHECKS", SHA3)]], files: touching(1306),
    runs: () => [later], compare: { [SHA3]: { status: "diverged", ahead_by: 1, behind_by: 1 } }, jobs: { 902: ranJobs } }));
  assert.equal(apart.fail, true);
  assert.match(apart.why, /no verified covering run of .*u14-engine-drive\.yml within 10 min/);
  // The later run finished green but ran no macOS legs (it was covered itself): not a cover, and it is finished, so this entry runs.
  const hollow = await runDefer(stub({ queues: [[entry(1302, 1), entry(1306, 2, "AWAITING_CHECKS", SHA3)]], files: touching(1306),
    runs: () => [coverRun()], compare: AHEAD, jobs: { 902: coveredJobs } }));
  assert.equal(hollow.mac, true, hollow.why);
});

test("defer: when the later entry fails or leaves, this entry runs its own legs; leaving the queue uncovered fails", async () => {
  const failed = await runDefer(stub({ queues: [[entry(1302, 1), entry(1306, 2, "AWAITING_CHECKS", SHA3)]], files: touching(1306),
    runs: () => [coverRun({ conclusion: "failure" })], compare: AHEAD, jobs: { 902: ranJobs } }));
  assert.equal(failed.mac, true, failed.why);
  const removed = await runDefer(stub({ queues: [[entry(1302, 1), entry(1306, 2)], [entry(1302, 1)]], files: touching(1306) }));
  assert.equal(removed.mac, true, removed.why);
  const gone = await runDefer(stub({ queues: [[entry(1306, 1)]] }));
  assert.equal(gone.fail, true);
  assert.match(gone.why, /left the merge queue/);
});

test("defer: no deferral until main's gate carries the marker", async () => {
  const waits = { queues: [[entry(1302, 1), entry(1306, 2, "AWAITING_CHECKS", SHA3)]], files: touching(1306), runs: () => [coverRun()], compare: AHEAD, jobs: { 902: ranJobs } };
  const none = await runDefer(stub({ ...waits, mainRules: "export const NOTHING = 1;\n" }));
  assert.equal(none.mac, true); assert.match(none.why, /cannot verify a macOS cover yet/);
  assert.equal((await runDefer(stub({ ...waits, mainRules: null }))).mac, true, "main's rules unreadable");
  assert.equal((await runDefer(stub({ ...waits, mainRules: `export const MAC_COVER_MARKER = "D547-mac-v0";\n` }))).mac, true, "older marker");
  assert.equal((await runDefer(stub(waits))).covered, true);
  assert.ok(readFileSync(join(root, "scripts/merge-gates/rules.mjs"), "utf8").split("\n").includes(M.COVER_MARKER_LINE), "this rules.mjs carries the marker");
});

test("watchedBy: '*' matches everything, a regex matches its paths", () => {
  assert.equal(M.watchedBy("*")([]), true);
  assert.equal(M.watchedBy("^(cli/.*$)")(["docs/a.md", "cli/x.go"]), true);
  assert.equal(M.watchedBy("^(cli/.*$)")(["docs/a.md"]), false);
});

test("workflows: every macOS-bearing queue workflow calls mac-tail and its macOS legs follow the decision", () => {
  const tail = readFileSync(join(root, ".github/workflows/mac-tail.yml"), "utf8");
  assert.ok(tail.includes(`name: ${R.MAC_RAN_STEP}`) && tail.includes(`name: ${R.MAC_COVERED_STEP}`), "step names the gate reads");
  assert.match(tail, /^  defer:\n/m);
  assert.equal(R.MAC_TAIL_JOB, "mac-tail / defer", "caller job id 'mac-tail' + reusable job id 'defer'");
  assert.match(tail, /runs-on: ubuntu-latest/);
  assert.doesNotMatch(tail, /runs-on: macos|trusted-mac/i, "the decision never takes a Mac");
  for (const path of R.MAC_TAIL_WORKFLOWS) {
    assert.ok(R.QUEUE_WORKFLOWS.includes(path), `${path} is a queue workflow`);
    const text = readFileSync(join(root, path), "utf8");
    assert.match(text, /^  mac-tail:\n(?:.*\n)*?    uses: \.\/\.github\/workflows\/mac-tail\.yml\n/m, `${path} calls mac-tail`);
    assert.ok(text.includes(`workflow: ${path}\n`), `${path} passes its own file`);
    assert.match(text, /needs\.mac-tail\.outputs\.mac/, `${path}'s macOS legs follow mac-tail`);
  }
  // desktop.yml defers its hosted legs with gui-defer (the same own=false rule as native-headless).
  const desktop = readFileSync(join(root, ".github/workflows/desktop.yml"), "utf8");
  for (const id of R.DESKTOP_HOSTED_JOBS) {
    const body = desktop.split(`\n  ${id}:\n`)[1].split(/\n  [a-z-]+:\n/)[0];
    assert.match(body, /needs: \[queue-scope, pr-ref, pr-scope, gui-defer\]/, id);
    assert.match(body, /\(needs\.gui-defer\.result != 'success' \|\| needs\.gui-defer\.outputs\.own != 'false'\)/, id);
  }
});
