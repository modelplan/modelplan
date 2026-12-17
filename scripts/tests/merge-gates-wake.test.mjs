// SPDX-License-Identifier: MIT
// A rate-limited merge-gates evaluation is retried after the budget reset (2026-12-05: queue head #1446 stayed pending for an hour).
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RateLimitError, parseWakeNote, wakeNote } from "../merge-gates/budget.mjs";
import { WAKE_DEFAULT_MS, WAKE_MAX_MS, WAKE_SLACK_MS, admitSource, main, wakeDelay } from "../merge-gates-wake.mjs";
import { isWorkflowFile, workflowProblems } from "../workflow-policy.mjs";

const SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const root = new URL("../../", import.meta.url);

test("wake note round trip; malformed notes are ignored", () => {
  const at = "2026-12-05T01:54:22.000Z";
  const text = "merge-gates: rate limit. [" + wakeNote(at, [{ group_sha: SHA }, { pr: "1446" }]) + "]";
  assert.deepEqual(parseWakeNote(text), { after: Date.parse(at), targets: [{ group_sha: SHA }, { pr: "1446" }], hop: 0 });
  assert.equal(parseWakeNote(wakeNote(undefined, [{ pr: "3" }])).after, null);
  assert.equal(parseWakeNote("wake-after=x wake=group_sha:abc,pr:0,pr:1x"), null);
  assert.equal(parseWakeNote("no note"), null);
});

test("wakeDelay: until the reset plus slack, a default when unknown, never past the hourly window", () => {
  assert.equal(wakeDelay(1_000_000 + 600_000, 1_000_000), 600_000 + WAKE_SLACK_MS);
  assert.equal(wakeDelay(1_000_000 - 5, 1_000_000), WAKE_SLACK_MS);
  assert.equal(wakeDelay(null, 1), WAKE_DEFAULT_MS);
  assert.equal(wakeDelay(1_000_000 + 10 * 3_600_000, 1_000_000), WAKE_MAX_MS);
});

const WR = { id: 9, path: ".github/workflows/merge-gates.yml", head_branch: "main", conclusion: "failure", run_attempt: 2, head_repository: { full_name: "modelplan/modelplan" } };
const fakeGh = (annotations, limits = 0) => { const posts = []; const urls = []; let left = limits; return { posts, urls, async get(p) {
  urls.push(p);
  if (left > 0) { left--; throw new RateLimitError("limit", "2026-12-05T02:00:00.000Z"); }
  if (p.includes("/jobs")) return { jobs: [{ id: 4, name: "gates", conclusion: "success" }, { id: 6, name: "other", conclusion: "failure" }, { id: 5, name: "gates", conclusion: "failure" }] };
  return p.includes("/check-runs/5/") ? annotations : [{ message: "[wake-after=unknown wake=pr:99 hop=0]" }]; }, async post(p, body) { posts.push([p, body]); return null; } }; };
const env = { GITHUB_REPOSITORY: "modelplan/modelplan", RUN_ID: "9", GH_TOKEN: "x" };
const noteMsg = (targets, hop = 0) => "limit [" + wakeNote("2026-12-05T01:54:22.000Z", targets, hop) + "]";

test("main: waits for the reset, then dispatches each target once, one hop deeper", async () => {
  const gh = fakeGh([{ message: "unrelated" }, { message: noteMsg([{ group_sha: SHA }, { pr: "1446" }, { sha: SHA }, { queue_head: SHA }]) }]);
  const slept = [];
  const done = await main(env, { gh, event: WR, now: () => Date.parse("2026-12-05T01:37:07Z"), sleep: async (ms) => { slept.push(ms); assert.equal(gh.posts.length, 0, "no dispatch before the wait ends"); } });
  assert.deepEqual(slept, [Date.parse("2026-12-05T01:54:22Z") + WAKE_SLACK_MS - Date.parse("2026-12-05T01:37:07Z")]);
  assert.deepEqual(gh.posts.map((p) => p[1]), [
    { ref: "main", inputs: { group_sha: SHA, wake: "1" } }, { ref: "main", inputs: { pr: "1446", wake: "1" } }, { ref: "main", inputs: { sha: SHA, wake: "1" } },
    { ref: "main", inputs: { queue_head: SHA, wake: "1" } },
  ]);
  assert.ok(gh.urls[0].includes("/attempts/2/jobs"), "the failed attempt's own jobs");
  assert.equal(done.length, 4);
});

test("main: its own jobs read hits the rate limit first (macrevc-1509-1): waits for that reset, then still dispatches once", async () => {
  const gh = fakeGh([{ message: noteMsg([{ group_sha: SHA }]) }], 1);
  const slept = [];
  await main(env, { gh, event: WR, now: () => Date.parse("2026-12-05T01:37:07Z"), sleep: async (ms) => { slept.push(ms); } });
  assert.equal(slept.length, 2, "one wait for the read's reset, one for the gate's");
  assert.deepEqual(gh.posts.map((p) => p[1].inputs), [{ group_sha: SHA, wake: "1" }]);
});

test("main: a failure that is not a rate limit dispatches nothing; the hop limit stops a persistent limit", async () => {
  let gh = fakeGh([{ message: "Process completed with exit code 1." }]);
  assert.deepEqual(await main(env, { gh, event: WR, sleep: async () => assert.fail("no wait") }), []);
  assert.deepEqual(gh.posts, []);
  gh = fakeGh([{ message: noteMsg([{ pr: "3" }], 3) }]);
  assert.deepEqual(await main(env, { gh, event: WR, sleep: async () => assert.fail("no wait") }), []);
  assert.deepEqual(gh.posts, []);
});

test("admitSource: only the canonical main gate's failed attempt (macrevc-1509-3)", () => {
  const ok = (o) => admitSource({ ...WR, ...o }, "modelplan/modelplan");
  assert.equal(ok({}), true);
  assert.equal(ok({ head_branch: "feature" }), false, "off-main source");
  assert.equal(ok({ path: ".github/workflows/ci.yml" }), false, "different workflow");
  assert.equal(ok({ path: ".github/workflows/merge-gates.yml@refs/heads/feature" }), true, "the path suffix is the ref of the definition, branch is checked separately");
  assert.equal(ok({ conclusion: "success" }), false);
  assert.equal(ok({ head_repository: { full_name: "fork/modelplan" } }), false);
  assert.equal(ok({ run_attempt: undefined }), false);
});

test("main: a source that is not admitted, or whose event is another run, reads and dispatches nothing", async () => {
  for (const event of [{ ...WR, head_branch: "feature" }, { ...WR, id: 10 }, null]) {
    const gh = fakeGh([{ message: noteMsg([{ pr: "3" }]) }]);
    assert.deepEqual(await main({ ...env, GITHUB_EVENT_PATH: "/nonexistent" }, { gh, event, sleep: async () => assert.fail("no wait") }), []);
    assert.deepEqual([gh.urls, gh.posts], [[], []]);
  }
});

test("evaluate.mjs: a rate-limited merge group names its own SHA and reset", async () => {
  const reset = Math.floor(Date.now() / 1000) + 3000;
  const server = createServer((req, res) => {
    res.writeHead(403, { "content-type": "application/json", "x-ratelimit-remaining": "0", "x-ratelimit-limit": "5000", "x-ratelimit-reset": String(reset) });
    res.end(JSON.stringify({ message: "API rate limit exceeded" }));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const dir = mkdtempSync(join(tmpdir(), "wake-"));
  try {
    const ev = join(dir, "event.json");
    writeFileSync(ev, JSON.stringify({ workflow_run: { event: "merge_group", head_branch: "gh-readonly-queue/main/pr-1-x",
      head_repository: { full_name: env.GITHUB_REPOSITORY }, head_sha: SHA, id: 1 } }));
    const r = await new Promise((ok) => {
      const p = spawn(process.execPath, [new URL("../merge-gates/evaluate.mjs", import.meta.url).pathname], { env: { PATH: process.env.PATH, GITHUB_EVENT_NAME: "workflow_run", GITHUB_EVENT_PATH: ev, GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_TOKEN: "x", GITHUB_API_URL: "http://127.0.0.1:" + server.address().port }, timeout: 60_000 });
      let out = ""; p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
      p.on("close", (status) => ok({ status, out }));
    });
    const out = r.out;
    assert.notEqual(r.status, 0);
    const note = parseWakeNote(out);
    assert.ok(note, out);
    assert.deepEqual(note.targets, [{ group_sha: SHA }]);
    assert.equal(note.after, reset * 1000);
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("a cancelled group wake is recovered by SHA even when a newer PR batch is pending", async () => {
  const event = { ...WR, run_number: 10, conclusion: "cancelled", display_title: `merge-gates group ${SHA} (wake 1)` };
  const posts = [];
  let next = { run_number: 11, display_title: "merge-gates batch", status: "pending" };
  const gh = {
    get: async (path) => path.includes("?branch=main") ? { workflow_runs: [next] } : { jobs: [] },
    post: async (path, body) => posts.push([path, body]),
  };
  assert.deepEqual(await main(env, { gh, event }), [{ group_sha: SHA }]);
  assert.deepEqual(posts, [["/actions/workflows/merge-gates.yml/dispatches", { ref: "main", inputs: { group_sha: SHA, wake: "2" } }]]);
  next = { ...next, display_title: `merge-gates group ${SHA}` };
  assert.deepEqual(await main(env, { gh, event }), []);
  assert.equal(posts.length, 1);
});

async function replay(name, event, handler, repoDir) {
  const server = createServer(handler);
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const dir = mkdtempSync(join(tmpdir(), "wake-"));
  try {
    const ev = join(dir, "event.json");
    writeFileSync(ev, JSON.stringify(event));
    return await new Promise((ok) => {
      const p = spawn(process.execPath, [new URL("../merge-gates/evaluate.mjs", import.meta.url).pathname, ...(repoDir ? ["--repo-dir", repoDir] : [])], { env: { PATH: process.env.PATH, GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: ev, GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_TOKEN: "x", GITHUB_API_URL: "http://127.0.0.1:" + server.address().port }, timeout: 60_000 });
      let out = ""; p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
      p.on("close", (status) => ok({ status, out }));
    });
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
}
test("1946: a replaced manual repo-check completion still refreshes the group for its exact head", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-group-"));
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    git("init", "-b", "main");
    git("config", "user.name", "CI fixture");
    git("config", "user.email", "fixture@example.test");
    git("commit", "--allow-empty", "-m", "main");
    git("checkout", "-b", "feature");
    git("commit", "--allow-empty", "-m", "head waiting on manual checks");
    const head = git("rev-parse", "HEAD");
    git("checkout", "-b", "group", "main");
    git("merge", "--no-ff", "--no-edit", "feature");
    const group = git("rev-parse", "HEAD");
    git("remote", "add", "origin", dir);
    git("update-ref", "refs/remotes/origin/main", "main");

    const gates = readFileSync(new URL(".github/workflows/merge-gates.yml", root), "utf8");
    assert.match(gates, /merge-gates batch queue head \{0\}.*github\.event\.workflow_run\.head_sha/);
    assert.match(gates, /workflow_run\.path == '\.github\/workflows\/repo-checks\.yml'/);
    const event = { ...WR, run_number: 10, conclusion: "cancelled", display_title: `merge-gates batch queue head ${head}` };
    const posts = [];
    const gh = {
      get: async (path) => path.includes("?branch=main") ?
        { workflow_runs: [{ run_number: 11, display_title: "merge-gates batch", status: "pending" }] } : { jobs: [] },
      post: async (_path, body) => posts.push(body),
    };
    assert.deepEqual(await main(env, { gh, event }), [{ queue_head: head }]);
    assert.deepEqual(posts, [{ ref: "main", inputs: { queue_head: head, wake: "1" } }]);

    const requests = [];
    const wake = await replay("workflow_dispatch", posts[0], (req, res) => {
      const path = new URL(req.url, "http://localhost").pathname.replace("/repos/modelplan/modelplan", "");
      requests.push(path);
      res.setHeader("content-type", "application/json");
      const body = path === "/rate_limit" ? { resources: { core: { remaining: 5000 } } }
        : path.startsWith("/git/matching-refs/") ? [{ object: { sha: group } }]
        : path === `/commits/${group}` ? { commit: { verification: { verified: true } } }
        : path === `/commits/${head}/pulls` ? [] : null;
      res.end(JSON.stringify(body));
    }, dir);
    assert.equal(wake.status, 0, wake.out);
    assert.ok(requests.includes(`/commits/${group}`), wake.out);
    assert.ok(requests.includes(`/commits/${head}/pulls`), wake.out);
    assert.ok(requests.includes(`/statuses/${group}`), wake.out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("1946: a non-rate-limit group failure retries the exact SHA within the hop limit", async () => {
  const event = { ...WR, display_title: `merge-gates group ${SHA} (wake 2)` };
  const gh = fakeGh([{ message: "Process completed with exit code 1." }]);
  assert.deepEqual(await main(env, { gh, event, sleep: async () => assert.fail("no reset wait") }), [{ group_sha: SHA }]);
  assert.deepEqual(gh.posts.map(([, body]) => body.inputs), [{ group_sha: SHA, wake: "3" }]);
  assert.deepEqual(await main(env, { gh, event: { ...event, display_title: `merge-gates group ${SHA} (wake 3)` } }), []);
  assert.equal(gh.posts.length, 1);
});

test("macrev2-1941-3: policy files stay bound to the first head during an ABA move", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gate-files-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = "b".repeat(40);
  const interim = "c".repeat(40);
  const tracked = [];
  let current = SHA;
  const result = await replay("workflow_dispatch", { inputs: {} }, (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname.replace("/repos/modelplan/modelplan", "");
    tracked.push(path);
    res.setHeader("content-type", "application/json");
    const head = (sha) => ({ sha, repo: { full_name: "modelplan/modelplan" } });
    const pr = { number: 7, state: "open", draft: false, user: { id: 11829005, login: "guanbear" },
      head: head(current), base: { ...head(base), ref: "main" }, body: "" };
    let body;
    if (path === "/rate_limit") body = { resources: { core: { remaining: 5000 } } };
    else if (path === "/pulls") body = [pr];
    else if (path === "/pulls/7") body = pr;
    else if (path === `/commits/${SHA}/status`) body = { statuses: [] };
    else if (path === `/compare/${base}...${SHA}` || path === "/pulls/7/files") {
      current = interim;
      const filesAt = (head) => [{ filename: head === interim ? ".github/workflows/ci.yml" : "README.md" }];
      body = path === "/pulls/7/files" ? filesAt(current) : { files: filesAt(SHA) };
      current = SHA;
    } else if (path === "/actions/runs") body = { workflow_runs: [] };
    else if (path.startsWith("/contents/")) { res.statusCode = 404; body = {}; }
    else body = [];
    res.end(JSON.stringify(body));
  }, dir);
  assert.equal(result.status, 0, `${result.out}\n${tracked.join("\n")}`);
  assert.ok(tracked.includes(`/compare/${base}...${SHA}`), result.out);
  assert.ok(!tracked.includes("/pulls/7/files"));
  assert.ok(tracked.includes(`/statuses/${SHA}`), result.out);
  assert.doesNotMatch(result.out, /workflow change: hosted legs gate/);
});

const reset = () => Math.floor(Date.now() / 1000) + 3000;

test("evaluate.mjs: an empty PR list still wakes the full batch", async () => {
  const at = reset();
  const r = await replay("workflow_run", { workflow_run: { event: "pull_request", conclusion: "success", head_sha: SHA, id: 1, pull_requests: [] } }, (req, res) => {
    res.writeHead(403, { "content-type": "application/json", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(at) });
    res.end(JSON.stringify({ message: "API rate limit exceeded" }));
  });
  assert.deepEqual(parseWakeNote(r.out)?.targets, [{ batch: true }], r.out);
});

test("workflow: main only, interrupted merge-gates runs only, hosted runner, minimal permissions, no PR code", () => {
  const p = ".github/workflows/merge-gates-wake.yml";
  const text = readFileSync(new URL(p, root), "utf8");
  assert.ok(isWorkflowFile(p));
  assert.deepEqual(workflowProblems(text, p), []);
  assert.match(text, /head_branch == 'main'/);
  assert.match(text, /workflows: \[merge-gates\]/);
  assert.match(text, /"failure","cancelled","timed_out"/);
  assert.match(text, /github\.ref == 'refs\/heads\/main'/);
  assert.match(text, /runs-on: ubuntu-24\.04/);
  assert.match(text, /ref: main/);
  assert.match(text, /persist-credentials: false/);
  assert.doesNotMatch(text, /secrets\./);
  assert.doesNotMatch(text, /pull_request/);
});

test("evaluate.mjs: rate-limited manual CI completion retries its targeted group refresh and PR batch", async () => {
  const event = { action: "completed", workflow_run: {
    event: "workflow_dispatch", path: ".github/workflows/repo-checks.yml", head_branch: "feature/x",
    head_repository: { full_name: "modelplan/modelplan" }, head_sha: SHA, status: "completed", conclusion: "success",
  } };
  const limit = (req, res) => {
    res.writeHead(403, { "content-type": "application/json", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset()) });
    res.end(JSON.stringify({ message: "API rate limit exceeded" }));
  };
  const result = await replay("workflow_run", event, limit);
  assert.deepEqual(parseWakeNote(result.out)?.targets, [{ batch: true }, { queue_head: SHA }], result.out);

  const seen = [];
  const wake = await replay("workflow_dispatch", { inputs: { queue_head: SHA, wake: "1" } }, (req, res) => {
    seen.push(new URL(req.url, "http://localhost").pathname);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url === "/rate_limit" ? { resources: { core: { remaining: 5000 } } } : []));
  });
  assert.equal(wake.status, 0, wake.out);
  assert.deepEqual(seen.sort(), ["/rate_limit", "/repos/modelplan/modelplan/git/matching-refs/heads/gh-readonly-queue/main/"]);
});

// 2026-12-16 (#1903): " #" starts a YAML comment in an unquoted one-line value, so GitHub read a cut expression and refused the whole file.
test("no workflow value is cut inside an expression by a YAML comment", async () => {
  const { readdirSync } = await import("node:fs");
  const dir = new URL(".github/workflows/", root);
  const cut = (line) => {
    const value = /^\s*(?:- )?[\w-]+:\s+([^'"|>\s].*)$/.exec(line)?.[1].split(/\s#/)[0] ?? "";
    return value.split("${{").length !== value.split("}}").length;
  };
  assert.ok(cut("  group: g-${{ startsWith(x, 'GUI #') }}"));
  assert.ok(!cut("  group: g-${{ x }} # note"));
  const bad = [];
  for (const f of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n)))
    readFileSync(new URL(f, dir), "utf8").split("\n").forEach((line, i) => { if (cut(line)) bad.push(`${f}:${i + 1}`); });
  assert.deepEqual(bad, []);
});
