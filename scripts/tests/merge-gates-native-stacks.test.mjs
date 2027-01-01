// SPDX-License-Identifier: MIT
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import test from "node:test";
import { ANCHOR_WORKFLOW, QUEUE_WORKFLOWS, TRUSTED, evaluatePr, parseDesignConf } from "../merge-gates/rules.mjs";
import { SCOPE_DECISION, TRAIN_REQUIRED, WEBKIT_SHARDS } from "../merge-gates/queue-mac.mjs";
import { readStackMembership } from "../merge-gates/native-stacks.mjs";
import { client } from "../merge-gates/github.mjs";

const run = promisify(execFile);
const script = (name) => fileURLToPath(new URL(`../merge-gates/${name}.mjs`, import.meta.url));
const repo = "example/stacks";
const queue = "gh-readonly-queue/main/";
const repository = { full_name: repo };
const ref = (name, sha) => ({ ref: name, sha, repo: repository });
const pull = (number, head, base) => ({ number, head, base, state: "open", draft: false, labels: [], body: "", user: TRUSTED });

async function fixture(t, depth = 2) {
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
  const parent = pull(10, ref("lower", commit("lower")), ref("main", main));
  branch("upper", parent.head.sha);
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
  const chain = [lowerGroup, upperGroup];
  for (let i = 2; i < depth; i++) {
    const base = stacks.at(-1).head;
    const name = `layer-${i + 1}`;
    branch(name, base.sha);
    const layer = pull(10 + i, ref(name, commit(name)), base);
    prs.push(layer);
    stacks.push(layer);
    git("switch", "group");
    git("merge", "--no-ff", "--no-edit", name);
    const sha = git("rev-parse", "HEAD");
    chain.push(sha);
    groups.set(sha, layer);
  }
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
    const jobNames = requirements.flatMap(({ key, label }) => {
      if (key === "webkit-shard") return WEBKIT_SHARDS.map((shard) => `${label} / ${shard}`);
      if (key === "transport-linux") return [`${label} / transport`];
      if (key === "sequences-linux") return [`${label} / sequences`];
      return [label];
    });
    const jobs = jobNames.map((name, i) => ({ id: id * 100 + i, name, status: "completed", conclusion: "success",
      head_sha: sha, run_id: id, run_attempt: 1, labels: [name === "native-smoke" ? "macos-latest" : "ubuntu-latest"],
      runner_group_name: "GitHub Actions", steps: ["queue-scope", "queue-reuse"].includes(name) ? steps : [] }));
    const a = { record, jobs };
    actions.set(id, a);
    return a;
  }
  const bySha = new Map(prs.map((pr) => [pr.head.sha, [action(ANCHOR_WORKFLOW, pr.head.sha, pr, false)]]));
  for (const [sha, pr] of groups) bySha.set(sha, QUEUE_WORKFLOWS.map((path) => action(path, sha, pr, true)));

  // GitHub reports the stack of a member on the PR itself and omits the field on any other PR.
  const departed = new Set();
  const live = (pr) => (stacks.some((p) => p.number === pr?.number) && !departed.has(pr.number) ? { ...pr, stack: { number: 1 } } : pr);
  const state = { departed, membershipDown: false, listIncomplete: false, associationMissing: false, onQueueRuns: null, onPrReviews: null,
    comments: new Map(), files: new Map() };
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname.replace(`/repos/${repo}`, "");
    requests.push(path);
    const send = (data, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    // The release history (#2545): these PRs were never held or drafts.
    if (path === "/graphql") return send({ data: { repository: { pullRequest: { releases: { nodes: [], pageInfo: { hasPreviousPage: false } } } } } });
    if (path === "/pulls") {
      if (state.listIncomplete) {
        res.setHeader("Link", `<http://127.0.0.1:${server.address().port}/repos/${repo}/unreadable>; rel="next"`);
      }
      return send(prs.filter((pr) => pr.state === "open").map(live));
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
    if (m) return send(live(prs.find((p) => p.number === Number(m[1]))));
    if (/^\/(issues|pulls)\/\d+\/(comments|reviews)$/.test(path)) {
      if (path.endsWith("/reviews")) state.onPrReviews?.(path);
      if (path.endsWith("/comments")) return send(state.comments.get(Number(path.split("/")[2])) ?? []);
      return send([]);
    }
    if (path.startsWith("/compare/")) {
      const [base, head] = path.slice("/compare/".length).split("...");
      const files = state.files.get(head) ?? [{ filename: "README.md" }];
      if (base === child.base.sha && head === parent.head.sha && base !== head) {
        const behind = Number(git("rev-list", "--count", head + ".." + base));
        const ahead = Number(git("rev-list", "--count", base + ".." + head));
        return send({ files, status: behind ? "diverged" : "ahead", behind_by: behind, ahead_by: ahead });
      }
      return send({ files });
    }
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
  return { cwd, env, git, branch, commit, main, parent, child, prs, stacks, lowerGroup, upperGroup, childOnly, chain,
    green, ejected, failed, requests, state, evaluate };
}

const states = (posts) => [...new Set(posts.map((p) => p.state))];

test("verified native stack passes per-head admission and joint queue landing with both commits green", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(states(await f.evaluate("--pr", 11)), ["success"]);
  assert.deepEqual(states(await f.evaluate("--group", f.upperGroup)), ["success"]);
  assert.ok(!f.requests.includes(`/commits/${f.lowerGroup}/check-runs`), "ALLGREEN checks the earlier entry on its own SHA");
  f.green.set(f.lowerGroup, false);
  assert.deepEqual(states(await f.evaluate("--group", f.lowerGroup)), ["pending"], "the predecessor publishes its policy result on its own SHA");
  assert.deepEqual(states(await f.evaluate("--group", f.upperGroup)), ["success"], "GitHub enforces the predecessor separately");
});

test("#3949 the queue judges all eleven members and rejects a chain beyond the walk limit", async (t) => {
  const f = await fixture(t, 25);
  const eleven = await f.evaluate("--group", f.chain[10]);
  assert.deepEqual(states(eleven), ["success"], eleven[0].description);
  assert.match(eleven[0].description, /group of 11: gates pass/);
  f.parent.body = "Process change: yes";
  f.state.files.set(f.parent.head.sha, [{ filename: "AGENTS.md", status: "modified", patch: "+instruction" }]);
  const blocked = await f.evaluate("--group", f.chain[10]);
  assert.deepEqual(states(blocked), ["failure"]);
  assert.match(blocked[0].description, /#10:.*independent review/);
  f.parent.body = "";
  f.state.files.clear();
  const tooLong = await f.evaluate("--group", f.chain[24]);
  assert.deepEqual(states(tooLong), ["failure"]);
  assert.equal(tooLong[0].description, "group does not start on main within 24 PRs");
});

test("#3949 a red head or missing independent review stops its queue layer and the suffix", async (t) => {
  const f = await fixture(t, 3);
  const target = f.stacks[1];
  const check = async reason => {
    assert.deepEqual(states(await f.evaluate("--group", f.chain[0])), ["success"]);
    for (const sha of f.chain.slice(1)) {
      const posts = await f.evaluate("--group", sha);
      assert.deepEqual(states(posts), ["failure"]);
      assert.match(posts[0].description, reason);
    }
  };
  f.failed.add(target.head.sha);
  await check(/#11:.*ci/);
  f.failed.clear();
  target.body = "Process change: yes";
  f.state.files.set(target.head.sha, [{ filename: "AGENTS.md", status: "modified", patch: "+instruction" }]);
  await check(/#11:.*independent review/);
  f.state.comments.set(target.number, [{ user: TRUSTED, body: `Independent review of ${target.head.sha}\n\nVERDICT: merge` }]);
  assert.deepEqual(states(await f.evaluate("--group", f.chain.at(-1))), ["success"]);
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

// #3342: no stack, every PR on main. Branches start from main, so only the merges made here share commits.
async function unstacked(t) {
  const f = await fixture(t);
  f.stacks.length = 0;
  f.child.base = ref("main", f.main);
  const start = (pr, name, from = f.main) => {
    f.branch(name, from);
    pr.head = ref(name, f.commit(`${name} work`));
    return pr;
  };
  // A merge made on the PR's own branch, so its own work stays the first parent.
  const take = (pr, from) => {
    f.git("switch", pr.head.ref);
    f.git("merge", "--no-ff", "--no-edit", from);
    pr.head = ref(pr.head.ref, f.git("rev-parse", "HEAD"));
  };
  const advance = (pr) => {
    f.git("switch", pr.head.ref);
    pr.head = ref(pr.head.ref, f.commit(`${pr.head.ref} moves on`));
  };
  const moveMain = (from) => {
    f.git("switch", "main");
    if (from) f.git("merge", "--no-ff", "--no-edit", from);
    else f.commit("main moves on");
    f.git("update-ref", "refs/remotes/origin/main", "main");
  };
  // The repo-checks caller: a red run answers with its error, a green one with its warning if it has one.
  const verdict = async (pr) => {
    try {
      const { stdout } = await run(process.execPath, [script("native-stacks"), String(pr.number), pr.head.sha], { cwd: f.cwd, env: f.env });
      return stdout.trim() || "pass";
    } catch (e) {
      return e.stderr.trim();
    }
  };
  // The modelplan-gates caller.
  const gate = async (pr) => (await f.evaluate("--pr", pr.number)).at(-1);
  const refuses = async (pr, why) => {
    const status = await gate(pr);
    assert.equal(status.state, "failure");
    assert.ok(why.includes(status.description.replace(/…$/, "")), `${status.description} / ${why}`);
  };
  return { ...f, start, take, advance, moveMain, verdict, gate, refuses };
}

const waits = (pr, owner) => `::warning::PR #${pr.number}: undeclared dependency #${owner.number}: waits for it, this head merged its commits; land it first or drop them`;
const both = (pr, other) => `PR #${pr.number}: undeclared dependency #${other.number}; retarget as a native stack layer or drop its commits`;

for (const [name, pick] of [["lower", (f) => [f.parent, f.child]], ["higher", (f) => [f.child, f.parent]]]) {
  test(`the owner of merged commits passes and the follower waits for it (owner has the ${name} number)`, async (t) => {
    const f = await unstacked(t);
    const [owner, follower] = pick(f);
    f.start(owner, "owner");
    f.start(follower, "follower");
    f.take(follower, "owner");
    assert.equal(await f.verdict(owner), "pass");
    assert.equal(await f.verdict(follower), waits(follower, owner));
    // A merge of main is enough to move the owner past the copied commits.
    f.moveMain();
    f.take(owner, "main");
    assert.equal(await f.verdict(owner), "pass");
    assert.equal(await f.verdict(follower), waits(follower, owner));
    assert.equal((await f.gate(owner)).state, "success");
    const refused = await f.gate(follower);
    assert.equal(refused.state, "failure");
    assert.match(refused.description, new RegExp(`#${owner.number}: waits for it`));
    assert.ok(refused.description.endsWith("drop them"), "the status description is not cut");
    // The owner lands: the gate turns green on the follower's unchanged head.
    f.moveMain("owner");
    assert.equal(await f.verdict(follower), "pass");
    assert.equal((await f.gate(follower)).state, "success");
  });
}

test("two followers of one owner both wait for the owner, not for each other", async (t) => {
  const f = await unstacked(t);
  const owner = pull(12, ref("owner", f.main), ref("main", f.main));
  f.prs.push(owner);
  f.start(owner, "owner");
  for (const [pr, name] of [[f.parent, "first"], [f.child, "second"]]) {
    f.start(pr, name);
    f.take(pr, "owner");
  }
  f.advance(owner);
  assert.equal(await f.verdict(owner), "pass");
  assert.equal(await f.verdict(f.parent), waits(f.parent, owner));
  assert.equal(await f.verdict(f.child), waits(f.child, owner));
  await f.refuses(f.parent, waits(f.parent, owner));
  // Without the owner nothing tells the two apart.
  f.prs.pop();
  assert.equal(await f.verdict(f.parent), both(f.parent, f.child));
  assert.equal(await f.verdict(f.child), both(f.child, f.parent));
  await f.refuses(f.parent, both(f.parent, f.child));
});

test("waiting for an owner does not turn another, unclear dependency into a warning", async (t) => {
  const f = await unstacked(t);
  const owner = pull(12, ref("owner", f.main), ref("main", f.main));
  f.prs.push(owner);
  f.start(owner, "owner");
  // The follower is cut from #10, which moves on, and also merges the owner.
  f.start(f.parent, "other");
  f.start(f.child, "follower", f.parent.head.sha);
  f.advance(f.parent);
  f.take(f.child, "owner");
  for (const order of ["the unclear one listed first", "the owner listed first"]) {
    assert.equal(await f.verdict(f.child), both(f.child, f.parent), order);
    await f.refuses(f.child, both(f.child, f.parent));
    f.prs.reverse();
  }
});

test("shared commits with no clear direction refuse both", async (t) => {
  const shapes = {
    "one branch cut from the other, which moved on": (f, a, b) => {
      f.start(b, "b", a.head.sha);
      f.advance(a);
    },
    "cut from the other, then merged its newer commits": (f, a, b) => {
      f.start(b, "b", a.head.sha);
      f.advance(a);
      f.take(b, "a");
      f.advance(a);
    },
    "each merged the other": (f, a, b) => {
      f.start(b, "b");
      f.take(a, "b");
      f.take(b, a.head.sha);
      f.advance(a);
    },
  };
  for (const [name, shape] of Object.entries(shapes)) {
    await t.test(name, async (t) => {
      const f = await unstacked(t);
      const a = f.start(f.parent, "a");
      shape(f, a, f.child);
      assert.equal(await f.verdict(a), both(a, f.child));
      assert.equal(await f.verdict(f.child), both(f.child, a));
      await f.refuses(a, both(a, f.child));
      await f.refuses(f.child, both(f.child, a));
    });
  }
});

test("an owner that merged its own pushed commits reads as the follower of a branch cut from them", async (t) => {
  const f = await unstacked(t);
  const [author, cut] = [f.parent, f.child];
  f.start(author, "author");
  const pushed = author.head.sha;
  f.start(cut, "cut", pushed);
  // A merging `git pull` on a diverged local branch: the local work is the first parent, the pushed commits the second.
  f.branch("local", f.main);
  f.commit("local work");
  f.git("merge", "--no-ff", "--no-edit", pushed);
  author.head = ref("author", f.git("rev-parse", "HEAD"));
  // Parent order now says the opposite of who wrote the commits: the branch cut from them reads as the owner.
  assert.equal(await f.verdict(cut), "pass");
  assert.equal((await f.gate(cut)).state, "success");
  assert.equal(await f.verdict(author), waits(author, cut));
  await f.refuses(author, waits(author, cut));
  // Nothing lands unseen: the commits still stand in the passing PR's diff against main, where its review reads them.
  assert.ok(f.git("rev-list", cut.head.sha, "^refs/remotes/origin/main").split("\n").includes(pushed));
});

test("a waiting parent in a native stack hides nothing that is wrong with its child", async (t) => {
  const f = await unstacked(t);
  const owner = pull(12, ref("owner", f.main), ref("main", f.main));
  const other = pull(13, ref("other", f.main), ref("main", f.main));
  f.prs.push(owner, other);
  f.stacks.push(f.parent, f.child);
  f.start(owner, "owner");
  f.start(other, "other");
  f.start(f.parent, "bottom");
  f.take(f.parent, "owner");
  f.start(f.child, "top", f.parent.head.sha);
  f.child.base = f.parent.head;
  assert.equal(await f.verdict(f.parent), waits(f.parent, owner));
  assert.equal(await f.verdict(f.child), waits(f.child, owner));
  await f.refuses(f.child, waits(f.child, owner));
  // The child's own unclear dependency is red.
  f.take(f.child, "other");
  f.advance(other);
  f.git("switch", "other");
  f.take(other, f.child.head.sha);
  f.advance(f.child);
  assert.equal(await f.verdict(f.child), both(f.child, other));
  await f.refuses(f.child, both(f.child, other));
  // So is a child that no longer holds its parent's head.
  f.advance(f.parent);
  f.child.base = f.parent.head;
  assert.equal(await f.verdict(f.child), `PR #11: undeclared dependency #12: waits for it, this head merged its commits; land it first or drop them`);
  await f.refuses(f.child, waits(f.child, owner));
});

test("#4654 recording a parent merge as the base cannot hide the child's work", async (t) => {
  const f = await unstacked(t);
  const { parent, child } = f;
  f.stacks.push(parent, child);
  child.base = parent.head;
  f.take(parent, child.head.ref);
  const merge = parent.head;
  f.advance(parent);
  f.advance(child);

  assert.equal(await f.verdict(parent), waits(parent, child));
  await f.refuses(parent, waits(parent, child));
  // Only the recorded base changes. The child has both sides of the merge but lacks the merge itself.
  child.base = merge;
  assert.equal(await f.verdict(parent), both(parent, child));
  await f.refuses(parent, both(parent, child));
});

test("#4654 each lagging successor must contain the base before its shared history is exempt", async (t) => {
  const f = await fixture(t, 3);
  const { parent, child } = f;
  const successor = f.prs[2];
  f.git("switch", "lower");
  f.git("merge", "--no-ff", "--no-edit", successor.head.ref);
  child.base = ref("lower", f.git("rev-parse", "HEAD"));
  parent.head = ref("lower", f.commit("parent advances"));
  f.git("switch", "-C", "upper", child.base.sha);
  child.head = ref("upper", f.commit("child inherits the merge"));
  successor.base = child.head;

  const check = () => run(process.execPath, [script("native-stacks"), "10", parent.head.sha], { cwd: f.cwd, env: f.env });
  await assert.rejects(check(), /undeclared dependency #12/);
  const [gate] = await f.evaluate("--pr", 10);
  assert.equal(gate.state, "failure");
  assert.match(gate.description, /undeclared dependency #12/);

  // Once the successor actually merges the child, it also contains the exact base.
  f.git("switch", successor.head.ref);
  f.git("merge", "--no-ff", "--no-edit", child.head.ref);
  successor.head = ref(successor.head.ref, f.git("rev-parse", "HEAD"));
  assert.equal((await check()).stdout, "");
  assert.deepEqual(states(await f.evaluate("--pr", 10)), ["success"]);
});

test("#4654 a rewritten parent leaves the recorded base unresolved", async (t) => {
  const f = await unstacked(t);
  f.stacks.push(f.parent, f.child);
  f.child.base = f.parent.head;
  f.git("switch", "-C", "lower", "main");
  f.parent.head = ref("lower", f.commit("rewritten parent"));
  assert.match(await f.verdict(f.parent), /#11 head or immediate base disagrees/);
  assert.equal((await f.gate(f.parent)).state, "pending");
});

test("#4654 a lagging draft blocks its suffix while the pushed parent passes checks and gate", async (t) => {
  const f = await fixture(t, 3);
  f.git("switch", "lower");
  f.parent.head = ref("lower", f.commit("parent pushed"));
  f.child.draft = true;
  const gh = client({ repo, api: f.env.GITHUB_API_URL, token: f.env.GITHUB_TOKEN });
  const membership = async () => readStackMembership({ gh, repo, pr: await gh.get("/pulls/10") });
  const admission = await membership();
  assert.equal(admission.state, "success");
  assert.deepEqual(admission.stack.members.map(m => m.number), [10]);
  assert.deepEqual(admission.stack.blocked.map(m => m.number), [11, 12]);
  const check = async pr => run(process.execPath, [script("native-stacks"), String(pr.number), pr.head.sha], { cwd: f.cwd, env: f.env });
  await check(f.parent);
  assert.deepEqual(states(await f.evaluate("--pr", 10)), ["success"]);
  for (const pr of [f.child, f.prs[2]]) {
    await assert.rejects(check(pr), /#11 blocks the rest of the stack/);
  }

  const { head, base } = f.child;
  f.stacks[1] = { ...f.child };
  for (const change of [
    { head: { ...head, ref: "renamed" } },
    { head: { ...head, repo: { full_name: "other/fork" } } },
    { base: { ...base, repo: { full_name: "other/fork" } } },
    { base: { ...base, ref: "different-parent" } },
    { base: { ...base, sha: f.main } },
    { base: { ...base, sha: f.prs[2].head.sha } },
  ]) {
    Object.assign(f.child, { head, base }, change);
    assert.equal((await membership()).state, "pending");
  }
  Object.assign(f.child, { head, base });
  f.prs[2].base = ref("wrong-branch", head.sha);
  assert.equal((await membership()).state, "pending");
  f.prs[2].base = head;
  // Sharing a later commit beyond the recorded base must still trigger the dependency check.
  f.git("switch", "-C", "upper", "lower");
  f.child.head = ref("upper", f.commit("child shares a later commit"));
  f.stacks[1] = f.child;
  f.prs[2].base = f.child.head;
  f.git("switch", "lower");
  f.parent.head = ref("lower", f.commit("parent pushes again"));
  await assert.rejects(check(f.parent), /undeclared dependency #11/);
  f.prs.pop();
  assert.equal((await membership()).state, "pending");
});

test("two layers of a native stack are judged as before", async (t) => {
  const f = await unstacked(t);
  f.stacks.push(f.parent, f.child);
  f.child.base = f.parent.head;
  f.child.head = ref("upper", f.git("rev-parse", "upper"));
  assert.equal(await f.verdict(f.parent), "pass");
  assert.equal(await f.verdict(f.child), "pass");
  f.advance(f.parent);
  f.child.base = f.parent.head;
  assert.equal(await f.verdict(f.parent), "pass");
  assert.equal(await f.verdict(f.child), "PR #11: #11 does not contain current parent #10; update the stack");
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

test("a parent branch alone grants no admission, and a third declared layer passes", async (t) => {
  const f = await fixture(t);
  f.stacks.length = 0;
  const unregistered = await f.evaluate("--pr", 11);
  assert.deepEqual(states(unregistered), ["failure"]);
  assert.match(unregistered[0].description, /base is open PR #10/);
  f.branch("third", f.child.head.sha);
  const third = pull(12, ref("third", f.commit("third native layer")), f.child.head);
  f.stacks.push(f.parent, f.child, third);
  f.prs.push(third);
  const { stdout } = await run(process.execPath, [script("native-stacks"), "12", third.head.sha], { cwd: f.cwd, env: f.env });
  assert.equal(stdout, "");
  // The third PR leaves with the same head and base while the stack read is older: contradictory, not a violation.
  f.state.departed.add(12);
  const departed = await f.evaluate("--pr", 11);
  assert.deepEqual(states(departed), ["pending"]);
});

test("#3949 repo checks admit each of seven layers and still prove the current parent", async (t) => {
  const f = await unstacked(t);
  f.stacks.push(f.parent);
  assert.equal(await f.verdict(f.parent), "pass");
  f.child.base = f.parent.head;
  f.stacks.push(f.child);
  for (let number = 12; number <= 16; number++) {
    const base = f.stacks.at(-1).head;
    const name = `layer-${number}`;
    f.branch(name, base.sha);
    const layer = pull(number, ref(name, f.commit(name)), base);
    f.prs.push(layer);
    f.stacks.push(layer);
  }
  for (const layer of f.stacks) assert.equal(await f.verdict(layer), "pass", String(layer.number));
  const middle = f.stacks[3];
  f.advance(middle);
  f.stacks[4].base = middle.head;
  assert.equal(await f.verdict(f.stacks[2]), "pass");
  assert.match(await f.verdict(f.stacks[6]), /#14 does not contain current parent #13/);
  middle.state = "closed";
  assert.equal(await f.verdict(f.stacks[2]), "pass");
  assert.match(await f.verdict(f.stacks[6]), /#13 blocks the rest of the stack/);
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
    items: [comment(`VERDICT-CARRY: ${old} -> ${head}`), comment(`Design-conformance review\nDESIGN: pass @ ${designSha}\nEVIDENCE: capture/123`)],
  });
  const stale = verdict(old);
  assert.deepEqual(stale.carried, [old]);
  assert.equal(stale.designDecision, "missing");
  assert.equal(verdict(head).designDecision, "pass");
  assert.equal(verdict(old, null).designDecision, "missing", "standalone design approval never carries");
});
