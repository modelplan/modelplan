// SPDX-License-Identifier: MIT
// #3036: the one decision of the reviewer App (scripts/pr-review/app.mjs submitDecision, submitted by app-review.mjs) on real git history and a fake GitHub.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appReviewRequest, submitDecision } from "../pr-review/app.mjs";
import { APP_DECISION_RE, appOpinion, appReviewVerdict, changesRequestedBy, evaluatePr, parseDesignConf } from "../merge-gates/rules.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO = "modelplan/modelplan";
const OWNER = { login: "guanbear", id: 11829005, type: "User" };
const REVIEWER = { login: "modelplan-reviewer[bot]", id: 364608488, type: "Bot" };
const OTHER = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
const CONNECTOR = { login: "chatgpt-codex-connector[bot]", id: 199175422, type: "Bot" };
const CODE = "cli/internal/render/sum.go", SENSITIVE = "scripts/merge-gates/rules.mjs", VISUAL = "desktop/cockpit/web/theme.css";
const STATES = { APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env,
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();

// Pull request 7 with one file on one main. `on(path, n)` runs before the n-th read of a path, so a test can change GitHub in between.
function world(t, path = CODE, { text = "change\n", old } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "review-decision-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(dir, "origin"), cwd = join(dir, "clone");
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  const w = { dir, origin, cwd, comments: [], reviews: [], reviewComments: [], posts: [], requests: 0, reads: new Map(), submitter: REVIEWER, on: () => {} };
  w.commit = (file, content) => {
    mkdirSync(dirname(join(origin, file)), { recursive: true });
    writeFileSync(join(origin, file), content);
    git(origin, "add", "-A"); git(origin, "commit", "-q", "-m", file);
    return git(origin, "rev-parse", "HEAD");
  };
  const base = w.commit("README.md", "main\n");
  if (old !== undefined) w.commit(path, old);
  git(origin, "checkout", "-q", "-b", "pr7");
  const head = w.commit(path, text);
  git(origin, "checkout", "-q", "main");
  git(dir, "clone", "-q", origin, cwd);
  w.pr = { number: 7, state: "open", draft: false, title: "change", body: "", labels: [], user: OWNER, changed_files: 1,
    head: { sha: head, ref: "pr7", repo: { full_name: REPO } }, base: { sha: base, ref: "main", repo: { full_name: REPO } } };
  let clock = 0;
  const at = () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++clock)).toISOString();
  w.push = (file = CODE) => { git(origin, "checkout", "-q", "pr7"); w.pr.head.sha = w.commit(file, `more ${++clock}\n`); git(origin, "checkout", "-q", "main"); };
  w.mergeMain = () => { git(origin, "checkout", "-q", "pr7"); git(origin, "merge", "-q", "--no-edit", "main"); w.pr.head.sha = git(origin, "rev-parse", "HEAD"); git(origin, "checkout", "-q", "main"); };
  w.comment = (body, user = OWNER) => w.comments.push({ id: ++clock, user, body, created_at: at(), updated_at: at() });
  w.verdict = (lane = "macrev2", verdict = "merge") => w.comment(`VERDICT: ${verdict} @ ${w.pr.head.sha} (${lane})`);
  w.design = (verdict = "pass") => w.comment(`## Design-conformance review\n\nEVIDENCE: before and after\nDESIGN: ${verdict} @ ${w.pr.head.sha}`);
  w.connector = (unresolved = false) => w.comment(`<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${w.pr.head.sha}","has_any_findings":${unresolved},"has_unresolved_findings":${unresolved},"status":"completed"}} -->`, CONNECTOR);
  w.review = (state, user = REVIEWER, body = "") => w.reviews.push({ id: ++clock, user, state, commit_id: w.pr.head.sha, submitted_at: at(), body });
  w.job = (verdict = "merge", lane = "ghclaude") => ({ pr: 7, head: w.pr.head.sha, verdict, lane, comment: `https://github.com/${REPO}/pull/7#issuecomment-1` });
  const answer = (path) => {
    if (path === "/pulls/7") return w.pr;
    if (path === "/pulls/7/reviews") return w.reviews;
    if (path === "/issues/7/comments") return w.comments;
    if (path === "/pulls/7/comments") return w.reviewComments;
    // GitHub's three-dot comparison, against main as it is when it is asked.
    const m = /^\/compare\/(\w+\.\.\.\w+)/.exec(path);
    if (m) return { files: git(origin, "diff", "--name-only", m[1]).split("\n").filter(Boolean).map((filename) => ({ filename, status: "modified", patch: git(origin, "diff", m[1], "--", filename) })) };
    if (path === "/pulls?state=open") return [w.pr];
    throw new Error(`unexpected read ${path}`);
  };
  const get = async (path) => { w.requests++; const n = (w.reads.get(path) ?? 0) + 1; w.reads.set(path, n); w.on(path, n); return structuredClone(answer(path)); };
  w.gh = { get, all: get, pages: async (path) => ({ items: await get(path), complete: true }),
    graphql: async () => { w.requests++; return { repository: { pullRequest: { reviewThreads: { totalCount: 0, nodes: [], pageInfo: { hasNextPage: false } } } } }; },
    post: async (path, body) => {
      w.requests++;
      assert.equal(path, "/pulls/7/reviews", "a decision writes a review and nothing else");
      w.posts.push(body);
      const r = { id: ++clock, user: w.submitter, state: STATES[body.event], commit_id: body.commit_id, body: body.body, submitted_at: at() };
      w.reviews.push(r);
      return r;
    } };
  w.run = (job = null, env = {}, runUrl = "https://github.com/modelplan/modelplan/actions/runs/1") => { w.reads.clear(); w.requests = 0; return submitDecision({ gh: w.gh, repo: REPO, number: 7, job, runUrl: job ? runUrl : "", cwd, env }); };
  w.stands = () => appOpinion(w.reviews, w.pr.head.sha)?.state;
  w.why = () => w.posts.at(-1).body.split("`")[1];
  return w;
}

test("the App approves only when the gate's review rules pass, and requests changes otherwise", async (t) => {
  const w = world(t);
  assert.equal(await w.run(), "wait", "a head without any review stays silent");
  assert.equal(await w.run(w.job("merge", "ghglm")), "REQUEST_CHANGES", "a verdict whose comment is not there admits nothing");
  w.verdict();
  assert.equal(await w.run(), "APPROVE");
  assert.deepEqual([w.posts.at(-1).commit_id, w.stands()], [w.pr.head.sha, "APPROVED"]);
  assert.equal(await w.run(), "duplicate");
  assert.equal(w.posts.length, 2);
  const blocked = world(t);
  blocked.verdict("macrev2", "block");
  assert.equal(await blocked.run(), "REQUEST_CHANGES");
  assert.match(blocked.why(), /VERDICT block/);
});

test("a Claude verdict decides with the other rules, and its record outlives a decision that still requests changes", async (t) => {
  const env = { CODEX_REVIEW_MODE: "on", LOCAL_REVIEW_SCOPE: "minimal" };
  const w = world(t, "docs/a.sh");
  const job = w.job();
  w.connector();
  assert.equal(await w.run(job, env), "APPROVE");
  assert.deepEqual(appReviewVerdict(w.reviews[0]), { verdict: "merge", sha: w.pr.head.sha, lane: "(ghclaude)" });
  assert.equal(await w.run(job, env), "duplicate", "a second delivery of the same run");
  const v = world(t, VISUAL);
  v.connector();
  assert.equal(await v.run(v.job(), env), "REQUEST_CHANGES");
  assert.match(v.why(), /^DESIGN missing/);
  assert.equal(appReviewVerdict(v.reviews[0]).verdict, "merge", "the lane's own result is kept");
  assert.deepEqual(changesRequestedBy(v.reviews, v.pr.head.sha), [REVIEWER.login], "and the gate stays red all the same");
  v.design();
  assert.equal(await v.run(null, env), "APPROVE", "the receipt is what was missing");
  const b = world(t);
  b.verdict();
  assert.equal(await b.run(b.job("block")), "REQUEST_CHANGES");
  assert.equal(await b.run(), "duplicate", "the sweep does not lift the hosted reviewer's block");
});

test("the second line of a decision counts only when state, word, commit and lane agree", () => {
  const sha = "a".repeat(40), digest = "b".repeat(64);
  const r = (over = {}, first = `REVIEW-DECISION: approve @ ${sha} ${digest}`, second = `REVIEWER-APP: merge @ ${sha} (ghclaude)`) =>
    appReviewVerdict({ user: REVIEWER, state: "APPROVED", commit_id: sha, submitted_at: "1", body: `${first}\n${second}`, ...over });
  assert.equal(r().verdict, "merge");
  assert.equal(r({ state: "DISMISSED" }), null);
  assert.equal(r({ state: "CHANGES_REQUESTED" }), null, "the word says approve");
  assert.equal(r({ commit_id: "c".repeat(40) }), null);
  assert.equal(r({ user: OWNER }), null);
  assert.equal(r({}, undefined, `REVIEWER-APP: merge @ ${sha} (ghsol)`), null, "only the Claude lane is recorded here");
  assert.equal(r({}, undefined, `REVIEWER-APP: merge @ ${"c".repeat(40)} (ghclaude)`), null);
  assert.equal(r({}, undefined, "Review record: x"), null);
});

test("withdrawn verdict: the approval of the same head turns into requested changes, and back only on a new verdict", async (t) => {
  const w = world(t);
  w.verdict();
  assert.equal(await w.run(), "APPROVE");
  w.comments.pop();
  assert.equal(await w.run(), "REQUEST_CHANGES", "a deleted verdict");
  assert.equal(await w.run(), "wait");
  assert.equal(w.stands(), "CHANGES_REQUESTED");
  w.verdict();
  assert.equal(await w.run(), "APPROVE");
  w.verdict("macrev2", "block");
  assert.equal(await w.run(), "REQUEST_CHANGES", "a block after the merge");
  // A person dismisses the App's approval: the same evidence does not bring it back, a new verdict does.
  const d = world(t);
  d.verdict();
  assert.equal(await d.run(), "APPROVE");
  d.reviews.at(-1).state = "DISMISSED";
  assert.equal(await d.run(), "dismissed");
  d.comment("Dismissed: the numbers are wrong.");
  assert.equal(await d.run(), "dismissed", "a remark is no verdict");
  d.verdict("macrevb");
  assert.equal(await d.run(), "APPROVE");
  // The same for the lane that only the App's review records.
  const c = world(t, "docs/a.sh"), env = { CODEX_REVIEW_MODE: "on", LOCAL_REVIEW_SCOPE: "minimal" };
  c.connector();
  assert.equal(await c.run(c.job(), env), "APPROVE");
  c.reviews.at(-1).state = "DISMISSED";
  assert.equal(await c.run(null, env), "dismissed");
  assert.equal(await c.run(c.job(), env), "dismissed", "the same delivery again");
  assert.equal(await c.run(c.job(), env, "https://github.com/modelplan/modelplan/actions/runs/2"), "APPROVE", "a new review run");
});

test("changed body: an edit that breaks a body rule withdraws the approval, and one during the evaluation is read first", async (t) => {
  const w = world(t, "scripts/tests/sum.test.mjs", { old: 'test("D12 the old rule", () => {});\n', text: "// gone\n" });
  w.pr.body = "Supersedes: D12 by D13";
  w.verdict();
  assert.equal(await w.run(), "APPROVE");
  w.pr.body = "";
  assert.equal(await w.run(), "REQUEST_CHANGES");
  assert.match(w.why(), /D12/);
  const during = world(t, "scripts/tests/sum.test.mjs", { old: 'test("D12 the old rule", () => {});\n', text: "// gone\n" });
  during.pr.body = "Supersedes: D12 by D13";
  during.verdict();
  during.on = (path, n) => { if (path.startsWith("/compare/") && n === 1) during.pr.body = ""; };
  assert.equal(await during.run(), "REQUEST_CHANGES");
  assert.ok(!during.posts.some((p) => p.event === "APPROVE"));
});

test("missing design receipt: a visual head needs the designer's pass at the exact head, whatever the gate's own mode", async (t) => {
  const w = world(t, VISUAL);
  w.verdict();
  assert.equal(await w.run(null, { DESIGN_VERDICT_MODE: "shadow" }), "REQUEST_CHANGES");
  assert.match(w.why(), /^DESIGN missing/);
  w.design();
  assert.equal(await w.run(), "APPROVE");
  w.comments.pop();
  assert.equal(await w.run(), "REQUEST_CHANGES", "a deleted receipt");
  w.design(); w.design("fail");
  assert.equal(await w.run(), "duplicate", "a failed receipt keeps the request");
});

test("approval by another identity: it is no evidence, it is not the App's approval, and a foreign write is an error", async (t) => {
  const w = world(t);
  for (const user of [OTHER, OWNER, { ...REVIEWER, id: 1 }, { ...REVIEWER, login: "modelplan-reviewer" }]) w.review("APPROVED", user, `REVIEWER-APP: merge @ ${w.pr.head.sha} (ghsol)`);
  assert.equal(w.stands(), undefined);
  assert.equal(await w.run(), "wait");
  w.verdict();
  assert.equal(await w.run(), "APPROVE", "the App still submits its own");
  assert.equal(w.stands(), "APPROVED");
  w.push();
  assert.equal(w.stands(), undefined, "and it stands for that head only");
  w.submitter = OTHER;
  w.verdict();
  await assert.rejects(w.run(), /not submitted as modelplan-reviewer/);
  const c = world(t);
  c.verdict();
  c.review("CHANGES_REQUESTED", OWNER);
  assert.equal(await c.run(), "REQUEST_CHANGES", "the trusted account's own request stands");
});

test("head changed during the evaluation: the old head gets no approval and the new one is judged by itself", async (t) => {
  for (const at of [["/compare/", 1], ["/pulls/7/reviews", 2]]) {
    const w = world(t);
    w.verdict();
    const old = w.pr.head.sha;
    w.on = (path, n) => { if (path.startsWith(at[0]) && n === at[1] && w.pr.head.sha === old) w.push(); };
    // In the second case the head moves after the pull request was read again: the review is bound to the old commit and is not the new head's.
    const event = await w.run();
    assert.equal(event, at[1] === 1 ? "wait" : "APPROVE");
    assert.notEqual(w.pr.head.sha, old);
    assert.equal(w.stands(), undefined);
    for (const p of w.posts) assert.equal(p.commit_id, old);
  }
  const j = world(t);
  const job = j.job("merge", "ghsol");
  j.push();
  assert.equal(await j.run(job), "head moved");
  assert.equal(j.posts.length, 0);
});

test("late run and restless evidence: a withdrawal during the evaluation wins, and evidence that never settles submits nothing", async (t) => {
  const w = world(t);
  w.verdict();
  w.on = (path, n) => { if (path.startsWith("/compare/") && n === 1) w.comments.pop(); };
  assert.equal(await w.run(), "wait");
  assert.equal(w.posts.length, 0);
  const r = world(t);
  r.verdict();
  r.on = (path) => { if (path.startsWith("/compare/")) r.comment("note"); };
  await assert.rejects(r.run(), /kept changing/);
  assert.equal(r.posts.length, 0);
});

test("a read that fails neither approves nor withdraws", async (t) => {
  const w = world(t);
  w.verdict();
  assert.equal(await w.run(), "APPROVE");
  w.comments.pop();
  const env = { CODEX_REVIEW_MODE: "on" };
  for (const broken of ["/issues/7/comments", "/pulls/7/reviews", "/pulls/7/comments", "/compare/"]) {
    w.on = (path) => { if (path.startsWith(broken)) throw new Error("HTTP 502"); };
    await assert.rejects(w.run(null, env), /502/, broken);
  }
  w.on = () => {};
  w.gh.pages = async () => ({ items: [], complete: false });
  await assert.rejects(w.run(), /incomplete/);
  assert.equal(w.posts.length, 1);
});

test("sensitive path, fork, stranger, draft and another base", async (t) => {
  const s = world(t, SENSITIVE);
  s.verdict("ghglm");
  assert.equal(await s.run(), "wait", "this lane does not admit a sensitive head");
  assert.equal(await s.run(s.job("merge", "ghglm")), "REQUEST_CHANGES");
  s.verdict("macrev2");
  assert.equal(await s.run(), "APPROVE");
  for (const change of [(pr) => { pr.head.repo = { full_name: "someone/modelplan" }; }, (pr) => { pr.user = { login: "someone", id: 1, type: "User" }; }]) {
    const w = world(t);
    w.verdict(); change(w.pr);
    assert.equal(await w.run(), "wait");
    assert.equal(await w.run(w.job("merge", "ghsol")), "REQUEST_CHANGES", "never an approval");
  }
  const w = world(t);
  w.verdict();
  w.pr.draft = true;
  assert.equal(await w.run(), "wait", "GitHub holds a draft");
  w.pr.draft = false; w.pr.base.ref = "feature";
  assert.equal(await w.run(), "wait");
});

test("a merge of main keeps the review: the App approves the new head on the proof, not on a changed diff", async (t) => {
  const w = world(t);
  w.verdict();
  w.commit("other.txt", "main moves\n");
  w.mergeMain();
  assert.equal(await w.run(), "APPROVE");
  const x = world(t);
  x.verdict();
  x.push();
  assert.equal(await x.run(), "wait");
});

test("requests: one decision needs at most 10, with the connector's findings", async (t) => {
  const w = world(t);
  w.connector(); w.verdict();
  assert.equal(await w.run(null, { CODEX_REVIEW_MODE: "on", LOCAL_REVIEW_SCOPE: "off" }), "APPROVE");
  t.diagnostic(`${w.requests} requests for an approval`);
  assert.ok(w.requests <= 10, String(w.requests));
  await w.run(null, { CODEX_REVIEW_MODE: "on", LOCAL_REVIEW_SCOPE: "off" });
  t.diagnostic(`${w.requests} requests for a sweep that changes nothing`);
  assert.ok(w.requests <= 6, String(w.requests));
});

// ---- Cases of the stopped gate repairs (#3036, 08:00Z) that the approval decision meets ----
test("#2966 (from PR #2980): the decision reads the files against main as it is now, not against the older base.sha", async (t) => {
  const make = () => { const w = world(t, "docs/a.md", { old: "old\n" }); w.commit(SENSITIVE, "old\n"); w.pr.base.sha = git(w.origin, "rev-parse", "main"); w.commit(SENSITIVE, "new\n"); w.mergeMain(); return w; };
  const pass = make();
  assert.equal(await pass.run(pass.job("merge", "ghsol")), "APPROVE", "main's gate change is not the pull request's: a documentation head");
  const block = make();
  git(block.origin, "checkout", "-q", "pr7");
  block.pr.head.sha = block.commit(SENSITIVE, "old\n");
  git(block.origin, "checkout", "-q", "main");
  assert.equal(await block.run(block.job("merge", "ghsol")), "REQUEST_CHANGES", "a gate file put back to its old state is the pull request's change");
});

const LEDGER = { body: "Ledger: G3-130\nScenarios: none" };
const TABLE = "desktop/cockpit/shared/runtime/strings/calendar.js";
const ledgerHead = (t, ...paths) => {
  const w = world(t, paths[0]);
  for (const path of paths.slice(1)) w.push(path);
  Object.assign(w.pr, LEDGER, { changed_files: paths.length });
  w.verdict("ghglm"); w.design();
  return w;
};
test("#2279 (from PR #2822): an owner-reported change beside a relocated string table needs the stronger review", async (t) => {
  for (const paths of [["desktop/cockpit/shared/runtime/i18n.js"], [TABLE, "desktop/cockpit/shared/runtime/i18n.js"]]) {
    const w = ledgerHead(t, ...paths);
    assert.equal(await w.run(), "wait", paths.join(" "));
    w.verdict("macrev2");
    assert.equal(await w.run(), "APPROVE", paths.join(" "));
  }
  assert.equal(await ledgerHead(t, "desktop/cockpit/study/rocket-r1/strings/calendar.js").run(), "APPROVE", "a table in the old folder passes on the ordinary verdict");
});
test("#2279 (from PR #2822): an owner-reported wording fix in a relocated string table passes on the ordinary verdict", { todo: "needs the routing entry of PR #2822, which waits for its process review" }, async (t) => {
  assert.equal(await ledgerHead(t, TABLE).run(), "APPROVE");
});

const EXAMPLE = '/* example\n  test("D12 example", () => {});\n*/\n';
test("#2000 (from PR #2238): a decision test that disappears into a block comment requests changes; an added example claims nothing", async (t) => {
  const block = world(t, "scripts/tests/sum.test.mjs", { old: 'test("D12 rule", () => {});\n', text: '/*\n  test("D12 rule", () => {});\n*/\n' });
  block.verdict();
  assert.equal(await block.run(), "REQUEST_CHANGES");
  assert.match(block.why(), /D12/);
  const pass = world(t, "scripts/tests/sum.test.mjs", { old: "// start\n", text: `// start\n${EXAMPLE}` });
  pass.verdict();
  assert.equal(await pass.run(), "APPROVE");
});
test("#2000 (from PR #2238): reindenting a block-commented example removes no decision test", { todo: "needs the per-side comment tracking of PR #2238" }, async (t) => {
  const w = world(t, "scripts/tests/sum.test.mjs", { old: EXAMPLE, text: EXAMPLE.replace("  test", "    test") });
  w.verdict();
  assert.equal(await w.run(), "APPROVE");
});

test("reviewOnly leaves the checks out; without it the same native head still waits for mac-compile", () => {
  const sha = "a".repeat(40);
  const pr = { number: 7, state: "open", draft: false, title: "t", body: "", labels: [], user: OWNER, head: { sha, ref: "b", repo: { full_name: REPO } }, base: { sha, ref: "main", repo: { full_name: REPO } } };
  const input = { pr, items: [{ kind: "comment", user: OWNER, body: `VERDICT: merge @ ${sha} (macrev2)`, at: "1" }], files: [{ filename: "desktop/native/ModelPlanEngineStore/Sources/Store.swift" }], runs: [], statuses: [], conf: parseDesignConf("") };
  assert.equal(evaluatePr({ ...input, reviewOnly: true }).state, "success");
  assert.equal(evaluatePr(input).state, "pending");
});

// app-review.mjs as the workflows start it, against an HTTP fake: off, today's paths; on, both entries end in the one decision.
test("app-review.mjs: REVIEW_RESULT_MODE switches both entries to the one decision, and nothing else does", async (t) => {
  const start = async (w, env, job) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, "http://x"), path = url.pathname.replace(`/repos/${REPO}`, "");
      let body = "";
      for await (const c of req) body += c;
      res.setHeader("content-type", "application/json");
      try {
        const data = path === "/graphql" ? { data: await w.gh.graphql() } : req.method === "POST" ? await w.gh.post(path, JSON.parse(body))
          : await w.gh.get(path === "/pulls" ? "/pulls?state=open" : path);
        res.end(JSON.stringify(data));
      } catch { res.statusCode = 404; res.end("{}"); }
    });
    await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
    mkdirSync(join(w.dir, "pr-review-sol"), { recursive: true });
    if (job) writeFileSync(join(w.dir, "pr-review-sol/app-review.json"), JSON.stringify(job));
    const child = spawn(process.execPath, [join(root, "scripts/pr-review/app-review.mjs")], { cwd: w.cwd, env: { PATH: process.env.PATH, RUNNER_TEMP: w.dir, GITHUB_REPOSITORY: REPO, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GH_TOKEN: "ghs_test", HEAD_SHA: w.pr.head.sha, ...env } });
    let log = "";
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (log += d));
    const code = await new Promise((ok) => child.on("close", ok));
    server.close();
    return { code, log };
  };
  // A Sol merge on a visual head without a receipt: approved today, held by the decision.
  for (const [mode, event] of [["", "APPROVE"], ["off", "APPROVE"], ["on", "REQUEST_CHANGES"]]) {
    const w = world(t, VISUAL), job = w.job("merge", "ghsol");
    w.verdict("ghsol");
    const r = await start(w, { REVIEW_RESULT_MODE: mode }, job);
    assert.equal(r.code, 0, r.log);
    assert.deepEqual(w.posts.map((p) => p.event), [event], `${mode}\n${r.log}`);
    if (mode !== "on") assert.deepEqual(w.posts[0], appReviewRequest(job));
  }
  // The sweep: a clean connector result alone approves today; the decision also wants the receipt.
  for (const [mode, event] of [["", "APPROVE"], ["on", "REQUEST_CHANGES"]]) {
    const w = world(t, VISUAL);
    w.connector();
    const r = await start(w, { REVIEW_RESULT_MODE: mode, TRANSLATE_CONNECTOR: "true", CODEX_TRANSLATOR_PRS: "7", CODEX_REVIEW_MODE: "on", LOCAL_REVIEW_SCOPE: "minimal" });
    assert.equal(r.code, 0, r.log);
    assert.deepEqual(w.posts.map((p) => p.event), [event], `${mode}\n${r.log}`);
    assert.equal(APP_DECISION_RE.test(w.posts[0].body.split("\n")[0]), mode === "on");
  }
  // A shadow lane still leaves a comment that counts for nothing.
  const w = world(t);
  const shadow = await start(w, { REVIEW_RESULT_MODE: "on" }, w.job("merge", "ghsolshadow"));
  assert.deepEqual([shadow.code, w.posts.map((p) => p.event)], [0, ["COMMENT"]], shadow.log);
  // A sweep that cannot read a pull request submits nothing and does not end green.
  const broken = world(t);
  broken.on = (path) => { if (path === "/pulls/7") throw new Error("down"); };
  const failed = await start(broken, { REVIEW_RESULT_MODE: "on", TRANSLATE_CONNECTOR: "true", CODEX_TRANSLATOR_PRS: "7" });
  assert.deepEqual([failed.code, broken.posts.length], [1, 0], failed.log);
  assert.match(failed.log, /#7: not decided/);
});

test("the App has one approving writer beside the paths that end at the switch", () => {
  const app = readFileSync(join(root, "scripts/pr-review/app-review.mjs"), "utf8");
  assert.ok(app.indexOf("if (decides(env) && countingJob(job))") < app.indexOf("const req = appReviewRequest(job"));
  // The review loop's own approval is a comment: its lane is not one the App may speak for.
  assert.equal(appReviewRequest({ pr: 7, head: "a".repeat(40), verdict: "merge", lane: "codex", comment: "https://github.com/x" }).event, "COMMENT");
  for (const file of ["review-translator.yml", "pr-review-sol.yml"]) {
    const text = readFileSync(join(root, ".github/workflows", file), "utf8");
    const runs = text.split("scripts/pr-review/app-review.mjs\n").length - 1;
    for (const name of ["CODEX_AUTO_REVIEW", "CODEX_LOOP_MODE", "CODEX_REVIEW_MODE", "LOCAL_REVIEW_SCOPE", "REVIEW_GLM_TIERS", "REVIEW_RESULT_MODE"])
      assert.ok(text.split(`          ${name}: \${{ vars.${name} }}`).length - 1 >= runs, `${file}: ${name}`);
  }
});
