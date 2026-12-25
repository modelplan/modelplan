// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { run } from "../auto-merge/arm.mjs";
import { evaluatePr, feed, parseDesignConf } from "../merge-gates/rules.mjs";

const repo = "modelplan/modelplan";
const head = "a".repeat(40);
const uuid = "630b9d5e-3f2a-4f7e-8b0c-2d5f9a8c1e42";
const changed = "b".repeat(40);
const now = Date.parse("2026-12-19T00:00:00Z");
const timestamp = new Date(now - 60000).toISOString();
const gate = { context: "modelplan-gates", state: "success", creator: { login: "modelplan-gates[bot]", id: 364911924 } };
function pr(overrides = {}) {
  return {
    labels: { nodes: [{ name: "priority:P1" }] },
    id: "PR_7", number: 7, state: "OPEN", baseRefName: "main", headRefOid: head, stack: null, stackEntry: null,
    author: { login: "guanbear", databaseId: 11829005 }, headRepository: { nameWithOwner: repo },
    commits: { nodes: [{ commit: { oid: head, committedDate: timestamp,
      statusCheckRollup: { contexts: { nodes: [{ __typename: "StatusContext", context: gate.context, state: "SUCCESS" }], pageInfo: { hasNextPage: false } } },
    } }] },
    releases: { nodes: [], pageInfo: { hasPreviousPage: false } },
    ...overrides,
  };
}
async function land(initial, { reads = [], closed = [], closedError, candidates = [initial], unreadableCandidate, submitError, asyncResults, statuses = [gate], env = {}, rest = {} } = {}) {
  const writes = [], lines = [], reconciled = [];
  const gh = {
    async get(path) {
      if (rest[path] !== undefined) return rest[path];
      if (path === `/pulls/7/merge-async/${uuid}`) {
        assert.equal(writes.length, candidates.length, "reconcile only after every candidate was attempted");
        reconciled.push(path);
        assert.ok(asyncResults.length, "unexpected async result read");
        return asyncResults.shift();
      }
      if (path === `/commits/${head}`) return { parents: [{ sha: "d".repeat(40) }] };
      assert.equal(path, "/rules/branches/main");
      return [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: gate.context }] } }];
    },
    async pages(path) {
      if (rest[path] !== undefined) return { items: rest[path], complete: true };
      assert.match(path, new RegExp(`^/commits/(?:${head}|${changed})/statuses$`));
      if (statuses instanceof Error) throw statuses;
      return { items: statuses, complete: true };
    },
    async graphql(query, args) {
      if (query.includes("disablePullRequestAutoMerge")) { writes.push(["disarm", args]); return {}; }
      if (query.includes("dequeuePullRequest")) { writes.push(["dequeue", args]); return {}; }
      if (query.includes("query ScopedOutcome")) {
        assert.doesNotMatch(query, /statusCheckRollup|timelineItems|pullRequests/);
        const terminal = closed.find(p => p.number === args.number);
        if (terminal && closedError) throw closedError;
        return { repository: { pullRequest: terminal ?? candidates.find(p => p.number === args.number) } };
      }
      if (query.includes("query OpenPriorities")) {
        assert.doesNotMatch(query, /statusCheckRollup|timelineItems/);
        return { repository: { pullRequests: { nodes: candidates, pageInfo: { hasNextPage: false } } } };
      }
      assert.match(query, /stack \{ id \} stackEntry \{ id \}/);
      const candidateRead = query.includes("query Candidate");
      if (candidateRead && args.number === unreadableCandidate) throw new Error("HTTP 504");
      const read = !candidateRead && reads.length ? reads.shift() : candidates.find(p => p.number === args.number);
      return { repository: { pullRequest: read } };
    },
    async put(path, body, options) {
      writes.push(["put", path, body, options]);
      if (submitError && path === "/pulls/7/merge-async") throw new Error(submitError);
      if (asyncResults && path === "/pulls/7/merge-async") return { status: "pending", details: { uuid } };
      // Even an immediate terminal-looking response cannot establish an outcome.
      return { status: "merged" };
    },
  };
  const scope = [...candidates, ...closed].map(p => p.number).join(",");
  const result = await run({ GITHUB_REPOSITORY: repo, AUTO_MERGE_ON_APPROVAL: `canary:${scope}`, RELEASE_FREEZE: "", ...env },
    { gh, now, out: line => lines.push(line) });
  return { result, writes, lines, reconciled };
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

test("scheduled recovery records a scoped outcome 504, retains open decisions, and completes on replay", async () => {
  const candidate = pr();
  const closed = [pr({ number: 8, state: "CLOSED", updatedAt: timestamp })];
  const env = { GITHUB_EVENT_NAME: "schedule" };
  const failed = await land(candidate, { closed, closedError: new Error("HTTP 504"), env });
  assert.equal(failed.result.failed, 1);
  assert.equal(failed.writes.length, 1);
  assert.match(failed.lines.join("\n"), /#8: scoped outcome read failed \(http_504\).*\[HTTP 504\]/);
  assert.ok(!failed.lines.includes("LANDER_SWEEP completed"));
  const recovered = await land(pr({ isInMergeQueue: true }), { closed, env });
  assert.equal(recovered.result.failed, 0);
  assert.deepEqual(recovered.writes, []);
  assert.ok(recovered.lines.includes("#8: observed closed"));
  assert.ok(recovered.lines.includes("#7: observed enqueued"));
  assert.equal(recovered.lines.at(-1), "LANDER_SWEEP completed");
});

test("hosted scoped-mode replay (50609583786, 50610973619) observes merged PRs without listing the repository", () => {
  const preload = `
    import assert from "node:assert/strict";
    const originalTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (callback, wait, ...args) => originalTimeout(callback, 0, ...args);
    const merged = new Set();
    let attempts = 0;
    globalThis.fetch = async (url, options) => {
      assert.match(url, /\\/graphql$/);
      const { query, variables: { number } } = JSON.parse(options.body);
      assert.match(query, /query ScopedOutcome/);
      assert.ok(number === 2369 || number === 2370);
      if (number === 2369 && ++attempts === 1) return Response.json({ message: "gateway timeout" }, { status: 504 });
      merged.add(number);
      return Response.json({ data: { repository: { pullRequest: { number, state: "MERGED", baseRefName: "main" } } } });
    };
    process.on("exit", () => {
      assert.deepEqual([...merged], [2369, 2370]);
      assert.equal(attempts, 2);
    });
  `;
  const script = fileURLToPath(new URL("../auto-merge/arm.mjs", import.meta.url));
  const result = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, script], {
    encoding: "utf8", env: { GITHUB_REPOSITORY: repo, AUTO_MERGE_ON_APPROVAL: "canary:2369,2370", RELEASE_FREEZE: "",
      GITHUB_EVENT_NAME: "workflow_run", GH_TOKEN: "fixture-secret" },
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(result.stdout.trim().split("\n"), [
    "::warning::#2369: GitHub API HTTP 504; retrying read",
    "#2369: observed merged",
    "#2370: observed merged",
    // The real client counts every attempt, the retried read included.
    "LANDER_API rest=0 graphql=3",
    // An event run is a full sweep (#2553).
    "LANDER_SWEEP completed",
  ]);
});

test("scoped recovery records the observed #2370 merge even when #2369's evidence is unreadable", async () => {
  const open = pr({ number: 2369 });
  const merged = pr({ number: 2370, state: "MERGED" });
  const failed = await land(open, { closed: [merged],
    statuses: new Error("HTTP 502"), env: { GITHUB_EVENT_NAME: "workflow_run" } });
  assert.deepEqual(failed.writes, []);
  assert.equal(failed.result.failed, 1);
  assert.ok(failed.lines.includes("#2370: observed merged"));
  assert.match(failed.lines.join("\n"), /#2369: readiness read failed \(http_502\).*\[HTTP 502\]/);
});

test("a higher-priority PR outside the mutation scope still blocks a scoped admission", async () => {
  const scoped = pr();
  const higher = pr({ number: 11, labels: { nodes: [{ name: "priority:P0" }] } });
  const result = await land(scoped, { candidates: [scoped, higher], env: { AUTO_MERGE_ON_APPROVAL: "canary:7" } });
  assert.deepEqual(result.writes, []);
  assert.match(result.lines.join("\n"), /#7: action dropped on fresh read \(higher priority eligible head first\)/);
});

test("a P0 candidate read returning HTTP 504 blocks a scoped P1 admission", async () => {
  const scoped = pr();
  const higher = pr({ number: 11, labels: { nodes: [{ name: "priority:P0" }] } });
  const { result, writes, lines } = await land(scoped, {
    candidates: [scoped, higher], unreadableCandidate: higher.number, env: { AUTO_MERGE_ON_APPROVAL: "canary:7" },
  });
  assert.equal(result.failed, 1);
  assert.match(lines.join("\n"), /#11: readiness read failed \(http_504\).*\[HTTP 504\]/);
  assert.deepEqual(writes, []);
  assert.ok(lines.includes("#7: action dropped on fresh read (higher priority eligible head first)"));
});

test("stacked and unconfirmed PRs fail closed, including a stack attached before submit", async () => {
  const initial = pr();
  const stacked = pr({ stack: { id: "S_1" }, stackEntry: { id: "SE_1" } });
  const excluded = await land(stacked);
  assert.deepEqual(excluded.writes, []);
  assert.match(excluded.lines.join("\n"), /stacked PR outside AUTO_MERGE_STACKS/);
  assert.deepEqual((await land(pr({ stack: undefined }))).writes, []);
  const moved = await land(initial, { reads: [initial, stacked] });
  assert.deepEqual(moved.writes, []);
  assert.match(moved.lines.join("\n"), /PR joined a stack/);
});

test("a rejected REST submission is logged, then the next PR is submitted before exit 1", async () => {
  const initial = pr();
  const { result, lines, writes } = await land(initial, {
    candidates: [initial, pr({ number: 8, id: "PR_8" }), pr({ number: 9, id: "PR_9" })],
    submitError: "HTTP 422 Queue refused fixture-secret authorization: private-value",
    env: { GH_TOKEN: "fixture-secret", AUTO_MERGE_ON_APPROVAL: "canary:7,8" },
  });
  assert.deepEqual(writes.map(write => write[1]), ["/pulls/7/merge-async", "/pulls/8/merge-async"]);
  assert.deepEqual(result.acted.map(a => a.number), [8]);
  assert.equal(result.failed, 1);
  assert.match(lines.join("\n"), /#7: submit failed \(http_422\).*Queue refused/);
  assert.doesNotMatch(lines.join("\n"), /fixture-secret|private-value|authorization:/);
  assert.equal(lines.at(-1), "::error::auto-merge failed for #7");
});

test("a 202 that later fails without an enqueue event is recorded and omitted from submissions", async () => {
  const first = pr();
  const { result, lines, reconciled } = await land(first, {
    candidates: [first, pr({ id: "PR_8", number: 8 })],
    asyncResults: [{ status: "failed", details: {
      type: "RULE_VIOLATION", message: "Branch rule rejected the request fixture-secret",
      headers: { authorization: "private-value" },
    } }],
    env: { GH_TOKEN: "fixture-secret" },
  });
  assert.deepEqual(reconciled, [`/pulls/7/merge-async/${uuid}`]);
  assert.deepEqual(result.acted.map(a => a.number), [8]);
  assert.equal(result.failed, 1);
  const log = lines.join("\n");
  assert.match(log, /#7: async merge failed \(error\/RULE_VIOLATION\).*Branch rule rejected the request/);
  assert.doesNotMatch(log, /fixture-secret|private-value|authorization|#7: observed enqueued/);
  assert.equal(lines.at(-1), "::error::auto-merge failed for #7");
});

test("a pending response is checked again and an enqueued result is successful", async () => {
  const { result, lines, reconciled } = await land(pr(), {
    asyncResults: [{ status: "pending", details: { uuid } }, { status: "enqueued" }],
  });
  assert.deepEqual(reconciled, Array(2).fill(`/pulls/7/merge-async/${uuid}`));
  assert.deepEqual(result.acted.map(a => a.number), [7]);
  assert.equal(result.failed, 0);
  assert.ok(lines.includes("#7: merge request reconciled (enqueued)"));
  assert.ok(!lines.some(line => line.startsWith("::error::")));
});

test("async sweep skips a failed queue head and submits a new head or a forced retry", async () => {
  const createdAt = new Date(now - 3600_000).toISOString();
  const timelineItems = { nodes: [{ reason: "failed_checks", createdAt, beforeCommit: { oid: head } }] };
  const original = pr().commits.nodes[0].commit;
  const commit = { ...original, committedDate: new Date(now - 7200_000).toISOString() };
  const failed = pr({ timelineItems, commits: { nodes: [{ commit }] } });
  // The new commit predates the removal, so the SHA decides which head failed.
  const changedPr = pr({ timelineItems, headRefOid: changed, commits: { nodes: [{ commit: { ...commit, oid: changed } }] } });
  const blocked = await land(failed, { env: { PR: "7" } });
  assert.deepEqual(blocked.writes, []);
  assert.match(blocked.lines.join("\n"), /merge queue checks failed at this head/);
  assert.equal(blocked.result.failed, 0);
  assert.deepEqual((await land(changedPr)).writes.map(([, , body]) => body.sha), [changed]);
  assert.deepEqual((await land(failed, { env: { PR: "7", FORCE: "true" } })).writes.map(([, , body]) => body.sha), [head]);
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

test("a changed head drops submission", async () => {
  const initial = pr();
  const moved = pr({ headRefOid: changed });
  assert.deepEqual((await land(initial, { reads: [initial, moved] })).writes, []);
});

test("an already-queued PR with an unchanged head and a synthetic merge-group commit is a no-op", async () => {
  const queued = pr({ isInMergeQueue: true,
    mergeQueueEntry: { id: "MQE_7", enqueuer: { login: "guanbear", databaseId: 11829005 },
      headCommit: { oid: changed, parents: { nodes: [{ oid: "d".repeat(40) }, { oid: head }] } } },
  });
  const { writes, result, lines } = await land(queued);
  assert.deepEqual(writes, []);
  assert.deepEqual(result.acted, []);
  assert.equal(result.failed, 0);
  assert.ok(lines.includes("#7: observed enqueued"));
  assert.ok(lines.includes("#7: none (in the merge queue)"));
  assert.deepEqual((await land(pr(), { reads: [pr(), queued] })).writes, []);
});

test("the async submit still requires the right gate publisher and respects release freeze", async () => {
  assert.deepEqual((await land(pr(), { statuses: [{ ...gate, creator: { ...gate.creator, id: 1 } }] })).writes, []);
  assert.deepEqual((await land(pr(), { env: { RELEASE_FREEZE: "true" } })).writes, []);
});

test("freeze withdraws legacy arms and skips readiness and new submissions", async () => {
  const candidate = pr({ id: "PR_8", number: 8 });
  for (const membership of [
    { stack: null, stackEntry: null },
    { stack: { id: "S_1" }, stackEntry: { id: "SE_1" } },
    { stack: undefined, stackEntry: undefined },
  ]) {
    const pending = pr({ ...membership, autoMergeRequest: { enabledAt: timestamp } });
    const { writes, result } = await land(pending, { candidates: [pending, candidate], env: { RELEASE_FREEZE: "on" } });
    assert.deepEqual(writes, [["disarm", { id: "PR_7" }]]);
    assert.equal(result.failed, 0);
  }
});

test("the workflow entry point reports a late failure after processing the second submission and exits 1", () => {
  const candidates = [pr(), pr({ number: 8, id: "PR_8" })];
  const preload = `
    import assert from "node:assert/strict";
    const candidates = ${JSON.stringify(candidates)};
    const gate = ${JSON.stringify(gate)};
    const uuid = ${JSON.stringify(uuid)};
    const json = (body, status = 200) => Response.json(body, { status });
    globalThis.fetch = async (url, options) => {
      const { pathname } = new URL(url);
      if (pathname.endsWith("/rules/branches/main"))
        return json([{ type: "required_status_checks", parameters: { required_status_checks: [{ context: gate.context }] } }]);
      if (pathname.endsWith("/graphql")) {
        const { query, variables } = JSON.parse(options.body);
        const repo = variables.number
          ? { pullRequest: candidates.find(pr => pr.number === variables.number) }
          : { pullRequests: { nodes: query.includes("states: [CLOSED, MERGED]") ? [] : candidates, pageInfo: { hasNextPage: false } } };
        return json({ data: { repository: repo } });
      }
      if (pathname.endsWith("/statuses")) return json([gate]);
      if (pathname.endsWith("/pulls/7/merge-async/" + uuid)) {
        assert.equal(options.method, "GET");
        return json({ status: "failed", details: { message: "Queue rejected fixture-secret", headers: { authorization: "header-secret" } } });
      }
      if (pathname.endsWith("/pulls/8/merge-async/" + uuid)) {
        assert.equal(options.method, "GET");
        return json({ status: "enqueued" });
      }
      const match = pathname.match(new RegExp("pulls/(7|8)/merge-async$"));
      assert.ok(match, url);
      assert.equal(options.method, "PUT");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.authorization, "Bearer fixture-secret");
      assert.equal(options.headers["x-github-api-version"], "2026-03-10");
      assert.deepEqual(JSON.parse(options.body), { sha: candidates[0].headRefOid, merge_action: "merge_queue", bypass_rules: false });
      return json({ status: "pending", details: { uuid } }, 202);
    };
  `;
  const script = fileURLToPath(new URL("../auto-merge/arm.mjs", import.meta.url));
  const result = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, script], {
    encoding: "utf8", env: { GITHUB_REPOSITORY: repo, AUTO_MERGE_ON_APPROVAL: "canary:7,8", RELEASE_FREEZE: "", GH_TOKEN: "fixture-secret" },
  });
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.match(result.stdout, /#8: merge request accepted for processing[^]*#7: async merge failed \(error\/FAILED\).*Queue rejected/);
  assert.match(result.stdout, /#8: merge request reconciled \(enqueued\)/);
  assert.match(result.stdout, /auto-merge failed for #7/);
  assert.doesNotMatch(result.stdout, /fixture-secret|header-secret/);
});

// ---- #3183: data mirror pull requests land by the merge gate's own data-sync admission ----
const BOT = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
const base = "c".repeat(40), runId = 4242;
const syncLabels = [...readFileSync(new URL("../../.github/workflows/data-sync.yml", import.meta.url), "utf8")
  .match(/gh pr create .*/)[0].matchAll(/--label ([\w:-]+)/g)].map(m => m[1]);
// One mirror as GitHub reports it. The gate status is what the merge gate itself answers for it, unless a test sets it.
function mirror({ files = [{ filename: "data/manifest.json" }, { filename: "data/plans.json" }], ref = `data/sync-0.27.24-${runId}`,
  headRepo = repo, live = head, verdict = true, ci = "success", gateState, over = {}, env = {} } = {}) {
  const rest = {
    "/pulls/7": { number: 7, state: "open", user: BOT, created_at: "2026-12-18T01:00:05Z", labels: [], changed_files: files.length, title: "Data", body: "",
      head: { sha: live, ref, repo: { full_name: headRepo } }, base: { ref: "main", sha: base, repo: { full_name: repo } } },
    "/pulls/7/files": files,
    [`/actions/runs/${runId}`]: { id: runId, path: ".github/workflows/data-sync.yml", event: "schedule", head_branch: "main", head_sha: base,
      created_at: "2026-12-18T01:00:00Z", updated_at: "2026-12-18T01:02:00Z", repository: { full_name: repo }, head_repository: { full_name: repo } },
    [`/commits/${head}`]: { sha: head, author: BOT, parents: [{ sha: base }] },
    "/rules/branches/main": [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: gate.context }, { context: "ci result", integration_id: 15368 }] } }],
    [`/actions/runs?head_sha=${head}&event=pull_request`]: [{ head_sha: head, event: "pull_request", path: ".github/workflows/ci.yml", status: "completed" }],
  };
  const runs = ["ci", "repo-checks"].map((name, i) => ({ id: i + 1, path: `.github/workflows/${name}.yml`, head_sha: head, event: "workflow_dispatch", head_branch: ref,
    head_repository: { full_name: repo }, pull_requests: [], status: "completed", conclusion: ci, created_at: "2026-12-18T01:03:00Z" }));
  const comments = verdict ? [{ id: 1, user: { login: "guanbear", id: 11829005 }, body: `VERDICT: merge @ ${head}`, created_at: "2026-12-18T02:00:00Z" }] : [];
  gateState ??= evaluatePr({ pr: rest["/pulls/7"], items: feed(comments), files, runs, statuses: [], verifiedEdge: () => false, conf: parseDesignConf(""),
    sync: { run: rest[`/actions/runs/${runId}`], commit: rest[`/commits/${head}`] } }).state;
  const contexts = [{ __typename: "StatusContext", context: gate.context, state: gateState.toUpperCase(), creator: { login: "modelplan-gates", databaseId: gate.creator.id } },
    { __typename: "CheckRun", name: "ci result", status: "COMPLETED", conclusion: ci.toUpperCase(), startedAt: timestamp, checkSuite: { app: { databaseId: 15368 } } }];
  const initial = pr({ author: { login: "github-actions" }, isCrossRepository: headRepo !== repo, headRepository: { nameWithOwner: headRepo }, mergeStateStatus: "CLEAN",
    labels: { nodes: syncLabels.map(name => ({ name })) },
    commits: { nodes: [{ commit: { oid: head, committedDate: timestamp, statusCheckRollup: { contexts: { nodes: contexts, pageInfo: { hasNextPage: false } } } } }] }, ...over });
  return land(initial, { rest, env, statuses: [{ ...gate, state: gateState }] });
}

test("#3183: an admitted data mirror is landed at its exact head, with the labels data-sync.yml gives it", async () => {
  assert.deepEqual(syncLabels, ["data", "priority:P2"]);
  const { result, writes, lines } = await mirror();
  assert.deepEqual(writes, [["put", "/pulls/7/merge-async", { sha: head, merge_action: "merge_queue", bypass_rules: false }, { retry: false }]], lines.join("\n"));
  assert.equal(result.failed, 0);
});

// The gate and checks are green in each of these, so only the lander's own use of the admission refuses them.
for (const [name, over] of Object.entries({
  "a path outside data/": { files: [{ filename: "data/plans.json" }, { filename: "scripts/data-sync.mjs" }] },
  "a rename from outside data/": { files: [{ filename: "data/plans.json", previous_filename: "cli/main.go" }] },
  "another branch": { ref: "claude/x" },
  "a fork": { headRepo: "evil/modelplan" },
  "a head that moved since the snapshot": { live: changed },
})) test(`#3183: ${name} is never landed as a data mirror`, async () => {
  const { writes, lines } = await mirror({ ...over, gateState: "success" });
  assert.deepEqual(writes, []);
  assert.match(lines.join("\n"), /#7: none \(not a trusted same-repository PR\)/);
});

test("#3183: a data mirror without a verdict or with a failed check stays out", async () => {
  const unreviewed = await mirror({ verdict: false });
  assert.deepEqual(unreviewed.writes, []);
  assert.match(unreviewed.lines.join("\n"), /#7: none \(modelplan-gates is failure\)/);
  const red = await mirror({ ci: "failure", gateState: "success" });
  assert.deepEqual(red.writes, []);
  assert.match(red.lines.join("\n"), /#7: none \(ci result is failure\)/);
});

test("#3183: a release freeze withdraws an armed data mirror once, and no other bot PR", async () => {
  const armed = { over: { autoMergeRequest: { enabledAt: timestamp } }, env: { RELEASE_FREEZE: "on" } };
  const { result, writes, lines } = await mirror(armed);
  assert.deepEqual(writes, [["disarm", { id: "PR_7" }]], lines.join("\n"));
  assert.equal(result.failed, 0);
  assert.deepEqual((await mirror({ ...armed, ref: "claude/x", gateState: "success" })).writes, []);
});
