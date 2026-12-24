// SPDX-License-Identifier: MIT
// #2425: a merge-gates run for a group that left the queue ends before it takes the publisher slot.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { main } from "../merge-gates/group-gone.mjs";
import { PROGRESS_TITLE, waitingRuns } from "../merge-gates/waiting.mjs";

const REPO = "modelplan/modelplan", SHA = "a".repeat(40), OTHER = "b".repeat(40), BRANCH = `gh-readonly-queue/main/pr-7-${OTHER}`;
const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const listed = (id, display_title, conclusion = "cancelled", over = {}) => ({ id, display_title, conclusion, status: "completed", event: "workflow_run", run_attempt: 1,
  created_at: at(4), updated_at: at(3), ...over });
const entry = (over) => ({ position: 1, state: "AWAITING_CHECKS", headCommit: { oid: OTHER }, pullRequest: { number: 8 }, ...over });

// GitHub's answers; null is a refusal. By default the group is merged, nothing is in the queue and no wake waits.
async function decide({ refs = [], compare = { status: "ahead" }, queue = [], runs = [], jobs = {}, notices = {} } = {}, env = {}) {
  const real = globalThis.fetch, dir = mkdtempSync(join(tmpdir(), "group-gone-")), output = join(dir, "output"), asked = [], logs = [];
  writeFileSync(output, "");
  globalThis.fetch = async (url) => {
    const { pathname, searchParams } = new URL(url), path = pathname.replace(`/repos/${REPO}`, "");
    asked.push(path);
    const id = /\/(\d+)\//.exec(path)?.[1];
    const body = path.startsWith("/git/matching-refs/") ? refs : path.startsWith("/compare/") ? compare
      : path === "/graphql" ? queue && { data: { repository: { mergeQueue: { entries: { nodes: queue } } } } }
      : path === "/actions/workflows/merge-gates.yml/runs" ? runs && { workflow_runs: runs.filter((run) => run.conclusion === searchParams.get("status")) }
      : path.startsWith("/actions/runs/") ? { jobs: jobs[id] ?? [] } : path.startsWith("/check-runs/") ? notices[id] ?? [] : null;
    return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 403 });
  };
  try {
    const gone = await main({ GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: "t", GITHUB_API_URL: "http://x", GITHUB_RUN_ID: "99", GITHUB_OUTPUT: output, GROUP_SHA: SHA, GROUP_BRANCH: "", ...env },
      (line) => logs.push(line));
    assert.equal(readFileSync(output, "utf8"), gone ? "gone=true\n" : "", JSON.stringify(logs));
    return { gone, asked, logs };
  } finally { globalThis.fetch = real; rmSync(dir, { recursive: true, force: true }); }
}

test("#2425: a group is gone only without a queue branch and with a second sign", async () => {
  const gone = async (answers, env) => (await decide(answers, env)).gone;
  const live = { refs: [{ ref: `refs/heads/${BRANCH}`, object: { sha: SHA } }] }, dequeued = { compare: { status: "diverged" } };
  const first = await decide(live);
  assert.equal(first.gone, false);
  assert.equal(first.asked.length, 1, "a live group costs one read");
  assert.equal(await gone(), true, "merged");
  assert.equal(await gone({ compare: { status: "identical" } }), true);
  assert.equal(await gone({ ...dequeued, queue: [entry()] }), true, "dequeued");
  // The branch can be missing for a moment.
  assert.equal(await gone({ ...dequeued, queue: [entry({ headCommit: { oid: SHA } })] }), false, "still queued");
  assert.equal(await gone({ ...dequeued, queue: [entry({ headCommit: null })] }), false, "an entry without its commit");
  assert.equal(await gone({ ...dequeued, queue: [entry({ state: "QUEUED", headCommit: null, pullRequest: { number: 7 } })] }, { GROUP_BRANCH: BRANCH }), false, "the group's own PR");
  assert.equal(await gone({ ...dequeued, queue: Array(100).fill(entry()) }), false, "a list that may be cut");
  // What cannot be read keeps the run.
  assert.equal(await gone({ refs: null }), false);
  assert.equal(await gone({ ...dequeued, queue: null }), false);
  assert.equal(await gone({ compare: null, queue: null }), false);
  assert.equal(await gone({}, { GROUP_SHA: "main" }), false);
});

test("#2425: a completed workflow's run for a group that is gone still serves the wakes that it replaced", async () => {
  const completion = { GROUP_BRANCH: BRANCH }, own = `merge-gates group ${SHA} ${BRANCH}`;
  const gone = async (answers) => (await decide(answers, completion)).gone;
  assert.equal(await gone(), true, "nothing waits");
  assert.equal(await gone({ runs: [listed(1, own)] }), true, "only the same group waits");
  for (const title of [`merge-gates PR head ${OTHER}`, "merge-gates PR #8", `merge-gates group ${OTHER} gh-readonly-queue/main/pr-8-${SHA}`, "no subject"])
    for (const conclusion of ["cancelled", "failure", "timed_out"]) assert.equal(await gone({ runs: [listed(1, title, conclusion)] }), false, `${title} ${conclusion}`);
  assert.equal(await gone({ runs: null }), false, "an unreadable list");
  // A drain served that wake before.
  const served = { runs: [listed(1, `merge-gates PR head ${OTHER}`), listed(2, own, "success", { updated_at: at(1) })],
    jobs: { 2: [{ id: 20, name: "gates (event)", status: "completed", conclusion: "success", run_attempt: 1 }] },
    notices: { 20: [{ title: PROGRESS_TITLE, message: `served through ${at(10)}, tries: 1.1=3` }] } };
  assert.equal(await gone(served), true);
  // A dispatched run replaces no wake, so it need not ask.
  assert.equal((await decide({ runs: [listed(1, "merge-gates PR #8")] })).gone, true);
});

test("#2425: runs that ended before their gate job do not hide the notice of the last drain", async () => {
  const ended = Array.from({ length: 5 }, (_, i) => listed(10 + i, "ended", "success", { updated_at: at(1) }));
  const read = async (runs, kind) => {
    let annotations = 0;
    const gh = { pages: async (path) => ({ items: path.includes("status=success") ? runs : [], complete: true }),
      runJobs: async ({ id }) => [{ id, name: "gates", conclusion: id < 10 ? "success" : kind }],
      all: async (path) => (annotations++, path.includes("/check-runs/2/") ? [{ title: PROGRESS_TITLE, message: `served through ${at(10)}, tries: 1.1=3` }] : []) };
    return [(await waitingRuns(gh, () => {})).progress.tries.size, annotations];
  };
  const drain = listed(2, "drain", "success", { updated_at: at(2) });
  assert.deepEqual(await read([...ended, drain], "skipped"), [1, 1], "a skipped gate job has no notice to read");
  // #2889: runs that did run their gate job and left no notice do not end the search either.
  assert.deepEqual(await read([...ended, drain], "success"), [1, 6]);
});
