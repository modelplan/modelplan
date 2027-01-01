// SPDX-License-Identifier: MIT
// #3032: the hosted Mac jobs of pull requests share twenty lanes: the four of the last digit and sixteen that only the plan gives out. The workflows' own group expressions are evaluated
// here as GitHub evaluates them.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { parseWorkflowYaml } from "../workflow-policy.mjs";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { jobLines, read } from "../mac-ci-routing.mjs";
import { LANE_READ_MS, MAC_PR_LANES, pickLane } from "../mac-compile/pr.mjs";
import { SCENE_DIR } from "../design-captures-plan.mjs";

// Lane 0-1 keeps the key of the former lane 0-3, so old and new workflow files share that place (docs/mac-ci.md).
const LANES = ["0-3", "0-3", "2-3", "2-3", "4-6", "4-6", "4-6", "7-9", "7-9", "7-9"].map((r) => "mac-pr-lane-" + r);
const JOBS = [["mac-compile-pr-job.yml", "build"], ["mac-compile-pr-job.yml", "pictures"], ["desktop.yml", "native-headless"], ["macos-updater-compile.yml", "compile"]];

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

function laneBlock(workflow, job) {
  const text = jobLines(workflow, job).join("\n");
  const m = /^    concurrency:\n      group: (\$\{\{ .+ \}\})\n      queue: max\n      cancel-in-progress: false$/m.exec(text);
  assert.ok(m, `${workflow} ${job}: a queue: max group without cancellation`);
  return m[1];
}

function topGroup(workflow) {
  const m = /^concurrency:\n  group: (.+)\n  cancel-in-progress: (.+)$/m.exec(read(".github/workflows/" + workflow));
  assert.ok(m, workflow + ": workflow-level concurrency");
  const fill = (text, context) => text.replace(/\$\{\{.+?\}\}/g, (e) => evaluate(e, context));
  return (context) => ({ group: fill(m[1], context), cancel: fill(m[2], context) === "true" });
}

const pr = (number, more = {}) => ({ github: { event_name: "pull_request", run_id: 90, run_attempt: "1", event: { pull_request: { number } } }, ...more });
const dispatch = (inputs, more = {}) => ({ github: { event_name: "workflow_dispatch", run_id: 90, run_attempt: "1", event: {} }, inputs, ...more });
const event = (event_name, run_id = 90) => ({ github: { event_name, run_id, run_attempt: "1", event: {} }, inputs: {} });
// The mac job's group when the plan gave these outputs.
const planned = (outputs, run_id = 90) => ({ github: { event_name: "pull_request", run_id, event: {} }, inputs: outputs });

test("#3032: each last digit of a pull request number has its lane in native-headless", () => {
  const headless = laneBlock("desktop.yml", "native-headless");
  const keys = new Set();
  for (let digit = 0; digit <= 9; digit++) {
    for (const number of [digit || 10, 3030 + digit]) {
      const lane = LANES[number % 10];
      assert.equal(evaluate(headless, pr(number)), lane, `native-headless #${number}`);
      assert.equal(evaluate(headless, dispatch({ pr: String(number) })), lane, `native-headless dispatch pr=${number}`);
      keys.add(evaluate(headless, pr(number)));
    }
  }
  assert.deepEqual([...keys].sort(), ["mac-pr-lane-0-3", "mac-pr-lane-2-3", "mac-pr-lane-4-6", "mac-pr-lane-7-9"]);
});

test("#3737: the updater compile of a pull request has the lane of its last digit; P0 and a hand start have none", () => {
  const updater = laneBlock("macos-updater-compile.yml", "compile");
  const labelled = (number, ...names) => ({ github: { event_name: "pull_request", run_id: 90, event: { pull_request: { number, labels: names.map((name) => ({ name })) } } } });
  for (let digit = 0; digit <= 9; digit++) {
    for (const number of [digit || 10, 3030 + digit]) {
      assert.equal(evaluate(updater, labelled(number, "priority:P1")), LANES[digit], `#${number}`);
      assert.equal(evaluate(updater, labelled(number, "priority:P0")), "mac-outside-lanes-updater-90", `P0 #${number}`);
    }
  }
  assert.equal(evaluate(updater, dispatch({})), "mac-outside-lanes-updater-90");
});

test("#3032: merge groups, pushes, schedules, the train, main dispatches and the owner pool stay outside the lanes", () => {
  const headless = laneBlock("desktop.yml", "native-headless");
  const own = (context) => {
    const group = evaluate(headless, context);
    assert.equal(group, "mac-outside-lanes-headless-" + context.github.run_id);
    return group;
  };
  // ci.yml calls desktop.yml for a merge group, and train.yml calls it on a push or a dispatch of main, both without pr.
  for (const name of ["merge_group", "push", "schedule"]) own(event(name));
  own(dispatch({ pr: "" }));
  assert.notEqual(own(event("merge_group", 91)), own(event("merge_group", 92)), "a merge group never waits for another");
  const picked = (attempt) => ({ "nongui-pool": { outputs: { pool: "owner", attempt } } });
  own(pr(3032, { needs: picked("1") }));
  // A selection from an earlier attempt runs hosted (trusted-mac.yml), so it takes the lane.
  assert.equal(evaluate(headless, pr(3032, { needs: picked("0") })), LANES[2]);
  assert.equal(evaluate(headless, pr(3032, { needs: { "nongui-pool": { outputs: { pool: "hosted", attempt: "1" } } } })), LANES[2]);
});

test("#3032, #3163: a priority:P0 pull request takes a free Mac and waits in no lane, whatever lane is given", () => {
  const mac = laneBlock("mac-compile-pr-job.yml", "build");
  const pictures = laneBlock("mac-compile-pr-job.yml", "pictures");
  for (const lane of ["", ...MAC_PR_LANES]) {
    assert.equal(evaluate(pictures, planned({ p0: "true", picture_lane: lane })), "mac-outside-lanes-pictures-90");
    assert.equal(evaluate(pictures, planned({ p0: "false", picture_lane: lane })), lane || "mac-pr-lane-extra-1");
    assert.equal(evaluate(mac, planned({ pr: "3030", p0: "true", lane })), "mac-outside-lanes-pr-90", lane);
    assert.equal(evaluate(mac, planned({ pr: "3030", p0: "false", lane })), lane || "mac-pr-lane-7-9", lane);
  }
});

test("#4098: the first run with main's old planner uses two distinct lanes", () => {
  const build = laneBlock("mac-compile-pr-job.yml", "build");
  const pictures = laneBlock("mac-compile-pr-job.yml", "pictures");
  for (const lane of MAC_PR_LANES) {
    const context = planned({ lane, p0: "false", picture_lane: "" });
    const second = evaluate(pictures, context);
    assert.ok(MAC_PR_LANES.includes(second));
    assert.notEqual(evaluate(build, context), second);
  }
});

test("#3163: the mac job waits in the lane the plan read, whatever the last digit is", () => {
  const mac = laneBlock("mac-compile-pr-job.yml", "build");
  assert.match(jobLines("mac-compile-pr.yml", "plan").join("\n"), /^      lane: \$\{\{ steps\.plan\.outputs\.lane \}\}$/m);
  for (let digit = 0; digit <= 9; digit++)
    for (const lane of MAC_PR_LANES) assert.equal(evaluate(mac, planned({ pr: String(3030 + digit), p0: "false", lane })), lane, `#${3030 + digit} ${lane}`);
});

test("#3163: an empty or unknown lane takes the last lane, never a group of its own making", () => {
  const mac = laneBlock("mac-compile-pr-job.yml", "build");
  // Empty is what a plan from main's scripts gives before this change is there.
  for (const lane of [undefined, "", "mac-pr-lane-9-9", "mac-pr-lane", "mac-outside-lanes-pr-1", "[]"])
    assert.equal(evaluate(mac, planned({ pr: "3030", p0: "false", lane })), "mac-pr-lane-7-9", String(lane));
});

const BUSY = 9;
// One answer of GitHub per lane, in the order of MAC_PR_LANES: a count, or an HTTP status that is not 200.
const answers = (...given) => async (url) => {
  const lane = MAC_PR_LANES.findIndex((name) => url === `https://api.github.com/repos/o/r/actions/concurrency_groups/${name}`);
  assert.notEqual(lane, -1, url);
  // A case names the lanes it is about; the further ones are busy.
  const entry = given[lane] ?? BUSY;
  const { status = 200, body } = typeof entry === "number" ? { body: group(entry) } : entry;
  return new Response(JSON.stringify(body ?? { message: "Not Found" }), { status });
};
// Invented, in the shape of the published API description.
const group = (count) => ({ group_name: "g", group_url: "https://api.github.com/g", total_count: count,
  group_members: Array.from({ length: count }, (_, i) => ({ run_id: i + 1, status: i ? "pending" : "in_progress" })) });
const gone = { status: 404 };
const pick = async (given, { number = 3030, runNumber = 0, ...more } = {}) =>
  (await pickLane({ number, runNumber, repo: "o/r", token: "t", fetch: answers(...given), ...more })).lane;

test("#3163, #4227: the twenty lanes are those of the workflow", () => {
  assert.deepEqual(MAC_PR_LANES.slice(0, 4), [...new Set(LANES)]);
  assert.equal(new Set(MAC_PR_LANES).size, 20);
  assert.match(laneBlock("mac-compile-pr-job.yml", "build"), new RegExp(JSON.stringify(MAC_PR_LANES).replace(/[[\]]/g, "\\$&")));
});

test("#3163: the empty lane is chosen", async () => {
  for (let runNumber = 0; runNumber < 8; runNumber++) {
    assert.equal(await pick([2, 1, 0, 3], { runNumber }), "mac-pr-lane-4-6");
    assert.equal(await pick([2, 1, 3, 1], { runNumber }), ["mac-pr-lane-2-3", "mac-pr-lane-7-9"][runNumber % 2], "none empty: the shortest");
  }
});

test("#3163: a busy digit lane with two empty ones takes an empty one", async () => {
  // #3037 ends in 7: by its digit it would wait behind the busy lane 7-9.
  const busy = [1, gone, gone, 4];
  assert.equal(await pick(busy, { number: 3037, runNumber: 10 }), "mac-pr-lane-2-3");
  assert.equal(await pick(busy, { number: 3037, runNumber: 11 }), "mac-pr-lane-4-6");
});

test("#4227: with the four digit lanes busy a further lane is taken, and twenty runs find twenty lanes", async () => {
  assert.equal(await pick([1, 1, 1, 1, 1, gone], { number: 3037 }), "mac-pr-lane-extra-2");
  const held = MAC_PR_LANES.map(() => 0);
  for (let runNumber = 0; runNumber < 20; runNumber++) held[MAC_PR_LANES.indexOf(await pick(held, { runNumber }))]++;
  assert.deepEqual(held, MAC_PR_LANES.map(() => 1));
});

test("#3163: lanes that tie are shared by the run number", async () => {
  for (let runNumber = 40; runNumber < 48; runNumber++) assert.equal(await pick([0, 0, 0, 0], { runNumber }), MAC_PR_LANES[runNumber % 4]);
  // The environment gives the run number as a string.
  assert.equal(await pick([1, 0, 0, 0], { runNumber: "41" }), "mac-pr-lane-7-9");
});

test("#3163: 404 is an empty lane, not a failed read", async () => {
  assert.equal(await pick([1, 1, gone, 1], { number: 3037 }), "mac-pr-lane-4-6");
  for (let runNumber = 0; runNumber < 4; runNumber++) assert.equal(await pick([gone, gone, gone, gone], { runNumber }), MAC_PR_LANES[runNumber]);
});

test("#3163: when any lane cannot be read, the last digit decides as before", async () => {
  const bad = [{ status: 403 }, { status: 422 }, { status: 500 }, { body: {} }, { body: { total_count: "0" } }, { body: { total_count: -1 } }, { body: null, status: 200 }];
  for (const answer of bad) {
    // The other lanes are empty, so a pick from the three that were read would differ.
    for (let digit = 0; digit <= 9; digit++) assert.equal(await pick([answer, 0, 0, 0], { number: 3030 + digit, runNumber: 1 }), LANES[digit], JSON.stringify(answer));
  }
  for (const fetch of [async () => { throw new TypeError("fetch failed"); }, async () => new Response("<html>", { status: 200 })]) {
    const { lane, why } = await pickLane({ number: "3037", runNumber: "1", repo: "o/r", token: "t", fetch });
    assert.equal(lane, "mac-pr-lane-7-9");
    assert.match(why, /^by the last digit, a lane could not be read: /);
  }
});

test("#3163: a read that does not answer is given up after 5 s", async () => {
  assert.equal(LANE_READ_MS, 5000);
  const silent = (url, { signal }) => new Promise((ok, no) => {
    const held = setTimeout(ok, 60_000, new Response("{}"));
    signal.addEventListener("abort", () => { clearTimeout(held); no(signal.reason); });
  });
  const { lane, why } = await pickLane({ number: 3032, runNumber: 1, repo: "o/r", token: "t", fetch: silent, timeout: 20 });
  assert.equal(lane, "mac-pr-lane-2-3");
  assert.match(why, /timeout/i);
});

// The plan itself, run as the workflow runs it, against an invented GitHub and a temporary repository.
async function runPlan({ lanes, labels = [], file = "desktop/native/ModelPlanSettings/Sources/A.swift", stack, duplicate, ready,
  linux = "success", dispatch, diagnostic, compile, scenes, nextScenes, evidence }) {
  const dir = mkdtempSync(path.join(tmpdir(), "mac-lane-"));
  const asked = [];
  let upper, parent, membership, previous;
  const statuses = compile ? [{ context: "mac-compile", state: compile }] : [];
  let ciReads = 0;
  const server = createServer((req, res) => {
    const send = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const lane = /^\/repos\/o\/r\/actions\/concurrency_groups\/(.+)$/.exec(req.url)?.[1];
    if (lane) { asked.push(lane); const at = MAC_PR_LANES.indexOf(lane), count = at < lanes.length ? lanes[at] : BUSY; return count === null ? send(500, {}) : count ? send(200, group(count)) : send(404, {}); }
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
      steps: [`Mac comparison base ${previous.base}`, "Build"].map(name => ({ name, conclusion: "success" })),
    }, {
      name: "mac / pictures", run_id: 10, head_sha: previous.head_sha, run_attempt: 1,
      completed_at: "2026-12-30T01:20:00Z", status: "completed", conclusion: previous.captures ? "success" : "skipped",
      steps: [`Mac comparison base ${previous.base}`,
        ...(previous.captures ? ["Say what the captures gave", previous.evidence].filter(Boolean) : [])
      ].map(name => ({ name, conclusion: "success" })).concat(previous.captures
        ? [{ name: "Capture the declared scenarios", conclusion: "failure" }] : []),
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
      if (scenes) upper.body = `Design-captures: ${scenes}`;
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
      PR: "3037", SHA: sha, EVENT: "pull_request", RUN_ID: "90", RUN_ATTEMPT: "1", RUN_SHA: sha, GITHUB_RUN_NUMBER: "7", GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary };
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
      return { error, output: readFileSync(output, "utf8"), asked, statuses, ciReads,
        summary: error ? "" : readFileSync(summary, "utf8") };
    }
    const initial = await plan();
    if (stack?.retarget || stack?.rewind || duplicate || ready) {
      previous = { id: 10, path: ".github/workflows/mac-compile-pr.yml", head_sha: sha,
        head_repository: repo, display_title: `mac pr #3037 @ ${sha}`, base: /^base=(.*)$/m.exec(initial)[1],
        captures: /^captures=true$/m.test(initial),
        evidence: evidence ?? "Requested scenes: " + (scenes ?? "settings-general"),
        status: "completed", conclusion: "success",
        event: env.EVENT, run_attempt: 1, created_at: "2026-12-30T01:00:00Z" };
      if (duplicate || ready) {
        env.EVENT = duplicate ? "workflow_dispatch" : "pull_request";
        upper.draft = Boolean(duplicate);
        if (nextScenes === "") upper.body = "Visual-change: settings";
        else if (nextScenes) upper.body = `Design-captures: ${nextScenes}`;
        asked.length = 0;
      } else if (stack.retarget) {
        parent.state = "closed";
        delete upper.stack;
        upper.base = main;
      } else {
        parent.head.sha = git("rev-parse", "HEAD~2");
      }
      env.RUN_ID = "91";
      return { initial, output: await plan(), base: upper.base.sha, summary: readFileSync(summary, "utf8"), asked };
    }
    return { output: initial, summary: readFileSync(summary, "utf8"), asked };
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const draftDispatch = { lanes: [0, 0, 0, 0], dispatch: "draft" };

test("#4219: a refusal fails plan before outputs, lanes and compile publication", async () => {
  for (const [linux, compile] of [
    ["running", "success"], ["failure", "failure"], ["missing"], ["unreadable"], ["jobs unreadable"],
    ["no cli"], ["retry"], ["wrong attempt"], ["racing"],
  ]) {
    const result = await runPlan({ ...draftDispatch, linux, compile, diagnostic: "  " });
    assert.match(result.error, /::error title=Mac pull request plan::Linux cli .*https:\/\/github.com\/o\/r\/actions\/.*re-run plan/, linux);
    if (linux === "running" || linux === "failure") assert.match(result.error, /runs\/20\/job\/30/);
    assert.equal(result.output, "");
    assert.deepEqual(result.asked, []);
    assert.deepEqual(result.statuses, compile ? [{ context: "mac-compile", state: compile }] : []);
  }
});

test("#4219: green cli admits a draft while CI runs, including the latest retry and a stack child", async () => {
  for (const options of [{}, { linux: "retry green" }, { stack: {} }]) {
    const result = await runPlan({ ...draftDispatch, ...options });
    assert.match(result.output, /^mac=true$/m);
    assert.equal(result.ciReads, 2);
    assert.deepEqual(result.asked.sort(), [...MAC_PR_LANES].sort());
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
  const options = { stack: {}, lanes: [0, 0, 0, 0] };
  const docs = await runPlan({ ...options, file: "docs/a.md" });
  assert.match(docs.output, /^mac=false$/m);
  assert.deepEqual(docs.asked, []);
  const native = await runPlan(options);
  assert.match(native.output, /^mac=true$/m);
});

test("#4220: ready_for_review keeps the green build and takes no lane", async () => {
  for (const captures of [false, true]) {
    const labels = captures ? ["pictures"] : [];
    const { initial, output, summary, asked } = await runPlan({ ready: true, labels, lanes: [0, 0, 0, 0] });
    assert.match(initial, /^mac=true$/m);
    assert.ok(initial.includes(`captures=${captures}\n`));
    const lane = /^lane=(.*)$/m.exec(initial)[1];
    const pictureLane = /^picture_lane=(.*)$/m.exec(initial)[1];
    assert.equal(Boolean(pictureLane), captures);
    if (captures) assert.notEqual(lane, pictureLane);
    assert.match(output, /^mac=false$/m);
    assert.match(output, /^lane=$/m);
    assert.deepEqual(asked, []);
    assert.match(summary, /run 10 already did this job/);
  }
});

test("#4098 B4: ready after a body edit reports the missing declaration without another Mac", async () => {
  const { initial, output, asked } = await runPlan({ ready: true, nextScenes: "", lanes: [0, 0, 0, 0] });
  assert.match(initial, /^missing_declaration=false$/m);
  assert.match(output, /^mac=false$/m);
  assert.match(output, /^captures=false$/m);
  assert.match(output, /^missing_declaration=true$/m);
  assert.deepEqual(asked, []);
  const report = parseWorkflowYaml(read(".github/workflows/mac-compile-pr.yml")).doc.jobs.captures;
  const needs = { plan: { outputs: { captures: "false", missing_declaration: "true" } }, mac: { result: "skipped", outputs: {} } };
  assert.equal(evaluate(report.if.replace("cancelled()", "false"), { needs }), true);
  const result = spawnSync("bash", ["-c", report.steps[0].run], { encoding: "utf8", env: { MISSING: "true" } });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /no Design-captures line/);
  assert.equal(report["continue-on-error"], true);
});

test("#4472: ready reuses only a run that was asked for every declared scene", async () => {
  const steps = jobLines("mac-compile-pr-job.yml", "pictures").join("\n");
  assert.ok(steps.includes("Requested scenes: ${{ steps.captures.outputs.plan && join(fromJSON(steps.captures.outputs.plan).scenarios.*.id, ',') }}"));
  const first = "settings-general";
  const both = first + ",2417-settings-alerts";
  for (const [scenes, nextScenes, evidence, rebuild] of [
    [first, both, "Requested scenes: settings-general", true],
    [both, "2417-settings-alerts, settings-general", "Requested scenes: " + both, false],
    [both, first, "Requested scenes: " + both, false],
    [first, first, "", true],
    [first, first, "Requested scenes: settings-general,?", true],
  ]) {
    const { output } = await runPlan({ ready: true, labels: ["pictures"], lanes: [0, 0, 0, 0], scenes, nextScenes, evidence });
    assert.match(output, new RegExp(`^mac=${rebuild}$`, "m"));
    assert.match(output, new RegExp(`^captures=${rebuild}$`, "m"), `${scenes} to ${nextScenes} with ${evidence}`);
  }
});

test("#4472: a duplicate dispatch needs the extra scene even after a failed attempt", async () => {
  const { output } = await runPlan({ duplicate: true, labels: ["pictures"], lanes: [0, 0, 0, 0],
    nextScenes: "settings-general,2417-settings-alerts" });
  assert.match(output, /^captures=true$/m);
});

test("#4215: a duplicate draft dispatch takes no Mac lane after a capture attempt, even with unreadable Linux evidence", async () => {
  const { initial, output, summary, asked } = await runPlan({ duplicate: true, linux: "unreadable", labels: ["pictures"], lanes: [0, 0, 0, 0] });
  assert.match(initial, /^captures=true$/m);
  assert.match(output, /^mac=false$/m);
  assert.deepEqual(asked, []);
  assert.match(summary, /run 10 already did this job/);
  assert.doesNotMatch(summary, /made and kept/);
});

for (const change of ["retarget", "rewind"]) {
  test(`#3393: a ${change} at the same head requires the wider plan after a successful stack build`, async () => {
    const { initial, output, base } = await runPlan({ stack: { [change]: true }, file: "desktop/native/Package.swift", lanes: [0, 0, 0, 0] });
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
  const { output } = await runPlan({ stack: { frozen }, file, lanes: [0, 0, 0, 0] });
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

test("#3163: the plan gives out the lane it read, and does not fail when it cannot read one", async () => {
  const free = await runPlan({ lanes: [1, 1, 0, 2] });
  assert.match(free.output, /^mac=true$/m);
  assert.match(free.output, /^lane=mac-pr-lane-4-6$/m);
  assert.deepEqual([...free.asked].sort(), [...MAC_PR_LANES].sort(), "each lane once");
  assert.match(free.summary, /^Lane: mac-pr-lane-4-6 \(entries: .*mac-pr-lane-7-9 2, .*\)\.$/m);
  const failed = await runPlan({ lanes: [0, 0, null, 0] });
  assert.match(failed.output, /^lane=mac-pr-lane-7-9$/m);
  assert.match(failed.summary, /by the last digit, a lane could not be read: mac-pr-lane-4-6: HTTP 500/);
});

test("#3163: the plan reads no lane for a priority:P0 pull request or without a Mac job", async () => {
  for (const more of [{ labels: ["priority:P0"] }, { file: "docs/a.md" }]) {
    const { output, asked } = await runPlan({ lanes: [0, 0, 0, 0], ...more });
    assert.match(output, /^lane=$/m, JSON.stringify(more));
    assert.deepEqual(asked, [], JSON.stringify(more));
  }
});

test("#3032, #3737: only those four jobs use a lane", () => {
  const dir = new URL("../../.github/workflows/", import.meta.url);
  const users = readdirSync(dir).filter((f) => read(".github/workflows/" + f).includes("mac-pr-lane-")).sort();
  assert.deepEqual(users, [...new Set(JOBS.map(([w]) => w))].sort());
  for (const workflow of users) {
    const names = JOBS.filter(([w]) => w === workflow).map(([, name]) => name);
    const inJob = names.flatMap(name => jobLines(workflow, name)).join("\n").split("mac-pr-lane-").length;
    assert.equal(read(".github/workflows/" + workflow).split("mac-pr-lane-").length, inJob, `${workflow}: only ${names}`);
  }
});

test("#3032: a lane cancels nothing; the workflow groups decide which waiting run a newer one replaces", () => {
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
