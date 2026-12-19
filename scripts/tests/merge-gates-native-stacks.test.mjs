// SPDX-License-Identifier: MIT
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import test from "node:test";
import { ANCHOR_WORKFLOW, QUEUE_WORKFLOWS, TRUSTED, evaluatePr, parseDesignConf } from "../merge-gates/rules.mjs";
import { SCOPE_DECISION, TRAIN_REQUIRED } from "../merge-gates/queue-mac.mjs";

const run = promisify(execFile);
const script = (name) => fileURLToPath(new URL(`../merge-gates/${name}.mjs`, import.meta.url));
const repo = "example/stacks";
const queue = "gh-readonly-queue/main/";
const repository = { full_name: repo };
const ref = (name, sha) => ({ ref: name, sha, repo: repository });
const pull = (number, head, base) => ({ number, head, base, state: "open", draft: false, labels: [], body: "", user: TRUSTED });

async function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "native-stack-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const branch = (name, from) => git("switch", "-c", name, from);
  const commit = (message) => {
    git("commit", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-b", "main");
  git("config", "user.name", "Stack fixture");
  git("config", "user.email", "fixture@example.test");
  git("remote", "add", "origin", cwd);
  const main = commit("main");
  git("update-ref", "refs/remotes/origin/main", main);
  branch("lower", main);
  writeFileSync(join(cwd, "parent.txt"), "parent contribution\n");
  git("add", "parent.txt");
  const parent = pull(10, ref("lower", commit("lower")), ref("main", main));
  branch("upper", parent.head.sha);
  writeFileSync(join(cwd, "child.txt"), "child contribution\n");
  git("add", "child.txt");
  const child = pull(11, ref("upper", commit("upper")), parent.head);
  branch("group", main);
  git("merge", "--no-ff", "--no-edit", "lower");
  const lowerGroup = git("rev-parse", "HEAD");
  git("merge", "--no-ff", "--no-edit", "upper");
  const upperGroup = git("rev-parse", "HEAD");
  branch("upper-only", main);
  git("merge", "--no-ff", "--no-edit", "upper");
  const childOnly = git("rev-parse", "HEAD");

  const prs = [parent, child];
  const stacks = [parent, child];
  const groups = new Map([[lowerGroup, parent], [upperGroup, child], [childOnly, child]]);
  const green = new Map([...groups.keys()].map((sha) => [sha, true]));
  const ejected = new Set();
  const failed = new Set();
  const posts = [];
  const requests = [];
  const actions = new Map();
  let nextId = 1;
  function action(path, sha, pr, group) {
    const id = nextId++;
    const headBranch = group ? `${queue}pr-${pr.number}-${main}` : pr.head.ref;
    const record = { id, path, name: path.split("/").at(-1), workflow_id: path, head_sha: sha, head_branch: headBranch,
      head_repository: repository, event: group ? "merge_group" : "pull_request", created_at: new Date().toISOString(),
      status: "completed", conclusion: "success", run_attempt: 1, check_suite_id: id + 1000 };
    const requirements = TRAIN_REQUIRED.filter((e) => e.workflow === path);
    const outputs = requirements.filter((e) => e.gate.out).map((e) => e.gate.out);
    const steps = [...new Set(["run", ...outputs])].map((out) => ({ name: SCOPE_DECISION(out, true), conclusion: "success" }));
    const jobs = requirements.map((e, i) => ({ id: id * 100 + i, name: e.label, status: "completed", conclusion: "success",
      run_attempt: 1, labels: ["ubuntu-latest"], runner_group_name: "GitHub Actions", steps }));
    const a = { record, jobs };
    actions.set(id, a);
    return a;
  }
  const bySha = new Map(prs.map((pr) => [pr.head.sha, [action(ANCHOR_WORKFLOW, pr.head.sha, pr, false)]]));
  for (const [sha, pr] of groups) bySha.set(sha, QUEUE_WORKFLOWS.map((path) => action(path, sha, pr, true)));

  const state = { membershipDown: false, listIncomplete: false, associationMissing: false, onQueueRuns: null, onPrReviews: null, timeline: [], comments: [], parentComments: [], files: [{ filename: "README.md" }] };
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname.replace(`/repos/${repo}`, "");
    requests.push(path);
    const send = (data, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (path === "/user") return send(TRUSTED);
    if (path === "/pulls") {
      if (state.listIncomplete) {
        res.setHeader("Link", `<http://127.0.0.1:${server.address().port}/repos/${repo}/unreadable>; rel="next"`);
      }
      return send(prs.filter((pr) => pr.state === "open"));
    }
    if (path === "/unreadable") return send({}, 404);
    if (path === "/stacks") {
      if (state.membershipDown) return send({}, 404);
      const membership = stacks.some((p) => String(p.number) === url.searchParams.get("pull_request"));
      return send(membership ? [{ id: 100, number: 1, open: true, base: { ref: "main" }, pull_requests: stacks.map((p) => ({
        number: p.number, state: p.state, merged_at: p.merged_at ?? null, head: { ref: p.head.ref, sha: p.head.sha },
      })) }] : []);
    }
    if (path === "/git/matching-refs/heads/" + queue) return send([...groups].filter(([sha]) => !ejected.has(sha))
      .map(([sha, pr]) => ({ ref: `refs/heads/${queue}pr-${pr.number}-${main}`, object: { sha } })));
    const m = /^\/pulls\/(\d+)$/.exec(path);
    if (m) return send(prs.find((p) => p.number === Number(m[1])));
    if (/^\/issues\/\d+\/timeline$/.test(path)) return send(state.timeline);
    if (path === "/pulls/11/files") return send(state.files);
    if (path === "/issues/11/comments" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      return req.on("end", () => {
        const comment = { ...JSON.parse(body), user: TRUSTED, created_at: new Date().toISOString() };
        state.comments.push(comment);
        send(comment);
      });
    }
    if (path === "/actions/workflows/ci.yml/runs") return send({ workflow_runs: [{ status: "completed", conclusion: "success" }] });
    if (/^\/(issues|pulls)\/\d+\/(comments|reviews)$/.test(path)) {
      if (path.endsWith("/reviews")) state.onPrReviews?.(path);
      return send(path === "/issues/11/comments" ? state.comments : path === "/issues/10/comments" ? state.parentComments : []);
    }
    if (path.startsWith("/compare/")) return send({ files: state.files });
    if (path === "/rate_limit") return send({ resources: { core: { remaining: 5000 } } });
    if (path.startsWith("/contents/")) return send({}, 404);
    if (path === "/actions/runs") {
      const sha = url.searchParams.get("head_sha");
      if (groups.has(sha)) state.onQueueRuns?.(sha);
      return send({ workflow_runs: green.get(sha) === false ? [] : (bySha.get(sha) ?? []).map(({ record }) => failed.has(sha)
        ? { ...record, conclusion: "failure", run_attempt: 2 } : record) });
    }
    const a = /^\/actions\/runs\/(\d+)\/attempts\/\d+\/jobs$/.exec(path);
    if (a) return send({ jobs: actions.get(Number(a[1])).jobs });
    const c = /^\/commits\/([a-f0-9]{40})(?:\/(.*))?$/.exec(path);
    if (c) {
      const [, sha, kind] = c;
      if (kind === "pulls") return send(state.associationMissing ? [] : prs.filter((p) => p.head.sha === sha));
      if (kind === "statuses") return send([]);
      if (kind === "status") return send({ statuses: [] });
      if (kind === "check-runs") return send({ check_runs: [] });
      return send({ commit: { verification: { verified: true } } });
    }
    if (path.startsWith("/statuses/")) {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => { posts.push(JSON.parse(body)); send({}); });
      return;
    }
    return send({ message: path }, 404);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const env = { PATH: process.env.PATH, GITHUB_REPOSITORY: repo, GITHUB_TOKEN: "test-token",
    GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, QUEUE_MAC_MODE: "train" };
  async function evaluate(flag, value) {
    const before = posts.length;
    const { stdout } = await run(process.execPath, [script("evaluate"), flag, String(value)], { cwd, env, timeout: 30_000 });
    assert.ok(posts.length > before, stdout);
    return posts.slice(before);
  }
  return { cwd, env, git, branch, commit, main, parent, child, prs, stacks, lowerGroup, upperGroup, childOnly,
    green, ejected, failed, requests, state, evaluate };
}

const states = (posts) => [...new Set(posts.map((p) => p.state))];

test("verified native stack passes per-head admission and joint queue landing with both commits green", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["success"]);
  assert.deepEqual(states(await f.evaluate("--group", f.upperGroup)), ["success"]);
  assert.ok(f.requests.includes(`/commits/${f.lowerGroup}/check-runs`));
  f.green.set(f.lowerGroup, false);
  assert.deepEqual(states(await f.evaluate("--group", f.upperGroup)), ["pending"], "a green final commit is insufficient without predecessor CI");
});

test("bottom-only queue landing is independent of a failed child and supports GitHub retargeting the survivor", async (t) => {
  const f = await fixture(t);
  f.failed.add(f.child.head.sha);
  assert.deepEqual(states(await f.evaluate("--group", f.lowerGroup)), ["success"]);
  assert.ok(!f.requests.includes("/pulls/11"));
  f.failed.clear();
  f.parent.state = "closed";
  f.parent.merged_at = new Date().toISOString();
  f.child.base = ref("main", f.lowerGroup);
  const unproven = await f.evaluate("--pr", 11);
  assert.deepEqual(states(unproven), ["pending"]);
  assert.match(unproven[0].description, /predecessor #10 is not proven on main/);
  f.git("update-ref", "refs/heads/main", f.lowerGroup);
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["success"]);
});

test("a child queue group needs the current predecessor in order", async (t) => {
  const f = await fixture(t);
  const missing = await f.evaluate("--group", f.childOnly);
  assert.deepEqual(states(missing), ["pending"]);
  assert.match(missing[0].description, /predecessor #10/);
  f.branch("lower-advanced", f.parent.head.sha);
  f.state.onQueueRuns = (sha) => {
    if (sha !== f.upperGroup) return;
    f.state.onQueueRuns = null;
    f.parent.head = ref("lower", f.commit("lower advanced after the first reads"));
    f.child.base = f.parent.head;
  };
  const changed = await f.evaluate("--group", f.upperGroup);
  assert.equal(changed[0].state, "pending");
  assert.match(changed[0].description, /head or base changed/);
  assert.ok(!states(changed).includes("success"));
});

test("held parent and failed child independently block joint landing", async (t) => {
  const f = await fixture(t);
  f.parent.labels = [{ name: "hold" }];
  const held = await f.evaluate("--group", f.upperGroup);
  assert.deepEqual(states(held), ["pending"]);
  assert.match(held[0].description, /#10 .*held/);
  f.parent.labels = [];
  f.failed.add(f.child.head.sha);
  const failed = await f.evaluate("--group", f.upperGroup);
  assert.deepEqual(states(failed), ["failure"]);
  assert.match(failed[0].description, /#11:.*ci/);
});

test("a native group ejected while CI is read cannot publish green", async (t) => {
  const f = await fixture(t);
  f.state.onQueueRuns = (sha) => { if (sha === f.upperGroup) f.ejected.add(sha); };
  const posts = await f.evaluate("--group", f.upperGroup);
  assert.deepEqual(states(posts), ["pending"]);
  assert.match(posts[0].description, /no longer in the merge queue/);
});

test("membership or ancestry missing stays pending for PRs and the queue", async (t) => {
  const f = await fixture(t);
  f.state.membershipDown = true;
  assert.deepEqual(states(await f.evaluate("--pr", 10)), ["pending"], "main base alone is insufficient");
  assert.deepEqual(states(await f.evaluate("--group", f.upperGroup)), ["pending"]);
  f.state.membershipDown = false;
  f.state.listIncomplete = true;
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["pending"]);
  f.state.listIncomplete = false;
  f.state.associationMissing = true;
  const unassociated = await f.evaluate("--group", f.upperGroup);
  assert.deepEqual(states(unassociated), ["pending"]);
  assert.match(unassociated[0].description, /no single open PR has head/);
});

test("PR publication rechecks stack admission during the fresh review pass", async (t) => {
  const f = await fixture(t);
  let reads = 0;
  f.state.onPrReviews = (path) => {
    if (path === "/pulls/11/reviews" && ++reads === 2) f.state.membershipDown = true;
  };
  const posts = await f.evaluate("--pr", 11);
  assert.equal(reads, 2);
  assert.deepEqual(states(posts), ["pending"]);
  assert.match(posts[0].description, /stack membership or open PR ancestry could not be established/);
});

test("undeclared history fails at the gate and repo-checks even after the foreign head advances", async (t) => {
  const f = await fixture(t);
  f.stacks.length = 0;
  f.child.base = ref("main", f.main);
  f.child.body = "Native parent: #10";
  const posts = await f.evaluate("--pr", 11);
  assert.deepEqual(states(posts), ["failure"]);
  assert.match(posts[0].description, /undeclared dependency #10.*retarget.*drop/);
  f.branch("lower-advanced", f.parent.head.sha);
  f.parent.head = ref("lower", f.commit("foreign head advanced"));
  await assert.rejects(run(process.execPath, [script("native-stacks"), "11", f.child.head.sha], { cwd: f.cwd, env: f.env }),
    /undeclared dependency #10/);
});

test("an otherwise native child cannot also contain a second open branch", async (t) => {
  const f = await fixture(t);
  // An already-open independent PR can be imported with a merge even if the native parent is correct.
  f.branch("other", f.main);
  f.prs.push(pull(12, ref("other", f.commit("other open PR")), ref("main", f.main)));
  f.git("switch", "upper");
  f.git("merge", "--no-ff", "--no-edit", "other");
  f.child.head = ref("upper", f.git("rev-parse", "HEAD"));
  const posts = await f.evaluate("--pr", 11);
  assert.deepEqual(states(posts), ["failure"]);
  assert.match(posts[0].description, /undeclared dependency #12/);
});

test("a parent branch alone grants no admission, and three native layers exceed the limit", async (t) => {
  const f = await fixture(t);
  f.stacks.length = 0;
  const unregistered = await f.evaluate("--pr", 11);
  assert.deepEqual(states(unregistered), ["failure"]);
  assert.match(unregistered[0].description, /base is open PR #10/);
  f.branch("third", f.child.head.sha);
  const third = pull(12, ref("third", f.commit("third native layer")), f.child.head);
  f.stacks.push(f.parent, f.child, third);
  f.prs.push(third);
  const tooDeep = await f.evaluate("--pr", 12);
  assert.deepEqual(states(tooDeep), ["failure"]);
  assert.match(tooDeep[0].description, /exceeds 2 open layers/);
});

test("native stack design evidence stays bound to its own head across a verified code-review carry", () => {
  const old = "a".repeat(40), head = "b".repeat(40), main = "c".repeat(40);
  const pr = pull(10, ref("lower", head), ref("main", main));
  const admission = { state: "success", stack: { id: 100, number: 1, trunk: "main", members: [
    { number: pr.number, ref: pr.head.ref, sha: head, base: "main", baseSha: main },
  ] } };
  const comment = (body) => ({ kind: "comment", body, user: TRUSTED });
  const verdict = (designSha, stack = admission) => evaluatePr({ pr, admission: stack,
    conf: parseDesignConf("include cockpit ^desktop/cockpit/src/"), files: [{ filename: "desktop/cockpit/src/field-page.ts" }],
    runs: [], statuses: [], verifiedEdge: () => true,
    items: [comment(`VERDICT-CARRY: ${old} -> ${head}`), comment(`Design-conformance review\nDESIGN: pass @ ${designSha}`)],
  });
  const stale = verdict(old);
  assert.deepEqual(stale.carried, [old]);
  assert.ok(!stale.notes.includes("DESIGN pass"));
  assert.ok(verdict(head).notes.includes("DESIGN pass"));
  assert.ok(verdict(old, null).notes.includes("DESIGN pass"), "standalone design evidence retains its legacy behavior");
});


test("a closed unmerged parent cannot expand an approved child's contribution", async (t) => {
  const f = await fixture(t);
  f.state.files = [{ filename: "scripts/tool.mjs" }];
  const approve = (base) => ({ user: TRUSTED, body: `VERDICT: merge @ ${f.child.head.sha} (macrev2)${base ? ` base ${base}` : ""}` });
  f.state.comments = [approve()];
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["pending"], "head-only evidence cannot establish the reviewed base");
  f.state.comments = [approve(f.parent.head.sha)];
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["success"]);
  f.parent.state = "closed";
  f.stacks.length = 0;
  f.child.base = ref("main", f.main);
  f.state.timeline = [{ event: "base_ref_changed" }];
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["pending"]);
  f.state.comments.push(approve(f.main));
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["success"]);
  f.state.timeline = null;
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["pending"]);
});

test("merged parent retarget requires a fresh base-bound approval even at the same head", async (t) => {
  const f = await fixture(t);
  f.state.files = [{ filename: "scripts/tool.mjs" }];
  f.state.comments = [{ user: TRUSTED, body: `VERDICT: merge @ ${f.child.head.sha} (macrev2) base ${f.parent.head.sha}` }];
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["success"]);
  f.parent.state = "closed";
  f.parent.merged_at = new Date().toISOString();
  f.child.base = ref("main", f.lowerGroup);
  f.git("update-ref", "refs/heads/main", f.lowerGroup);
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["pending"], "landed membership scopes the comparison even without a timeline event");
  f.state.timeline = [{ event: "base_ref_changed" }];
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["pending"]);
  f.state.comments.push({ user: TRUSTED, body: `VERDICT: merge @ ${f.child.head.sha} (macrev2) base ${f.lowerGroup}` });
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["success"]);
});


test("ordinary main PR retains head-only approval with readable history", async (t) => {
  const f = await fixture(t);
  f.stacks.length = 0;
  f.parent.state = "closed";
  f.child.base = ref("main", f.main);
  f.state.files = [{ filename: "scripts/tool.mjs" }];
  f.state.comments = [{ user: TRUSTED, body: `VERDICT: merge @ ${f.child.head.sha} (macrev2)` }];
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["success"]);
});


test("Sol prepares the native three-dot diff, rejects a parent push during review, and its posted verdict reaches both gates", async (t) => {
  const f = await fixture(t);
  const head = f.child.head.sha;
  const base = f.parent.head.sha;
  f.state.files = [{ filename: "child.txt" }];
  f.state.parentComments = [{ user: TRUSTED, body: `VERDICT: merge @ ${base} (macrev2)` }];
  f.git("update-ref", "refs/pull/11/head", head);
  const runnerTemp = mkdtempSync(join(tmpdir(), "stack-sol-run-"));
  t.after(() => rmSync(runnerTemp, { recursive: true, force: true }));
  const out = join(runnerTemp, "output");
  const env = { ...f.env, PR: "11", RUNNER_TEMP: runnerTemp, GITHUB_OUTPUT: out, GH_TOKEN: "test-reviewer", LANE: "ghsol" };
  const review = (step, extra = {}) => run(process.execPath,
    [fileURLToPath(new URL(`../pr-review/sol-${step}.mjs`, import.meta.url))], { cwd: f.cwd, env: { ...env, ...extra }, timeout: 30_000 });
  await review("prepare");
  const prepared = Object.fromEntries(readFileSync(out, "utf8").trim().split("\n").map((line) => line.split("=")));
  assert.equal(prepared.review, "true");
  assert.equal(prepared.mode, "full");
  const request = readFileSync(join(runnerTemp, "pr-review-sol", "request.md"), "utf8");
  assert.match(request, /\+child contribution/);
  assert.doesNotMatch(request, /parent contribution/);
  writeFileSync(join(runnerTemp, "pr-review-sol", "answer.md"), `Reviewed the child change.\nRecord: ${head}\nVERDICT: merge\n`);
  const post = () => review("post", { HEAD_SHA: head, MODE: prepared.mode, BASE: prepared.base, TIER: prepared.tier, CLS: prepared.cls });

  f.git("switch", "lower");
  f.parent.head = ref("lower", f.commit("parent push while Sol reviews"));
  f.child.base = f.parent.head;
  assert.match((await post()).stdout, /review comparison changed/);
  assert.deepEqual(f.state.comments, []);
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["pending"]);

  f.git("update-ref", "refs/heads/lower", base, f.parent.head.sha);
  f.parent.head = ref("lower", base);
  f.child.base = f.parent.head;
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["pending"]);
  await post();
  assert.ok(f.state.comments[0].body.endsWith(`VERDICT: merge @ ${head} (ghsol) base ${base}`));
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["success"]);
  const group = await f.evaluate("--group", f.upperGroup);
  assert.deepEqual(states(group), ["success"], group[0].description);
});
