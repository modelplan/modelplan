// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../auto-merge/arm.mjs";
import { DEQUEUE } from "../auto-merge/async.mjs";
import { QUEUE_WORKFLOWS } from "../merge-gates/rules.mjs";

const repo = "modelplan/modelplan";
const head = "a".repeat(40);
const changed = "b".repeat(40);
const main = "c".repeat(40);
const now = Date.parse("2026-12-19T00:00:00Z");
const timestamp = new Date(now - 60000).toISOString();
const gate = { context: "modelplan-gates", state: "success", creator: { login: "modelplan-gates[bot]", id: 364911924 } };
function pr(overrides = {}) {
  return {
    id: "PR_7", number: 7, state: "OPEN", baseRefName: "main", headRefOid: head, stack: null, stackEntry: null,
    author: { login: "guanbear", databaseId: 11829005 }, headRepository: { nameWithOwner: repo },
    commits: { nodes: [{ commit: { oid: head, committedDate: timestamp,
      statusCheckRollup: { contexts: { nodes: [{ __typename: "StatusContext", context: gate.context, state: "SUCCESS" }] } },
    } }] },
    ...overrides,
  };
}
async function land(initial, { reads = [], closed = [], submitError, statuses = [gate], env = {} } = {}) {
  const writes = [], lines = [];
  const gh = {
    async get(path) {
      if (path === "/branches/main") return { commit: { sha: main } };
      assert.equal(path, "/rules/branches/main");
      return [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: gate.context }] } }];
    },
    async pages(path) {
      if (path === `/commits/${head}/statuses`) return { items: statuses, complete: true };
      assert.equal(path, `/actions/runs?head_sha=${main}&branch=main&event=push`);
      return { complete: true, items: QUEUE_WORKFLOWS.map((path, id) => ({
        id, path, status: "completed", conclusion: "success",
        head_sha: main, head_branch: "main", event: "push", head_repository: { full_name: repo },
      })) };
    },
    async graphql(query, args) {
      if (query === DEQUEUE) { writes.push(["dequeue", args]); return {}; }
      assert.match(query, /stack \{ id \} stackEntry \{ id \}/);
      if (args.number) return { repository: { pullRequest: reads.length ? reads.shift() : initial } };
      return { repository: { pullRequests: { nodes: query.includes("states: [CLOSED, MERGED]") ? closed : [initial], pageInfo: { hasNextPage: false } } } };
    },
    async put(path, body, options) {
      writes.push(["put", path, body, options]);
      if (submitError) throw new Error(submitError);
      // Even an immediate terminal-looking response cannot establish an outcome.
      return { status: "merged" };
    },
  };
  const result = await run({ GITHUB_REPOSITORY: repo, AUTO_MERGE_ON_APPROVAL: "on", AUTO_MERGE_ASYNC: "on", ...env },
    { gh, now, out: line => lines.push(line) });
  return { result, writes, lines };
}

test("standalone submit sends the exact head with rules enforced and waits for GitHub queue evidence", async () => {
  const initial = pr();
  const enqueued = pr({ isInMergeQueue: true, outcomes: { nodes: [{ __typename: "AddedToMergeQueueEvent" }] } });
  const { result, writes, lines } = await land(initial, { reads: [initial, initial, enqueued] });
  assert.deepEqual(writes, [["put", "/pulls/7/merge-async", { sha: head, merge_action: "merge_queue", bypass_rules: false }, { retry: false }]]);
  assert.deepEqual(result.acted.map(a => a.action), ["submitted"]);
  assert.ok(lines.includes("#7: observed enqueued"));
  assert.ok(!lines.some(line => line.includes("observed merged")));
});

test("stacked and unconfirmed PRs fail closed, including a stack attached before submit", async () => {
  const initial = pr();
  const stacked = pr({ stack: { id: "S_1" }, stackEntry: { id: "SE_1" } });
  const excluded = await land(stacked);
  assert.deepEqual(excluded.writes, []);
  assert.match(excluded.lines.join("\n"), /stacked PR waits for #2304/);
  assert.deepEqual((await land(pr({ stack: undefined }))).writes, []);
  const moved = await land(initial, { reads: [initial, stacked] });
  assert.deepEqual(moved.writes, []);
  assert.match(moved.lines.join("\n"), /stacked PR waits for #2304/);
});

test("a rejected submit is a failure and produces no landing outcome", async () => {
  const { result, lines } = await land(pr(), { submitError: "PUT: HTTP 422 rejected" });
  assert.deepEqual(result, { acted: [], failed: 1 });
  assert.match(lines.join("\n"), /http_422/);
  assert.ok(!lines.some(line => line.includes("observed")));
});

test("reconciliation records a manual dequeue without resubmitting and observes a missed close", async () => {
  const initial = pr({
    timelineItems: { nodes: [{ createdAt: timestamp, reason: "manual", beforeCommit: { oid: head } }] },
    outcomes: { nodes: [{ __typename: "RemovedFromMergeQueueEvent" }] },
  });
  const { writes, lines } = await land(initial, { closed: [pr({ number: 8, state: "MERGED", updatedAt: timestamp })] });
  assert.deepEqual(writes, []);
  assert.ok(lines.includes("#7: observed dequeued"));
  assert.ok(lines.includes("#8: observed merged"));
  assert.match(lines.join("\n"), /removed from the merge queue by hand/);
});

test("a changed head drops submission and reconciliation withdraws a stale queue entry by PR ID", async () => {
  const initial = pr();
  const moved = pr({ headRefOid: changed });
  assert.deepEqual((await land(initial, { reads: [initial, moved] })).writes, []);
  const stale = pr({ headRefOid: changed, isInMergeQueue: true,
    mergeQueueEntry: { id: "MQE_7", enqueuer: { login: "guanbear", databaseId: 11829005 }, headCommit: { oid: head } },
  });
  assert.deepEqual((await land(stale)).writes, [["dequeue", { id: "PR_7" }]]);
  assert.deepEqual((await land({ ...stale, mergeQueueEntry: { ...stale.mergeQueueEntry, enqueuer: { login: "other" } } })).writes, []);
});

test("the async submit still requires the right gate publisher and respects release freeze", async () => {
  assert.deepEqual((await land(pr(), { statuses: [{ ...gate, creator: { ...gate.creator, id: 1 } }] })).writes, []);
  assert.deepEqual((await land(pr(), { env: { RELEASE_FREEZE: "true" } })).writes, []);
});
