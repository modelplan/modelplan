// SPDX-License-Identifier: MIT
// #3032: the plan of the pull request Mac job, run as the workflow runs it, and the workflow-level run groups,
// evaluated here as GitHub evaluates them.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { read } from "../mac-ci-routing.mjs";
import { SCENE_DIR } from "../design-captures-plan.mjs";

function evaluate(source, context) {
  const js = source.trim().replace(/^\$\{\{/, "").replace(/\}\}$/, "")
    .replace(/\.(?=[a-z_])/g, "?.").replace(/\[0\]/g, "?.[0]").replace(/\?\.nongui-pool/g, "?.['nongui-pool']")
    .replace(/\?\.labels\.\*\?\.name/g, "?.labels?.map((label) => label.name)");
  const format = (pattern, ...values) => pattern.replace(/\{(\d+)\}/g, (_, i) => values[i] ?? "");
  const endsWith = (text, end) => String(text ?? "").endsWith(end);
  const { github, inputs = {}, needs = {}, vars = {} } = context;
  const contains = (list, item) => (list ?? []).includes(item);
  return new Function("github", "inputs", "needs", "vars", "format", "endsWith", "contains", "fromJSON", `return (${js});`)(github, inputs, needs, vars, format, endsWith, contains, JSON.parse);
}

function topGroup(workflow) {
  const m = /^concurrency:\n  group: (.+)\n  cancel-in-progress: (.+)$/m.exec(read(".github/workflows/" + workflow));
  assert.ok(m, workflow + ": workflow-level concurrency");
  const fill = (text, context) => text.replace(/\$\{\{.+?\}\}/g, (e) => evaluate(e, context));
  return (context) => ({ group: fill(m[1], context), cancel: fill(m[2], context) === "true" });
}

const pr = (number) => ({ github: { event_name: "pull_request", run_id: 90, run_attempt: "1", event: { pull_request: { number } } } });
const dispatch = (inputs) => ({ github: { event_name: "workflow_dispatch", run_id: 90, run_attempt: "1", event: {} }, inputs });

// The plan itself, run as the workflow runs it, against an invented GitHub and a temporary repository.
async function runPlan({ labels = [], file = "desktop/native/ModelPlanSettings/Sources/A.swift", stack, duplicate, ready,
  linux = "success", dispatch, diagnostic, compile }) {
  const dir = mkdtempSync(path.join(tmpdir(), "mac-plan-"));
  let upper, parent, membership, previous;
  const statuses = compile ? [{ context: "mac-compile", state: compile }] : [];
  let ciReads = 0;
  const server = createServer((req, res) => {
    const send = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.url === "/repos/o/r/pulls/3037") return send(200, upper);
    if (req.url === "/repos/o/r/stacks?pull_request=3037&per_page=100")
      return stack.unreadable ? send(403, {}) : send(200, stack.undeclared ? [] : [membership]);
    if (req.url === "/repos/o/r/pulls?state=open&per_page=100") return send(200, membership?.pull_requests ?? [parent, upper]);
    if (req.url === "/graphql") return send(200, { data: { repository: { pullRequest: {
      headRefOid: upper.head.sha, body: upper.body, lastEditedAt: null,
    } } } });
    if (req.url.includes("/statuses/")) {
      statuses.push({ method: req.method });
      return send(200, statuses);
    }
    const sha = upper.head.sha;
    if (req.url === `/repos/o/r/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`) {
      ciReads++;
      if (linux === "unreadable") return send(403, {});
      const run = { id: 20, path: ".github/workflows/ci.yml", event: "pull_request", head_sha: sha,
        head_repository: upper.head.repo, pull_requests: [{ number: upper.number }], status: "in_progress",
        run_attempt: linux.startsWith("retry") || (linux === "racing" && ciReads > 1) ? 2 : 1 };
      const older = { ...run, id: 19, run_attempt: 1 };
      const other = { ...run, id: 21, head_sha: parent?.head.sha ?? "f".repeat(40) };
      return send(200, { workflow_runs: linux === "missing" ? [other] : [older, other, run] });
    }
    const attempt = /^\/repos\/o\/r\/actions\/runs\/(19|20)\/attempts\/(\d+)\/jobs\?per_page=100$/.exec(req.url);
    if (attempt) {
      if (linux === "jobs unreadable") return send(403, {});
      const current = attempt[1] === "20" && (!linux.startsWith("retry") || attempt[2] === "2");
      const job = { name: "cli", id: 30, run_id: Number(attempt[1]), run_attempt: Number(attempt[2]), head_sha: sha,
        status: "completed", conclusion: current && linux === "failure" ? "failure" : "success" };
      if (current && linux === "running") Object.assign(job, { status: "in_progress", conclusion: null });
      if (current && linux === "retry") job.conclusion = "failure";
      if (current && linux === "wrong attempt") job.run_attempt++;
      return send(200, { jobs: linux === "no cli" ? [] : [job] });
    }
    if (req.url.startsWith("/repos/o/r/actions/workflows/")) {
      const runs = previous ? [previous] : [];
      if ((duplicate || ready) && previous) runs.push({ ...previous, id: 91, event: duplicate ? "workflow_dispatch" : "pull_request",
        status: "in_progress", conclusion: null, created_at: "2026-12-30T01:01:00Z" });
      return send(200, { workflow_runs: runs });
    }
    if (req.url === "/repos/o/r/actions/runs/10/jobs?filter=all&per_page=100") return send(200, { jobs: [{
      name: "mac / build", status: "completed", conclusion: "success", run_attempt: 1,
      completed_at: "2026-12-30T01:20:00Z",
      steps: [`Mac comparison base ${previous.base}`, "Build",
        ...(previous.captures ? ["Say what the captures gave"] : [])
      ].map(name => ({ name, conclusion: "success" })),
    }, ...(duplicate ? [{ name: "design captures (report only)", id: 101, status: "completed",
      conclusion: "failure", run_attempt: 1, completed_at: "2026-12-30T01:21:00Z" }] : [])] });
    send(404, {});
  });
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
  const put = (name, text) => { mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); writeFileSync(path.join(dir, name), text); git("add", name); };
  try {
    git("init", "-q");
    cpSync(new URL("../../" + SCENE_DIR, import.meta.url), path.join(dir, SCENE_DIR), { recursive: true });
    git("add", SCENE_DIR);
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    const repo = { full_name: "o/r" };
    const main = { ref: "main", sha: git("rev-parse", "HEAD"), repo };
    const pull = (number, ref, base) => ({
      number, state: "open", merged_at: null, draft: false, body: "", labels: [], changed_files: 1,
      head: { ref, sha: git("rev-parse", "HEAD"), repo }, base,
    });
    if (stack) {
      if (stack.rewind) {
        put("docs/below.md", "earlier parent");
        git("commit", "-qm", "earlier parent");
      }
      if (stack.frozen) {
        put("desktop/native/ModelPlanAppIntegration/Package.swift", "");
        put("desktop/tests/cockpit/rocket-frozen.json", JSON.stringify({ nativeGuiCases: { [stack.frozen]: "parent only" } }));
      }
      put("desktop/native/ModelPlanSettings/Package.swift", "");
      put("desktop/native/ModelPlanSettings/Tests/Parent.swift", "final class TEOuterShadowPanelTests: XCTestCase {}");
      git("commit", "-qm", "parent");
      parent = pull(3036, "parent", main);
      if (stack.diverged) git("checkout", "-q", "--detach", main.sha);
    }
    put(file, stack?.frozen ? "final class DockAccessibilityFrameTests: XCTestCase { func testHitTestAtAPaintedRowAnswersThatRow() {} }" : "// head\n");
    git("commit", "-qm", "head");
    upper = pull(3037, "upper", parent?.head ?? main);
    upper.labels = labels.map((name) => ({ name }));
    if (ready || duplicate || dispatch === "draft") {
      upper.draft = true;
      upper.body = labels.includes("pictures") ? "Design-captures: settings-general" : "Visual-change: none";
    }
    const sha = upper.head.sha;
    if (stack && !stack.undeclared) {
      parent.stack = upper.stack = { number: 1 };
      membership = { id: 10, number: 1, open: true, base: main, pull_requests: [parent, upper] };
      if (stack.missing) {
        parent.head.sha = "f".repeat(40);
      }
      if (stack.deep) {
        const bottom = { ...parent, number: 3035, head: { ref: "bottom", sha: main.sha, repo } };
        parent.base = bottom.head;
        membership.pull_requests.unshift(bottom);
      }
      if (stack.stale) upper.base = { ...parent.head, sha: main.sha };
      if (stack.outside) parent.base = membership.base = { ...main, ref: "other" };
    }
    await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
    const output = path.join(dir, "output"), summary = path.join(dir, "summary");
    const env = { PATH: process.env.PATH, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: "o/r", GITHUB_TOKEN: "t",
      PR: "3037", SHA: sha, EVENT: "pull_request", RUN_ID: "90", RUN_ATTEMPT: "1", RUN_SHA: sha, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary };
    const plan = async () => {
      writeFileSync(output, "");
      await promisify(execFile)(process.execPath, [fileURLToPath(new URL("../mac-compile/pr.mjs", import.meta.url))], { cwd: dir, env, timeout: 30_000 });
      return readFileSync(output, "utf8");
    };
    if ((dispatch && dispatch !== "automatic") || (ready && !labels.includes("pictures"))) env.EVENT = "workflow_dispatch";
    if (diagnostic) env.DIAGNOSTIC_REASON = diagnostic;
    if (dispatch) {
      let error;
      try { await plan(); } catch (e) { error = e.stdout || e.message; }
      return { error, output: readFileSync(output, "utf8"), statuses, ciReads,
        summary: error ? "" : readFileSync(summary, "utf8") };
    }
    const initial = await plan();
    if (stack?.retarget || stack?.rewind || duplicate || ready) {
      previous = { id: 10, path: ".github/workflows/mac-compile-pr.yml", head_sha: sha,
        head_repository: repo, display_title: `mac pr #3037 @ ${sha}`, base: /^base=(.*)$/m.exec(initial)[1],
        captures: /^captures=true$/m.test(initial),
        status: "completed", conclusion: "success",
        event: env.EVENT, run_attempt: 1, created_at: "2026-12-30T01:00:00Z" };
      if (duplicate || ready) {
        env.EVENT = duplicate ? "workflow_dispatch" : "pull_request";
        upper.draft = Boolean(duplicate);
      } else if (stack.retarget) {
        parent.state = "closed";
        delete upper.stack;
        upper.base = main;
      } else {
        parent.head.sha = git("rev-parse", "HEAD~2");
      }
      env.RUN_ID = "91";
      return { initial, output: await plan(), base: upper.base.sha, summary: readFileSync(summary, "utf8") };
    }
    return { output: initial, summary: readFileSync(summary, "utf8") };
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const draftDispatch = { dispatch: "draft" };

test("#4219: a refusal fails plan before outputs and compile publication", async () => {
  for (const [linux, compile] of [
    ["running", "success"], ["failure", "failure"], ["missing"], ["unreadable"], ["jobs unreadable"],
    ["no cli"], ["retry"], ["wrong attempt"], ["racing"],
  ]) {
    const result = await runPlan({ ...draftDispatch, linux, compile, diagnostic: "  " });
    assert.match(result.error, /::error title=Mac pull request plan::Linux cli .*https:\/\/github.com\/o\/r\/actions\/.*re-run plan/, linux);
    if (linux === "running" || linux === "failure") assert.match(result.error, /runs\/20\/job\/30/);
    assert.equal(result.output, "");
    assert.deepEqual(result.statuses, compile ? [{ context: "mac-compile", state: compile }] : []);
  }
});

test("#4219: green cli admits a draft while CI runs, including the latest retry and a stack child", async () => {
  for (const options of [{}, { linux: "retry green" }, { stack: {} }]) {
    const result = await runPlan({ ...draftDispatch, ...options });
    assert.match(result.output, /^mac=true$/m);
    assert.equal(result.ciReads, 2);
  }
  const child = await runPlan({ ...draftDispatch, stack: {}, linux: "missing", labels: ["priority:P0"] });
  assert.match(child.error, /Linux cli .*missing/);
  assert.equal(child.output, "");
});

test("#4219: diagnosis records the reason, ready dispatch and automatic starts need no Linux read", async () => {
  for (const options of [{ diagnostic: "Check <native> crash" }, { dispatch: "ready" }, { dispatch: "automatic" }]) {
    const result = await runPlan({ ...draftDispatch, linux: "unreadable", ...options });
    assert.match(result.output, /^mac=true$/m);
    assert.equal(result.ciReads, 0);
    if (options.diagnostic) assert.match(result.summary, /Check &lt;native&gt; crash/);
  }
  const docs = await runPlan({ ...draftDispatch, file: "docs/a.md", linux: "unreadable" });
  assert.match(docs.output, /^mac=false$/m);
  assert.equal(docs.ciReads, 0);
});

test("#3393: only the upper layer's changes decide whether the plan asks for a Mac", async () => {
  const options = { stack: {} };
  const docs = await runPlan({ ...options, file: "docs/a.md" });
  assert.match(docs.output, /^mac=false$/m);
  const native = await runPlan(options);
  assert.match(native.output, /^mac=true$/m);
  assert.match(native.output, /^p0=true$/m, "a branch with the old workflow waits in no lane");
});

test("#4220: ready_for_review keeps the green build", async () => {
  for (const captures of [false, true]) {
    const labels = captures ? ["pictures"] : [];
    const { initial, output, summary } = await runPlan({ ready: true, labels });
    assert.match(initial, /^mac=true$/m);
    assert.ok(initial.includes(`captures=${captures}\n`));
    assert.match(output, /^mac=false$/m);
    assert.match(summary, /run 10 already did this job/);
  }
});

test("#4215: a duplicate draft dispatch takes no Mac after a capture attempt, even with unreadable Linux evidence", async () => {
  const { initial, output, summary } = await runPlan({ duplicate: true, linux: "unreadable", labels: ["pictures"] });
  assert.match(initial, /^captures=true$/m);
  assert.match(output, /^mac=false$/m);
  assert.match(summary, /run 10 already did this job/);
  assert.doesNotMatch(summary, /made and kept/);
});

for (const change of ["retarget", "rewind"]) {
  test(`#3393: a ${change} at the same head requires the wider plan after a successful stack build`, async () => {
    const { initial, output, base } = await runPlan({ stack: { [change]: true }, file: "desktop/native/Package.swift" });
    assert.match(initial, /^mac=true$/m);
    assert.doesNotMatch(initial, /TEOuterShadowPanelTests/);
    assert.match(output, /^mac=true$/m);
    assert.ok(output.includes(`base=${change === "retarget" ? "main" : "parent"}:${base}\n`));
    assert.match(output, /TEOuterShadowPanelTests/);
  });
}

test("#3393: a parent cannot exclude a changed test before its exclusion lands on main", async () => {
  const frozen = "app-integration:DockAccessibilityFrameTests/testHitTestAtAPaintedRowAnswersThatRow";
  const file = "desktop/native/ModelPlanAppIntegration/Tests/DockAccessibilityFrameTests.swift";
  const { output } = await runPlan({ stack: { frozen }, file });
  assert.match(output, /filter\tDockAccessibilityFrameTests\t/);
  assert.doesNotMatch(output, /testHitTestAtAPaintedRowAnswersThatRow/);
});

test("#3949: a third layer compares against its direct parent", async () => {
  const { output } = await runPlan({ file: "docs/a.md", stack: { deep: true } });
  assert.match(output, /^base=parent:[a-f0-9]{40}$/m);
  assert.match(output, /^mac=false$/m);
});

test("#3393: an unproven base stops the plan even for documentation", async () => {
  for (const [reason, expected] of [
    ["undeclared", /base is open PR #3036/],
    ["unreadable", /stack membership could not be established/],
    ["stale", /immediate base disagrees/],
    ["outside", /native stack must target main/],
    ["missing", /cannot prove this head contains current parent #3036/],
    ["diverged", /cannot prove this head contains current parent #3036/],
  ]) {
    await assert.rejects(runPlan({ file: "docs/a.md", stack: { [reason]: true } }), (error) => {
      assert.match(error.stdout, expected, reason);
      return true;
    });
  }
});

test("#3032: the workflow groups decide which waiting run a newer one replaces", () => {
  const desktop = topGroup("desktop.yml"), mac = topGroup("mac-compile-pr.yml");
  const context = pr(3032);
  context.github.ref_type = "branch";
  context.github.ref = "refs/pull/3032/merge";
  assert.deepEqual(desktop(context), { group: "public-desktop-pr-3032", cancel: true });

  // mac pr never cancels a running job; only the waiting run of the same pull request is replaced.
  const at = (action, more = {}, label) => ({ github: { event_name: "pull_request", run_id: 90, event: { action, label: label && { name: label }, pull_request: { number: 3032, draft: false, labels: [], ...more } } }, inputs: {} });
  const own = { group: "mac-pr-pr-3032", cancel: false }, none = { group: "mac-pr-none-90", cancel: false };
  const pictures = { draft: true, labels: [{ name: "pictures" }] };
  for (const action of ["opened", "synchronize", "reopened", "ready_for_review"]) assert.deepEqual(mac(at(action)), own, action);
  assert.deepEqual(mac(dispatch({ pr: "3032" })), own, "a hand start joins the pull request's group");
  assert.deepEqual(mac(at("synchronize", pictures)), own, "a draft with pictures");
  assert.deepEqual(mac(at("labeled", pictures, "pictures")), own);
  assert.deepEqual(mac(at("labeled", { ...pictures, draft: false }, "pictures")), own);
  assert.deepEqual(mac(at("labeled", { ...pictures, draft: false }, "hold")), none);
  // A run that will start no job must not replace the waiting real one.
  assert.deepEqual(mac(at("labeled", {}, "hold")), none);
  assert.deepEqual(mac(at("synchronize", { draft: true })), none);
  assert.deepEqual(mac(at("labeled", pictures, "hold")), none);

  // A hand compile on the compile Macs groups by head and never cancels.
  const sha = "a".repeat(40);
  assert.deepEqual(topGroup("mac-compile.yml")(dispatch({ pr: "3032", sha })), { group: "mac-compile-head-" + sha, cancel: false });
});
