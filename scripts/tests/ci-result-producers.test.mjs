// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { evaluatePr, feed, parseDesignConf, PENDING, SUCCESS } from "../merge-gates/rules.mjs";
import { finalVerdict } from "../ci-ok/final.mjs";

const producers = {
  ".github/workflows/ci.yml": "ci result",
  ".github/workflows/repo-checks.yml": "repo-checks result",
  ".github/workflows/official-visuals.yml": "official-visuals result",
  ".github/workflows/transport-fuzz.yml": "transport-fuzz result",
  ".github/workflows/u11-cockpit.yml": "u11-cockpit result",
  ".github/workflows/u11a-aggregate.yml": "u11a-aggregate result",
  ".github/workflows/u14-harness.yml": "u14-harness result",
  ".github/workflows/desktop.yml": "desktop result",
  ".github/workflows/u10-candidate.yml": "u10-candidate result",
  ".github/workflows/u14-engine-drive.yml": "u14-engine-drive result",
  ".github/workflows/u4-swift-wire.yml": "u4-swift-wire result",
  ".github/workflows/u4b-engine-client.yml": "u4b-engine-client result",
  ".github/workflows/u6-engine-store-core.yml": "u6-engine-store-core result"
};

const root = new URL("../..", import.meta.url).pathname;
const wfDir = join(root, ".github/workflows");
const onBlock = (text) => /^on:\n((?:[ #].*\n|\n)+)/m.exec(text)?.[1] ?? "";
const wfText = (f) => readFileSync(join(wfDir, f), "utf8");
// A job block of a workflow: from "  <id>:" to the next job.
const jobBlock = (text, id) => new RegExp("^  " + id.replace(/[-]/g, "\\-") + ":\\n((?: {4}.*\\n|\\s*\\n|#.*\\n| {2}#.*\\n)+?)(?=^  [a-z][\\w-]*:|(?![\\s\\S]))", "m").exec(text)?.[1] ?? null;
const needsOf = (block) => (/^ {4}needs: \[([^\]]*)\]/m.exec(block)?.[1] ?? /^ {4}needs: (\S+)/m.exec(block)?.[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const expectOf = (block) => { const m = /EXPECT: >-\n((?: {12}.*\n)+)/.exec(block); return m ? m[1].split("\n").map((l) => l.trim()).join(" ").trim() : null; };
// The GitHub expression subset the EXPECT values use,
// evaluated with the language's value semantics (&& and || return an operand).
function ghExpr(src, ctx) {
  const js = src.replace(/'((?:[^']|'')*)'|(needs\.[\w-]+\.(?:outputs\.[\w-]+|result)|inputs\.\w+|github\.event_name|github\.event\.[\w.]+|github\.repository)|(==|!=)/g, (m, s, id, op) =>
    s !== undefined ? JSON.stringify(s.replace(/''/g, "'")) : id ? "ctx(" + JSON.stringify(id) + ")" : op + "=");
  return new Function("ctx", "return (" + js + ");")((k) => ctx[k] ?? "");
}
// The EXPECT JSON of a workflow's result job, for an event and the scope job's outputs.
function expectFor(text, event, outputs = {}, job = "result") {
  const raw = expectOf(jobBlock(text, job));
  const ctx = { "github.event_name": event };
  for (const [k, v] of Object.entries(outputs)) ctx[k] = v;
  return JSON.parse(raw.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, e) => String(ghExpr(e, ctx))));
}

test("D2357: each required result has its own context and runs with explicit needs on both admission events", () => {
  const names = Object.values(producers);
  const files = Object.keys(producers);
  assert.equal(files.length, 13);
  assert.equal(names.length, new Set(names).size);
  for (const [path, name] of Object.entries(producers)) {
    const file = path.split("/").pop();
    const text = wfText(file);
    const on = onBlock(text);
    assert.match(on, /^ {2}pull_request:\n(?: {4}.*\n)*/m, file);
    // #2312: a group starts ci.yml only, which calls every other family with the shared scope decision.
    if (file === "ci.yml") assert.match(on, /^ {2}merge_group:\n    types: \[checks_requested\]/m, file);
    else {
      assert.doesNotMatch(on, /^ {2}merge_group:/m, file);
      assert.match(on, /^ {2}workflow_call:\n    inputs:\n      queue_run:\n/m, file);
    }
    for (const event of ["pull_request", "merge_group"]) {
      const eventBlock = new RegExp(`^  ${event}:\\n((?: {4}.*\\n)*)`, "m").exec(on)?.[1] ?? "";
      assert.doesNotMatch(eventBlock, /paths(?:-ignore)?:/, `${file} ${event}`);
    }
    const result = jobBlock(text, "result");
    assert.ok(result, file);
    const heavy = !["ci.yml", "repo-checks.yml"].includes(file);
    // #3198: these two report their result on a draft as on a ready pull request.
    const onDrafts = ["u10-candidate.yml", "u11-cockpit.yml"].includes(file);
    if (heavy) {
      // GitHub does not evaluate dynamic job names when the job is skipped.
      assert.equal(/^    name: (.*)$/m.exec(result)?.[1], name, file);
    } else {
      const nameExpression = /^    name: \$\{\{ (.*) \}\}$/m.exec(result)?.[1];
      assert.ok(nameExpression, file);
      for (const event of ["pull_request", "merge_group"]) {
        assert.equal(ghExpr(nameExpression, { "github.event_name": event }), name, file);
      }
      for (const event of ["push", "workflow_dispatch", "workflow_call", "schedule"]) {
        assert.equal(ghExpr(nameExpression, { "github.event_name": event }), name + " (non-admission)", file);
      }
    }
    assert.equal([...result.matchAll(/uses: actions\/checkout@/g)].length, 1, file);
    assert.match(result, /^ {10}ref: \$\{\{ github\.event\.repository\.default_branch \}\}$/m, file);
    assert.match(result, /^ {10}persist-credentials: false$/m, file);
    assert.match(result, /^ {10}sparse-checkout: scripts\/ci-ok$/m, file);
    const condition = /^    if: \$\{\{ (.*) \}\}$/m.exec(result)?.[1];
    assert.ok(condition, file);
    for (const [event, draft, enabled] of [
      ["pull_request", true, !heavy || onDrafts], ["pull_request", false, true], ["merge_group", false, true],
      ...["push", "workflow_dispatch", "workflow_call", "schedule"].map((event) => [event, false, false]),
    ]) {
      assert.equal(!!ghExpr(condition.replace("always()", "true"), {
        "github.event_name": event, "github.event.pull_request.draft": draft,
      }), enabled, file);
      if (file !== "ci.yml") assert.equal(!!ghExpr(condition.replace("always()", "true"), {
        "github.event_name": event, "github.event.pull_request.draft": draft, "inputs.queue_run": "false",
      }), false, `${file}: ci.yml judges a shared group, not a second result job`);
    }
    const stepGuards = [...result.matchAll(/^ {8}if: .*$/gm)].map(([line]) => line.trim());
    assert.deepEqual(stepGuards, file === "ci.yml"
      ? ["if: ${{ github.event_name == 'pull_request' && github.event.pull_request.draft }}"]
      : [], file);
    assert.match(result, /NEEDS: \$\{\{ toJSON\(needs\) \}\}/, file);
    assert.match(result, /run: node scripts\/ci-ok\/final\.mjs/, file);
    for (const event of ["pull_request", "merge_group"]) {
      const outs = (value) => ({
        "needs.checks.outputs.current": value,
        "needs.queue-scope.outputs.run": value,
        "needs.queue-scope.outputs.visual": value,
        "needs.shared-queue-scope.outputs.ci-run": value,
      });
      const inScope = expectFor(text, event, outs("true"));
      assert.deepEqual(Object.keys(inScope).sort(), needsOf(result).sort(), file);
      const good = Object.fromEntries(Object.entries(inScope).map(([job, result]) => [job, { result }]));
      assert.ok(finalVerdict(good, inScope).ok, `${file} ${event}`);
      for (const [job, wanted] of Object.entries(inScope)) {
        for (const result of ["failure", "cancelled", ...(wanted === "success" ? ["skipped"] : [])]) {
          assert.equal(finalVerdict({ ...good, [job]: { result } }, inScope).ok, false, `${file} ${event} ${job} ${result}`);
        }
      }
      if ("queue-scope" in inScope) {
        const out = expectFor(text, event, outs("false"));
        const noTests = Object.fromEntries(Object.keys(out).map((job) => [job, { result: job === "queue-scope" ? "success" : "skipped" }]));
        assert.ok(finalVerdict(noTests, out).ok, `${file} ${event} out of scope`);
        assert.equal(finalVerdict(noTests, expectFor(text, event)).ok, false, `${file} ${event} missing scope`);
      }
    }
    if (file === "u11-cockpit.yml") {
      const draft = expectFor(text, "pull_request", {
        "github.event.pull_request.draft": true,
        "needs.queue-scope.outputs.run": "false",
        "needs.queue-scope.outputs.visual": "true",
      });
      assert.deepEqual(draft, { "queue-scope": "success", "webkit-shard": "skipped", webkit: "skipped", visual: "success" });
      const results = Object.fromEntries(Object.entries(draft).map(([job, result]) => [job, { result }]));
      assert.ok(finalVerdict(results, draft).ok);
      const ready = expectFor(text, "pull_request", {
        "needs.queue-scope.outputs.run": "true", "needs.queue-scope.outputs.visual": "true",
      });
      assert.equal(finalVerdict(results, ready).ok, false);
    } else if (onDrafts) {
      for (const value of ["true", "false"]) {
        const outs = { "needs.queue-scope.outputs.run": value, "needs.queue-scope.outputs.visual": value };
        const draft = expectFor(text, "pull_request", { ...outs, "github.event.pull_request.draft": true });
        assert.deepEqual(draft, expectFor(text, "pull_request", outs), `${file}: a draft is judged like a ready pull request`);
      }
    } else if (heavy) {
      const draft = expectFor(text, "pull_request", { "github.event.pull_request.draft": true });
      assert.deepEqual(Object.values(draft), Object.keys(draft).map(() => "skipped"), file);
      const skipped = Object.fromEntries(Object.keys(draft).map((job) => [job, { result: "skipped" }]));
      assert.ok(finalVerdict(skipped, draft).ok, file);
      for (const job of Object.keys(draft)) {
        for (const result of ["failure", "cancelled", "success"]) {
          assert.equal(finalVerdict({ ...skipped, [job]: { result } }, draft).ok, false, file);
        }
      }
    }
    assert.doesNotMatch(text, /head_result_green|scope: PR head results reused/, file);
  }
});

test("#3535: successful U11 draft evidence cannot admit a ready PR at the same head", () => {
  const path = ".github/workflows/u11-cockpit.yml";
  const title = /^run-name: "\$\{\{ (.*) \}\}"$/m.exec(wfText("u11-cockpit.yml"))[1];
  const sha = "a".repeat(40);
  const repo = { full_name: "modelplan/modelplan" };
  const pr = {
    number: 7, state: "open", draft: false, user: { login: "guanbear", id: 11829005 },
    head: { sha, ref: "feature", repo }, base: { ref: "main", repo },
  };
  const run = (path, id, draft) => ({
    path, id, workflow_id: path, head_sha: sha, head_repository: repo, head_branch: pr.head.ref,
    event: "pull_request", pull_requests: [{ number: pr.number }], status: "completed", conclusion: "success",
    display_title: path === ".github/workflows/ci.yml" ? "CI" : ghExpr(title, { "github.event_name": "pull_request", "github.event.pull_request.draft": draft }),
  });
  const decide = (...runs) => evaluatePr({
    pr, files: [{ filename: path }], runs: [run(".github/workflows/ci.yml", 1, false), ...runs],
    items: feed([{ user: pr.user, body: `VERDICT: merge @ ${sha} (macrev)`, created_at: "2026-12-26T08:00:00Z" }]),
    statuses: [], conf: parseDesignConf(readFileSync(join(root, "scripts/merge-gates/design-paths.conf"), "utf8")),
  });
  const draft = run(path, 2, true);
  const ready = run(path, 3, false);
  const pending = decide(draft);
  assert.equal(pending.state, PENDING);
  assert.match(pending.why, /waiting for ready-only CI: u11-cockpit result/);
  assert.equal(decide(draft, { ...ready, status: "queued", conclusion: null }).state, PENDING);
  assert.equal(decide(draft, ready).state, SUCCESS);
});

test("ci result accepts draft proof only on the ready transition and requires ready-only scope", () => {
  const text = wfText("ci.yml");
  const repo = { "github.event.pull_request.head.repo.full_name": "modelplan/modelplan", "github.repository": "modelplan/modelplan" };
  const transition = { ...repo, "github.event.action": "ready_for_review" };
  const proof = { "needs.queue-reuse.outputs.draft-reuse": "true" };
  const draft = expectFor(text, "pull_request", { "github.event.pull_request.draft": true });
  const ready = expectFor(text, "pull_request", transition);
  const reuse = expectFor(text, "pull_request", { ...transition, ...proof });
  const sync = expectFor(text, "pull_request", { ...repo, "github.event.action": "synchronize", ...proof });
  const fork = expectFor(text, "pull_request", { ...transition, "github.event.pull_request.head.repo.full_name": "other/modelplan" });
  const group = expectFor(text, "merge_group", { "needs.shared-queue-scope.outputs.ci-run": "true", ...proof });
  const unreadable = expectFor(text, "merge_group", proof);

  for (const event of [draft, ready, reuse, sync, fork]) assert.equal(event["shared-queue-scope"], "skipped");
  assert.equal(group["shared-queue-scope"], "success");
  assert.equal(group["queue-reuse"], "skipped");
  assert.equal(draft["queue-reuse"], "skipped");
  assert.equal(ready["queue-reuse"], "success");
  assert.equal(reuse["queue-reuse"], "success");
  assert.equal(sync["queue-reuse"], "skipped");
  assert.equal(fork["queue-reuse"], "skipped");
  for (const job of ["cli", "codex", "checks"]) {
    assert.equal(draft[job], "success");
    assert.equal(ready[job], "success");
    assert.equal(reuse[job], "skipped");
    assert.equal(sync[job], "success");
    assert.equal(fork[job], "success");
    assert.equal(group[job], "success");
    assert.equal(unreadable[job], "unreadable");
  }
  const needs = Object.fromEntries(Object.entries(reuse).map(([job, result]) => [job, { result }]));
  assert.equal(finalVerdict(needs, reuse).ok, true);
  needs["queue-reuse"].result = "cancelled";
  assert.equal(finalVerdict(needs, reuse).ok, false);
});

test("#2312: ci.yml reports each family's required result in a merge group and judges the family's own jobs", () => {
  const ci = wfText("ci.yml");
  for (const [path, name] of Object.entries(producers)) {
    const family = path.split("/").pop().replace(/\.yml$/, "");
    if (family === "ci") continue;
    const text = wfText(`${family}.yml`), result = jobBlock(ci, `${family}-result`);
    assert.ok(result, family);
    const nameExpression = /^    name: \$\{\{ (.*) \}\}$/m.exec(result)[1];
    assert.equal(ghExpr(nameExpression, { "github.event_name": "merge_group" }), name);
    const condition = /^    if: \$\{\{ (.*) \}\}$/m.exec(result)[1];
    for (const event of ["pull_request", "push", "workflow_dispatch", "merge_group"]) {
      assert.equal(ghExpr(condition.replace("always()", "true"), { "github.event_name": event }), event === "merge_group", `${family} ${event}`);
      if (event !== "merge_group") assert.equal(ghExpr(nameExpression, { "github.event_name": event }), `${name} (non-admission)`);
    }
    assert.match(condition, /^always\(\) && /, family);
    assert.deepEqual(needsOf(result), ["shared-queue-scope", family]);
    assert.match(result, /^ {10}ref: \$\{\{ github\.event\.repository\.default_branch \}\}$/m, family);
    assert.match(result, /^ {10}persist-credentials: false$/m, family);
    assert.match(result, /^ {10}sparse-checkout: scripts\/ci-ok$/m, family);
    assert.match(result, /^ {8}run: node scripts\/ci-ok\/final\.mjs$/m, family);
    assert.doesNotMatch(result, /^ {8}if:/m, family);

    // The same jobs as the family's own result job, and each result is an output of the called workflow.
    const own = needsOf(jobBlock(text, "result")).filter((job) => job !== "queue-scope");
    const needsFor = (results, scope = "success") => {
      const raw = /NEEDS: >-\n((?: {12}.*\n)+)/.exec(result)[1].split("\n").map((l) => l.trim()).join(" ");
      const ctx = { "needs.shared-queue-scope.result": scope };
      for (const [job, value] of Object.entries(results)) ctx[`needs.${family}.outputs.${job}`] = value;
      return JSON.parse(raw.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, e) => String(ghExpr(e, ctx))));
    };
    const outputs = /^ {4}outputs:\n((?: {6}.*\n)+)/m.exec(/^ {2}workflow_call:\n((?: {4}.*\n)+)/m.exec(onBlock(text))[1])[1];
    for (const job of own) assert.ok(outputs.includes(`      ${job}:\n        value: \${{ jobs.${job}.result }}\n`), `${family} ${job}`);
    const expectGroup = (value) => expectFor(ci, "merge_group", Object.fromEntries(["run", "visual"].map((out) => [`needs.shared-queue-scope.outputs.${family}-${out}`, value])), `${family}-result`);
    const inScope = expectGroup("true");
    assert.deepEqual(inScope, { "shared-queue-scope": "success", ...Object.fromEntries(own.map((job) => [job, "success"])) }, family);
    const green = Object.fromEntries(own.map((job) => [job, "success"]));
    assert.deepEqual(finalVerdict(needsFor(green), inScope).problems, [], family);
    // A missing required job blocks: it failed, was cancelled, was skipped, or the called workflow reported nothing for it.
    for (const job of own) for (const value of ["failure", "cancelled", "skipped", ""])
      assert.equal(finalVerdict(needsFor({ ...green, [job]: value }), inScope).ok, false, `${family} ${job} '${value}'`);
    for (const scope of ["failure", "cancelled", "skipped"]) assert.equal(finalVerdict(needsFor(green, scope), inScope).ok, false, `${family} scope ${scope}`);
    // No recorded decision never reads as "skip". repo-checks has none: it always runs.
    const skipped = needsFor(Object.fromEntries(own.map((job) => [job, "skipped"])));
    assert.equal(finalVerdict(skipped, expectGroup("")).ok, false, family);
    assert.equal(finalVerdict(skipped, expectGroup("false")).ok, family !== "repo-checks", family);
    if (family !== "repo-checks") assert.equal(finalVerdict(needsFor(green), expectGroup("false")).ok, false, family);
  }
});

// #2365: the D726 journey builds a tagged child binary, whose fixture sources Go's test cache does not track.
test("the required cli job runs the D726 fixture-enabled binary journey uncached", () => {
  const name = "TestD726_ReaderRefreshLeavesPublishedFactsUnchanged";
  const source = readFileSync(join(root, "cli/cmd/modelplan/d726_reader_journey_binary_test.go"), "utf8");
  assert.ok(source.includes(`func ${name}(t *testing.T)`), "the journey was renamed: update ci.yml and this check");
  const commands = (step) => {
    const run = /^ {8}run: (?:([>|])[-+]?\n((?: {10}.*\n?)+)|(.+))$/m.exec(step);
    if (!run) return [];
    const lines = run[3] ? [run[3]] : run[1] === ">" ? [run[2].replace(/\s+/g, " ")] : run[2].split("\n");
    return lines.flatMap((line) => line.split("&&")).map((command) => command.trim());
  };
  const selects = (command) => {
    if (!/^go test\s/.test(command) || !/\s-count=1(\s|$)/.test(command) || /\s-(short|skip)\b/.test(command)) return false;
    const pattern = /\s-run[ =]'([^']*)'/.exec(command)?.[1];
    return /\s\.\/(cmd\/modelplan|\.\.\.)(\s|$)/.test(command) && (pattern === undefined ? !/\s-run\b/.test(command) : new RegExp(pattern).test(name));
  };
  const steps = jobBlock(wfText("ci.yml"), "cli").split(/^ {6}- /m).slice(1).map((step) => " ".repeat(8) + step);
  const journey = steps.filter((step) => /^ {8}working-directory: cli$/m.test(step) && commands(step).some(selects));
  assert.ok(journey.length, `no step of the cli job runs ${name} with -count=1`);
  assert.ok(journey.some((step) => !/^ {8}(if|continue-on-error):/m.test(step)), "the uncached journey step can be skipped or ignored");
});
