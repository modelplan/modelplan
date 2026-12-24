// SPDX-License-Identifier: MIT
// #2565 proof 6: real pull requests replayed against the merge gate (evaluate.mjs, for a head and for its merge group) and the
// lander (arm.mjs). Nothing here reaches GitHub, arms or queues anything.
//
// recorded: fixtures/auto-merge-replay.json holds what GitHub published for each case. A moment shows the replay only the
// evidence that existed then, and the expected answer is the one GitHub recorded, never one written down here.
// reconstructed: the run list (the gate's own text names the unfinished workflows; every other one is green), the resolution
// of Codex threads (REST names no time; resolved once Codex reported the head clean) and the data-sync run of #3038. The
// recorded commits are not in every checkout, so the gate sees one empty synthetic commit per head. Every group is
// synthetic with green queue CI: a group replay judges its PR evidence, not the CI of a real group.
// derived: a real case with one named fact changed (`change`), for what never happened or was not recorded.
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { run as lander } from "../auto-merge/arm.mjs";
import { GATE_CREATOR } from "../auto-merge/shadow.mjs";
import { CODEX_BOT } from "../merge-gates/codex.mjs";
import { SCOPE_DECISION, TRAIN_REQUIRED, WEBKIT_SHARDS } from "../merge-gates/queue-mac.mjs";
import { COMPILE_CONTEXT, CONTEXT, DATA_SYNC, QUEUE_WORKFLOWS, READY_PROOF_TITLE, REPO, REVIEWER_APP, TRUSTED } from "../merge-gates/rules.mjs";
import resultNames from "../ci-ok/results.json" with { type: "json" };

const exec = promisify(execFile);
const EVALUATE = fileURLToPath(new URL("../merge-gates/evaluate.mjs", import.meta.url));
const { cases } = JSON.parse(readFileSync(new URL("./fixtures/auto-merge-replay.json", import.meta.url), "utf8"));
const caseOf = (number) => cases.find((c) => c.pr === number) ?? assert.fail(`no case #${number}`);
const USERS = { owner: TRUSTED, actions: DATA_SYNC.bot, reviewer: REVIEWER_APP, codex: CODEX_BOT, gate: GATE_CREATOR,
  stranger: { login: "example-stranger", id: 1 } };
const FORK = "example-fork/modelplan";
const BLOCKED = /is draft, held, overlapping or closed$/;
const primary = (text) => text.split("; info:")[0];
const names = (text) => primary(text).replace(/^waiting for ready-only CI: /, "").split(", ").sort();

// ---- One case at one moment ----
const until = (list, at) => list.filter((x) => x.at <= at);
const gateAt = (c, at) => until(c.gate, at).at(-1);
const unfinished = (c, at) => {
  const text = gateAt(c, at)?.text ?? "";
  return text.startsWith("waiting for ready-only CI: ") ? names(text) : [];
};
const codexClean = (c, at) => until(c.comments, at).some(({ codex }) => codex?.commit === c.head && codex.unresolved === false);
// The release ids are the ones the gate wrote into its statuses; the prefix of the node id names the event.
const releases = (c, at) => [...new Set(until(c.gate, at).map((g) => g.release).filter(Boolean))].map((id) => {
  const type = { RFRE: "ReadyForReviewEvent", UNLE: "UnlabeledEvent", REE: "ReopenedEvent" }[id.split("_")[0]];
  return { __typename: type, id, ...(type === "UnlabeledEvent" ? { label: { name: "hold" } } : {}) };
});
// The case as it stood when it was open and ready, with one derived change.
const live = (number, change = {}) => {
  const c = caseOf(number);
  return { ...c, state: "open", draft: false, repo: REPO, ...change,
    labels: [...(change.labels ?? c.labels.filter((l) => l !== "hold")), ...(change.held ? ["hold"] : [])] };
};

// ---- The gate: the real evaluate.mjs against a local GitHub and a synthetic history ----
const root = mkdtempSync(join(tmpdir(), "replay-"));
after(() => rmSync(root, { recursive: true, force: true }));
const queue = "gh-readonly-queue/main/";
// The evaluator reads a cited file of a reference app from api.github.com. Here that file simply exists; any other request
// beyond the local server fails the replay.
const LOCAL_ONLY = `data:text/javascript,${encodeURIComponent(`const real = globalThis.fetch; globalThis.fetch = (url, options) => {
  if (new URL(url).hostname === "127.0.0.1") return real(url, options);
  if (/^https:\\/\\/api\\.github\\.com\\/repos\\/[^?]+\\/contents\\//.test(url)) return Promise.resolve(Response.json({}));
  console.error("replay reached " + url); process.exit(9); };`)}`;
const started = "2026-12-24T00:00:00Z";
let worlds = 0;

async function gate(number, at, { group = false, change = {}, others = [], env = {}, down = null } = {}) {
  const c = live(number, change);
  const cwd = join(root, String(++worlds));
  execFileSync("git", ["init", "-q", "-b", "main", cwd]);
  const git = (...args) => execFileSync("git", ["-c", "user.name=Replay", "-c", "user.email=replay@example.test", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = (message) => { git("commit", "-q", "--allow-empty", "-m", message); return git("rev-parse", "HEAD"); };
  git("remote", "add", "origin", cwd);
  const main = commit("main");
  git("update-ref", "refs/remotes/origin/main", main);
  git("switch", "-q", "-c", "case");
  // An open PR whose commit this head carries: its commit comes first.
  const foreign = others.map((o) => [o, commit(`#${o}`)]);
  const head = commit(`#${number}`);
  git("switch", "-q", "-c", "group", main);
  git("merge", "-q", "--no-ff", "--no-edit", "case");
  const groupSha = git("rev-parse", "HEAD");
  git("switch", "-q", "main");

  const own = (text) => text.replaceAll(c.head, head);
  const side = (ref, sha, repo = REPO) => ({ ref, sha, repo: { full_name: repo } });
  const pull = { number, title: `case ${number}`, body: c.body, state: c.state, draft: c.draft, labels: c.labels.map((name) => ({ name })), user: USERS[c.author],
    head: side(c.branch, head, c.repo), base: side(c.base, main), created_at: c.created, changed_files: c.files.length, auto_merge: null, merged_at: null };
  const pulls = [pull, ...foreign.map(([n, sha]) => ({ ...pull, number: n, head: side(`other-${n}`, sha), base: side("main", main), draft: false, labels: [] }))];
  const comments = until(c.comments, at).map((x, i) => ({ id: i + 1, user: USERS[x.by], created_at: x.at, updated_at: x.at,
    body: x.codex ? `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review: {
      commit_sha: own(x.codex.commit), status: x.codex.status, has_any_findings: x.codex.any, has_unresolved_findings: x.codex.unresolved } })} -->` : own(x.body) }));
  const reviews = until(c.reviews, at).map((r, i) => ({ id: i + 1, user: USERS[r.by], state: r.state, commit_id: own(r.commit), submitted_at: r.at, body: own(r.line) }));
  const findings = until(c.findings, at).map((f, i) => ({ id: i + 1, user: USERS.codex, original_commit_id: own(f.commit), created_at: f.at, body: `![${f.severity} Badge](x)` }));
  const threads = findings.map((f) => ({ id: `T${f.id}`, isOutdated: f.original_commit_id !== head, isResolved: codexClean(c, at),
    resolvedBy: codexClean(c, at) ? { login: REVIEWER_APP.login, databaseId: REVIEWER_APP.id } : null, comments: { nodes: [{ databaseId: f.id }] } }));

  const actions = [];
  const action = (path, sha, more) => {
    const id = actions.length + 1;
    const record = { id, path, name: path.split("/").at(-1), workflow_id: path, head_sha: sha, head_repository: { full_name: REPO }, repository: { full_name: REPO },
      created_at: started, run_started_at: started, status: "completed", conclusion: "success", run_attempt: 1, check_suite_id: id + 1000, ...more };
    const needs = TRAIN_REQUIRED.filter((e) => e.workflow === path);
    const steps = [...new Set(["run", ...needs.filter((e) => e.gate.out).map((e) => e.gate.out)])].map((out) => ({ name: SCOPE_DECISION(out, true), conclusion: "success" }));
    const jobs = record.event !== "merge_group" ? [] : needs.flatMap(({ key, label }) => key === "webkit-shard" ? WEBKIT_SHARDS.map((s) => `${label} / ${s}`)
      : key === "transport-linux" ? [`${label} / transport`] : key === "sequences-linux" ? [`${label} / sequences`] : [label])
      .map((name, i) => ({ id: id * 100 + i, name, status: "completed", conclusion: "success", head_sha: sha, run_id: id, run_attempt: 1,
        labels: [name === "native-smoke" ? "macos-latest" : "ubuntu-latest"], runner_group_name: "GitHub Actions", steps: ["queue-scope", "queue-reuse"].includes(name) ? steps : [] }));
    actions.push({ record, jobs });
    return record;
  };
  const waiting = unfinished(c, at);
  for (const [path, result] of Object.entries(resultNames)) action(path, head, { event: "pull_request", head_branch: c.branch, display_title: READY_PROOF_TITLE,
    ...(waiting.includes(result) ? { status: "in_progress", conclusion: null } : {}) });
  for (const path of QUEUE_WORKFLOWS) action(path, groupSha, { event: "merge_group", head_branch: `${queue}pr-${number}-${main}` });
  const compile = until(c.compile, at).at(-1);
  const compileRun = compile && action(".github/workflows/mac-compile.yml", main, { event: "workflow_dispatch", head_branch: "main", display_title: `mac-compile PR #${number} @ ${head}` });
  const statuses = compile ? [{ id: 1, context: COMPILE_CONTEXT, state: compile.state, creator: USERS.gate, created_at: compile.at,
    target_url: `https://github.com/${REPO}/actions/runs/${compileRun.id}` }] : [];
  const sync = Number(DATA_SYNC.branch.exec(c.branch)?.[1]);
  const syncRun = { id: sync, path: DATA_SYNC.workflow, repository: { full_name: REPO }, head_repository: { full_name: REPO }, event: "schedule", head_branch: "main",
    head_sha: main, created_at: c.created, updated_at: c.created };

  const posts = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const send = (data, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const path = url.pathname.replace(`/repos/${REPO}`, "");
      if (req.method === "POST" && path.startsWith("/statuses/")) { posts.push({ sha: path.split("/").at(-1), ...JSON.parse(body) }); return send({}); }
      if (down?.test(path === "/graphql" ? `${path} ${body.match(/reviewThreads|releases/)?.[0]}` : path)) return send({ message: "gone" }, 404);
      if (path === "/graphql") return send({ data: { repository: { pullRequest: {
        reviewThreads: { totalCount: threads.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes: threads },
        releases: { nodes: releases(c, at), pageInfo: { hasPreviousPage: false } } } } } });
      if (path === "/pulls") return send(pulls.filter((p) => p.state === "open"));
      if (path === "/stacks") return send([]);
      if (path === "/rate_limit") return send({ resources: { core: { remaining: 5000 } } });
      if (path === `/git/matching-refs/heads/${queue}`) return send(group ? [{ ref: `refs/heads/${queue}pr-${number}-${main}`, object: { sha: groupSha } }] : []);
      if (path.startsWith("/compare/")) return send({ files: c.files });
      if (path === `/pulls/${number}/comments`) return send(findings);
      if (path === `/pulls/${number}/reviews`) return send(reviews);
      if (path === `/issues/${number}/comments`) return send(comments);
      if (path === "/actions/runs") return send({ workflow_runs: actions.map((a) => a.record).filter((r) => r.head_sha === url.searchParams.get("head_sha")) });
      if (path === `/actions/runs/${sync}`) return send(syncRun);
      if (/^\/actions\/workflows\/.*\/runs$/.test(path)) return send({ workflow_runs: [] });
      const run = /^\/actions\/runs\/(\d+)(\/.*jobs)?$/.exec(path), known = run && actions[run[1] - 1];
      if (known) return send(run[2] ? { jobs: known.jobs } : known.record);
      const one = /^\/pulls\/(\d+)$/.exec(path), found = one && pulls.find((p) => p.number === Number(one[1]));
      if (found) return send(found);
      const [, sha, kind] = /^\/commits\/([a-f0-9]{40})(?:\/(.*))?$/.exec(path) ?? [];
      if (kind === "pulls") return send(pulls.filter((p) => p.head.sha === sha));
      if (kind === "status") return send({ statuses: sha === head ? statuses : [] });
      if (kind === "statuses") return send(sha === head ? statuses : []);
      if (kind === "check-runs") return send({ check_runs: [] });
      if (sha) return send({ sha, author: USERS[c.author], parents: [{ sha: main }], commit: { verification: { verified: true } } });
      return send({ message: path }, 404);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { stdout } = await exec(process.execPath, ["--import", LOCAL_ONLY, EVALUATE, group ? "--group" : "--pr", group ? groupSha : String(number)], { cwd, timeout: 60_000, maxBuffer: 1 << 26,
      env: { PATH: process.env.PATH, HOME: cwd, GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: "test-token", GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_RUN_ID: "1",
        QUEUE_MAC_MODE: "train", LOCAL_REVIEW_SCOPE: "off", CODEX_REVIEW_MODE: "on", AUTO_REVIEW_PROVIDER: "claude", ...env } })
      .catch((e) => { if (!down || e.code === 9) throw e; return { stdout: e.stdout }; });
    const last = posts.filter((p) => p.sha === (group ? groupSha : head)).at(-1);
    if (!last && !down) assert.fail(`#${number}: no status\n${stdout.slice(-3000)}`);
    // Never green for a moment on the way to the answer either.
    return { state: last?.state ?? null, text: last?.description ?? "", release: last?.target_url?.split("#release-")[1], green: posts.some((p) => p.state === "success") };
  } finally { server.close(); }
}

// ---- The lander: the real arm.mjs with the switch on in memory ----
const RULES = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: CONTEXT, integration_id: 6060975 },
  ...Object.values(resultNames).map((context) => ({ context, integration_id: 15368 }))] } }];
async function land(number, at, { change = {}, node = {}, evidence = {}, down = null } = {}) {
  const c = live(number, change);
  const gates = until(evidence.gate ?? c.gate, at).map((g) => ({ context: CONTEXT, state: g.state, description: g.text, creator: evidence.creator ?? GATE_CREATOR, created_at: g.at,
    target_url: `https://github.com/${REPO}/actions/runs/1${g.release ? `#release-${g.release}` : ""}` })).reverse();
  const waiting = unfinished(c, at);
  const contexts = [...(gates.length ? [{ __typename: "StatusContext", context: CONTEXT, state: gates[0].state.toUpperCase(), creator: { databaseId: gates[0].creator.id } }] : []),
    ...Object.values(resultNames).map((name) => ({ __typename: "CheckRun", name, status: waiting.includes(name) ? "IN_PROGRESS" : "COMPLETED", conclusion: waiting.includes(name) ? null : "SUCCESS",
      startedAt: c.created, checkSuite: { app: { databaseId: 15368 } } }))];
  const pr = { id: `PR_${number}`, number, state: c.state.toUpperCase(), isDraft: c.draft, baseRefName: c.base, headRefOid: c.head, isCrossRepository: c.repo !== REPO, isInMergeQueue: false,
    mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, headRepository: { nameWithOwner: c.repo }, author: { login: USERS[c.author].login, databaseId: USERS[c.author].id },
    labels: { nodes: c.labels.map((name) => ({ name })) }, autoMergeRequest: null, stack: null, stackEntry: null, outcomes: { nodes: [] },
    timelineItems: { nodes: [], pageInfo: { hasPreviousPage: false } }, releases: { nodes: evidence.releases ?? releases(c, at), pageInfo: { hasPreviousPage: false } },
    commits: { nodes: [{ commit: { oid: c.head, committedDate: c.created, statusCheckRollup: { contexts: { nodes: contexts, pageInfo: { hasNextPage: false } } } } }] }, ...node };
  const puts = [], lines = [];
  const read = (what, value) => { if (down === what) throw new Error("HTTP 502"); return value; };
  const gh = {
    get: async (path) => path === "/rules/branches/main" ? read("rules", RULES) : assert.fail(`unexpected GET ${path}`),
    pages: async (path) => {
      if (path === `/commits/${c.head}/statuses`) return read("statuses", { complete: true, items: gates });
      if (path === `/actions/runs?head_sha=${c.head}&event=pull_request`) return read("runs", { complete: down !== "partial runs", items: Object.entries(resultNames).map(([p, name]) => ({
        path: p, head_sha: c.head, event: "pull_request", status: waiting.includes(name) ? "in_progress" : "completed", conclusion: waiting.includes(name) ? null : "success" })) });
      return assert.fail(`unexpected list ${path}`);
    },
    graphql: async (query) => {
      if (query.includes("mutation")) return assert.fail("the replay withdraws nothing");
      if (query.includes("pullRequests(")) return read("listing", { repository: { pullRequests: { nodes: pr.state === "OPEN" && (query.includes("OpenScope") || pr.baseRefName === "main") ? [pr] : [], pageInfo: { hasNextPage: false, endCursor: null } } } });
      return read(query.includes("query Candidate") ? "candidate" : "pull request", { repository: { pullRequest: pr } });
    },
    put: async (path, body) => { puts.push([path, body]); pr.isInMergeQueue = true; return { status: "enqueued" }; },
  };
  const result = await lander({ GITHUB_REPOSITORY: REPO, AUTO_MERGE_ON_APPROVAL: "on", RELEASE_FREEZE: "" }, { gh, now: Date.parse(at), out: (line) => lines.push(line) });
  return { puts, lines, failed: result.failed, submitted: puts.length > 0 };
}

// Both surfaces of the gate. A recorded moment must give the state and the reason that GitHub shows for that head.
const PR = { group: false }, GROUP = { group: true };
async function likeRecorded(number, at) {
  const recorded = gateAt(caseOf(number), at);
  assert.equal(recorded?.at, at, "the moment is the time of a recorded status");
  const answer = await gate(number, at, PR);
  assert.equal(answer.state, recorded.state, answer.text);
  if (/^waiting for ready-only CI/.test(recorded.text)) assert.deepEqual(names(answer.text), names(recorded.text));
  else assert.equal(primary(answer.text), primary(recorded.text));
  assert.equal(answer.release, recorded.release, "the status names the release that GitHub shows");
  const inGroup = await gate(number, at, GROUP);
  assert.equal(inGroup.state === "success", recorded.state === "success", inGroup.text);
  if (recorded.state !== "success") assert.ok(!inGroup.green && inGroup.text.startsWith(`#${number}: ${primary(answer.text)}`), inGroup.text);
}
// A moment without a recorded status, or a derived one: refused with this reason for the head and in the group.
async function refused(number, at, why, options = {}) {
  for (const surface of [PR, GROUP]) {
    const answer = await gate(number, at, { ...options, ...surface });
    assert.match(answer.text, why);
    assert.ok(["pending", "failure"].includes(answer.state) && !answer.green, answer.state);
  }
}
async function accepted(number, at, options = {}) {
  for (const surface of [PR, GROUP]) {
    const answer = await gate(number, at, { ...options, ...surface });
    assert.equal(answer.state, "success", answer.text);
  }
}
async function notSubmitted(number, at, why, options) {
  const answer = await land(number, at, options);
  assert.deepEqual(answer.puts, []);
  assert.match(answer.lines.join("\n"), why);
}

describe("the merge gate answers a real head as GitHub recorded it, for the head and in its group", { concurrency: 8 }, () => {
  for (const [number, at, what] of [
    [2794, "2026-12-23T23:21:32Z", "visual, accepted: browser and design evidence at the head"],
    [2946, "2026-12-24T08:04:05Z", "visual, rejected: the browser run (u11-cockpit) is not finished"],
    [2946, "2026-12-24T08:20:52Z", "visual, accepted once the browser run finished"],
    [2947, "2026-12-24T08:03:54Z", "visual, rejected: the browser run is not finished"],
    [3000, "2026-12-24T04:46:48Z", "sensitive, rejected: approved, but CI is not finished"],
    [3000, "2026-12-24T05:02:19Z", "sensitive (credentials), accepted: clean Codex review at the head"],
    [2546, "2026-12-22T04:48:59Z", "sensitive (merge gate), rejected: no Codex review at the head"],
    [2583, "2026-12-23T23:10:46Z", "sensitive (merge gate), accepted"],
    [3038, "2026-12-24T07:54:28Z", "bot author (data sync), rejected: no Codex review at the head"],
    [2735, "2026-12-24T01:01:37Z", "changes requested, rejected: open Codex findings"],
    [2735, "2026-12-24T01:20:46Z", "changes requested, accepted after the approval"],
    [2752, "2026-12-23T14:02:30Z", "hold, accepted before it"],
    [2752, "2026-12-23T15:32:50Z", "hold, accepted after its release"],
    [1908, "2026-12-23T03:45:41Z", "reopened, accepted after a new evaluation"],
    [2733, "2026-12-24T03:12:15Z", "visual, accepted without a design pass: the design verdict does not gate (finding)"],
    [2821, "2026-12-23T23:35:41Z", "workflow change without a trust line, accepted"],
    [2922, "2026-12-23T22:55:31Z", "ordinary, accepted"],
    [2931, "2026-12-23T22:12:57Z", "documentation without a priority, accepted by the gate"],
  ]) test(`#${number} @ ${caseOf(number).head.slice(0, 12)} ${at}: ${what}`, () => likeRecorded(number, at));

  test("#2733 and #2794: with the design verdict enforced, missing design evidence is refused and a pass is accepted", async () => {
    const env = { DESIGN_VERDICT_MODE: "enforce" };
    await refused(2733, "2026-12-24T03:12:15Z", /DESIGN missing: exact-head designer pass required/, { env });
    await accepted(2794, "2026-12-23T23:21:32Z", { env });
    // One minute before the designer's pass the same head has only the failed verdict of an older head.
    await refused(2794, "2026-12-23T23:10:00Z", /DESIGN missing/, { env });
  });

  test("#3000 before its review: a sensitive head without the approval is refused although CI is green", () =>
    refused(3000, "2026-12-24T04:44:31Z", /needs clean Codex review at the exact head/));

  test("derived from #3000: a fork and an untrusted author are refused with every approval present", async () => {
    const at = "2026-12-24T05:02:19Z";
    await refused(3000, at, /not a trusted same-repository PR/, { change: { repo: FORK } });
    await refused(3000, at, /not a trusted same-repository PR/, { change: { author: "stranger" } });
  });

  test("#1732: a parent branch as base is refused, as GitHub recorded it in other words", async () => {
    const at = "2026-12-11T16:07:37Z", c = caseOf(1732);
    assert.equal(gateAt(c, at).state, "failure");
    assert.match(gateAt(c, at).text, /^base is te\/web-where, not main/);
    await refused(1732, at, /base is outside main; join a native stack on main or retarget to main/);
  });

  test("#2148: the commits of the open #2111 are refused, and accepted once #2148 stands alone", async () => {
    const at = "2026-12-21T00:26:20Z", recorded = gateAt(caseOf(2148), at);
    assert.equal(recorded.state, "failure");
    const answer = await gate(2148, at, { others: [2111] });
    assert.deepEqual([answer.state, primary(answer.text)], ["failure", recorded.text]);
    await refused(2148, at, /undeclared dependency #2111/, { others: [2111] });
    await accepted(2148, "2026-12-21T00:28:31Z");
  });

  test("#2413 on #2404: the shared open commits are refused; the Depends-on line alone is read by nobody (finding)", async () => {
    const at = "2026-12-24T04:58:20Z", body = caseOf(2413).body;
    assert.match(body, /^Depends-on: #2404$/m);
    await refused(2413, at, /undeclared dependency #2404/, { others: [2404] });
    const [withLine, without] = await Promise.all([gate(2413, at), gate(2413, at, { change: { body: body.replace(/^Depends-on:.*\n/m, "") } })]);
    assert.deepEqual(withLine, without);
    // Derived: the same line on the green #2922 changes nothing either.
    const green = "2026-12-23T22:55:31Z", change = { body: `Depends-on: #2404\n${caseOf(2922).body}` };
    await accepted(2922, green, { change });
    assert.ok((await land(2922, green, { change })).submitted);
  });

  test("#2735: a standing change request is refused even with a clean Codex review", () =>
    refused(2735, "2026-12-24T01:12:00Z", /changes requested by modelplan-reviewer\[bot\]/));

  test("#2752 held, #3000 draft, #1908 closed: refused until the release", async () => {
    for (const [number, at, change] of [[2752, "2026-12-23T14:55:43Z", { held: true }], [3000, "2026-12-24T04:17:21Z", { draft: true }], [1908, "2026-12-23T03:24:52Z", { state: "closed" }]]) {
      const recorded = gateAt(caseOf(number), at);
      assert.deepEqual([recorded.at, recorded.state], [at, "pending"]);
      assert.match(recorded.text, BLOCKED);
      const answer = await gate(number, at, { change });
      assert.deepEqual([answer.state, answer.text], [recorded.state, recorded.text]);
      const inGroup = await gate(number, at, { change, group: true });
      assert.equal(inGroup.state, "pending", inGroup.text);
      assert.match(inGroup.text, /is draft, held or closed|no single open PR has head/);
    }
  });

  for (const [what, down] of [["comments", /^\/issues\/\d+\/comments$/], ["reviews", /^\/pulls\/\d+\/reviews$/], ["changed files", /^\/compare\//], ["open pull requests", /^\/pulls$/],
    ["stack membership", /^\/stacks$/], ["workflow runs", /^\/actions\/runs$/], ["commit statuses", /^\/commits\/\w+\/status$/], ["Codex findings", /^\/pulls\/\d+\/comments$/],
    ["Codex threads", /reviewThreads$/], ["release history", /releases$/]])
    test(`derived from #3000: unreadable ${what} never give a green gate`, async () => {
      for (const surface of [PR, GROUP]) {
        const answer = await gate(3000, "2026-12-24T05:02:19Z", { ...surface, down });
        assert.ok(!answer.green && answer.state !== "success", `${answer.state} ${answer.text}`);
      }
    });
});

// ---- Real decisions ----
// submitted: the pull request went through the queue after this moment; its merge commit is in the fixture. refused: it did not,
// by the recorded status, its closing or the lander's own reported answer.
const DECISIONS = [
  [3000, "2026-12-24T05:02:19Z", true], [2794, "2026-12-23T23:21:32Z", true], [2733, "2026-12-24T03:12:15Z", true], [2583, "2026-12-23T23:10:46Z", true],
  [2735, "2026-12-24T01:20:46Z", true], [2752, "2026-12-23T15:32:50Z", true], [2922, "2026-12-23T22:55:31Z", true],
  // #2565, comment of 2026-12-24 00:15Z: refused five times from 00:06Z to 00:13Z as P2 with "not clean", landed as P1. The log
  // does not print the merge state; BLOCKED stands for any state but CLEAN.
  [2821, "2026-12-24T00:13:00Z", false, /not clean/, { change: { labels: ["priority:P2"] }, node: { mergeStateStatus: "BLOCKED" } }],
  [2821, "2026-12-24T00:33:00Z", true, null, { node: { mergeStateStatus: "BLOCKED" } }],
  [2931, "2026-12-23T22:12:57Z", false, /priority-unset/],
  [3038, "2026-12-24T07:54:28Z", false, /not a trusted same-repository PR/],
  [2546, "2026-12-22T04:48:59Z", false, /modelplan-gates is pending/],
  [2735, "2026-12-24T01:01:37Z", false, /modelplan-gates is failure/],
  [2752, "2026-12-23T14:55:43Z", false, /label hold/, { change: { held: true } }],
  [3000, "2026-12-24T04:17:21Z", false, /draft/, { change: { draft: true } }],
  [1732, "2026-12-11T16:07:37Z", false, /base is outside main/],
  [2148, "2026-12-21T00:26:20Z", false, /modelplan-gates is failure/, { change: { labels: ["priority:P1"] } }],
];

describe("the lander decides as it did", () => {
  test("at least ten decisions on ten pull requests, submitted and refused", () => {
    assert.ok(new Set(DECISIONS.map(([number]) => number)).size >= 10);
    for (const wanted of [true, false]) assert.ok(DECISIONS.filter(([, , submitted]) => submitted === wanted).length >= 5);
  });
  for (const [number, at, submitted, why, options] of DECISIONS) {
    const c = caseOf(number);
    test(`#${number} @ ${c.head.slice(0, 12)} ${at}: ${submitted ? "submitted" : "refused"}`, async () => {
      if (submitted) {
        assert.ok(c.merged.at > at, "the recorded merge follows the decision");
        const { puts, lines, failed } = await land(number, at, options);
        assert.deepEqual(puts, [[`/pulls/${number}/merge-async`, { sha: c.head, merge_action: "merge_queue", bypass_rules: false }]], lines.join("\n"));
        assert.equal(failed, 0);
      } else {
        assert.ok(!c.merged || c.merged.at > at, "not merged at this moment");
        await notSubmitted(number, at, why, options);
      }
    });
  }

  test("a fork, a stranger and a bot are never submitted, whatever is green", async () => {
    const at = "2026-12-24T05:02:19Z", why = /not a trusted same-repository PR/;
    await notSubmitted(3000, at, why, { change: { repo: FORK } });
    await notSubmitted(3000, at, why, { change: { author: "stranger" } });
    await notSubmitted(3000, at, why, { change: { author: "actions" } });
    // The data-sync pull request with the status it would have after a clean review.
    await notSubmitted(3038, at, why, { evidence: { gate: [{ at: "2026-12-24T04:00:00Z", state: "success", text: "tier 1: gates pass" }] }, change: { created: "2026-12-24T00:00:00Z" } });
  });

  test("#2752: the green status from before the hold does not count after the release", async () => {
    const c = caseOf(2752), before = until(c.gate, "2026-12-23T14:02:30Z");
    const options = { evidence: { gate: before, releases: releases(c, "2026-12-23T15:32:50Z") } };
    await notSubmitted(2752, "2026-12-23T15:32:00Z", /not evaluated after the last release/, options);
    assert.ok((await land(2752, "2026-12-23T14:02:30Z")).submitted, "control: the same status counted before the hold");
  });

  test("#2735: a change request that GitHub reports as the review decision is refused beside a green gate", () =>
    notSubmitted(2735, "2026-12-24T01:20:46Z", /review decision changes_requested/, { node: { reviewDecision: "CHANGES_REQUESTED" } }));

  test("derived from #3000: unreadable data and a status of another publisher are never submitted", async () => {
    const at = "2026-12-24T05:02:19Z";
    for (const down of ["rules", "statuses", "runs", "partial runs", "listing", "candidate", "pull request"]) {
      const answer = await land(3000, at, { down });
      assert.deepEqual(answer.puts, [], down);
      assert.ok(answer.failed || /unreadable/.test(answer.lines.join("\n")), `${down}: ${answer.lines.join("\n")}`);
    }
    await notSubmitted(3000, at, /modelplan-gates/, { evidence: { creator: USERS.actions } });
    await notSubmitted(3000, at, /head unreadable/, { node: { commits: { nodes: [] } } });
    await notSubmitted(3000, at, /not evaluated after the last release/, { node: { releases: null } });
  });
});
