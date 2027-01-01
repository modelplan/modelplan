// SPDX-License-Identifier: MIT
// D587 WP2: the main train's evidence rules (scripts/train/train.mjs) and the workflows that run them.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { POLICY, runnerOk, trainVerdict, hostedLegs, nextGreen, statusFor, confirmNewest, GATES_APP_ID,
  allLegs, latestPerSha, publish, buildCheck, releaseProofOutputs, parseExternal, WALKTHROUGH_JOBS } from "../train/train.mjs";
import { client } from "../merge-gates/github.mjs";
import { HOSTED_MAC_LEGS, HOSTED_WORKFLOWS } from "../merge-gates/hosted.mjs";
import { requeuePlan, reserveCandidate, runRequeue, MAX_ATTEMPTS } from "../train/requeue.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";
import { onlyPublisherJobFailed, PUBLISHER_JOB, retryTrainAcquisition } from "../merge-gates/hosted-retry.mjs";
import { classifyOutcome, formatReport, readOutcomes, summarizeWeek, weeklyReport } from "../train/outcomes.mjs";
import { evidence, RED_POLICY } from "../train/red.mjs";
import { SHARED_MAC_CHECKS, SHARED_MAC_DOCK, SHARED_MAC_CURRENT, SHARED_MAC_EVIDENCE, SHARED_MAC_LEGS, sharedMacMembers, stem } from "../train/shared-mac.mjs";
import { reconcileTrain } from "../merge-gates/post-merge.mjs";
import { checkCandidate, milestoneProblems, JOURNEY_ACTION, JOURNEY_LEG, REGISTRY, checksSurfaces } from "../train/candidate-routes.mjs";
import { optionalReason, provenLine, surfaceProof, SURFACES } from "../train/journey-surfaces.mjs";

const sha = (c) => c.repeat(40).slice(0, 40);
const A = sha("a"), B = sha("b"), C = sha("c"), D = sha("d"), G0 = sha("0");
const OWNER_GUI = { labels: ["self-hosted", "macOS", "ARM64", "modelplan-mac", "modelplan-mac-gui"], runner_name: "modelplan-mac-gui-2", runner_group_name: "modelplan-mac" };
const OWNER_NONGUI = { labels: ["self-hosted", "macOS", "ARM64", "modelplan-mac-nongui"], runner_name: "modelplan-mac-arm64-5", runner_group_name: "modelplan-mac" };
const HOSTED = { labels: ["macos-latest"], runner_name: "GitHub Actions 7", runner_group_name: "GitHub Actions" };
const HOSTED15 = { labels: ["macos-15"], runner_name: "GitHub Actions 9", runner_group_name: "GitHub Actions" };
const placement = { "owner-gui": OWNER_GUI, "owner-nongui": OWNER_NONGUI, "pooled-headless": OWNER_NONGUI, any: HOSTED15 };

let nextId = 1000;
function run(head, over = {}) {
  return { id: nextId++, path: ".github/workflows/train.yml", head_sha: head, head_branch: "main", event: "push", status: "completed", conclusion: "success", run_attempt: 1, created_at: "2026-01-01T00:00:00Z", html_url: "https://x/run", ...over };
}
function jobs(r, over = {}) {
  const out = [{ name: "plan", status: "completed", conclusion: "success", run_attempt: r.run_attempt, head_sha: r.head_sha, ...HOSTED, labels: ["ubuntu-latest"] }];
  for (const leg of POLICY.legs) out.push({ id: nextId++, name: leg.job, status: "completed", conclusion: "success", run_attempt: r.run_attempt, head_sha: r.head_sha, started_at: "t", ...placement[leg.runner], ...(over[leg.key] ?? {}) });
  // Every hosted macOS leg, as the called workflow reports it: "hosted-<stem> / <its own job name>".
  for (const l of hostedLegs()) out.push({ id: nextId++, name: l.caller + " / " + l.name.source.replace(/^\^|\$/g, "").replace(/\\(.)/g, "$1"), status: "completed", conclusion: "success", run_attempt: r.run_attempt, head_sha: r.head_sha, started_at: "t", ...HOSTED15, ...(over[l.key] ?? {}) });
  const keyOf = (j) => (j.name === "plan" ? "plan" : POLICY.legs.find((l) => l.job === j.name)?.key ?? hostedLegs().find((l) => j.name.startsWith(l.caller + " / ") && l.name.test(j.name.slice(l.caller.length + 3)))?.key);
  return out.filter((j) => !over[keyOf(j)]?.absent);
}

function sharedJobs(r, { omit, fail } = {}) {
  const members = Object.values(SHARED_MAC_LEGS);
  const standalone = jobs(r).filter((j) => !members.some((l) => l.original === j.name));
  for (const name of SHARED_MAC_CURRENT) {
    const steps = members.filter((l) => l.job === name && l.step !== SHARED_MAC_LEGS[omit]?.step).map(({ step }) => ({
      name: step, status: "completed", conclusion: step === SHARED_MAC_LEGS[fail]?.step ? "failure" : "success",
    }));
    standalone.push({
      ...HOSTED, name, id: nextId++, head_sha: r.head_sha, run_attempt: r.run_attempt, status: "completed",
      conclusion: steps.some((step) => step.conclusion === "failure") ? "failure" : "success", steps,
    });
  }
  return standalone;
}

test("#2540: legacy shared groups and standalone jobs still prove a complete older train", () => {
  const r = run(A);
  const names = ["hosted-mac-checks", "hosted-mac-evidence"];
  const members = names.flatMap(sharedMacMembers).map(([, leg]) => leg);
  const records = jobs(r).filter((job) => !members.some((leg) => leg.original === job.name));
  for (const name of names) records.push({ ...HOSTED, name, id: nextId++, head_sha: A, run_attempt: 1,
    status: "completed", conclusion: "success", steps: sharedMacMembers(name).map(([, { step }]) => ({ name: step, status: "completed", conclusion: "success" })) });
  assert.equal(records.filter((job) => job.name === "hosted-mac-checks")[0].steps.length, 10);
  assert.equal(trainVerdict({ run: r, jobs: records, sha: A }).state, "pass");
  // The checks that v2 added were separate jobs then, and the older train still needs each of them.
  for (const key of ["desktop:cockpit-spi-tests", "official-dock:geometry", "desktop:app-smoke"]) {
    const missing = trainVerdict({ run: r, jobs: records.filter((job) => job.name !== SHARED_MAC_LEGS[key].original), sha: A });
    assert.deepEqual([missing.state, missing.failed.map((f) => [f.key, f.cls])], ["fail", [[key, "missing"]]]);
  }
});

test("#2568: a v2 train still proves neutral-build via its original standalone job", () => {
  const r = run(A);
  const names = ["hosted-mac-checks-v2", "hosted-mac-evidence-v2"];
  const members = names.flatMap(sharedMacMembers).map(([, leg]) => leg);
  const records = jobs(r).filter((job) => !members.some((leg) => leg.original === job.name));
  for (const name of names) records.push({ ...HOSTED, name, id: nextId++, head_sha: A, run_attempt: 1,
    status: "completed", conclusion: "success", steps: sharedMacMembers(name).map(([, { step }]) => ({ name: step, status: "completed", conclusion: "success" })) });
  assert.equal(records.find((job) => job.name === "hosted-mac-evidence-v2").steps.length, 3);
  const neutral = records.find((job) => job.name === "hosted-macos-distribution / neutral-build");
  assert.ok(neutral);
  assert.equal(trainVerdict({ run: r, jobs: records, sha: A }).state, "pass");
  assert.equal(trainVerdict({ run: r, jobs: records, sha: A, policy: RED_POLICY }).state, "pass");
  assert.deepEqual(trainVerdict({ run: r, jobs: records.filter((job) => job !== neutral), sha: A }).failed.map((f) => f.key),
    ["macos-distribution:neutral-build"]);
});

test("#2568: neutral-build is independently judged and a successful retry replaces its failed attempt", () => {
  const key = "macos-distribution:neutral-build";
  const first = run(A, { conclusion: "failure" });
  const records = sharedJobs(first, { fail: key });
  const shared = records.find((job) => job.name === "hosted-mac-evidence-v3");
  assert.ok(shared);
  const verdict = trainVerdict({ run: first, jobs: records, sha: A });
  assert.deepEqual(verdict.failed.map((f) => [f.key, f.step]), [[key, "neutral-build"]]);
  const retry = { ...first, run_attempt: 2, conclusion: "success" };
  const retryJob = sharedJobs(retry).find((job) => job.name === shared.name);
  const judge = (job) => trainVerdict({ run: retry, jobs: [job], carried: records, sha: A });
  assert.equal(judge(retryJob).state, "pass");
  const step = retryJob.steps.find((step) => step.name === "neutral-build");
  assert.ok(step);
  for (const invalid of [
    { ...retryJob, steps: retryJob.steps.filter((s) => s !== step) },
    { ...retryJob, steps: [...retryJob.steps, step] },
    { ...retryJob, head_sha: B },
    { ...retryJob, run_attempt: 1 },
  ]) assert.equal(judge(invalid).state, "fail");
});

test("#1952: the train requires every check in the pre-consolidation inventory", () => {
  // The three owner checks and 17 hosted checks in origin/main before #1952.
  // Keep this inventory independent of policy so removing a check from both the
  // workflow and the reader cannot silently drop it from train-ok.
  const before = [
    "ci:claude-code-macos",
    "desktop:app-smoke",
    "desktop:cockpit-spi-tests",
    "dock-host-port:contracts",
    "macos-distribution:neutral-build",
    "native",
    "native-headless",
    "official-dock:geometry",
    "perf",
    "repo-checks:notices-macos",
    "sequences",
    "transport",
    "u10-candidate:candidate",
    "u11-native:native",
    "u14-engine-drive:engine-drive",
    "u14-macos:macos-skeleton",
    "u4-swift-wire:swift-decoder",
    "u7-credential-agent:fake-contract",
    "u7-helper-producer:universal-helper",
    "verification-pointer-helper:pointer-helper",
  ];
  const r = run(A);
  const verdict = (items) => trainVerdict({ run: r, jobs: items, sha: A });
  for (const make of [jobs, sharedJobs]) {
    const all = verdict(make(r));
    assert.equal(all.state, "pass");
    assert.deepEqual(all.legs.map(({ key }) => key).sort(), before);
  }
  for (const key of before) {
    const old = jobs(r, { [key]: { absent: true } });
    const full = sharedJobs(r);
    const id = verdict(full).legs.find((l) => l.key === key).id;
    const current = SHARED_MAC_LEGS[key] ? sharedJobs(r, { omit: key }) : full.filter((j) => j.id !== id);
    for (const items of [old, current]) {
      const missing = verdict(items);
      assert.equal(missing.state, "fail", key);
      assert.deepEqual(missing.failed.map(({ key, cls }) => [key, cls]), [[key, "missing"]]);
    }
  }
});

test("#4429: both halves are required by full and red verdicts, even with standalone records", () => {
  const r = run(A);
  const records = sharedJobs(r);
  for (const name of [SHARED_MAC_CHECKS, SHARED_MAC_DOCK]) {
    const half = records.find((j) => j.name === name);
    const rest = records.filter((j) => j !== half);
    const originals = new Set(sharedMacMembers(name).map(([, leg]) => leg.original));
    const standalone = jobs(r).filter((j) => originals.has(j.name));
    const skipped = { ...half, conclusion: "skipped" };
    const failed = { ...half, conclusion: "failure", steps: half.steps.map((s) => ({ ...s, conclusion: "failure" })) };
    const previous = reconcileTrain([], [{ run: r, jobs: [failed] }]);
    assert.equal(previous.length, half.steps.length);
    for (const items of [rest, [...rest, skipped]]) {
      assert.deepEqual(reconcileTrain(previous, [{ run: r, jobs: items }]).map((row) => row.job).sort(),
        previous.map((row) => row.job).sort());
    }
    for (const policy of [POLICY, RED_POLICY]) {
      for (const extra of [[], standalone, [skipped], [{ ...half, steps: [] }]]) {
        const verdict = trainVerdict({ run: r, jobs: [...rest, ...extra], sha: A, policy });
        assert.equal(verdict.state, "fail", name);
        assert.deepEqual(verdict.failed.map((f) => f.key).sort(), sharedMacMembers(name).map(([key]) => key).sort());
      }
    }
  }
});

test("#1952: shared Mac jobs report the first failed check and run all later checks", () => {
  const workflow = fs.readFileSync(new URL("../../.github/workflows/train.yml", import.meta.url), "utf8");
  const parsed = parseWorkflowYaml(workflow);
  assert.ok(parsed.doc, parsed.error ?? "PyYAML is needed to verify shared train jobs");
  const plan = parsed.doc.jobs;
  const groups = SHARED_MAC_CURRENT;
  const standalone = HOSTED_MAC_LEGS.filter((l) => !SHARED_MAC_LEGS[stem(l.workflow) + ":" + l.key]);
  assert.deepEqual(Object.entries(plan).filter(([, j]) => j["runs-on"]?.startsWith("macos-")).map(([id]) => id), groups);
  for (const { workflow } of standalone) assert.equal(plan["hosted-" + stem(workflow)].uses, "./" + workflow);
  assert.equal(groups.length + standalone.length, 4);
  const halves = [SHARED_MAC_CHECKS, SHARED_MAC_DOCK];
  const before = sharedMacMembers("hosted-mac-checks-v2").map(([, leg]) => leg.step);
  assert.equal(before.length, 12);
  assert.deepEqual(halves.flatMap((name) => plan[name].steps.slice(1).map((s) => s.name)).sort(), before.sort());
  assert.deepEqual(plan[SHARED_MAC_DOCK].steps.slice(1).map((s) => s.name), ["geometry", "transport", "dock-contracts"]);
  for (const name of halves) {
    assert.deepEqual(plan[name].needs, ["plan", "release-inputs"]);
    assert.deepEqual(plan[name].steps[0].with, { ref: "${{ github.sha }}", "persist-credentials": false });
    for (const selector of [plan["fallback-inventory"], plan["select-fallback"]]) {
      assert.ok(selector.needs.includes(name));
      assert.ok(selector.if.includes("needs." + name + ".result != 'success'"));
    }
  }
  const actionDoc = (step) => parseWorkflowYaml(fs.readFileSync(new URL("../../" + step.uses.slice(2) + "/action.yml", import.meta.url), "utf8")).doc;
  for (const job of groups) {
    assert.equal(plan[job].steps[0].name, "Check out train actions at this commit");
    const checks = plan[job].steps.slice(1);
    assert.equal(checks[0].name, job === SHARED_MAC_CHECKS ? "cockpit-spi-tests" : job === SHARED_MAC_DOCK ? "geometry" : "app-smoke");
    const members = Object.entries(SHARED_MAC_LEGS).filter(([, l]) => l.job === job);
    assert.deepEqual(checks.map((s) => s.name), members.map(([, l]) => l.step));
    const gate = "${{ !cancelled() && steps.checkout.conclusion == 'success'";
    for (const step of checks) {
      const key = members.find(([, member]) => member.step === step.name)[0];
      const dependency = step.name === "u10-candidate" ? " && needs.hosted-u10-candidate.result == 'success'" : "";
      const condition = gate + dependency + " }}";
      assert.equal(step.if, condition, step.name + " explicitly runs after earlier failures");
      assert.ok(step["timeout-minutes"] > 0, step.name);
      assert.equal(step["continue-on-error"], undefined);
      assert.equal(actionDoc(step).runs.using, "composite");
    }
    for (const [first, member] of job === SHARED_MAC_EVIDENCE ? members : members.slice(0, 2)) {
      const r = run(A, { conclusion: "failure" });
      const records = sharedJobs(r, { fail: first });
      const mac = records.find((j) => j.name === job);
      assert.equal(mac.conclusion, "failure");
      assert.deepEqual(mac.steps.map((s) => s.conclusion), checks.map((s) => s.name === member.step ? "failure" : "success"));
      const verdict = trainVerdict({ run: r, jobs: records, sha: A });
      assert.equal(verdict.state, "fail");
      assert.deepEqual(verdict.failed.map((f) => [f.key, f.step]), [[first, member.step]]);
      const red = trainVerdict({ run: r, jobs: records, sha: A, policy: RED_POLICY });
      assert.deepEqual(evidence(red, records).map((f) => [f.key, f.step]), [[first, member.step]]);
      assert.deepEqual(reconcileTrain([], [{ run: r, jobs: records }]).map((row) => row.step), [member.step]);
    }
  }
  assert.deepEqual(plan[SHARED_MAC_EVIDENCE].needs, ["plan", "release-inputs", "hosted-u10-candidate"]);
  assert.equal(plan[SHARED_MAC_EVIDENCE].if, "${{ !cancelled() && needs.plan.result == 'success' && needs.release-inputs.result == 'success' }}");
  for (const [key, limit] of [["neutral-build", 25], ["u10-candidate", 35], ["u14-macos-skeleton", 45]]) {
    const step = plan[SHARED_MAC_EVIDENCE].steps.find((s) => s.name === key);
    assert.equal(step["timeout-minutes"], limit);
  }
});

test("#4449: a failed release input check stops every train leg", t => {
  const { doc, error } = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/train.yml", import.meta.url), "utf8"));
  assert.ok(doc, error);
  const gate = doc.jobs["release-inputs"];
  assert.equal(gate.needs, "plan");
  assert.equal(gate.if, undefined);
  assert.equal(gate["continue-on-error"], undefined);
  assert.equal(gate["runs-on"], "ubuntu-latest");
  assert.deepEqual(gate.steps[0].with, { ref: "${{ github.sha }}", "persist-credentials": false });
  assert.equal(gate.steps[1].with["go-version"], "1.24.13");
  const check = gate.steps.find(s => s.name === "Check release inputs before starting train legs");
  assert.equal(check.if, undefined);
  assert.equal(check["continue-on-error"], undefined);
  assert.match(check.run, /source_cli.py --app --subject . --sha "\$GITHUB_SHA"/);
  const dir = fs.mkdtempSync(join(tmpdir(), "train-inputs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const native = join(dir, "desktop/native");
  fs.mkdirSync(join(native, "update"), { recursive: true });
  fs.mkdirSync(join(native, "tools"));
  fs.copyFileSync(new URL("../../desktop/native/tools/package-neutral.sh", import.meta.url),
    join(native, "tools/package-neutral.sh"));
  const key = join(native, "update/sparkle-public-key.txt");
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q");
  const run = value => {
    fs.writeFileSync(key, value);
    git("add", "desktop");
    git("-c", "user.name=Train fixture", "-c", "user.email=train@example.invalid",
      "commit", "-qm", "Set the committed key");
    return spawnSync("bash", ["-c", 'python3() { echo "$1"; return 17; }\n' + check.run], {
      cwd: dir, env: { PATH: process.env.PATH, GITHUB_SHA: git("rev-parse", "HEAD"), RUNNER_TEMP: dir },
      encoding: "utf8",
    });
  };
  const malformed = run("not a Sparkle key\n");
  assert.equal(malformed.status, 1, malformed.stderr);
  assert.match(malformed.stderr, /Sparkle public key must be a 32-byte base64 EdDSA key/);
  assert.equal(malformed.stdout, "", "the malformed key must stop the job before the engine build");
  const result = run("A".repeat(43) + "=\n");
  assert.equal(result.status, 17, result.stderr);
  assert.equal(result.stdout.trim(), "desktop/native/tools/distribution/source_cli.py");
  for (const [name, job] of Object.entries(doc.jobs)) {
    if (name === "plan" || name === "release-inputs" || name === "start-train-ok") continue;
    if (name === "fallback") {
      assert.equal(job.needs, "select-fallback");
      assert.match(job.if, /needs\.select-fallback\.result == 'success'/);
      continue;
    }
    assert.ok([job.needs].flat().includes("plan"), name);
    assert.ok([job.needs].flat().includes("release-inputs"), name);
    if (job.if) {
      assert.match(job.if, /needs\.plan\.result == 'success'/, name);
      assert.match(job.if, /needs\.release-inputs\.result == 'success'/, name);
      const expression = job.if.slice(3, -2).replace(/needs\.([a-z0-9-]+)/g, 'needs["$1"]');
      const enabled = new Function("needs", "github", "vars", "inputs", "cancelled", "always", "return " + expression);
      const needs = Object.fromEntries(job.needs.map(id => [id, { result: "success" }]));
      needs["release-inputs"].result = malformed.status === 0 ? "success" : "failure";
      // Exercise the fallback guards with a real reason to request a fallback.
      if (name === "fallback-inventory" || name === "select-fallback") {
        needs[SHARED_MAC_DOCK].result = "failure";
      }
      assert.equal(enabled(needs, { ref_protected: true }, { MAC_POOL_INVENTORY: "on" }, { owner_gui: true }, () => false, () => true), false, name);
    }
  }
});

test("#2955: after train 51501671534 recorded the readings for #2540, the Mac jobs omit disk telemetry", () => {
  const { doc, error } = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/train.yml", import.meta.url), "utf8"));
  assert.ok(doc, error);
  const macs = Object.entries(doc.jobs).filter(([, j]) => String(j["runs-on"]).startsWith("macos-"));
  for (const id of SHARED_MAC_CURRENT) assert.ok(macs.some(([name]) => name === id), id);
  for (const [id, job] of macs) {
    for (const step of job.steps) {
      assert.doesNotMatch(step.name ?? "", /free disk/i, id);
      assert.doesNotMatch(step.run ?? "", /\bdf -Pk\b/, id);
    }
  }
});

test("#1952: shared Mac checks preserve the original workloads, evidence and explicit timeouts", () => {
  const yaml = (path) => {
    const parsed = parseWorkflowYaml(fs.readFileSync(new URL("../../" + path, import.meta.url), "utf8"));
    assert.ok(parsed.doc, parsed.error ?? path);
    return parsed.doc;
  };
  const train = yaml(".github/workflows/train.yml");
  const scripts = (steps, composite = false) => steps.filter((s) => s.run && ![
    "Refuse the GUI Mac", "Acknowledge preserved evidence", "Reject a manual producer run outside main", "Prepare isolated temporary files",
  ].includes(s.name)).map((s) => s.run
    .replace(/^ *echo "TMPDIR=.+GITHUB_ENV"\n/m, "")
    .replace("os.environ['GITHUB_ENV']", "os.environ['GITHUB_OUTPUT']")
    .replace('--github-env "$GITHUB_ENV"', '--github-env "$GITHUB_OUTPUT"')
    .replace(/\$RUNNER_TEMP\/(?:app-smoke|cockpit-spi-tests|geometry)\//g, "$RUNNER_TEMP/")
    .replace(/\$RUNNER_TEMP\/neutral-build\//g, (path) => composite ? "$RUNNER_TEMP/" : path)
    .replace(" / 'neutral-build' / 'neutral-artifact'", " / 'neutral-artifact'"));
  // Reporting tees are permitted only after the unchanged test command, with an explicit
  // Bash shell (Actions invokes it with -e -o pipefail) and the exact composite stage.
  const withoutReporting = (steps, stage) => steps.map((s) => {
    const pipe = ' | node "$GITHUB_WORKSPACE/scripts/train/test-evidence.mjs" ' + stage;
    if (!s.run?.includes(pipe)) return s;
    assert.equal(s.shell, "bash");
    const run = s.run.split("\n").map((line) => {
      if (!line.includes(pipe)) return line;
      assert.match(line, /(?:swift test |go test |python3 .*unittest |node --test )/);
      assert.ok(line.includes("2>&1" + pipe));
      return line.includes(pipe + " | tee ") ? line.replace(pipe, "") : line.replace(" 2>&1" + pipe, "");
    }).join("\n");
    const pipefail = "set -o pipefail\n";
    if (!s.run.includes(pipe + " | tee ") && run.startsWith(pipefail)) {
      const original = run.slice(pipefail.length);
      if (!original.trimEnd().includes("\n")) return { ...s, run: original.trimEnd() };
      if (["notices-macos", "swift-decoder", "u14-macos-skeleton"].includes(stage)) return { ...s, run: original };
    }
    return { ...s, run };
  });
  const artifacts = (steps) => steps.filter((s) => s.uses?.startsWith("actions/upload-artifact@")).map((s) => ({
    ...s, if: s.if?.replace("${{ always() && !inputs.owner_test }}", "always()"), with: {
      ...s.with, overwrite: undefined,
      path: s.with.path.replace(/\$\{\{ runner.temp \}\}\/(?:app-smoke|geometry|neutral-build)\//g, "${{ runner.temp }}/"),
      name: s.with.name.replace("${{ inputs.pr && needs.pr-ref.outputs.sha || github.event.pull_request.head.sha || github.sha }}", "${{ github.sha }}").replace("${{ inputs.os }}", "macos-15")
        .replace("engine-drive-L1-macos-latest-", "engine-drive-L1-macos-15-")
        .split("${{ github.run_attempt != 1")[0],
    },
  }));
  const smoke = yaml(".github/workflows/desktop.yml").jobs["app-smoke"].steps;
  assert.deepEqual(smoke.filter((s) => s.run && s.if?.includes("owner_test")).map((s) => [s.name, s.if]), [
    ["Require full train proof for an owner test build", "${{ inputs.owner_test }}"],
    ["Zip the packaged native app for on-device checks", "${{ always() && !inputs.owner_test }}"],
  ]);
  for (const [key, { job, step }] of Object.entries(SHARED_MAC_LEGS)) {
    const [workflow, id] = key.includes(":") ? key.split(":") : ["trusted-mac", key];
    const original = yaml(".github/workflows/" + workflow + ".yml").jobs[id];
    const stepConfig = train.jobs[job].steps.find((s) => s.name === step);
    const action = yaml(stepConfig.uses.slice(2) + "/action.yml").runs.steps;
    assert.equal(action[0].uses, "./.github/actions/train-mac/reset-checkout", key);
    if (key === "desktop:app-smoke") {
      for (const source of action.filter(s => s.run?.includes("$SOURCE_SHA"))) {
        assert.equal(source.env.SOURCE_SHA, "${{ github.sha }}", source.name);
      }
    }
    assert.equal(stepConfig["timeout-minutes"], original["timeout-minutes"] ?? 15, key);
    assert.deepEqual(scripts(withoutReporting(action, step), true), scripts(original.steps.filter((s) => s.name !== "Require full train proof for an owner test build")), key);
    assert.deepEqual(artifacts(action), artifacts(original.steps), key);
  }
});

// #3603: compare executable steps, not job titles. The shared jobs replace
// their original legs. The #1952 test above checks the equivalence of the
// original workloads and the composites, including the evidence wrappers.
function macCoverageInputs() {
  const root = new URL("../../", import.meta.url);
  const read = (path, text = fs.readFileSync(new URL(path, root), "utf8")) => {
    const parsed = parseWorkflowYaml(text);
    assert.ok(parsed.doc, parsed.error ?? path);
    return parsed.doc;
  };
  const workflows = new Map();
  for (const name of fs.readdirSync(new URL(".github/workflows/", root))) {
    if (name.endsWith(".yml")) workflows.set(name, read(".github/workflows/" + name));
  }
  const train = workflows.get("train.yml").jobs;
  const pin = train.native.uses.split("@")[1];
  const path = ".github/workflows/trusted-mac.yml";
  // Staging exception (#2459): an unpinned trusted-mac definition is inactive
  // until the callers move together. Always inspect the callee that runs.
  const pinned = spawnSync("git", ["show", pin + ":" + path], { cwd: root, encoding: "utf8" });
  assert.equal(pinned.status, 0, "missing train pin " + pin);
  const trusted = read(path, pinned.stdout).jobs;
  const actions = new Map();
  function loadActions(steps) {
    for (const { uses } of steps) {
      if (!uses?.startsWith("./") || actions.has(uses)) continue;
      const action = read(uses.slice(2) + "/action.yml").runs;
      assert.equal(action.using, "composite", uses);
      actions.set(uses, action.steps);
      loadActions(action.steps);
    }
  }
  for (const job of Object.values(train)) if (job.steps) loadActions(job.steps);
  return { workflows, train, trusted, actions, pin };
}

function trainMacSteps({ train, trusted, actions, pin, workflows }) {
  const steps = [];
  const jobs = new Set();
  function visit(leg, list) {
    for (const step of list) {
      if (step.uses?.startsWith("./")) {
        visit(leg, actions.get(step.uses));
      } else {
        assert.ok(step.run || step.uses, leg);
        steps.push({ leg, step });
      }
    }
  }
  for (const leg of allLegs(POLICY, true)) {
    const shared = SHARED_MAC_LEGS[leg.key];
    if (shared) {
      if (!jobs.has(shared.job)) visit(shared.job, train[shared.job].steps);
      jobs.add(shared.job);
    } else if (leg.caller) {
      const call = train[leg.caller];
      const job = workflows.get(call.uses.split("/").at(-1)).jobs[leg.key.split(":")[1]];
      assert.equal(job.uses.split("@")[1], pin);
      visit(leg.key, trusted[job.with.task].steps);
    } else {
      const call = train[leg.key];
      assert.equal(call.uses.split("@")[1], pin);
      visit(leg.key, trusted[leg.key].steps);
      if (leg.hostedFallback && train[leg.hostedFallback.job.replace(/^train-/, "")]) {
        const id = leg.hostedFallback.job.replace(/^train-/, "");
        visit(id, train[id].steps);
        jobs.add(id);
      }
    }
  }
  assert.equal(train.fallback.uses.split("@")[1], pin);
  visit("fallback", trusted["train-fallback"].steps);
  for (const [id, job] of Object.entries(train)) {
    if (job["runs-on"]?.startsWith("macos-")) assert.ok(jobs.has(id), "unknown Mac job " + id);
  }
  return steps;
}

// Only direct PR/queue jobs and their reusable calls. The PR Mac job runs
// on the head; the two Linux callers run the pinned transport and sequences.
function beforeMergeSteps({ workflows, trusted, pin }) {
  const steps = [];
  for (const [file, { on, jobs }] of workflows) {
    if (!on || !("pull_request" in on || "merge_group" in on)) continue;
    for (const job of Object.values(jobs)) {
      const condition = job.if ?? "";
      if (condition.includes("github.event_name == 'workflow_dispatch' && inputs.perf") ||
          condition.includes("&& github.event_name == 'push'") || condition === "${{ false }}") continue;
      const pr = "pull_request" in on && !condition.includes("&& github.event_name != 'pull_request'");
      const queue = ("merge_group" in on || (file !== "ci.yml" && "workflow_call" in on &&
        Object.values(workflows.get("ci.yml").jobs).some((caller) => caller.uses?.endsWith("/" + file)))) &&
        !condition.includes("&& github.event_name != 'merge_group'");
      if (!pr && !queue) continue;
      // A group can run a mac-tail job, but train mode bypasses it. In
      // that case only the direct checks cover the workload before merge.
      if (!pr && condition.includes("needs.mac-tail.outputs.mac")) continue;
      if (condition.includes("&& github.event_name != 'pull_request'") && condition.includes("!startsWith(github.workflow_ref")) continue;
      if (job.steps) steps.push(...job.steps);
      if (job.uses?.endsWith("/mac-compile-pr-job.yml")) {
        const build = workflows.get("mac-compile-pr-job.yml").jobs.build;
        assert.match(build["runs-on"], /^macos-/);
        steps.push(...build.steps);
      }
      if (job.uses?.endsWith("trusted-mac.yml@" + pin) && job.with?.os === "ubuntu-latest") {
        steps.push(...trusted[job.with.task].steps);
      }
    }
  }
  return steps.filter((s) => s.run && !s["continue-on-error"] && s.if !== "${{ false }}" &&
    !s.if?.includes("github.event_name == 'push'"));
}

// Compare actual command lines after removing train logging.
function workload(step) {
  return step.run.split("\n").map((line) => line.trim()
    .replace(/ 2>&1 \| node "\$GITHUB_WORKSPACE\/scripts\/train\/test-evidence.mjs" .*/, "")
    .replace(/ \| tee .*/, "")
    .replace(/ 2>&1$/, "")
    .replace(/\$RUNNER_TEMP\/[^/]+\/(modelplan-reader-journey)/, "$RUNNER_TEMP/$1")
    .replace(/^(python3 -m unittest discover -s desktop\/native\/verification\/tests) -p 'test_public_receipts.py'$/, "$1 -p 'test_*.py'")
    .replace(/^python3 /, "python ")
    .replace(/ \|\| rc=1$/, ""))
    .filter((line) => line && !line.startsWith("#") && line !== "set -o pipefail");
}

const macExceptions = new Map([
  ["Train legs run on the owner Macs only, for main's train.yml only (D587)", "Protected main admission."],
  ["Verify the exact main train caller before checkout", "Protected main admission."],
  ["Infrastructure admission for the main train", "Owner fallback admission after a hosted capacity miss."],
  ["Refuse the GUI Mac", "Owner non-GUI pool admission."],
  ["Fetch main for the trusted exclusions", "Train-specific trusted exclusions."],
  ["Select Xcode (26.6 17F113 on our Macs, fail loudly; image Xcode on hosted)", "Owner toolchain and hosted image selection."],
  ["Pin Xcode 26.6 (17F113)", "Train measures the release compiler. PR builds use the hosted image."],
  ["Record OS and selected toolchain", "Record the assigned runner's environment."],
  ["git reset --hard \"$GITHUB_SHA\"\ngit clean -ffdx", "Reset the shared checkout between independent legs."],
  ["Prepare isolated temporary files", "Each composite needs a clean scratch directory on the shared runner."],
  ["Isolate home, caches and temporary files in this job's runner temp", "Keep synthetic homes off the owner runner."],
  ["Remove the job's scratch", "Clean the assigned runner after evidence collection."],
  ["Remove this job's generated scratch", "Clean the assigned runner after evidence collection."],
  ["Remove this job's candidate scratch", "Clean the assigned runner after evidence collection."],
  ["One scratch path for both packages", "Train headless scratch and seed layout."],
  ["Warm the builds from this runner's seed", "Owner seed is local to the runner."],
  ["Require Xcode 26.6 (17F113) on a hosted merge-queue run", "Merge-group-only compiler guard."],
  ["Publish the build seed (main dispatch only)", "Main dispatch only."],
  ["Archive latest-Xcode binaries for macOS 14 runtime checks", "Main runtime evidence requires the latest Xcode."],
  ["Hide the system Dock on the hosted display", "Full GUI suite display setup."],
  ["Infrastructure: GUI leg hang (rerun once)", "Train retry evidence."],
  ["Hosted GUI leg: every mapped class ran and passed", "Full share proof for the hosted replacement of an owner leg."],
  ["GUI test selection (D169; full except on a branch dispatch)", "Train forces the full share, including classes outside the PR selection."],
  ["Measure the cockpit (cold start, attached and detached open/close, idle CPU)", "WP-17 report requires dedicated measurement time and a window server."],
  ["Summarize (JSON and markdown) against the budgets", "WP-17 report only."],
  ["Measurement tool tests", "WP-17 measurement tooling stays with the performance report."],
  ["Native lane XCTest suites (selection, instruments, cockpit shell and field)", "PR package tests select affected targets. The train runs the entire root suite except GeneratedDecoderTests."],
  ["Settings models and offscreen AppKit tests (no system effects)", "The PR package plan tests touched packages. The train always exercises Settings."],
  ["Dock native resource and instrument checks (neutral inputs)", "Offscreen Dock instrument images require the native display."],
  ["Window/input native contracts", "Native window and input probes need a display."],
  ["AppKit lifecycle and neutral surface checks", "The native lifecycle probe requires AppKit."],
  ["B05 primitive contracts", "The primitive executable is exercised in the full native lane."],
  ["SPI-gated cockpit tests", "The PR package plan selects affected tests. The train runs the fixed cockpit SPI filter even for web changes."],
  ["Require the mounted official Deck page and the reader route journey", "PR headless and selected GUI classes cover journeys. The train also requires the official Deck, all reader routes and shared resource tests on every merge."],
  ["Synthetic T2 geometry tests", "The official Dock package is tested when touched. The train always runs the full geometry suite."],
  ["Generic material seam (no GUI)", "The train exercises the official material seam with a fixed filter, including classes outside the PR selection."],
  ["Owner-accepted native Dock regression (no GUI)", "The S1 gallery needs the official Dock and a native display."],
  ["Original vendor marks and native fonts (no GUI)", "The train always tests the native resource package, including changes outside its package graph."],
  ["Host port lifecycle, identity and factory regressions (no GUI)", "The train runs the complete host-port and factory filters beyond the selected PR classes."],
  ["Compile and test without posting input or requesting permissions", "The StatusMenu test SPI is exercised in the native pointer helper leg."],
  ["Scoped menu locator and native receipt tests (no input/AX query)", "Native receipt and menu tests require the compiled pointer helper."],
  ["Compile and test the standalone native adapter with fake matchers only", "The train tests the credential adapter in isolation even when no package input changed."],
  ["Build two clean universal helpers and prove byte identity", "The immutable universal helper requires clean builds of both architectures."],
  ["Exercise unchanged packaging validators and real denial protocol", "Real denial requires the built universal helper."],
  ["Verify the helper hash and record checksums", "Candidate identity depends on the universal binary."],
  ["Summarize the unapproved candidate identity", "Main-only candidate evidence."],
  ["Check smoke assertions and release identity negative controls", "The app-smoke negative controls are paired with the packaged app."],
  ["Fetch the approved prebuilt credential helper", "Packaging needs the approved binary from the producer."],
  ["Build smoke CLI archives from this commit", "Smoke packaging builds the source CLI."],
  ["Build the app engine from this commit", "Release packaging builds the source CLI."],
  ["Package the actual Apple silicon app with unverified consent identity", "Smoke packaging requires a native Apple silicon app."],
  ["Verify the smoke helper against this commit", "Check the packaged smoke binary against its source."],
  ["Assert packaged production wiring (known baseline failures remain red)", "Requires the packaged app and its unverified consent identity."],
  ["Zip the packaged native app for on-device checks", "Train artifact for on-device verification."],
  ["Build the Apple silicon release app (ad-hoc only)", "Release packaging requires the official edition and pinned archives."],
  ["Require the one-app name, identifier and official edition", "Inspect the packaged official release."],
  ["Require the bundled helper to match this commit", "Inspect the release bundle against the verified build."],
  ["Reject known private SPI in the built release binary", "The release guard inspects the built binary."],
  ["Archive checked Apple silicon neutral app", "Archive the checked release for downstream evidence."],
  ["Assemble and seal candidate, archive, and generate U14 manifest", "Candidate identity and manifest require the assembled app."],
  ["Source policy and part E regression checks", "Source policy runs before merge. The Mac runner tests cover the synthetic bundle harness."],
  ["Build actual bundle, launch synthetic app, collect AX and offscreen evidence", "Requires a packaged candidate and native accessibility evidence."],
  ["Build the official cockpit and its pins", "The PR build generates both bundles. The performance run uses the official build for measurement."],
  ["Canonical web/native pin regression (no GUI)", "PR builds generate pins. The train also executes the web tests against the native regression configuration."],
  ["Native protocol, bundle and actual EngineClient regressions (no GUI)", "The train runs every CockpitWeb test with the real CLI beyond the touched-package plan."],
  ["Compile production without test SPI", "Release configuration is compiled independently of the PR debug build."],
  ["Compile wired verification host (not execution)", "The wired host requires the native SPI configuration."],
  ["Compile actual product and guard its Dock/menu cockpit action (no windows)", "The train requires the full real-CLI entry, runtime and card journeys beyond selected PR classes."],
  ["Emit captures through the real Go test seam", "Go generator tests run before merge. The train also regenerates captures for the Swift decoder."],
  ["App integration tests, GUI leg (window-server classes; the rest run in native-headless)", "The PR selector leaves unrelated, owner-only, unstable, deferred and over-cap classes in the train."],
  ["third-party notices: shipped coverage, generated notices and Swift manifests", "Linux checks the notices. The additional Swift manifest check requires the Mac toolchain."],
]);

// The native verification step has two independent discoveries. Both must
// survive in one Linux job with the correct toolchain, even though the Swift
// part of the step has a train-only remainder.
function verificationChecks({ workflows }, step) {
  const suite = workload(step).filter((line) => line.startsWith("python -m unittest discover "));
  const linux = workflows.get("ci.yml");
  if (!("pull_request" in linux.on) || !suite.length) return false;
  return Object.values(linux.jobs).some((job) => {
    if (job["runs-on"] !== "ubuntu-24.04" || job.if?.includes("&& github.event_name != 'pull_request'")) return false;
    const index = job.steps.findIndex((s) => s.run && !s["continue-on-error"] && s.if !== "${{ false }}" &&
      suite.every((line) => workload(s).includes(line)));
    if (index < 0) return false;
    const setup = job.steps.slice(0, index);
    return setup.filter((s) => s.uses?.startsWith("actions/setup-python@")).at(-1)?.with["python-version"] === "3.9" &&
      setup.some((s) => s.uses?.startsWith("actions/setup-go@"));
  });
}

function macCoverage(inputs, exceptions = macExceptions) {
  const checks = beforeMergeSteps(inputs);
  const commands = new Set(checks.flatMap(workload));
  const nodeTests = new Set([...commands].filter((line) => line.startsWith("node --test "))
    .flatMap((line) => line.split(" ").slice(2)));
  const steps = trainMacSteps(inputs);
  const shared = steps.filter(({ leg }) => SHARED_MAC_CURRENT.includes(leg));
  const used = new Set();
  const problems = [];
  const prBuild = checks.find((s) => s.run.includes("scripts/mac-compile/run.sh") && s.env?.PHASE === "build");
  const gui = checks.some((s) => s.run.split("\n").some((line) => line.trim() === "bash desktop/native/tools/ci/pr-gui-classes.sh"));
  for (const { leg, step } of steps) {
    const name = step.name ?? step.uses ?? step.run.trim();
    // Standard actions stage the checkout, tools, caches and evidence.
    // A new action outside these operations needs its own proof or reason.
    if (step.uses && /^actions\/(checkout|setup-node|setup-python|setup-go|upload-artifact|cache)@/.test(step.uses)) continue;
    const lines = step.run ? workload(step) : [];
    if (lines.some((line) => line.startsWith("python -m unittest discover -s desktop/native/verification ")) &&
        !verificationChecks(inputs, step)) {
      problems.push(leg + ": missing Ubuntu 24.04 discovery with Python 3.9 and Go");
      continue;
    }
    if (step.run?.includes("AppIntegration") && step.run.includes("--leg") && step.run.includes("gui") && !gui) {
      problems.push(leg + ": missing PR GUI selection");
      continue;
    }
    if (lines.length && lines.every((line) => commands.has(line) ||
        (line.startsWith("node --test ") && nodeTests.has(line.slice("node --test ".length))))) continue;
    if (step.run && /^(?:mkdir -p \.\.\/\.tmp\n)?go build -o \.\.\/\.tmp\/u11-cli \.\/cmd\/modelplan\s*$/.test(step.run) &&
        commands.has('go -C cli build -o "$RUNNER_TEMP/u11-cli" ./cmd/modelplan')) continue;
    if (prBuild && step.run?.startsWith("swift build --package-path desktop/native") &&
        /^swift build --package-path desktop\/native(?:\/ModelPlanAppIntegration)? (?:--scratch-path "\$HEADLESS_SCRATCH" )?--jobs 2(?: --build-tests)?\s*$/.test(step.run)) continue;
    if (step.run?.includes('"$partition" plan --static') && checks.some((s) => s.name === name &&
        lines.filter((line) => line.includes(" plan --static") || line.startsWith("swift test ")).every((line) => workload(s).includes(line)) &&
        s.run.includes('"$partition" verify') && s.run.includes("--leg headless"))) continue;
    if (leg === "fallback" && shared.some((s) => s.step.run && step.run &&
        workload(s.step).join("\n") === lines.join("\n"))) continue;
    if (step.run && checks.some((s) => s.name === name && lines.every((line) => workload(s).includes(line) ||
        line.startsWith("echo \"HEADLESS_BIN=")))) continue;
    if (exceptions.get(name)?.trim()) used.add(name);
    else problems.push(leg + ": " + name);
  }
  for (const name of exceptions.keys()) if (!used.has(name)) problems.push("obsolete exception: " + name);
  return problems;
}

test("#3603: every executable Mac step has pre-merge evidence or a reason", () => {
  assert.deepEqual(macCoverage(macCoverageInputs()), []);
});

test("#3603: a new executable step inside a train composite is refused", () => {
  const inputs = macCoverageInputs();
  const { job, step } = Object.values(SHARED_MAC_LEGS)[0];
  const action = inputs.train[job].steps.find((s) => s.name === step).uses;
  inputs.actions.get(action).push({ name: "Extra suite", run: "swift test --filter ExtraSuite" });
  assert.deepEqual(macCoverage(inputs), [job + ": Extra suite"]);
});

test("#3603: losing one Linux discovery breaks verification coverage", () => {
  const inputs = macCoverageInputs();
  const steps = inputs.workflows.get("ci.yml").jobs.checks.steps;
  const verification = steps.find((step) => step.run?.includes("desktop/native/verification/tests"));
  verification.run = verification.run.split("\n").filter((line) => !line.includes("desktop/native/verification/tests")).join("\n");
  assert.deepEqual(macCoverage(inputs), [
    "native: missing Ubuntu 24.04 discovery with Python 3.9 and Go",
    "u11-native:native: Public numerical receipt privacy",
  ]);
});

test("#3603: a floating runner image cannot guarantee the Python 3.9 build", () => {
  const inputs = macCoverageInputs();
  inputs.workflows.get("ci.yml").jobs.checks["runs-on"] = "ubuntu-latest";
  assert.deepEqual(macCoverage(inputs), ["native: missing Ubuntu 24.04 discovery with Python 3.9 and Go"]);
});

test("#3603: an exception for an absent step is refused", () => {
  const exceptions = new Map(macExceptions).set("Retired suite", "Old toolchain");
  assert.deepEqual(macCoverage(macCoverageInputs(), exceptions), ["obsolete exception: Retired suite"]);
});

test("#2540: the four added checks keep their environment and files to themselves and can upload again on a rerun", () => {
  const read = (path) => parseWorkflowYaml(fs.readFileSync(new URL("../../" + path, import.meta.url), "utf8")).doc;
  const train = read(".github/workflows/train.yml");
  const uploads = [];
  for (const key of ["desktop:cockpit-spi-tests", "official-dock:geometry", "desktop:app-smoke", "macos-distribution:neutral-build"]) {
    const { job, step } = SHARED_MAC_LEGS[key];
    const { steps } = read(".github/actions/train-mac/" + step + "/action.yml").runs;
    const text = JSON.stringify(steps);
    assert.equal(train.jobs[job].steps.find((s) => s.name === step).env.TMPDIR, "${{ runner.temp }}/" + step + "/tmp");
    assert.doesNotMatch(text, /GITHUB_ENV|GITHUB_PATH/, step + " leaves no environment for the next check");
    // Everything in the runner's temp directory is below the check's own folder.
    for (const [, path] of text.matchAll(/(?:\$RUNNER_TEMP|\$\{\{ runner\.temp \}\})\/([a-z0-9-]+)/g)) assert.equal(path, step);
    uploads.push(...steps.filter((s) => s.uses?.startsWith("actions/upload-artifact@")).map((s) => s.with));
    if (!["app-smoke", "neutral-build"].includes(step)) continue;
    // The original job exported the pinned Xcode to every later step.
    const pinned = steps.slice(steps.findIndex((s) => s.id === "xcode") + 1).filter((s) => s.run);
    assert.equal(pinned.length, step === "neutral-build" ? 8 : 7);
    for (const s of pinned) assert.equal(s.env?.DEVELOPER_DIR, "${{ steps.xcode.outputs.DEVELOPER_DIR }}", s.name);
  }
  const attempt = "${{ github.run_attempt != 1 && format('-attempt-{0}', github.run_attempt) || '' }}";
  assert.deepEqual(uploads.map((w) => [w.name, w.overwrite]), [["s1-regression-actuals" + attempt, undefined],
    ["native-app-unverified-${{ github.sha }}", true], ["packaged-app-smoke-report" + attempt, undefined], ["modelplan-macos-neutral-unsigned", true]]);
});

test("#1952: a shared acquisition miss keeps the hosted retry and reads physical evidence once", async () => {
  const { fallbackPlan, NOT_ACQUIRED, readCapacity } = await import("../train/fallback.mjs");
  const r = run(A, { run_attempt: 2, conclusion: "failure" });
  const records = sharedJobs(r);
  const shared = records.find((j) => j.name === SHARED_MAC_CHECKS);
  const dock = records.find((j) => j.name === SHARED_MAC_DOCK);
  Object.assign(shared, { runner_name: "", runner_group_name: "", conclusion: "cancelled", steps: [] });
  const earlier = { ...shared, id: nextId++, run_attempt: 1 };
  const notes = new Set([shared.id, earlier.id]);
  const gh = { get: async (path) => {
    assert.equal(path, "/check-runs/" + shared.id + "/annotations");
    reads++;
    return [{ message: NOT_ACQUIRED }];
  }};
  let reads = 0;
  const capacity = await readCapacity(gh, r, records);
  assert.equal(reads, 1);
  assert.equal(trainVerdict({ run: r, jobs: records, sha: A, capacity }).state, "unverified");
  assert.equal(requeuePlan({ runs: [r], jobs: records, notes: new Map([[shared.id, [NOT_ACQUIRED]]]) }).run, r.id);
  assert.deepEqual(fallbackPlan({ run: r, jobs: records, history: [earlier], notes }), []);
  const third = { ...r, run_attempt: 3 };
  const thirdJobs = records.map((j) => ({ ...j, run_attempt: 3 }));
  assert.deepEqual(fallbackPlan({ run: third, jobs: thirdJobs, history: [earlier], notes }).sort(), [
    "claude-code-macos", "fake-contract", "notices-macos", "pointer-helper", "swift-decoder", "u14-engine-drive",
  ]);
  const missedDock = { ...dock, run_attempt: 3, runner_name: "", runner_group_name: "", conclusion: "cancelled", steps: [] };
  assert.deepEqual(fallbackPlan({ run: third, jobs: [missedDock], history: [], notes: new Set([dock.id]) }).sort(),
    ["dock-contracts", "geometry"]);
});

test("#1952: a shared Mac job requires exact hosted step evidence and can carry a successful retry", () => {
  const r = run(A, { run_attempt: 2 });
  for (const group of SHARED_MAC_CURRENT) {
    const items = sharedJobs(r);
    const mac = items.find((j) => j.name === group);
    const current = items.filter((j) => j !== mac);
    const carried = [{ ...mac, run_attempt: 1 }];
    assert.equal(trainVerdict({ run: r, jobs: current, carried, sha: A }).state, "pass");
    for (const invalid of [
      { ...mac, ...OWNER_NONGUI },
      { ...mac, head_sha: B },
      { ...mac, head_sha: undefined },
      { ...mac, runner_name: "" },
      { ...mac, conclusion: "failure" },
      { ...mac, steps: [...mac.steps, mac.steps[0]] },
      { ...mac, run_attempt: 1 },
    ]) assert.equal(trainVerdict({ run: r, jobs: [...current, invalid], sha: A }).state, "fail");
    assert.equal(trainVerdict({ run: r, jobs: [...items, { ...mac, id: nextId++ }], sha: A }).state, "fail");
    assert.equal(trainVerdict({ run: r, jobs: current, carried: [...carried, { ...carried[0], id: nextId++ }], sha: A }).state, "fail");
  }
});

test("D857: hosted-u11-native (macos-15) is the required initial U11 leg", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/train.yml", import.meta.url), "utf8");
  assert.ok(!/task: u11-native/.test(text), "no trusted-mac u11-native call in the train");
  assert.ok(!/train-u11-native/.test(text));
  assert.ok(!POLICY.legs.some((l) => l.key === "u11-native" || /u11-native/.test(l.job)), "train-ok requires no u11-native owner leg");
  assert.match(text, /\n  hosted-u11-native:\n/);
});

test("policy legs are exactly train.yml's trusted-mac calls, by the job names GitHub reports", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/train.yml", import.meta.url), "utf8");
  const plan = parseWorkflowYaml(text).doc.jobs;
  const calls = Object.entries(plan).filter(([id, job]) => id !== "fallback" && job.uses?.includes("/trusted-mac.yml@"));
  const named = { "native-headless": "native-headless (macos-latest)", perf: "perf (macos-15)", transport: "transport", sequences: "sequences" };
  const owner = calls.filter(([id]) => id !== "native");
  assert.deepEqual(owner.map(([, job]) => job.name + " / " + named[job.with.task]).sort(), POLICY.legs.filter((l) => l.key !== "native" && !SHARED_MAC_LEGS[l.key]).map((l) => l.key === "perf" ? l.hostedFallback.job : l.job).sort());
  for (const [id, job] of owner) assert.equal(job.with.os, id === "perf" ? "macos-15" : "macos-latest", id);
  assert.equal(plan.native.name + " / " + plan.native.with.task + " (" + plan.native.with.os + ")",
    POLICY.legs.find((l) => l.key === "native").hostedFallback.job);
  for (const [, job] of calls) assert.match(job.uses, /^modelplan\/modelplan\/\.github\/workflows\/trusted-mac\.yml@[0-9a-f]{40}$/);
  assert.equal(new Set(calls.map(([, job]) => job.uses)).size, 1, "one pin");
  const hostedCalls = [...text.matchAll(/\n  (hosted-[a-z0-9-]+):\n    name: \1\n    needs: \[plan, release-inputs\]\n(?:    if: [^\n]+\n)?    permissions:\n(?:      [a-z-]+: (?:read|write)\n)+    uses: \.\/(\.github\/workflows\/[a-z0-9-]+\.yml)\n/g)];
  const expectedCalls = new Set(HOSTED_MAC_LEGS.filter((l) => l.trainLinux || !SHARED_MAC_LEGS[stem(l.workflow) + ":" + l.key]).map((l) => l.workflow));
  assert.deepEqual(hostedCalls.map((m) => m[2]).sort(), [...expectedCalls].sort(), "train.yml calls each workflow with a separate hosted leg or remaining Linux checks");
  for (const m of hostedCalls) assert.equal(m[1], "hosted-" + m[2].split("/").pop().replace(/\.yml$/, ""));
  assert.equal(calls.length + hostedCalls.length + 3, (text.match(/\n    uses: /g) || []).length, "one pinned fallback call, one pool selector, and one inventory read");
  for (const w of HOSTED_WORKFLOWS) assert.match(fs.readFileSync(new URL("../../" + w, import.meta.url), "utf8"), /\non:\n(?:  #.*\n)*  workflow_call:\n/, w + " can be called");
  assert.match(text, /\n  plan:\n    if: \$\{\{ github\.repository == 'modelplan\/modelplan' && github\.ref == 'refs\/heads\/main' && github\.ref_protected && vars\.MAIN_TRAIN == 'on' \}\}\n/);
  const live = text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  assert.doesNotMatch(live, /pull_request|merge_group|schedule/);
  assert.deepEqual(plan["nongui-pool"].secrets, { RUNNER_INVENTORY_TOKEN: "${{ secrets.RUNNER_INVENTORY_TOKEN }}" });
  assert.deepEqual(live.match(/^.*secrets\..*$/gm), ["      RUNNER_INVENTORY_TOKEN: ${{ secrets.RUNNER_INVENTORY_TOKEN }}"]);
  assert.match(text, /\npermissions:\n  contents: read\n/);
  // GUI share is never narrowed for the train.
  assert.equal(plan.native.with.gui_classes, "full");
});

test("train-ok.yml listens to the train and to every hosted-leg workflow, and runs main's script with only what it writes", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/train-ok.yml", import.meta.url), "utf8");
  const listed = /workflows:\n((?:      - .*\n)+)/.exec(text)[1].split("\n").filter(Boolean).map((l) => l.replace(/^      - /, ""));
  const post = fs.readFileSync(new URL("../../.github/workflows/post-merge-hosted.yml", import.meta.url), "utf8");
  const hosted = /workflows:\n((?:      - .*\n)+)/.exec(post)[1].split("\n").filter(Boolean).map((l) => l.replace(/^      - /, ""));
  assert.deepEqual(listed, ["main train"], "the train itself carries every leg; no other workflow wakes the publisher");
  assert.equal(hosted.length, HOSTED_WORKFLOWS.length + 1, "every hosted-leg workflow (train off) and the train");
  assert.match(text, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /\n    environment: merge-gates\n    permissions:\n      contents: read\n      checks: write\n      actions: read\n/, "the workflow token cannot write green");
  assert.match(text, /uses: actions\/create-github-app-token@[0-9a-f]{40} # v3\.4\.0\n        with:\n          app-id: \$\{\{ secrets\.GATES_APP_ID \}\}\n          private-key: \$\{\{ secrets\.GATES_APP_PRIVATE_KEY \}\}\n/);
  assert.match(text, /GREEN_TOKEN: \$\{\{ steps\.gates_app\.outputs\.token \}\}/);
  assert.match(text, /concurrency:\n  group: train-ok\n  cancel-in-progress: false\n/);
  assert.match(text, /vars\.MAIN_TRAIN == 'on'/);
  assert.doesNotMatch(text, /pull_request|self-hosted/);
  // The publish job holds only the gates App's two secrets; WP3's revert job is the only holder of the author token (trainOkProblems in workflow-policy.mjs).
  assert.deepEqual([...text.split("\n  publish:\n")[1].split(/\n  [a-z-]+:\n/)[0].matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]), ["GATES_APP_ID", "GATES_APP_PRIVATE_KEY"]);
  assert.deepEqual([...text.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]), ["GATES_APP_ID", "GATES_APP_PRIVATE_KEY", "TRAIN_REVERT_TOKEN"]);
});

test("runnerOk: owner legs need an owner Mac of the right pool; any accepts hosted", () => {
  assert.ok(runnerOk(OWNER_GUI, "owner-gui"));
  assert.ok(!runnerOk(OWNER_GUI, "owner-nongui"));
  assert.ok(runnerOk(OWNER_NONGUI, "owner-nongui"));
  assert.ok(!runnerOk(OWNER_NONGUI, "owner-gui"));
  assert.ok(!runnerOk(HOSTED, "owner-gui"));
  assert.ok(!runnerOk({ ...OWNER_GUI, runner_group_name: "GitHub Actions" }, "owner-gui"), "hosted group with a self-hosted label");
  assert.ok(!runnerOk({ ...OWNER_GUI, runner_name: "" , runner_group_name: null }, "owner-gui"), "never assigned (offline pool)");
  assert.ok(runnerOk(HOSTED15, "any"));
});

test("a complete train on owner hardware passes; it is judged only for its own commit", () => {
  const r = run(A);
  assert.equal(trainVerdict({ run: r, jobs: jobs(r), sha: A }).state, "pass");
  assert.equal(trainVerdict({ run: r, jobs: jobs(r), sha: B }).state, "void", "a neighbouring commit gets nothing from A's run");
  assert.equal(trainVerdict({ run: { ...r, path: ".github/workflows/desktop.yml" }, jobs: jobs(r), sha: A }).state, "void");
  assert.equal(trainVerdict({ run: { ...r, head_branch: "x" }, jobs: jobs(r), sha: A }).state, "void");
  assert.equal(trainVerdict({ run: { ...r, event: "pull_request" }, jobs: jobs(r), sha: A }).state, "void");
});

test("#2459: the train accepts GitHub-hosted native-headless evidence and still requires it to pass", () => {
  const r = run(A);
  const verdict = (nativeHeadless) => trainVerdict({ run: r, jobs: jobs(r, { "native-headless": nativeHeadless }), sha: A });
  assert.equal(verdict(HOSTED).state, "pass");
  assert.deepEqual(verdict({ ...HOSTED, conclusion: "failure" }).failed.map(({ key, cls }) => [key, cls]), [["native-headless", "product"]]);
  for (const wrongRunner of [HOSTED15, OWNER_GUI, { ...HOSTED, runner_name: "" }]) {
    assert.deepEqual(verdict(wrongRunner).failed.map(({ key, cls }) => [key, cls]), [["native-headless", "infrastructure"]]);
  }
});

test("canary: a missing owner class, a hosted measure-only pass, a superseded attempt or an offline runner cannot pass", () => {
  const r = run(A);
  const missing = trainVerdict({ run: r, jobs: jobs(r, { native: { absent: true } }), sha: A });
  assert.equal(missing.state, "fail");
  assert.deepEqual(missing.failed.map((f) => [f.key, f.cls]), [["native", "missing"]]);
  const hostedPerf = trainVerdict({ run: r, jobs: jobs(r, { perf: HOSTED }), sha: A });
  assert.equal(hostedPerf.state, "fail");
  assert.deepEqual(hostedPerf.failed.map((f) => [f.key, f.cls]), [["perf", "infrastructure"]]);
  // The hosted fallback refused the leg (trusted-mac's train guard): infrastructure, never a product failure.
  const refused = trainVerdict({ run: r, jobs: jobs(r, { native: { ...HOSTED, conclusion: "failure" } }), sha: A });
  assert.deepEqual(refused.failed.map((f) => [f.key, f.cls]), [["native", "infrastructure"]]);
  const product = trainVerdict({ run: r, jobs: jobs(r, { native: { conclusion: "failure" } }), sha: A });
  assert.deepEqual(product.failed.map((f) => [f.key, f.cls]), [["native", "product"]]);
  // Attempt 2 is the run's current attempt: attempt 1's green jobs do not count.
  const r2 = run(A, { run_attempt: 2 });
  const old = jobs({ ...r2, run_attempt: 1 });
  assert.notEqual(trainVerdict({ run: r2, jobs: old, sha: A }).state, "pass");
  const superseded = trainVerdict({ run: r2, jobs: [jobs(r2)[0], ...old.slice(1)], sha: A });
  assert.equal(superseded.state, "fail");
  assert.ok(superseded.failed.every((f) => f.cls === "missing" && /superseded/.test(f.why)));
  const mixed = trainVerdict({ run: r2, jobs: [...old, ...jobs(r2, { native: { conclusion: "failure" } })], sha: A });
  assert.deepEqual(mixed.failed.map((f) => f.key), ["native"]);
  // A rerun in progress, or a leg waiting for an offline owner Mac, keeps the run unfinished: pending, never pass.
  assert.equal(trainVerdict({ run: run(A, { status: "in_progress", conclusion: null }), jobs: [], sha: A }).state, "pending");
  assert.equal(trainVerdict({ run: r, jobs: jobs(r, { native: { status: "queued", conclusion: null, runner_name: "", runner_group_name: null } }), sha: A }).state, "fail");
  // A leg reported at another commit, a plan that did not run (switch off), a duplicate job: fail.
  assert.equal(trainVerdict({ run: r, jobs: jobs(r, { perf: { head_sha: B } }), sha: A }).state, "fail");
  // A green leg next to a plan that did not succeed (impossible through needs:, so a forged or edited run): fail.
  assert.equal(trainVerdict({ run: r, jobs: jobs(r).map((j) => (j.name === "plan" ? { ...j, conclusion: "skipped" } : j)), sha: A }).state, "fail");
  // Switch off (MAIN_TRAIN unset): the plan skipped and so did every leg. No train: void, no status.
  const off = jobs(r).map((j) => (j.name === "plan" ? { ...j, conclusion: "skipped" } : { ...j, conclusion: "skipped", started_at: null, runner_name: "" }));
  assert.equal(trainVerdict({ run: r, jobs: off, sha: A }).state, "void");
  const dup = jobs(r); dup.push({ ...dup[1] });
  assert.equal(trainVerdict({ run: r, jobs: dup, sha: A }).state, "fail");
});

test("canary: a coalesced-away commit acquires no evidence and no status", () => {
  const coalesced = run(B, { conclusion: "cancelled" });
  const v = trainVerdict({ run: coalesced, jobs: [], sha: B });
  assert.equal(v.state, "void");
  assert.equal(statusFor(v.state, "x"), null);
  // A train cancelled after its legs started is not coalesced: it fails (infrastructure), it does not vanish.
  const started = run(B, { conclusion: "cancelled" });
  const cancelled = trainVerdict({ run: started, jobs: jobs(started, { native: { conclusion: "cancelled" } }), sha: B });
  assert.equal(cancelled.state, "fail");
  assert.deepEqual(cancelled.failed.map((f) => [f.key, f.cls]), [["native", "infrastructure"]]);
});

test("latestPerSha keeps the newest main train run per commit and nothing else", () => {
  const old = run(A, { conclusion: "success" }), newer = run(A, { conclusion: "failure" }), pr = run(B, { event: "pull_request" }), other = run(C, { path: ".github/workflows/ci.yml" });
  const m = latestPerSha([old, newer, pr, other]);
  assert.deepEqual([...m.keys()], [A]);
  assert.equal(m.get(A).id, newer.id);
});

test("a raced reservation cannot poison a valid train at its actual head or earn proof", async () => {
  const valid = run(B, { event: "workflow_dispatch", display_title: "main train " + B });
  const raced = run(B, { event: "workflow_dispatch", display_title: "main train " + A, conclusion: "failure" });
  assert.equal(latestPerSha([valid, raced]).get(B).id, valid.id);
  assert.equal(trainVerdict({ run: raced, jobs: jobs(raced), sha: B }).state, "void");
  const gh = fakeGitHub({ trainRuns: [valid, raced], jobsByRun: { [valid.id]: jobs(valid), [raced.id]: [], ...walksOf(walkOf(B)) }, green: B, runsById: { 77: walkOf(B) } });
  assert.equal((await buildCheck({ gh, git: lineGit([B, G0]), sha: B, walkthroughRun: "77" })).ok, true);
});

test("green moves forward only: newest passing descendant, never backwards or sideways", () => {
  const line = [D, C, B, A, G0]; // main first-parent, newest first
  const isAncestor = (x, y) => line.indexOf(x) >= line.indexOf(y);
  assert.equal(nextGreen({ current: G0, passing: new Set([A, C]), order: line, isAncestor }), C);
  assert.equal(nextGreen({ current: C, passing: new Set([A, C]), order: line, isAncestor }), null, "already there");
  assert.equal(nextGreen({ current: C, passing: new Set([A]), order: line, isAncestor }), null, "an older pass never moves it back");
  assert.equal(nextGreen({ current: null, passing: new Set([B]), order: line, isAncestor }), B);
  assert.equal(nextGreen({ current: sha("e"), passing: new Set([D]), order: line, isAncestor: () => false }), null, "not a descendant: never sideways");
});


test("canary: every hosted macOS leg is required in the train: absent, cancelled, skipped or red holds it (macrevb-1543-2)", () => {
  const r = run(A);
  assert.equal(trainVerdict({ run: r, jobs: jobs(r), sha: A }).state, "pass", "control: all owner and hosted legs green at the commit");
  const dock = "dock-host-port:contracts";
  assert.ok(hostedLegs().some((l) => l.key === dock));
  // A Settings-manifest change that the Dock workflow's push paths miss: the train still ran (and needs) Dock's leg.
  for (const [over, cls] of [[{ absent: true }, "missing"], [{ conclusion: "skipped" }, "missing"], [{ conclusion: "cancelled" }, "infrastructure"], [{ conclusion: "failure" }, "product"]]) {
    const v = trainVerdict({ run: r, jobs: jobs(r, { [dock]: over }), sha: A });
    assert.equal(v.state, "fail", JSON.stringify(over));
    assert.deepEqual(v.failed.map((f) => [f.key, f.cls]), [[dock, cls]]);
  }
  const stray = jobs(r, { [dock]: { absent: true } }).concat([{ id: 1, name: "other / contracts", status: "completed", conclusion: "success", run_attempt: 1, head_sha: A, ...HOSTED15 }]);
  assert.equal(trainVerdict({ run: r, jobs: stray, sha: A }).state, "fail", "a same-named job outside the hosted call does not count");
  assert.equal(hostedLegs().length, 15, "sixteen hosted workflows minus the frozen journey");
});

// D890: transport and sequences no longer run on pull requests, so the train is the first Mac run of them: red, skipped or absent holds it.
test("D890: the train still requires transport and sequences on a Mac; a red one turns it red", () => {
  const r = run(A);
  for (const key of ["transport", "sequences"]) {
    for (const [over, cls] of [[{ conclusion: "failure" }, "product"], [{ conclusion: "skipped" }, "missing"], [{ absent: true }, "missing"]]) {
      const v = trainVerdict({ run: r, jobs: jobs(r, { [key]: over }), sha: A });
      assert.equal(v.state, "fail", key + " " + JSON.stringify(over));
      assert.deepEqual(v.failed.map((f) => [f.key, f.cls]), [[key, cls]]);
    }
  }
});

// A fake GitHub: routes by path, records writes. gh.app: the gates App view (its own bypass; the only green writer).
// state.later / state.replace change what a listing of the runs AT a commit returns (a newer run, a rerun of the same id);
// hooks[name]() runs when that read happens, to move evidence between two reads.
const PUBLISHER_ONLY = ["creation", "update", "deletion", "non_fast_forward"].map((type) => ({ type, ruleset_id: 28870739 }));
function fakeGitHub({ trainRuns, jobsByRun, green, checks = {}, runsById = {}, rules = PUBLISHER_ONLY, ruleset = null, appRuleset = null, hooks = {} }) {
  let checkId = 1;
  const writes = [];
  const state = { g: green, later: [], replace: {} };
  const gh = {
    writes, state,
    all: async (path) => {
      if (/^\/actions\/workflows\/train\.yml\/runs/.test(path)) {
        const m = /head_sha=([0-9a-f]{40})/.exec(path);
        if (!m) return trainRuns;
        hooks.runsAt?.();
        return [...trainRuns, ...state.later].filter((r) => r.head_sha === m[1]).map((r) => state.replace[r.id] ?? r);
      }
      const j = /^\/actions\/runs\/(\d+)\/(?:attempts\/\d+\/)?jobs/.exec(path);
      if (j) return jobsByRun[j[1]] ?? [];
      throw new Error("unexpected " + path);
    },
    get: async (path) => {
      if (path === "/git/ref/heads/green") { hooks.green?.(); if (!state.g) throw new Error("GET x: HTTP 404 Not Found"); return { object: { sha: state.g } }; }
      if (/^\/commits\/[0-9a-f]{40}\/check-runs\?check_name=train-(?:ok|scoped)/.test(path)) { hooks.checks?.(); return { check_runs: checks[path.slice(9, 49)] ?? [] }; }
      if (path === "/rules/branches/green") { hooks.rules?.(); return rules; }
      if (/^\/rulesets\/\d+$/.test(path)) { if (ruleset === "unreadable") throw new Error("GET x: HTTP 404"); return ruleset ?? { id: 28870739, enforcement: "active" }; }
      if (path === "/rules/branches/green" && rules === "unreadable") throw new Error("GET x: HTTP 403");
      const r = /^\/actions\/runs\/(\d+)$/.exec(path);
      if (r) { hooks.run?.(r[1]); return runsById[r[1]] ?? trainRuns.find((x) => String(x.id) === r[1]); }
      throw new Error("unexpected " + path);
    },
    post: async (path, body) => {
      writes.push(["post", path, body, "workflow"]);
      if (path === "/check-runs") (checks[body.head_sha] ??= []).push({ ...body, id: checkId++, app: { id: 15368 } });
    },
    patch: async (path, body) => { writes.push(["patch", path, body, "workflow"]); },
  };
  gh.app = {
    get: async (path) => {
      if (/^\/rulesets\/\d+$/.test(path)) return appRuleset ?? { current_user_can_bypass: "always", bypass_actors: [{ actor_id: GATES_APP_ID, actor_type: "Integration", bypass_mode: "always" }] };
      throw new Error("app read " + path);
    },
    post: async (path, body) => { writes.push(["post", path, body, "app"]); if (path === "/git/refs") state.g = body.sha; },
    patch: async (path, body) => { writes.push(["patch", path, body, "app"]); if (path === "/git/refs/heads/green") state.g = body.sha; },
  };
  return gh;
}
const checkWrites = (gh) => gh.writes.filter((w) => w[1] === "/check-runs").map((w) => [w[2].head_sha, w[2].conclusion ?? w[2].status]);
const refWrites = (gh) => gh.writes.filter((w) => w[1].startsWith("/git/refs"));
const lineGit = (line) => ({
  firstParent: () => line, isAncestor: (x, y) => line.includes(x) && line.includes(y) && line.indexOf(x) >= line.indexOf(y), tree: (s) => "t" + s.slice(0, 5),
});
const pub = (gh, line, extra = {}) => publish({ gh, app: gh.app, git: lineGit(line), ...extra });

test("#4211: train-ok reports the lost owner job and the hosted retry from their own attempts", async () => {
  const first = run(A, { conclusion: "failure" });
  const retry = { ...first, run_attempt: 2, conclusion: "success" };
  const times = { created_at: "2026-01-01T00:00:00Z", started_at: "2026-01-01T00:00:10Z", completed_at: "2026-01-01T00:02:10Z" };
  const initial = jobs(first, { "native-headless": { ...times, conclusion: "failure", steps: [] } });
  initial.push({ name: "nongui-pool / pick", id: 88, run_attempt: 1, conclusion: "success" });
  const current = jobs(retry, { "native-headless": { ...HOSTED, ...times, created_at: null } });
  const gh = fakeGitHub({ trainRuns: [retry], jobsByRun: { [retry.id]: current }, green: G0 });
  const { all, get } = gh;
  gh.all = async (path) => path.endsWith("/attempts/1/jobs") ? initial : all(path);
  gh.get = async (path) => path === "/check-runs/88/annotations"
    ? [{ message: "Non-GUI selection: owner idle slot" }] : get(path);
  let summary;
  const result = await pub(gh, [A, G0], { summary: (text) => { summary = text; } });
  assert.equal(result.next, A);
  assert.ok(summary.includes(`train ${first.id}/1 native-headless pool=owner reason=owner idle slot wait=10s runtime=120s lost=yes`));
  assert.ok(summary.includes(`train ${first.id}/2 native-headless pool=hosted reason=train retry uses hosted macOS wait=unknown runtime=120s lost=no`));
  gh.get = get;
  const again = await pub(gh, [A, G0], { summary: (text) => { summary = text; } });
  assert.equal(again.records[0].state, "pass");
  assert.match(summary, /pool=owner reason=selection unavailable wait=10s/);
});

test("canary: pushes A, B, C during a train: the latest pending (C) runs, B acquires nothing, green moves A -> C (by the gates App)", async () => {
  const ra = run(A), rb = run(B, { conclusion: "cancelled" }), rc = run(C);
  const gh = fakeGitHub({ trainRuns: [rc, rb, ra], jobsByRun: { [ra.id]: jobs(ra), [rc.id]: jobs(rc) }, green: G0 });
  const r = await pub(gh, [C, B, A, G0]);
  assert.equal(r.next, C);
  assert.deepEqual(checkWrites(gh), [[C, "success"], [A, "success"]]);
  const posted = gh.writes.find((w) => w[1] === "/check-runs")[2];
  assert.equal(posted.name, "train-ok");
  assert.match(posted.external_id, /^train-ok:local:0:\d+:1$/, "names the publisher run and the judged train run and attempt");
  assert.equal(parseExternal(posted.external_id), null, "a local run is never a trusted publisher");
  assert.deepEqual(parseExternal("train-ok:5:1:" + rc.id + ":1"), { publisher: 5, publisherAttempt: 1, run: rc.id, attempt: 1 });
  assert.ok(!gh.writes.some((w) => w[1].includes(B)), "nothing for the coalesced-away commit");
  assert.deepEqual(refWrites(gh), [["patch", "/git/refs/heads/green", { sha: C, force: false }, "app"]]);
});

test("canary: while C's train is still running green stops at A; a red newest train leaves green on the last pass", async () => {
  const ra = run(A), rc = run(C, { status: "in_progress", conclusion: null });
  let gh = fakeGitHub({ trainRuns: [rc, ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0 });
  let r = await pub(gh, [C, B, A, G0]);
  assert.equal(r.next, A);
  assert.deepEqual(checkWrites(gh).filter((c) => c[0] === C), [[C, "in_progress"]]);
  const rc2 = run(C);
  gh = fakeGitHub({ trainRuns: [rc2, ra], jobsByRun: { [ra.id]: jobs(ra), [rc2.id]: jobs(rc2, { native: { conclusion: "failure" } }) }, green: A });
  r = await pub(gh, [C, B, A, G0]);
  assert.equal(r.next, null);
  assert.deepEqual(checkWrites(gh), [[C, "failure"], [A, "success"]]);
  assert.deepEqual(refWrites(gh), []);
  gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: null });
  await pub(gh, [A, G0]);
  assert.deepEqual(refWrites(gh), [["post", "/git/refs", { ref: "refs/heads/green", sha: A }, "app"]], "the first green is created by the gates App");
});

test("an unchanged check is skipped only when bound to a train-ok.yml run on main and the same train run and attempt", async () => {
  const ra = run(A);
  const pubRuns = { 9001: { id: 9001, path: ".github/workflows/train-ok.yml", head_branch: "main", event: "workflow_run" },
    9002: { id: 9002, path: ".github/workflows/ci.yml", head_branch: "main", event: "workflow_run" },
    9003: { id: 9003, path: ".github/workflows/train-ok.yml", head_branch: "x", event: "workflow_dispatch" } };
  const same = { name: "train-ok", id: 1, app: { id: 15368 }, status: "completed", conclusion: "success", external_id: "train-ok:9001:1:" + ra.id + ":1", output: { title: "train run " + ra.id + " attempt 1: every required Mac leg green" } };
  const once = async (check) => { const h = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0, checks: { [A]: [check] }, runsById: pubRuns }); await pub(h, [A, G0]); return checkWrites(h); };
  assert.deepEqual(await once(same), []);
  assert.deepEqual(await once({ ...same, app: { id: 999 } }), [[A, "success"]]);
  assert.deepEqual(await once({ ...same, external_id: "train-ok:9002:1:" + ra.id + ":1" }), [[A, "success"]], "another workflow posted it");
  assert.deepEqual(await once({ ...same, external_id: "train-ok:9003:1:" + ra.id + ":1" }), [[A, "success"]], "a non-main publisher run");
  assert.deepEqual(await once({ ...same, external_id: "train-ok:9001:1:" + (ra.id + 1) + ":1" }), [[A, "success"]], "another train run");
  assert.deepEqual(await once({ ...same, external_id: "forged" }), [[A, "success"]]);
});

test("canary: a later failed attempt on a commit that passed supersedes its success (newest check wins); green stays", async () => {
  const ra = run(A, { run_attempt: 2 });
  const okCheck = { name: "train-ok", id: 1, app: { id: 15368 }, status: "completed", conclusion: "success", output: { title: "x" } };
  const gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra, { native: { conclusion: "failure" } }) }, green: A, checks: { [A]: [okCheck] } });
  const r = await pub(gh, [A, G0]);
  assert.deepEqual(checkWrites(gh), [[A, "failure"]]);
  assert.equal(r.next, null);
  assert.deepEqual(refWrites(gh), [], "green never moves back");
  const { latestCheck } = await import("../train/train.mjs");
  assert.equal(latestCheck([okCheck, { ...okCheck, id: 2, conclusion: "failure" }, { ...okCheck, id: 3, app: { id: 999 } }]).conclusion, "failure");
  const older = run(A), newer = run(A, { conclusion: "failure" });
  const gh2 = fakeGitHub({ trainRuns: [older, newer], jobsByRun: { [older.id]: jobs(older), [newer.id]: jobs(newer, { native: { conclusion: "failure" } }) }, green: G0 });
  await pub(gh2, [A, G0]);
  assert.deepEqual(checkWrites(gh2), [[A, "failure"]]);
});

const walkOf = (s) => ({ id: 77, path: ".github/workflows/test-build-walkthrough.yml", head_branch: "main", event: "workflow_dispatch", head_sha: s, display_title: "Test build walkthrough " + s, status: "completed", conclusion: "success" });
// The walkthrough's job records of a green run: every leg passed (#3362).
const walkJobs = (walk, over = {}) => ["resolve", "walkthrough (dogfood-zh)", ...WALKTHROUGH_JOBS].map((name) => ({ id: nextId++, name, run_id: walk.id, head_sha: walk.head_sha, status: "completed",
  conclusion: "success", ...(name === "resolve" ? { runner_name: "GitHub Actions 2", labels: ["ubuntu-latest"] } : HOSTED15), ...(over[name] ?? {}) })).filter((j) => !j.absent);
const walksOf = (...walks) => Object.fromEntries(walks.map((w) => [w.id, walkJobs(w)]));
test("daily candidate binds every run and the private delivery to the same subject", async () => {
  const { candidate, proofFor, reusableChecks } = await import("../train/daily-candidate.mjs");
  const train = run(A);
  const walk = { ...walkOf(A), run_attempt: 1 };
  const proof = train.id + "-1.77-1";
  const version = "1.0.0-beta.8";
  const owner = { ...walk, id: 79, path: ".github/workflows/macos-release.yml", display_title: "Daily candidate " + A + " " + version + " " + proof };
  const runsById = { 77: walk, 79: owner };
  const trainJobs = jobs(train);
  const measurement = trainJobs.find(j => j.name === POLICY.legs.find(l => l.key === "perf").job);
  const gh = fakeGitHub({ trainRuns: [train], jobsByRun: { [train.id]: trainJobs, ...walksOf(walk) }, green: A, runsById });
  const job = (run, name, step) => ({ ...run, ...HOSTED15, name, run_id: run.id, steps: [{ name: step, status: "completed", conclusion: "success" }] });
  const delivery = job(owner, "sign", "Deliver the signed release candidate to a private draft (owner only)");
  gh.runJobs = async run => run.id === 79 ? [delivery] : trainJobs;
  const owners = [{ run: owner, sha: A, proof, version }];
  const git = lineGit([A, G0]);
  const ready = () => candidate(gh, owners, { git, checkTree: () => [] });
  assert.equal(await proofFor(gh, A, "77", git), proof);
  assert.deepEqual(await ready(), { sha: A, version, proof, delivery: "79-1", notes: {} });
  assert.equal(await candidate(gh, owners, { git, checkTree: () => ["notes zh"] }), null);
  for (const [item, change] of [
    [train, { run_attempt: 2 }], [walk, { display_title: "Test build walkthrough " + B }],
    [measurement, { conclusion: "failure" }], [measurement, { labels: ["self-hosted", "macos-15"] }],
    [delivery, { conclusion: "skipped" }], [owner, { conclusion: "failure" }],
  ]) {
    const original = { ...item };
    Object.assign(item, change);
    assert.equal(await ready(), null, JSON.stringify(change));
    Object.assign(item, original);
  }
  assert.equal(await proofFor(gh, A, "", git), null);

  // B3: the second day rediscovers the walkthrough independently of the failed delivery.
  const get = gh.get;
  gh.get = path => path.includes("test-build-walkthrough.yml/runs?") ? { workflow_runs: [walk] }
    : get(path);
  owner.conclusion = "failure";
  assert.equal(await ready(), null);
  const retry = () => reusableChecks(gh, A, git);
  assert.deepEqual(await retry(), { walk: 77 });
  assert.equal(await proofFor(gh, A, "77", git), proof);
  measurement.conclusion = "failure";
  assert.deepEqual(await retry(), { walk: 77 });
  measurement.conclusion = "success";
  walk.run_attempt = 2;
  walk.conclusion = "cancelled";
  assert.deepEqual(await retry(), {});
});

test("canary: a build needs a passing train at exactly its commit, green at or past it and the D553 walkthrough", async () => {
  const ra = run(A);
  const base = { trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra), ...walksOf(walkOf(A), { ...walkOf(B), id: 78 }) }, green: A, runsById: { 77: walkOf(A), 78: { ...walkOf(B), id: 78 } } };
  const git = lineGit([B, A, G0]);
  const check = (over, s, w) => buildCheck({ gh: fakeGitHub({ ...base, ...over }), git, sha: s, walkthroughRun: w });
  assert.equal((await check({}, A, "77")).ok, true);
  const neighbour = await check({}, B, "78");
  assert.equal(neighbour.ok, false, "the neighbouring commit has no train of its own");
  assert.match(neighbour.problems.join(" "), /no passing train at exactly/);
  assert.equal((await check({}, A, "78")).ok, false, "a walkthrough of another commit");
  assert.equal((await check({}, A, undefined)).ok, false, "no walkthrough");
  assert.equal((await check({ green: G0 }, A, "77")).ok, false, "green has not reached it");
  assert.equal((await check({}, "main", "77")).ok, false, "a branch name is not a commit");
});

test("#2584: even a green train cannot authorize an owner test with missing or failed walkthrough evidence", async () => {
  const train = run(A);
  const walk = { ...walkOf(A), run_attempt: 3 };
  const check = (walkthroughRun, conclusion) => buildCheck({
    gh: fakeGitHub({
      trainRuns: [train], green: A,
      jobsByRun: { [train.id]: jobs(train), [walk.id]: walkJobs(walk) },
      runsById: { [walk.id]: { ...walk, conclusion } },
    }),
    git: lineGit([A, G0]), sha: A, walkthroughRun,
  });
  const missing = await check("", "success");
  assert.equal(missing.ok, false);
  assert.match(missing.problems.join(" "), /--walkthrough-run is required/);
  const failed = await check("77", "failure");
  assert.equal(failed.ok, false);
  assert.match(failed.problems.join(" "), /not a green main dispatch or scheduled run/);
  const passed = await check("77", "success");
  assert.equal(passed.ok, true);
  assert.equal(passed.train.train.run, train.id);
  assert.equal(releaseProofOutputs(passed), `train=${train.id}/1\nwalkthrough=77/3\n`);
  assert.equal(releaseProofOutputs(failed), "");
  assert.equal(releaseProofOutputs({ ok: true, train: passed.train }), `train=${train.id}/1\n`);
});

test("TG-05: a scheduled walkthrough of B cannot release A; A's own scheduled or manual green can", async () => {
  const ra = run(A);
  const sched = (s, over = {}) => ({ ...walkOf(s), event: "schedule", head_sha: s, ...over });
  const base = { trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra), ...walksOf(walkOf(A), { ...sched(A), id: 79 }) }, green: A, runsById: { 77: walkOf(A), 78: sched(B), 79: { ...sched(A), id: 79 }, 80: sched(A, { head_sha: B }), 81: sched(A, { head_branch: "feature/x" }), 82: sched(A, { conclusion: "failure" }), 83: { ...sched(A), event: "pull_request" } } };
  const check = (w) => buildCheck({ gh: fakeGitHub(base), git: lineGit([B, A, G0]), sha: A, walkthroughRun: w });
  assert.equal((await check("79")).ok, true, "A's own scheduled green");
  assert.equal((await check("77")).ok, true, "A's manual dispatch green");
  assert.equal((await check("78")).ok, false, "only B's scheduled green");
  assert.equal((await check("80")).ok, false, "a scheduled run titled A but triggered at another commit");
  assert.equal((await check("81")).ok, false, "not on main");
  assert.equal((await check("82")).ok, false, "red");
  assert.equal((await check("83")).ok, false, "other events");
});

test("#2552: a green walkthrough run counts only when its synthetic walk and geometry job ran and passed", async () => {
  const ra = run(A), scheduled = { ...walkOf(A), id: 79, event: "schedule" }, dispatched = { ...walkOf(A), head_sha: B };
  const check = async (walk, jobsOfWalk, over = {}) => {
    const gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra), [walk.id]: jobsOfWalk }, green: A, runsById: { [walk.id]: walk } });
    Object.assign(gh, over.gh?.(gh) ?? {});
    return buildCheck({ gh, git: lineGit([B, A, G0]), sha: A, walkthroughRun: String(walk.id) });
  };
  for (const walk of [scheduled, dispatched]) assert.deepEqual((await check(walk, walkJobs(walk))).problems, [], walk.event);
  // The record of a scheduled run that left the Macs to a waiting train: green, but only resolve ran.
  const skipped = [{ ...walkJobs(scheduled)[0] }, { ...walkJobs(scheduled)[1], name: "walkthrough (${{ matrix.leg }})", conclusion: "skipped", runner_name: "" }, { ...walkJobs(scheduled)[3], conclusion: "skipped", runner_name: "" }];
  const refused = await check(scheduled, skipped);
  assert.equal(refused.ok, false);
  assert.match(refused.problems.join(" "), /did not walk the app: walkthrough \(synthetic\) has no job, notch-geometry skipped/);
  for (const name of WALKTHROUGH_JOBS) for (const over of [{ absent: true }, { conclusion: "skipped" }, { conclusion: "failure" }, { conclusion: "cancelled" }, { status: "in_progress", conclusion: null }, { runner_name: "" }, { head_sha: C }, { run_id: 5 }]) {
    assert.equal((await check(scheduled, walkJobs(scheduled, { [name]: over }))).ok, false, name + " " + JSON.stringify(over));
  }
  assert.equal((await check(scheduled, [...walkJobs(scheduled), walkJobs(scheduled)[2]])).ok, false, "ambiguous");
  assert.equal((await check(scheduled, [])).ok, false, "no jobs");
  const unreadable = await check(scheduled, walkJobs(scheduled), { gh: ({ all }) => ({ all: async (path, ...rest) => { if (path.startsWith("/actions/runs/79/")) throw new Error("HTTP 502"); return all(path, ...rest); } }) });
  assert.match(unreadable.problems.join(" "), /jobs are unreadable/);
  // The two names are the workflow's own.
  const { jobs: walkthrough } = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/test-build-walkthrough.yml", import.meta.url), "utf8")).doc;
  assert.equal(walkthrough.walkthrough.name, "walkthrough (${{ matrix.leg }})");
  assert.ok(walkthrough.walkthrough.strategy.matrix.include.some((m) => m.leg === "synthetic"));
  assert.ok(walkthrough["notch-geometry"] && !walkthrough["notch-geometry"].name);
});

test("#2552: a rerun of the failed walkthrough job is judged with the jobs that passed in earlier attempts", async () => {
  const ra = run(A), walk = { ...walkOf(A), run_attempt: 2 }, [synthetic, geometry] = WALKTHROUGH_JOBS;
  const attempt = (n, names, over = {}) => walkJobs(walk).filter((j) => names.includes(j.name)).map((j) => ({ ...j, run_attempt: n, ...over }));
  // As GitHub answers: filter=latest lists only the newest attempt's jobs, filter=all those of every attempt.
  const check = async (first, second) => {
    const gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: A, runsById: { [walk.id]: walk } });
    const all = gh.all;
    gh.all = async (path, ...rest) => path.startsWith("/actions/runs/" + walk.id + "/jobs?")
      ? (path.includes("filter=all") ? [...second, ...first] : second) : all(path, ...rest);
    return buildCheck({ gh, git: lineGit([A, G0]), sha: A, walkthroughRun: String(walk.id) });
  };
  for (const [kept, rerun] of [[synthetic, geometry], [geometry, synthetic]]) {
    const first = [...attempt(1, [kept]), ...attempt(1, [rerun], { conclusion: "failure" })];
    assert.deepEqual((await check(first, attempt(2, [rerun]))).problems, [], rerun + " rerun");
    for (const over of [{ conclusion: "failure" }, { conclusion: "cancelled" }, { conclusion: "skipped" }, { status: "in_progress", conclusion: null }]) {
      // Both a rerun that did not pass and a newer result of a job that passed before.
      assert.equal((await check(first, attempt(2, [rerun], over))).ok, false, rerun + " " + JSON.stringify(over));
      assert.equal((await check(first, [...attempt(2, [rerun]), ...attempt(2, [kept], over)])).ok, false, kept + " " + JSON.stringify(over));
    }
    assert.equal((await check(attempt(1, [rerun], { conclusion: "failure" }), attempt(2, [rerun]))).ok, false, kept + " never ran");
    assert.equal((await check(first, [...attempt(2, [rerun]), ...attempt(2, [rerun])])).ok, false, "two records of the newest attempt");
    assert.equal((await check(first, attempt(undefined, [rerun]))).ok, false, "records that cannot be ordered");
  }
});

test("#4229: build-check keeps five walks and geometry across an expired-parts retry and admits old runs", async () => {
  const ra = run(A);
  const { walkthrough } = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/test-build-walkthrough.yml", import.meta.url), "utf8")).doc.jobs;
  const legs = walkthrough.strategy.matrix.include.map(m => `walkthrough (${m.leg})`);
  const check = (walk, records) => buildCheck({
    gh: fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra), [walk.id]: records }, green: A, runsById: { [walk.id]: walk } }),
    git: lineGit([B, A, G0]), sha: A, walkthroughRun: String(walk.id),
  });
  for (const event of ["schedule", "workflow_dispatch"]) {
    const walk = { ...walkOf(A), event, head_sha: event === "schedule" ? A : B, run_attempt: 1 };
    const record = name => ({ ...walkJobs(walk)[2], name, run_attempt: 1 });
    const old = [record("resolve"), record("notch-geometry"), ...legs.map(record)];
    assert.equal((await check(walk, old)).ok, true, "completed pre-change run");
    const first = [...old, record("package")];
    const failed = first.find(j => j.name === "walkthrough (synthetic)");
    failed.conclusion = "failure";
    const retry = { ...walk, run_attempt: 2 };
    assert.equal((await check(retry, first)).ok, false);
    // The expired package is gone. Only the failed leg rebuilds locally on the second attempt.
    const second = { ...failed, id: nextId++, run_attempt: 2, conclusion: "success" };
    const accepted = await check(retry, [...first, second]);
    assert.deepEqual(accepted.problems, []);
    assert.equal(accepted.walkthrough.attempt, 2);
    assert.equal((await check({ ...retry, conclusion: "failure" }, [...first, second])).ok, false);
  }
});

test("#2818: a walkthrough rerun after its jobs were read withholds the build", async () => {
  const ra = run(A), first = { ...walkOf(A), run_attempt: 1 };
  const check = async (later) => {
    const runsById = { 77: first };
    const gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra), ...walksOf(first) }, green: A, runsById });
    const all = gh.all;
    gh.all = async (path, ...rest) => {
      const out = await all(path, ...rest);
      if (path.startsWith("/actions/runs/77/jobs")) runsById[77] = { ...first, ...later };
      return out;
    };
    return buildCheck({ gh, git: lineGit([A, G0]), sha: A, walkthroughRun: "77" });
  };
  assert.equal((await check({})).ok, true, "control: nothing moved");
  for (const later of [{ run_attempt: 2, status: "queued", conclusion: null }, { run_attempt: 2 }]) {
    const b = await check(later);
    assert.equal(b.ok, false, JSON.stringify(later));
    assert.match(b.problems.join(" "), /walkthrough run 77 changed after it was read/);
  }
});

test("the walkthrough run is titled after its subject, which build-check binds to the commit", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/test-build-walkthrough.yml", import.meta.url), "utf8");
  assert.match(text, /\nrun-name: "Test build walkthrough \$\{\{ inputs\.ref \|\| github\.sha \}\}"\n/);
  assert.match(text, /\non:\n  workflow_dispatch:\n/, "one dispatch entry for daily and manual walks");
  assert.match(text, /SUBJECT_REF: \$\{\{ inputs\.ref \|\| github\.sha \}\}/, "the packaged object is the triggering commit");
  assert.match(text, /timeout-minutes: 45\n/);
  assert.match(text, /github.repository == 'modelplan\/modelplan' && github.event_name == 'workflow_dispatch'/);
});

test("canary: a newer run or a rerun at the commit appearing at any read before the write withholds success, green and the build (macrevb/macrevc-1543-1)", async () => {
  const ra = run(A);
  const moves = {
    newer: (gh) => gh.state.later.push(run(A, { status: "in_progress", conclusion: null })),
    rerun: (gh) => { gh.state.replace[ra.id] = { ...ra, status: "queued", conclusion: null, run_attempt: 2 }; },
    rerunDone: (gh) => { gh.state.replace[ra.id] = { ...ra, run_attempt: 2 }; },
  };
  // checks: during the check lookup of the commit (before its success check); rules / green: during the reads that
  // precede the green write (the evidence confirmation is the last read).
  for (const at of ["checks", "rules", "green"]) for (const [name, move] of Object.entries(moves)) {
    const hooks = {};
    const gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0, hooks });
    let n = 0;
    // green is read once at the start of the pass and again right before the write: move on the second read.
    hooks[at] = () => { if (at === "green" && ++n < 2) return; move(gh); hooks[at] = null; };
    const r = await pub(gh, [A, G0]);
    if (at === "checks") assert.deepEqual(checkWrites(gh), [[A, "in_progress"]], at + "/" + name + ": no success check");
    assert.equal(r.next, null, at + "/" + name + ": green stays");
    assert.deepEqual(refWrites(gh), [], at + "/" + name);
  }
  // build-check: the move lands during its last other read (the walkthrough run).
  for (const [name, move] of Object.entries(moves)) {
    const hooks = {};
    const gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra), ...walksOf(walkOf(A)) }, green: A, runsById: { 77: walkOf(A) }, hooks });
    hooks.run = (id) => { if (id === "77") { move(gh); hooks.run = null; } };
    const b = await buildCheck({ gh, git: lineGit([A, G0]), sha: A, walkthroughRun: "77" });
    assert.equal(b.ok, false, name);
    assert.match(b.problems.join(" "), /newer run or attempt/, name);
  }
  // Control: nothing moves: success, green and the build.
  const gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0 });
  assert.equal((await pub(gh, [A, G0])).next, A);
  assert.equal(await confirmNewest(gh, { state: "pass", sha: A, train: { run: ra.id, attempt: 1 } }), true);
});

test("canary: green moves only while its four rules are readable and active; sole-bypass is the coordinator's admin check (macrevb-1543-3, round-4 ruling)", async () => {
  const ra = run(A);
  const held = async (over, app = "default") => {
    const gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0, ...over });
    const r = await publish({ gh, app: app === "default" ? gh.app : app, git: lineGit([A, G0]) });
    assert.deepEqual(checkWrites(gh), [[A, "success"]], "the check still reports the train");
    return [r.next, r.held, refWrites(gh).length];
  };
  // The two generic rules without creation/update: an ordinary writer could create or fast-forward it.
  let [next, why, n] = await held({ rules: PUBLISHER_ONLY.filter((r) => r.type === "deletion" || r.type === "non_fast_forward") });
  assert.deepEqual([next, n], [null, 0]); assert.match(why, /lacks creation, update/);
  for (const type of ["creation", "update", "deletion", "non_fast_forward"]) {
    [next, why, n] = await held({ rules: PUBLISHER_ONLY.filter((r) => r.type !== type) });
    assert.deepEqual([next, n], [null, 0], type); assert.match(why, new RegExp("lacks " + type));
  }
  [next, why, n] = await held({ rules: "unreadable" });
  assert.deepEqual([next, n], [null, 0]); assert.match(why, /unreadable/);
  [next, why, n] = await held({ ruleset: { id: 28870739, enforcement: "evaluate" } });
  assert.deepEqual([next, n], [null, 0]); assert.match(why, /not readable as active/);
  [next, why, n] = await held({ ruleset: "unreadable" });
  assert.deepEqual([next, n], [null, 0]); assert.match(why, /not readable as active/);
  [next, why, n] = await held({}, null);
  assert.deepEqual([next, n], [null, 0]); assert.match(why, /no gates App token/);
  [next, why, n] = await held({});
  assert.deepEqual([next, why, n], [A, null, 1], "control: four active rules, the gates App writes green");
});
test("canary: replaced-pending and switch-off trains with timestamped, never-assigned skipped legs get no check (macrevb-1543-4)", async () => {
  const unassigned = { status: "completed", conclusion: "skipped", started_at: "2026-12-06T13:00:00Z", completed_at: "2026-12-06T13:00:00Z", runner_name: "", runner_group_name: null, labels: [] };
  const over = Object.fromEntries([...POLICY.legs.map((l) => l.key), ...hostedLegs().map((l) => l.key)].map((k) => [k, unassigned]));
  const rb = run(B, { conclusion: "cancelled" });
  assert.equal(trainVerdict({ run: rb, jobs: jobs(rb, over), sha: B }).state, "void");
  const off = run(B);
  const offJobs = jobs(off, over).map((j) => (j.name === "plan" ? { ...j, conclusion: "skipped", runner_name: "" } : j));
  assert.equal(trainVerdict({ run: off, jobs: offJobs, sha: B }).state, "void");
  const rc = run(C, { conclusion: "cancelled" });
  assert.equal(trainVerdict({ run: rc, jobs: jobs(rc, { ...over, native: { conclusion: "failure" } }), sha: C }).state, "fail");
  const gh = fakeGitHub({ trainRuns: [rb], jobsByRun: { [rb.id]: jobs(rb, over) }, green: G0 });
  await pub(gh, [B, G0]);
  assert.deepEqual(checkWrites(gh), []);
});

test("rechecks behind green are bounded to runs that changed within a day (macrevb-1543-6)", async () => {
  const old = run(A, { updated_at: "2026-12-01T00:00:00Z" });
  const gh = fakeGitHub({ trainRuns: [old], jobsByRun: { [old.id]: jobs(old) }, green: A });
  let reads = 0;
  const all = gh.all; gh.all = async (p) => { reads++; return all(p); };
  const r = await pub(gh, [A, G0], { now: Date.parse("2026-12-06T00:00:00Z") });
  assert.deepEqual(r.records, []);
  assert.equal(reads, 1, "only the run listing");
  const fresh = run(A, { updated_at: "2026-12-05T12:00:00Z" });
  const gh2 = fakeGitHub({ trainRuns: [fresh], jobsByRun: { [fresh.id]: jobs(fresh) }, green: A });
  assert.equal((await pub(gh2, [A, G0], { now: Date.parse("2026-12-06T00:00:00Z") })).records.length, 1);
});

test("train.yml and train-ok.yml run for main only, compared exactly (macrevb-1543-3/-5)", () => {
  const train = fs.readFileSync(new URL("../../.github/workflows/train.yml", import.meta.url), "utf8");
  assert.ok(train.includes("group: $" + "{{ github.ref == 'refs/heads/main' && github.ref_protected && 'main-train' || format('main-train-other-{0}', github.run_id) }}"), "a non-main dispatch has its own group");
  assert.ok(train.includes('[ "$GITHUB_REF" = refs/heads/main ] || { echo'), "plan compares the ref exactly");
  const ok = fs.readFileSync(new URL("../../.github/workflows/train-ok.yml", import.meta.url), "utf8");
  assert.ok(ok.includes("github.ref == 'refs/heads/main' && vars.MAIN_TRAIN == 'on'"));
  const publishJob = ok.split("\n  publish:\n")[1].split(/\n  [a-z-]+:\n/)[0];
  const steps = publishJob.split("\n      - ");
  assert.match(steps[1], /^name: Main only/, "the exact ref check is the first step, before the checkout, the token and the write");
  assert.ok(steps[1].includes('[ "$GITHUB_REF" = refs/heads/main ]'));
});

// --- D648: never-acquired hosted legs are requeued on the same run (scripts/train/requeue.mjs) ------------------------
const NA = "The job was not acquired by Runner of type hosted even after multiple attempts";
// The 2026-12-08 shape (runs 48120031222, 48137615571): hosted macOS legs cancelled with no runner and no step.
const neverAcquired = { conclusion: "cancelled", runner_name: "", runner_group_name: "", steps: [], started_at: "t" };
function requeueFixture({ newer = [], over = {}, attempt = 1, notes = null } = {}) {
  const r = run(A, { conclusion: "failure", run_attempt: attempt });
  const legs = hostedLegs().slice(0, 5).map((l) => l.key);
  const js = jobs(r, Object.fromEntries([...legs.map((k) => [k, neverAcquired]), ...Object.entries(over)]));
  const m = notes ?? new Map(js.filter((j) => j.conclusion === "cancelled").map((j) => [j.id, [NA, "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times."]]));
  return { r, runs: [r, ...newer], js, notes: m, legs };
}

test("D648 requeue: a train whose only failures are never-acquired hosted jobs is requeued on the same run", () => {
  const f = requeueFixture();
  assert.equal(trainVerdict({ run: f.r, jobs: f.js, sha: A }).state, "fail", "control: the train fails as it did on 12-08");
  const p = requeuePlan({ runs: f.runs, jobs: f.js, notes: f.notes });
  assert.equal(p.run, f.r.id);
  assert.equal(p.jobs.length, 5);
  // A coalesced-away pending run (cancelled, no job) is never a requeue: it has nothing that failed.
  const coalesced = run(B, { conclusion: "cancelled" });
  assert.equal(requeuePlan({ runs: [coalesced], jobs: [], notes: new Map() }).run, null);
});

test("D648 requeue: never for a product failure, a job that ran, a cancel without GitHub's not-acquired note, or the cap", () => {
  const leg = POLICY.legs[0].key;
  assert.equal(requeuePlan(requeueFixture({ over: { [leg]: { conclusion: "failure" } } })).run, null, "a product failure is red, not requeued");
  const ran = requeueFixture({ over: { [leg]: { conclusion: "cancelled", steps: [{ name: "Tests", conclusion: "cancelled" }] } } });
  assert.equal(requeuePlan({ runs: ran.runs, jobs: ran.js, notes: ran.notes }).run, null, "a job that started and was cancelled");
  const person = requeueFixture({ notes: new Map() });
  assert.match(requeuePlan({ runs: person.runs, jobs: person.js, notes: person.notes }).why, /not only never-acquired/, "no annotation: a person or a workflow cancelled it");
  const timedOut = requeueFixture({ over: { [leg]: { conclusion: "timed_out", runner_name: "" } } });
  assert.equal(requeuePlan({ runs: timedOut.runs, jobs: timedOut.js, notes: timedOut.notes }).run, null);
  const capped = requeueFixture({ attempt: MAX_ATTEMPTS });
  assert.match(requeuePlan({ runs: capped.runs, jobs: capped.js, notes: capped.notes }).why, /attempt 3 of 3/);
  const below = requeueFixture({ attempt: MAX_ATTEMPTS - 1 });
  assert.equal(requeuePlan({ runs: below.runs, jobs: below.js, notes: below.notes }).run, below.r.id, "control: attempt 2 may still requeue");
});

test("D648 requeue: never while any train waits or runs, and never for a run a newer train superseded", () => {
  for (const status of ["queued", "pending", "waiting", "in_progress", "requested"]) {
    const f = requeueFixture();
    const newer = run(B, { status, conclusion: null, id: f.r.id + 50 });
    assert.equal(requeuePlan({ runs: [f.r, newer], jobs: f.js, notes: f.notes }).run, null, status);
  }
  const f = requeueFixture();
  const done = run(B, { id: f.r.id + 60, conclusion: "failure" });
  const p = requeuePlan({ runs: [f.r, done], jobs: f.js, notes: f.notes });
  assert.notEqual(p.run, f.r.id, "the older run is never requeued once a newer train ran");
  const other = run(A, { path: ".github/workflows/ci.yml", id: f.r.id + 70, status: "in_progress" });
  assert.equal(requeuePlan({ runs: [f.r, other], jobs: f.js, notes: f.notes }).run, f.r.id, "another workflow's run is not a train");
});

test("D648 requeue: runRequeue posts rerun-failed-jobs once, after a last read; a train that started waiting meanwhile wins", async () => {
  const fake = (f, second) => {
    const posts = [];
    let reads = 0;
    return { posts, gh: {
      all: async (p) => {
        if (p.startsWith("/actions/workflows/train.yml/runs")) return reads++ === 0 ? f.runs : second ?? f.runs;
        if (p === "/actions/runs/" + f.r.id + "/attempts/" + f.r.run_attempt + "/jobs") return f.js;
        throw new Error("unexpected " + p);
      },
      get: async (p) => { const m = /^\/check-runs\/(\d+)\/annotations$/.exec(p); assert.ok(m, p); return (f.notes.get(Number(m[1])) ?? []).map((message) => ({ message })); },
      post: async (p, b) => { posts.push([p, b]); return {}; },
    } };
  };
  const f = requeueFixture();
  const a = fake(f);
  assert.equal((await runRequeue({ gh: a.gh })).run, f.r.id);
  assert.deepEqual(a.posts, [["/actions/runs/" + f.r.id + "/rerun-failed-jobs", {}]]);
  const b = fake(f, [run(B, { id: f.r.id + 80, status: "queued", conclusion: null }), f.r]);
  assert.equal((await runRequeue({ gh: b.gh })).run, null);
  assert.deepEqual(b.posts, [], "a push between the read and the request keeps its train");
  const c = fake(f);
  await runRequeue({ gh: c.gh, dryRun: true });
  assert.deepEqual(c.posts, []);
});

test("D648 requeue: the rerun attempt carries the passed jobs, so train-ok judges it like any attempt", () => {
  const f = requeueFixture();
  const r2 = { ...f.r, run_attempt: 2 };
  // GitHub lists the carried jobs in the new attempt with run_attempt 2 (12-07 run 47867843418 attempt 2).
  const carried = jobs(r2);
  assert.equal(trainVerdict({ run: r2, jobs: carried, sha: A }).state, "pass");
  const again = jobs(r2, { [f.legs[0]]: neverAcquired });
  assert.equal(trainVerdict({ run: r2, jobs: again, sha: A }).state, "fail", "not acquired again: still red, requeued once more below the cap");
});

test("D648: train-ok.yml requeues before red, behind its own switch, with the workflow token only", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/train-ok.yml", import.meta.url), "utf8");
  const job = text.split("\n  requeue:\n")[1].split(/\n  [a-z-]+:\n/)[0];
  assert.match(job, /vars\.TRAIN_REQUEUE != 'off'/);
  assert.match(job, /github\.event_name == 'workflow_dispatch' && \(inputs\.candidate_sha == '' \|\| github\.actor_id == '11829005'\)/);
  assert.match(text, /\n  publish:\n    needs: \[wait, requeue\]\n    if: .*needs\.requeue\.outputs\.pending != 'true'/);
  assert.match(job, /\n    permissions:\n      contents: read\n      actions: write\n      checks: read\n/);
  assert.doesNotMatch(job, /secrets\.|environment:/);
  assert.match(text, /\n  red:\n    needs: \[publish, requeue\]\n/, "red's own rerun reads the run after requeue acted");
});

test("D857: two hosted misses on the same commit allow one non-GUI fallback", async () => {
  const { fallbackPlan } = await import("../train/fallback.mjs");
  const geometry = "official-dock:geometry";
  const missed = { conclusion: "cancelled", runner_name: "", runner_group_name: "", steps: [] };
  const first = run(A, { conclusion: "failure" });
  const second = { ...first, run_attempt: 2 };
  const previous = jobs(first, { [geometry]: missed }).find((j) => j.name === "hosted-official-dock / geometry");
  const current = jobs(second, { [geometry]: missed }).find((j) => j.name === previous.name);
  const notes = new Set([previous.id, current.id]);
  const plan = (history = [previous], job = current) => fallbackPlan({ run: second, jobs: [job], history, notes });
  assert.deepEqual(plan(), ["geometry"]);
  assert.deepEqual(plan([]), ["geometry"], "#2507: one confirmed miss is enough");
  assert.deepEqual(fallbackPlan({ run: second, jobs: [current], history: [previous], notes: new Set([previous.id]) }), [], "the current miss must be confirmed");
  assert.deepEqual(plan([], { ...current, head_sha: B }), [], "no evidence from another commit");
  assert.deepEqual(plan([previous], { ...current, labels: ["ubuntu-latest"] }), [], "macOS only");
  assert.deepEqual(plan([previous], { ...current, steps: [{ name: "Set up job" }] }), [], "the job started");
  const owner = { ...previous, ...OWNER_NONGUI, name: "train-fallback (geometry) / geometry", conclusion: "failure" };
  assert.deepEqual(plan([previous, owner]), [], "an owner attempt, even if red, spends the fallback");
  const gui = { ...current, name: "hosted-u14-macos / macos-skeleton" };
  assert.deepEqual(plan([{ ...previous, name: gui.name }], gui), [], "GUI never falls back");
});

test("#2454: failure-conclusion misses are neutral only with exact acquisition evidence", async () => {
  const { readCapacity } = await import("../train/fallback.mjs");
  const r = run(A, { run_attempt: 2, conclusion: "failure" });
  const records = jobs(r, { "official-dock:geometry": {
    conclusion: "failure", runner_name: "", runner_group_name: "", steps: [],
  } });
  const miss = records.find((j) => j.name === "hosted-official-dock / geometry");
  for (const [message, expected] of [[NA, "unverified"], [NA + ".", "fail"]]) {
    const gh = { get: async (path) => {
      assert.equal(path, "/check-runs/" + miss.id + "/annotations");
      return [{ message }];
    } };
    const capacity = await readCapacity(gh, r, records);
    const verdict = trainVerdict({ run: r, jobs: records, sha: A, capacity });
    assert.equal(verdict.state, expected);
    assert.equal(statusFor(verdict.state, "fixture").state, expected === "unverified" ? "neutral" : "failure");
  }
});

test("D857: a capacity-only cancellation stays unverified; only a current owner result can replace it", () => {
  const r = run(A, { run_attempt: 2, conclusion: "failure" });
  const geometry = "official-dock:geometry";
  const data = jobs(r, { [geometry]: { conclusion: "cancelled", runner_name: "", runner_group_name: "", steps: [] } });
  const miss = data.find((j) => j.name === "hosted-official-dock / geometry");
  const capacity = { notes: new Set([miss.id]), tasks: new Set(["geometry"]) };
  const verdict = (extra = [], proof = capacity, base = data) => trainVerdict({ run: r, jobs: [...base, ...extra], sha: A, capacity: proof });
  assert.equal(verdict().state, "unverified");
  assert.equal(statusFor(verdict().state, "hosted Mac never started").state, "neutral");
  assert.equal(verdict([], undefined, jobs(r, { [geometry]: { ...miss, steps: [{ name: "Set up job" }] } })).state, "fail");
  const fallback = { ...miss, ...OWNER_NONGUI, id: nextId++, conclusion: "success", name: "train-fallback (geometry) / geometry" };
  assert.equal(verdict([fallback]).state, "pass");
  assert.equal(verdict([fallback], { ...capacity, tasks: new Set() }).state, "unverified", "no second confirmed miss");
  assert.equal(verdict([{ ...fallback, ...HOSTED }]).state, "fail");
  assert.equal(verdict([{ ...fallback, run_attempt: 1 }]).state, "unverified");
  assert.equal(verdict([{ ...fallback, head_sha: B }]).state, "fail");
  assert.equal(verdict([{ ...fallback, conclusion: "failure" }]).failed[0].cls, "product");
  const otherRed = data.map((j) => j.name === POLICY.legs[0].job ? { ...j, conclusion: "failure" } : j);
  assert.equal(verdict([], capacity, otherRed).state, "fail", "a capacity miss cannot hide a product failure");
});

test("D857: when a newer train defers D648, the old capacity-only commit publishes neutral and cannot build", async () => {
  const old = run(A, { conclusion: "failure" });
  const newer = run(B, { status: "queued", conclusion: null });
  const oldJobs = jobs(old, { "official-dock:geometry": neverAcquired });
  const miss = oldJobs.find((j) => j.name === "hosted-official-dock / geometry");
  assert.equal(requeuePlan({ runs: [newer, old], jobs: oldJobs, notes: new Map([[miss.id, [NA]]]) }).run, null);
  const gh = fakeGitHub({ trainRuns: [newer, old], jobsByRun: { [old.id]: oldJobs }, green: G0 });
  const get = gh.get;
  gh.get = (p) => p === "/check-runs/" + miss.id + "/annotations" ? [{ message: NA }] : get(p);
  const result = await pub(gh, [B, A, G0]);
  assert.equal(result.next, null);
  assert.deepEqual(checkWrites(gh), [[B, "in_progress"], [A, "neutral"]]);
  assert.deepEqual(refWrites(gh), []);
  const build = await buildCheck({ gh, git: lineGit([B, A, G0]), sha: A });
  assert.equal(build.ok, false);
  assert.match(build.problems[0], /no passing train .*unverified/);
});

test("D857: GitHub history counts the same main commit across runs; an incomplete API read fails closed", async () => {
  const { readCapacity } = await import("../train/fallback.mjs");
  const prior = run(A, { conclusion: "failure" });
  const current = run(A, { conclusion: "failure" });
  const wrong = run(B, { conclusion: "failure" });
  const data = (r) => jobs(r, { "official-dock:geometry": neverAcquired }).filter((j) => j.name === "hosted-official-dock / geometry");
  const oldJobs = data(prior), currentJobs = data(current);
  const api = {
    get: async () => [{ message: NA }],
    pages: async (path) => {
      if (path.startsWith("/actions/workflows/train.yml/runs?"))
        return { items: [prior, current, wrong], complete: true };
      if (path === "/actions/runs/" + prior.id + "/jobs?filter=all") return { items: oldJobs, complete: true };
      if (path === "/actions/runs/" + current.id + "/jobs?filter=all") return { items: currentJobs, complete: true };
      throw new Error("unexpected " + path);
    },
  };
  const read = (gh) => readCapacity(gh, current, currentJobs, { selecting: true });
  assert.deepEqual([...(await read(api)).tasks], ["geometry"]);
  assert.deepEqual([...(await read({ ...api, get: async () => [{ message: NA + " (unverified)" }] })).tasks], []);
  await assert.rejects(read({ ...api, pages: async () => ({ items: [prior], complete: false }) }), /incomplete/);
});

const TRAIN_RUNS = "/actions/workflows/train.yml/runs?branch=main";
const TRAIN_HISTORY = TRAIN_RUNS + "&head_sha=" + A + "&per_page=100";

// The same HTTP fixture serves the selector subprocess and the production client in the publisher.
function replayTrainHttp(routes) {
  return async (url, { method }) => {
    const prefix = "https://api.github.com/repos/modelplan/modelplan";
    const route = method + " " + url.slice(prefix.length);
    if (!url.startsWith(prefix + "/") || !Object.hasOwn(routes, route)) throw new Error("unexpected request " + method + " " + url);
    const [body, next] = routes[route];
    return Response.json(body, next ? { headers: { link: `<${prefix}${next}>; rel="next"` } } : {});
  };
}

function replayTrain(current, prior = null) {
  const data = jobs(current, { "official-dock:geometry": neverAcquired });
  const miss = data.find((j) => j.name === "hosted-official-dock / geometry");
  const attempt = `/actions/runs/${current.id}/attempts/${current.run_attempt}/jobs?per_page=100`;
  const routes = {
    [`GET /actions/runs/${current.id}`]: [{ ...current, status: "in_progress", conclusion: null }],
    [`GET ${attempt}`]: [{ jobs: data.filter((j) => j !== miss) }, attempt + "&page=2"],
    [`GET ${attempt}&page=2`]: [{ jobs: [miss] }],
    [`GET /check-runs/${miss.id}/annotations`]: [[{ message: NA }]],
    [`GET ${TRAIN_RUNS}&per_page=100`]: [{ workflow_runs: [current] }],
    [`GET ${TRAIN_HISTORY}`]: [{ workflow_runs: [current] }, prior ? TRAIN_HISTORY + "&page=2" : null],
    [`GET /actions/runs/${current.id}/jobs?filter=all&per_page=100`]: [{ jobs: data }],
  };
  if (prior) {
    const old = { ...miss, id: nextId++, run_attempt: prior.run_attempt };
    routes[`GET ${TRAIN_HISTORY}&page=2`] = [{ workflow_runs: [prior] }];
    routes[`GET /actions/runs/${prior.id}/jobs?filter=all&per_page=100`] = [{ jobs: [old] }];
    routes[`GET /check-runs/${old.id}/annotations`] = [[{ message: NA }]];
  }
  return { routes, miss };
}

test("D857 macrevb-1832-1: the selector reads paginated HTTP evidence and preserves the first D648 retry", async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "train-selector-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mock = join(dir, "mock.mjs");
  const output = join(dir, "output");
  const online = JSON.stringify({ at: Date.now(), pools: { "modelplan-mac-nongui": { online: 1, idle: 1 } } });
  const select = (current, routes, inventory = online, over = { INVENTORY_SWITCH: "on" }) => {
    fs.writeFileSync(mock, `globalThis.fetch = (${replayTrainHttp.toString()})(${JSON.stringify(routes)});\n`);
    fs.writeFileSync(output, "");
    return spawnSync(process.execPath, ["--import", mock, fileURLToPath(new URL("../train/fallback.mjs", import.meta.url))], {
      encoding: "utf8", timeout: 10000,
      env: { GITHUB_RUN_ID: String(current.id), GITHUB_RUN_ATTEMPT: String(current.run_attempt), GITHUB_SHA: current.head_sha,
        GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_REF: "refs/heads/main",
        GITHUB_WORKFLOW_REF: "modelplan/modelplan/.github/workflows/train.yml@refs/heads/main", GITHUB_OUTPUT: output, RUNNER_INVENTORY: inventory, ...over },
    });
  };
  const first = run(A, { conclusion: "failure" });
  const initial = replayTrain(first);
  const firstSelection = select(first, initial.routes);
  assert.equal(firstSelection.status, 0, firstSelection.stderr);
  assert.equal(fs.readFileSync(output, "utf8"), 'legs=["geometry"]\nattempt=1\n', "#2507: the first confirmed miss, on an online pool");
  // Without an idle Mac in a pool that is known to be online the miss stays with the hosted retry.
  for (const inventory of ["", JSON.stringify({ at: Date.now(), error: "HTTP 401" }), JSON.stringify({ at: Date.now(), pools: { "modelplan-mac-nongui": { online: 0, idle: 0 } } }), JSON.stringify({ at: Date.now(), pools: { "modelplan-mac-nongui": { online: 1, idle: 0 } } })]) {
    const kept = select(first, initial.routes, inventory);
    assert.equal(kept.status, 0, kept.stderr);
    assert.equal(fs.readFileSync(output, "utf8"), "legs=[]\nattempt=1\n");
    assert.match(kept.stdout, /"kept":\["geometry"\],"why":".+"/, "the reason is logged");
  }
  t.mock.method(globalThis, "fetch", replayTrainHttp(initial.routes));
  const requeue = await runRequeue({ gh: client({ repo: "modelplan/modelplan" }), dryRun: true });
  assert.equal(requeue.run, first.id);
  assert.deepEqual(requeue.jobs, [initial.miss.name]);

  const second = run(A, { run_attempt: 2, conclusion: "failure" });
  const { routes } = replayTrain(second, first);
  const secondSelection = select(second, routes);
  assert.equal(secondSelection.status, 0, secondSelection.stderr);
  assert.equal(fs.readFileSync(output, "utf8"), 'legs=["geometry"]\nattempt=2\n');

  // MAC_POOL_INVENTORY off or unset: exactly the selector of main before #2507. Two misses, no inventory, no "retries" output.
  for (const over of [{}, { INVENTORY_SWITCH: "" }, { INVENTORY_SWITCH: "off" }]) for (const inventory of ["", online]) {
    const one = select(first, initial.routes, inventory, over);
    assert.equal(one.status, 0, one.stderr);
    assert.equal(fs.readFileSync(output, "utf8"), "legs=[]\nattempt=1\n", "one miss: the hosted retry comes first");
    const two = select(second, routes, inventory, over);
    assert.equal(two.status, 0, two.stderr);
    assert.equal(fs.readFileSync(output, "utf8"), 'legs=["geometry"]\nattempt=2\n', "two misses: the owner fallback, without an inventory");
    assert.equal(two.stdout, JSON.stringify({ run: second.id, attempt: 2, fallback: ["geometry"] }) + "\n");
  }
  const priorJobs = routes[`GET /actions/runs/${first.id}/jobs?filter=all&per_page=100`][0].jobs;
  priorJobs.push({ ...priorJobs[0], id: nextId++, name: "train-fallback (geometry) / geometry", conclusion: "failure" });
  const afterFallback = select(second, routes);
  assert.equal(afterFallback.status, 0, afterFallback.stderr);
  assert.equal(fs.readFileSync(output, "utf8"), "legs=[]\nattempt=2\n");
  priorJobs.pop();

  // The history read reaches its 1,000-record cap while GitHub still advertises a next page.
  for (let page = 1; page <= 10; page++) {
    const path = page === 1 ? TRAIN_HISTORY : `${TRAIN_HISTORY}&page=${page}`;
    const runs = [first, ...Array.from({ length: 99 }, (_, i) => ({ id: page * 100 + i }))];
    routes[`GET ${path}`] = [{ workflow_runs: runs }, `${TRAIN_HISTORY}&page=${page + 1}`];
  }
  const incomplete = select(second, routes);
  assert.equal(incomplete.status, 1, incomplete.stderr);
  assert.match(incomplete.stderr, /incomplete train run history/);
  assert.equal(fs.readFileSync(output, "utf8"), "");
});

test("D857 macrevb-1832-1: train-ok publishes success with a paginated, same-attempt owner replacement", async (t) => {
  const first = run(A, { conclusion: "failure" });
  const second = run(A, { run_attempt: 2, conclusion: "failure" });
  const { routes, miss } = replayTrain(second, first);
  const replacement = { ...miss, ...OWNER_NONGUI, id: nextId++, name: "train-fallback (geometry) / geometry", conclusion: "success" };
  const attempt = `/actions/runs/${second.id}/attempts/2/jobs?per_page=100&page=2`;
  routes[`GET ${attempt}`][0].jobs.push(replacement);
  routes["GET /git/ref/heads/green"] = [{ object: { sha: A } }];
  // macrevb-1544-7: the publisher also reads the attempt before (legs that passed there carry over a failed-jobs-only rerun).
  routes[`GET /actions/runs/${second.id}/attempts/1/jobs?per_page=100`] = [{ jobs: [] }];
  routes[`GET /commits/${A}/check-runs?check_name=train-ok&filter=all&per_page=100`] = [{ check_runs: [] }];
  routes["POST /check-runs"] = [{}];
  const replay = replayTrainHttp(routes);
  const posted = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    if (request.method === "POST") posted.push(JSON.parse(request.body));
    return replay(url, request);
  });
  const result = await publish({ gh: client({ repo: "modelplan/modelplan" }), git: lineGit([A]) });
  assert.equal(result.records[0].train.state, "pass");
  assert.equal(result.records[0].train.legs.find((leg) => leg.key === "official-dock:geometry").id, replacement.id);
  assert.deepEqual(posted.map((check) => [check.head_sha, check.name, check.conclusion]), [[A, "train-ok", "success"]]);
});

test("a red hosted batch cannot authorize a build despite passing Mac legs", async () => {
  const r = run(A, { conclusion: "failure" });
  const items = [...jobs(r), { name: "hosted-ci / result", head_sha: A,
    run_attempt: 1, status: "completed", conclusion: "failure" }];
  assert.equal(trainVerdict({ run: r, jobs: items, sha: A }).state, "fail");
  const gh = fakeGitHub({ trainRuns: [r], jobsByRun: { [r.id]: items }, green: A, runsById: { 77: walkOf(A) } });
  assert.equal((await buildCheck({ gh, git: lineGit([A, G0]), sha: A, walkthroughRun: "77" })).ok, false);
});

test("historical reduced proof never earns full green even with full-looking jobs or carried plan", () => {
  const r = run(A);
  for (const scope of ["inert", "affected"]) {
    const marked = jobs(r).map((job) => job.name === "plan" ? { ...job, steps: [
      { name: "Scope selection: " + scope, conclusion: "success" },
    ] } : job);
    assert.equal(trainVerdict({ run: r, jobs: marked, sha: A }).state, "reduced");
    assert.equal(trainVerdict({ run: { ...r, run_attempt: 2 }, jobs: [], carried: marked, sha: A }).state, "reduced");
  }
  assert.equal(trainVerdict({ run: r, jobs: jobs(r), sha: A }).state, "pass");
});

test("#2430: a failed pool selector does not invalidate full evidence; any other failed job does", () => {
  const r = run(A, { conclusion: "failure" });
  const job = (name, conclusion = "success") => ({ name, head_sha: A, run_attempt: 1, status: "completed", conclusion });
  const items = jobs(r, { "native-headless": HOSTED });
  const state = (...extra) => trainVerdict({ run: r, jobs: [...items, ...extra], sha: A }).state;
  for (const name of ["nongui-pool / pick", "nongui-pool / inventory / read", "fallback-inventory / read"]) for (const c of ["failure", "cancelled", "timed_out"]) assert.equal(state(job(name, c)), "pass", name + " " + c);
  assert.equal(state(job("nongui-pool / pick", "failure"), job("hosted-ci / cli", "failure")), "fail", "another job failed as well");
  assert.equal(state(), "fail", "the failure has no recorded job");
  assert.equal(state(job("nongui-pool-x / pick", "failure")), "fail", "only the selector");
  const lost = items.map((j) => j.name.startsWith("train-native-headless") ? { ...j, conclusion: "skipped" } : j);
  assert.equal(trainVerdict({ run: r, jobs: [...lost, job("nongui-pool / pick", "failure")], sha: A }).state, "fail", "the leg itself must still have run");
});

test("historical reduced publisher writes failed train-ok without moving green or permitting builds", async () => {
  const r = run(A);
  const plan = { ...jobs(r)[0], steps: [{ name: "Scope selection: inert", status: "completed", conclusion: "success" }] };
  const cheap = { name: "hosted-repo-checks / result", head_sha: A, run_attempt: 1, status: "completed", conclusion: "success" };
  const gh = fakeGitHub({ trainRuns: [r], jobsByRun: { [r.id]: [plan, cheap] }, green: G0 });
  const result = await pub(gh, [A, G0]);
  assert.equal(result.next, null);
  assert.deepEqual(refWrites(gh), []);
  assert.deepEqual(gh.writes.filter(([method, path]) => method === "post" && path === "/check-runs").map(([, , check]) => [check.name, check.conclusion]), [["train-ok", "failure"]]);
  const build = await buildCheck({ gh: fakeGitHub({ trainRuns: [r], jobsByRun: { [r.id]: [plan, cheap] }, green: A, runsById: { 77: walkOf(A) } }), git: lineGit([A, G0]), sha: A, walkthroughRun: "77" });
  assert.equal(build.ok, false);
  assert.match(build.problems.join(" "), /no passing train at exactly/);
});

test("weekly main-red counts use seven complete UTC days", async () => {
  const first = run(A, { created_at: "2026-12-29T00:00:00Z", conclusion: "failure" });
  const retry = { ...first, run_attempt: 2, conclusion: "success" };
  const last = run(B, { created_at: "2027-01-04T23:59:59Z" });
  const pending = run(C, { created_at: "2027-01-01T12:00:00Z" });
  const listing = [
    run(A, { created_at: "2026-12-28T23:59:59Z" }),
    first, retry, retry,
    pending, { ...pending, run_attempt: 2, status: "in_progress" },
    last,
    run(D, { created_at: "2027-01-05T00:00:00Z" }),
  ];
  const gh = {
    pages: async (path, key) => {
      if (key === "workflow_runs") {
        assert.match(path, /branch=main&created=2026-12-29\.\.2027-01-05$/);
        return { complete: true, items: listing };
      }
      if (path === `/actions/runs/${first.id}/attempts/1/jobs`) return { complete: true, items: [] };
      const current = [retry, last].find((r) => path === `/actions/runs/${r.id}/attempts/${r.run_attempt}/jobs`);
      assert.ok(current, path);
      return { complete: true, items: jobs(current) };
    },
    get: async () => [],
  };
  const report = await weeklyReport(gh, new Date("2027-01-05T18:00:00Z"));
  assert.deepEqual(report.days.map(({ day, total }) => [day, total]), [
    ["2026-12-29", 1], ["2026-12-30", 0], ["2026-12-31", 0], ["2027-01-01", 0],
    ["2027-01-02", 0], ["2027-01-03", 0], ["2027-01-04", 1],
  ]);
  assert.equal(report.week.total, 2);
  assert.equal(report.week.counts.success, 2);
  assert.deepEqual(report.records.map((r) => r.attempt).sort(), [1, 2]);
  assert.match(formatReport(report), /\| success \| 1 \| 100.0% \| 2 \|/);
});

test("weekly main-red counts preserve outcome classes", () => {
  const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/train-outcomes.json", import.meta.url)));
  const records = fixture.map(({ run, verdict, jobs, annotations, newer, expected }) => {
    if (expected === "success") {
      run.created_at = "2026-12-24T00:00:00Z";
      verdict = { ...verdict, state: "deferred", deferred: ["transport"] };
    }
    return classifyOutcome({ run, verdict, jobs, notes: new Map(annotations), newer });
  });
  const dates = ["2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"];
  const report = summarizeWeek(records, dates);
  assert.deepEqual(report.week.counts, {
    success: 1, "acquisition miss": 1, "runner admission failure": 1,
    "test failure": 1, "incomplete evidence": 1, superseded: 1,
  });
  assert.equal(report.week.withAcquisitionMiss, 2);
  assert.equal(report.week.deferredSuccesses, 1);
  const summary = formatReport(report);
  assert.match(summary, /4 red runs among 6 completed runs/);
  assert.match(summary, /\| success \| 1 \| 100.0% \| 1 \|/);
  assert.match(summary, /\| test failure \| 0 \| 0.0% \| 1 \|/);
  assert.match(summary, /\| superseded \| 0 \| 0.0% \| 1 \|/);
  assert.match(summary, /attempt 1: success \(owner evidence deferred\)/);
  assert.doesNotMatch(summary, /RealBinaryTests/);
});

test("weekly main-red counts reject incomplete listings", async () => {
  const now = new Date("2027-01-05T12:00:00Z");
  const current = run(A, { created_at: "2027-01-03T12:00:00Z", run_attempt: 2 });
  const failed = run(B, { created_at: "2027-01-04T12:00:00Z", conclusion: "failure" });
  const records = sharedJobs(failed, { fail: "transport" });
  const shared = records.find((job) => job.name === SHARED_MAC_DOCK);
  const pages = new Map([
    ["/actions/workflows/train.yml/runs?branch=main&created=2026-12-29..2027-01-05", [current, failed]],
    [`/actions/runs/${failed.id}/attempts/1/jobs`, records],
    [`/check-runs/${shared.id}/annotations`, []],
    [`/actions/runs/${current.id}/attempts/2/jobs`, jobs(current)],
    [`/actions/runs/${current.id}/attempts/1/jobs`, []],
  ]);
  for (const missing of pages.keys()) {
    const gh = {
      pages: async (path) => {
        assert.ok(pages.has(path), path);
        return { complete: path !== missing, items: pages.get(path) };
      },
      get: async () => [],
    };
    await assert.rejects(weeklyReport(gh, now), /incomplete train .*listing/, missing);
  }
  const complete = { pages: async (path) => ({ complete: true, items: pages.get(path) }) };
  assert.equal((await weeklyReport(complete, now)).week.total, 2);
});

test("issue 2207: issue-shaped outcomes keep capacity, test evidence and cancellations distinct", async () => {
  const { classifyOutcome, dailyRates } = await import("../train/outcomes.mjs");
  const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/train-outcomes.json", import.meta.url)));
  const results = fixture.map(({ run, verdict, jobs, annotations, newer, expected }) => {
    const result = classifyOutcome({ run, verdict, jobs, notes: new Map(annotations), newer });
    assert.equal(result.outcome, expected);
    return result;
  });
  assert.deepEqual(results[1].failures[0].tests, ["RealBinaryTests.testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows"]);
  assert.equal(results[1].failures[0].stage, "transport");
  const daily = dailyRates(results);
  assert.equal(daily[0].total, fixture.length);
  assert.equal(daily[0].counts["acquisition miss"], 1);
  assert.equal(daily[0].withAcquisitionMiss, 2, "mixed failures retain their confirmed capacity miss");
});

test("#2282: a cancelled shared job keeps the test failure it already witnessed", async () => {
  const r = run(A, { conclusion: "cancelled", created_at: "2026-12-18T12:00:00Z" });
  const records = sharedJobs(r, { fail: "transport" });
  const shared = records.find((j) => j.name === SHARED_MAC_DOCK);
  // The job is cancelled after its failed check: the checks that follow never ran.
  shared.conclusion = "cancelled";
  const failedAt = shared.steps.findIndex((s) => s.conclusion === "failure");
  for (const s of shared.steps.slice(failedAt + 1)) Object.assign(s, { status: "completed", conclusion: "skipped" });
  const id = "RealBinaryTests.testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows";
  const read = async (notes) => {
    const requested = [];
    const gh = {
      pages: async (path) => {
        if (path.startsWith("/actions/workflows/train.yml/runs")) return { complete: true, items: [r] };
        if (path === `/actions/runs/${r.id}/attempts/1/jobs`) return { complete: true, items: records };
        requested.push(path);
        return { complete: true, items: notes };
      },
      get: async () => [],
    };
    const [record] = await readOutcomes(gh, "2026-12-18");
    return { record, requested };
  };
  const { record, requested } = await read([{ title: "main train test failure", message: `transport | ${id}` }]);
  assert.deepEqual(requested, [`/check-runs/${shared.id}/annotations`]);
  assert.equal(record.outcome, "test failure");
  assert.deepEqual(record.failures.find((f) => f.key === "transport"), { key: "transport", stage: "transport", tests: [id], outcome: "test failure" });
  // Without a test identifier the failed step alone still proves nothing.
  assert.equal((await read([])).record.outcome, "incomplete evidence");
});

test("#2282: a failed dependency install is no test failure in the daily outcomes", () => {
  const outcome = (key, step) => {
    const r = run(A, { conclusion: "failure", created_at: "2026-12-18T12:00:00Z" });
    const records = jobs(r, { [key]: { conclusion: "failure", steps: [{ number: 2, name: step, conclusion: "failure" }] } });
    const verdict = trainVerdict({ run: r, jobs: records, sha: A });
    assert.deepEqual(verdict.failed.map((f) => [f.key, f.cls]), [[key, "product"]]);
    return classifyOutcome({ run: r, verdict, jobs: records, notes: new Map() }).outcome;
  };
  assert.equal(outcome("native", "Build the official cockpit and its pins"), "incomplete evidence");
  assert.equal(outcome("u11-native:native", "Canonical web/native pin regression (no GUI)"), "incomplete evidence");
  assert.equal(outcome("native", "Measure the cockpit (cold start, attached and detached open/close, idle CPU)"), "test failure");
});

test("#2282: a successful run without train proof (MAIN_TRAIN off, every job skipped) can be reserved", async () => {
  const candidate = run(A);
  const skipped = jobs(candidate).map((j) => ({ ...j, conclusion: "skipped", runner_name: null, runner_group_name: null, steps: [] }));
  assert.equal(trainVerdict({ run: candidate, jobs: skipped, sha: A }).state, "void");
  for (const [evidence, reserved] of [[skipped, true], [jobs(candidate), false]]) {
    const writes = [];
    const gh = {
      pages: async (path) => ({ complete: true, items: path.includes("/jobs?") ? evidence : path.includes("head_sha=") ? [candidate] : [] }),
      get: async () => ({ object: { sha: A } }),
      post: async (path, body) => writes.push([path, body]),
    };
    assert.equal(!!(await reserveCandidate({ gh, sha: A })).dispatch, reserved);
    assert.deepEqual(writes, reserved ? [["/actions/workflows/train.yml/dispatches", { ref: "main", inputs: { expected_sha: A, owner_gui: "true" } }]] : []);
  }
});

test("#2283: a missing pinned Xcode on app-smoke is not a product test failure; a failed smoke check still is", async () => {
  const { dailyRates } = await import("../train/outcomes.mjs");
  const { doc } = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/desktop.yml", import.meta.url), "utf8"));
  // The names come from the workflow, so renaming the step there cannot silently bring the misclassification back.
  const steps = doc.jobs["app-smoke"].steps;
  const pin = steps.find((s) => s.run?.includes("is not installed on this runner"))?.name;
  const checks = steps.filter((s) => s.run?.includes("desktop/native/tools/app-smoke")).map((s) => s.name);
  assert.ok(pin, "app-smoke still fails explicitly when the pinned Xcode is missing");
  assert.equal(checks.length, 2);
  const judge = (step) => {
    const r = run(A, { conclusion: "failure", created_at: "2026-12-18T12:00:00Z" });
    const records = jobs(r, { "desktop:app-smoke": { conclusion: "failure", steps: [
      { number: 1, name: "Set up job", conclusion: "success" }, { number: 2, name: step, conclusion: "failure" }] } });
    const verdict = trainVerdict({ run: r, jobs: records, sha: A });
    assert.deepEqual(verdict.failed.map((f) => [f.key, f.cls]), [["desktop:app-smoke", "product"]]);
    return { record: classifyOutcome({ run: r, verdict, jobs: records, notes: new Map() }), red: evidence(verdict, records) };
  };

  const setup = judge(pin);
  assert.equal(setup.record.outcome, "incomplete evidence");
  assert.deepEqual(setup.record.failures, [{ key: "desktop:app-smoke", stage: pin, tests: [], outcome: "incomplete evidence" }]);
  assert.equal(dailyRates([setup.record])[0].counts["test failure"], 0);
  assert.deepEqual(setup.red.map((f) => [f.cls, f.step]), [["infrastructure", pin]]);

  for (const step of checks) {
    const product = judge(step);
    assert.equal(product.record.outcome, "test failure", step);
    assert.equal(dailyRates([product.record])[0].counts["test failure"], 1, step);
    assert.deepEqual(product.red.map((f) => [f.cls, f.step]), [["product", step]]);
  }
});

test("issue 2207: candidate reservation selects the exact head in the next free pending train window", async () => {
  const { reservationPlan } = await import("../train/requeue.mjs");
  const candidate = run(A, { conclusion: "cancelled" });
  const newer = run(B);
  for (const status of ["completed", "queued", "in_progress"]) {
    const runs = [{ ...newer, status }, candidate];
    assert.match(reservationPlan({ runs, sha: A, head: B }).why, /owner_gui=true/);
    assert.equal(reservationPlan({ runs, sha: A, head: A }).dispatch, true);
  }
  assert.match(reservationPlan({ runs: [newer, candidate], sha: C, head: B }).why, /current main/);
  assert.equal(reservationPlan({ runs: [newer, candidate], sha: B, head: B, verdict: { state: "pass" } }).why, "candidate already has full proof");
});

test("issue 2207: failed test output records only bounded test identifiers", async () => {
  const { failedTestIds } = await import("../train/test-evidence.mjs");
  assert.deepEqual(failedTestIds("Test Case '-[ModelPlanEngineClientTests.RealBinaryTests testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows]' failed (2.0 seconds).\nTest Case '-[Suite testPassing]' passed (0.1 seconds).\n/private/path: error: failed\n--- FAIL: TestGo (0.01s)\nFAIL: test_contract (test_module.ContractTests.test_contract)\n"), ["RealBinaryTests.testBootstrapTimeoutThenBusyRetryRecoversTheFirstRows", "TestGo", "test_module.ContractTests.test_contract"]);
});

test("issue 2207: Node reporter failures produce bounded evidence through the annotation reader", async () => {
  const { failedTestIds, testIds } = await import("../train/test-evidence.mjs");
  const title = "records a descriptive name (nested text)";
  const longTitle = "records " + "a long title ".repeat(40) + "in full";
  const spec = [
    "✖ test_example (1.398458ms)",
    `  ✖ ${title} (0.219666ms)`,
    `✖ ${longTitle} (2ms)`,
    "✖ /synthetic/private/example.test.mjs (5ms)",
    "✔ test_passing (1ms)",
    "✖ failing tests:",
    `✖ ${title} (0.219666ms)`,
  ].join("\n");
  const ids = failedTestIds(spec);
  assert.equal(ids.length, 3);
  assert.equal(ids[0], "test_example");
  assert.match(ids[1], /^node\.records-a-descriptive-name-nested-text\.[0-9a-f]{12}$/);
  assert.match(ids[2], /^node\.records-a-long-title-[a-z-]+\.[0-9a-f]{12}$/);
  assert.ok(ids[2].length <= 200);
  assert.deepEqual(failedTestIds(`not ok 1 - test_example\nnot ok 2 - ${title}\nnot ok 3 - pending test # TODO\n`), ids.slice(0, 2));
  const annotations = ids.map((id) => ({ title: "main train test failure", message: `claude-code-macos | ${id}` }));
  assert.deepEqual(testIds(annotations, "claude-code-macos"), [...ids].sort());
});

test("issue 2207: reservation rereads active trains immediately before dispatching the exact candidate", async () => {
  const { reserveCandidate } = await import("../train/requeue.mjs");
  const candidate = run(A, { conclusion: "cancelled" });
  for (const race of [false, true]) {
    const writes = [];
    let reads = 0;
    const gh = {
      pages: async (path) => {
        if (path.includes("head_sha=")) { reads++; return { complete: true, items: [candidate] }; }
        return { complete: true, items: race && reads === 2 && path.endsWith("status=queued") ? [run(B, { status: "queued" })] : [] };
      },
      get: async () => ({ object: { sha: A } }),
      post: async (path, body) => writes.push([path, body]),
    };
    const plan = await reserveCandidate({ gh, sha: A });
    assert.equal(reads, 2);
    assert.equal(plan.dispatch, true);
    assert.deepEqual(writes, [["/actions/workflows/train.yml/dispatches", { ref: "main", inputs: { expected_sha: A, owner_gui: "true" } }]]);
  }
});

test("candidate reservation replaces a verified scoped success for full proof at its exact SHA", async () => {
  const { reserveCandidate } = await import("../train/requeue.mjs");
  const candidate = run(A);
  const newer = run(B, { status: "in_progress" });
  const planJob = { ...jobs(candidate)[0], steps: [{ name: "Scope selection: inert", conclusion: "success" }] };
  const cheap = { name: "hosted-repo-checks / result", head_sha: A, run_attempt: 1, status: "completed", conclusion: "success" };
  const scopedJobs = [planJob, cheap];
  assert.equal(trainVerdict({ run: candidate, jobs: scopedJobs, sha: A }).state, "reduced");
  const rerun = { ...candidate, run_attempt: 2 };
  for (const [current, evidence, reservable] of [
    [candidate, scopedJobs, true],
    [rerun, scopedJobs, true],
    [rerun, [...jobs(rerun), ...scopedJobs], false],
    [candidate, [{ ...planJob, head_sha: B }, cheap], true],
    [candidate, [planJob], true],
  ]) {
    const writes = [];
    const gh = {
      pages: async (path) => ({
        complete: true,
        items: path.includes("/jobs?") ? evidence : path.includes("head_sha=") ? [current] : [newer],
      }),
      get: async () => ({ object: { sha: A } }),
      post: async (path, body) => writes.push([path, body]),
    };
    const reservation = await reserveCandidate({ gh, sha: A });
    assert.equal(!!reservation.dispatch, reservable);
    assert.deepEqual(writes, reservable ? [["/actions/workflows/train.yml/dispatches", { ref: "main", inputs: { expected_sha: A, owner_gui: "true" } }]] : []);
  }
  await assert.rejects(reserveCandidate({
    gh: { pages: async (path) => path.includes("/jobs?") ? { complete: false, items: scopedJobs } : { complete: true, items: [candidate] } },
    sha: A,
  }), /incomplete candidate train job listing/);
  const git = lineGit([B, A]);
  const check = (train, evidence) => buildCheck({
    gh: fakeGitHub({ trainRuns: [train], jobsByRun: { [train.id]: evidence, ...walksOf(walkOf(A)) }, green: B, runsById: { 77: walkOf(A) } }),
    git, sha: A, walkthroughRun: "77",
  });
  assert.equal((await check(candidate, scopedJobs)).ok, false);
  assert.equal((await check(rerun, jobs(rerun))).ok, true);
});

test("#2454: publication runs after a failed retry, but waits for an accepted retry", () => {
  const { doc } = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/train-ok.yml", import.meta.url), "utf8"));
  // Evaluate the dependency portion for each possible retry result independently of the main/event guards.
  const condition = doc.jobs.publish.if.match(/!cancelled\(\) && (.*?) && github\.repository/)[1];
  const allows = (result, pending) => Function("needs", "return " + condition)({ wait: { result: "skipped" }, requeue: { result, outputs: { pending } } });
  for (const result of ["failure", "cancelled", "skipped", "success"]) assert.equal(allows(result, ""), true, result);
  assert.equal(allows("success", "true"), false);
  assert.match(doc.jobs.red.if, /needs\.publish\.result == 'success'/);
});

test("issue 2207: candidate dispatch bypasses credential-bearing jobs", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/train-ok.yml", import.meta.url), "utf8");
  const { doc } = parseWorkflowYaml(text);
  const { publish, requeue, red, revert } = doc.jobs;
  assert.match(publish.if, /github\.event_name == 'workflow_dispatch' && inputs\.candidate_sha == ''/);
  assert.match(requeue.if, /github\.event_name == 'workflow_dispatch' && \(inputs\.candidate_sha == '' \|\| github\.actor_id == '11829005'\)/);
  assert.deepEqual(publish.needs, ['wait', 'requeue']);
  assert.match(publish.if, /needs\.requeue\.outputs\.pending != 'true'/);
  assert.equal(requeue.steps.find((step) => step.id === 'retry').env.TRAIN_CANDIDATE_SHA, '${{ inputs.candidate_sha }}');
  assert.equal(requeue.steps.find((step) => step.id === 'retry').run, 'node scripts/train/requeue.mjs');
  assert.equal(requeue["runs-on"], "ubuntu-latest");
  assert.deepEqual(requeue.permissions, { contents: "read", actions: "write", checks: "read" });
  assert.equal(requeue.environment, undefined);
  assert.doesNotMatch(JSON.stringify(requeue), /secrets\./);
  assert.match(red.if, /needs\.publish\.result == 'success'/);
  assert.match(revert.if, /needs\.red\.result == 'success'/);
});

test("issue 2207: evidence pipelines preserve failed composite test exits", () => {
  const actions = new URL("../../.github/actions/train-mac/", import.meta.url);
  for (const name of fs.readdirSync(actions)) {
    const text = fs.readFileSync(new URL(`${name}/action.yml`, actions), "utf8");
    if (!text.includes("scripts/train/test-evidence.mjs")) continue;
    const { doc } = parseWorkflowYaml(text);
    for (const step of doc.runs.steps.filter(({ run }) => run?.includes("scripts/train/test-evidence.mjs"))) {
      assert.match(step.run, /^set -(?:o|euo) pipefail\b/m, `${name} must propagate the test command's failure`);
    }
  }
});

// --- #2756: train.yml's last job starts the publisher and is no leg ------------------------------------------------------
const startJob = (r, conclusion) => ({ ...HOSTED, labels: ["ubuntu-latest"], name: PUBLISHER_JOB, id: nextId++, run_id: r.id, head_sha: r.head_sha, run_attempt: r.run_attempt, status: "completed", conclusion, steps: [{ name: "Start train-ok for this attempt", conclusion }] });
const STARTS = ["success", "failure", "cancelled", "skipped"];

test("#2756: the last job changes no train verdict, also when it fails", () => {
  const product = { conclusion: "failure", steps: [{ name: "Test", conclusion: "failure" }] };
  for (const [state, conclusion, over] of [["pass", "success", {}], ["fail", "failure", { native: product }], ["fail", "cancelled", { native: { conclusion: "cancelled" } }], ["fail", "failure", { "u11-native:native": { absent: true } }]]) {
    const r = run(A, { conclusion }), records = jobs(r, over);
    const before = trainVerdict({ run: r, jobs: records, sha: A });
    assert.equal(before.state, state);
    for (const start of STARTS) assert.deepEqual(trainVerdict({ run: r, jobs: [...records, startJob(r, start)], sha: A }), before, state + " " + start);
  }
  // GitHub concludes a train whose only failed job is the last one a failure.
  const r = run(A, { conclusion: "failure" }), records = jobs(r), all = [...records, startJob(r, "failure")];
  const v = trainVerdict({ run: r, jobs: all, sha: A });
  assert.deepEqual([v.state, v.failed, v.reasons], ["pass", [], []]);
  assert.equal(trainVerdict({ run: r, jobs: records, sha: A }).state, "fail", "a failure without a recorded failed job is still incomplete evidence");
  assert.equal(classifyOutcome({ run: { ...r, created_at: "2026-12-23T00:00:00Z" }, verdict: v, jobs: all, notes: new Map() }).outcome, "success");
  const second = { ...r, run_attempt: 2 };
  assert.equal(trainVerdict({ run: second, jobs: [startJob(second, "success")], carried: all, sha: A }).state, "pass", "a rerun of the last job alone");
  assert.equal(onlyPublisherJobFailed([...jobs(r, { native: product }), startJob(r, "failure")]), false);
});

test("#2795: a cancelled rerun of the last job alone keeps the evidence of the earlier attempts", async () => {
  const product = { conclusion: "failure", steps: [{ name: "Test", conclusion: "failure" }] };
  const first = run(A, { conclusion: "failure" });
  const second = { ...first, run_attempt: 2, conclusion: "cancelled" };
  const judge = (over = {}, { mine = [startJob(second, "cancelled")], carried = [...jobs(first, over), startJob(first, "failure")] } = {}) =>
    trainVerdict({ run: second, jobs: mine, carried: carried.map((j) => ({ ...j, run_id: first.id })), sha: A });
  const v = judge();
  assert.deepEqual([v.state, v.failed, v.reasons], ["pass", [], []]);
  assert.ok(v.legs.length > 0 && v.legs.every((l) => l.attempt === 1 && l.conclusion === "success"));
  assert.equal(classifyOutcome({ run: { ...second, created_at: "2026-12-23T00:00:00Z" }, verdict: v, jobs: [startJob(second, "cancelled")], notes: new Map() }).outcome, "success");
  // No required leg may be absent, skipped, unfinished or anything but green, whichever leg it is.
  const keys = [...POLICY.legs, ...hostedLegs()].map((l) => l.key);
  for (const key of keys) for (const bad of [product, { conclusion: "cancelled" }, { conclusion: "timed_out" }, { conclusion: "skipped" },
    { status: "in_progress", conclusion: null }, { head_sha: B }, { absent: true }])
    // #3250: the result of the performance measurement is a report; a missing, skipped, unfinished or foreign job still fails.
    assert.equal(judge({ [key]: bad }).state, key === "perf" && ["failure", "cancelled", "timed_out"].includes(bad.conclusion) ? "pass" : "fail", key + " " + JSON.stringify(bad));
  assert.deepEqual(judge({ native: product }).failed.map((f) => [f.key, f.cls]), [["native", "product"]], "a product failure stays one");
  // Other failed train jobs still count, and without a green plan there is no train.
  const other = { ...startJob(first, "failure"), name: "hosted-ci / go" };
  assert.equal(judge({}, { carried: [...jobs(first), other] }).state, "fail");
  assert.equal(judge({}, { carried: jobs(first).filter((j) => j.name !== "plan") }).state, "void");
  assert.equal(judge({}, { carried: [] }).state, "void");
  // Any other job in the cancelled attempt, or an empty list, is not a rerun of the last job alone.
  const waiting = { ...startJob(second, "cancelled"), name: POLICY.legs[0].job, runner_name: null, steps: [] };
  for (const mine of [[], [waiting], [startJob(second, "cancelled"), waiting], [startJob(second, "cancelled"), { ...waiting, name: "hosted-ci / go" }]])
    assert.equal(judge({}, { mine }).state, "void", mine.map((j) => j.name).join(", "));
  // The newest result of a leg counts, not an older pass.
  const third = { ...second, run_attempt: 3 };
  const rerun = { ...jobs(first).find((j) => j.name === POLICY.legs[0].job), ...product, run_attempt: 2 };
  assert.equal(trainVerdict({ run: third, jobs: [startJob(third, "cancelled")], carried: [...jobs(first), rerun], sha: A }).state, "fail");
  // Reserving that commit again finds the full proof.
  const all = [...jobs(first), startJob(first, "failure"), startJob(second, "cancelled")].map((j) => ({ ...j, run_id: first.id }));
  const gh = { pages: async (path) => ({ complete: true, items: path.includes("/jobs") ? all : [second] }), get: async () => [], post: async (path) => assert.fail(path) };
  assert.equal((await reserveCandidate({ gh, sha: A })).why, "candidate already has full proof");
});

test("#2756: the last job changes no requeue, retry, reservation or fallback, also when it fails", async () => {
  const { fallbackPlan } = await import("../train/fallback.mjs");
  const f = requeueFixture();
  const miss = f.js.filter((j) => j.conclusion === "cancelled").map((j) => ({ ...j, run_id: f.r.id }));
  const retry = async (extra) => {
    const posts = [];
    const pending = (await retryTrainAcquisition({ gh: { all: async () => [f.r], runJobs: async () => [...miss, ...extra], post: async (path) => { posts.push(path); },
      get: async (path) => (path === "/git/ref/heads/main" ? { object: { sha: A } } : [{ message: NA }]) } })).pending;
    return [pending, posts];
  };
  const noted = new Set(miss.map((j) => j.id));
  const plan = (extra) => fallbackPlan({ run: f.r, jobs: [...miss, ...extra], history: extra, notes: noted });
  assert.equal(requeuePlan({ runs: f.runs, jobs: f.js, notes: f.notes }).run, f.r.id);
  assert.deepEqual(await retry([]), [true, ["/actions/runs/" + f.r.id + "/rerun-failed-jobs"]]);
  assert.ok(plan([]).length > 0);
  for (const start of STARTS) {
    const extra = [startJob(f.r, start)];
    assert.deepEqual(requeuePlan({ runs: f.runs, jobs: [...f.js, ...extra], notes: f.notes }), requeuePlan({ runs: f.runs, jobs: f.js, notes: f.notes }), start);
    assert.deepEqual(await retry(extra), await retry([]), start);
    assert.deepEqual(plan(extra), plan([]), start);
  }
  // A green train whose last job failed is neither retried nor reserved again.
  const r = run(A, { conclusion: "failure" }), all = [...jobs(r), startJob(r, "failure")].map((j) => ({ ...j, run_id: r.id }));
  assert.equal(requeuePlan({ runs: [r], jobs: all }).run, null);
  const gh = { pages: async (path) => ({ complete: true, items: path.includes("/jobs") ? all : [r] }), get: async () => [], post: async (path) => assert.fail(path) };
  assert.equal((await reserveCandidate({ gh, sha: A })).why, "candidate already has full proof");
});

test("#2756: the last job is behind every other job, no job or leg depends on it, and only it may write Actions", () => {
  const { doc } = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/train.yml", import.meta.url), "utf8"));
  const needs = (id) => [doc.jobs[id].needs ?? []].flat();
  const others = Object.keys(doc.jobs).filter((id) => id !== PUBLISHER_JOB);
  const needed = new Set(others.flatMap(needs));
  assert.equal(needed.has(PUBLISHER_JOB), false);
  assert.deepEqual([...needs(PUBLISHER_JOB)].sort(), others.filter((id) => !needed.has(id)).sort(), "every terminal job, so a new one must be added here");
  assert.ok(!allLegs(POLICY, true).some((leg) => leg.match({ name: PUBLISHER_JOB })));
  assert.deepEqual(doc.permissions, { contents: "read" });
  assert.deepEqual(Object.keys(doc.jobs).filter((id) => doc.jobs[id].permissions === "write-all" || doc.jobs[id].permissions?.actions === "write"), [PUBLISHER_JOB]);
  const job = doc.jobs[PUBLISHER_JOB];
  assert.deepEqual(job.permissions, { actions: "write" });
  assert.equal(job.steps.length, 1);
  assert.equal(job.steps[0].uses, undefined, "no checkout and no action");
  assert.doesNotMatch(job.steps[0].run, /node |scripts\/|git /);
});

// --- #3147: a release candidate needs every required route proven at its commit ------------------------------------------
const ACTION = fs.readFileSync(new URL("../../" + JOURNEY_ACTION, import.meta.url), "utf8");
const route = (id, over = {}) => ({ id, candidate: { required: true }, journey: { cases: [{ fixture: id }] }, ...over });
const LEFT_OUT = route("c.history", { candidate: { required: false, reason: "no quota window" }, journey: { reason: "no card" } });
const NO_CASE = { journey: { reason: "Needs an invented answer." } };
// GitHub's two milestone reads: the list, and what is open in the milestone (pull requests count as issues in both).
const milestoneReads = (milestones, open) => async (path) => {
  if (path === "/milestones?state=all") return milestones;
  assert.equal(path, "/issues?state=open&milestone=1");
  return open;
};
const LACKS = "Required route without proof: ";
// The routes at the candidate's commit A and on main, and what the train at A recorded.
const DONE = { number: 1, title: "beta.6", open_issues: 0, closed_issues: 4 };
async function routesAt({ milestones = [DONE], open = [], version = "1.2.3-beta.6", candidate = [route("a.login"), route("b.key"), LEFT_OUT], main = candidate, records = sharedJobs, over = {}, action = ACTION, readLog = async () => linesOf({ fixture: "b.key" }).join("\n") }) {
  const r = run(A, over);
  const gh = { all: async (path) => (/^\/(milestones|issues)\?/.test(path) ? milestoneReads(milestones, open)(path) : /\/workflows\//.test(path) ? [r] : records(r)), get: async () => { throw new Error("HTTP 404"); } };
  const show = (sha, path) => { assert.equal(sha, A); return { [REGISTRY]: JSON.stringify({ routes: candidate }), [JOURNEY_ACTION]: action }[path]; };
  return checkCandidate({ gh, git: { tree: () => null }, show, main: { routes: main }, sha: A, version, readLog });
}

test("#3147: a candidate passes when every required route has a case and the journeys ran green at its commit", async () => {
  assert.deepEqual(await routesAt({}), { required: ["a.login", "b.key"], problems: [], unproven: ["c.history: no journey case"], milestone: [] });
});

test("#3147: each required route without a case is named, whatever the train proved", async () => {
  const candidate = [route("a.login"), route("b.key", NO_CASE), route("d.empty", { journey: { cases: [] } }), route("e.unnamed", { journey: { cases: [{}] } }), LEFT_OUT];
  assert.deepEqual((await routesAt({ candidate })).problems, ["b.key: no journey case", "d.empty: no journey case", "e.unnamed: no journey case"].map((p) => LACKS + p));
});

test("#3147: only required: false with a reason leaves a route out", async () => {
  for (const mark of [undefined, {}, { required: false }, { required: false, reason: " " }, { required: "false", reason: "text" }]) {
    assert.deepEqual((await routesAt({ candidate: [route("a.login"), route("b.key", { ...NO_CASE, candidate: mark })] })).problems, [LACKS + "b.key: no journey case"], JSON.stringify(mark));
  }
  assert.deepEqual((await routesAt({ candidate: [LEFT_OUT] })).problems, [LACKS + "the registry requires no route"]);
});

test("#3147: main decides what is required, the candidate's own registry what ran", async () => {
  const main = [route("a.login"), route("b.key"), route("n.new")];
  assert.deepEqual((await routesAt({ candidate: [route("a.login"), route("b.key", { ...NO_CASE, candidate: LEFT_OUT.candidate }), route("g.gone", NO_CASE)], main })).problems,
    ["b.key: no journey case", "g.gone: no journey case", "n.new: not in the candidate's registry"].map((p) => LACKS + p));
});

test("#3147: a journey step that did not run green at the commit proves no route", async () => {
  const change = (edit) => (r) => sharedJobs(r).map((j) => (j.name === SHARED_MAC_CHECKS ? edit(j, j.steps.findIndex((s) => s.name === SHARED_MAC_LEGS[JOURNEY_LEG].step)) : j));
  const step = (conclusion) => change((j, i) => ({ ...j, steps: j.steps.with(i, { ...j.steps[i], conclusion }) }));
  const cases = {
    "skipped step": { records: step("skipped"), why: /did not pass: skipped/ },
    "cancelled step": { records: step("cancelled"), why: /did not pass: cancelled/ },
    "failed step": { records: (r) => sharedJobs(r, { fail: JOURNEY_LEG }), why: /did not pass: failure/ },
    "missing step": { records: (r) => sharedJobs(r, { omit: JOURNEY_LEG }), why: /did not pass: skipped/ },
    "no job": { records: (r) => sharedJobs(r).filter((j) => j.name !== SHARED_MAC_CHECKS), why: /did not pass: no job/ },
    "another commit": { records: change((j) => ({ ...j, head_sha: B })), why: /did not pass: ran at/ },
    "running train": { over: { status: "in_progress", conclusion: null }, why: /did not run: train run \d+ is in_progress/ },
    "no train": { over: { head_branch: "topic" }, why: /did not run: not a main train run/ },
    "a step without its check": { action: ACTION.replace(/^.*D726ReaderRouteJourneys testD726_.*$/m, ""), why: /does not check that the journeys ran/ },
    "a commented check": { action: ACTION.replace(/^( *)(grep.*D726ReaderRouteJourneys testD726_)/m, "$1# $2"), why: /does not check that the journeys ran/ },
  };
  for (const [name, { why, ...world }] of Object.entries(cases)) {
    const { problems } = await routesAt(world);
    assert.deepEqual(problems.map((p) => p.split(":")[1]), [" a.login", " b.key"], name);
    for (const p of problems) assert.match(p, why, name);
  }
});

test("#3147: a route that is not required refuses nothing and is reported as unproven, until its journey ran", async () => {
  const other = (over) => route("b.key", { candidate: { required: false, reason: "decided" }, ...over });
  const at = async (over, world = {}) => { const { problems, unproven } = await routesAt({ candidate: [route("a.login"), other(over)], ...world }); return { problems, unproven }; };
  assert.deepEqual(await at(NO_CASE), { problems: [], unproven: ["b.key: no journey case"] });
  assert.deepEqual(await at({}), { problems: [], unproven: [] });
  const skipped = await at({}, { records: (r) => sharedJobs(r, { omit: JOURNEY_LEG }) });
  assert.deepEqual(skipped.unproven, ["b.key: the journey step did not pass: skipped"]);
});

test("#3147: the registry requires exactly the decided routes, and each has a journey case", () => {
  const { routes } = JSON.parse(fs.readFileSync(new URL("../../" + REGISTRY, import.meta.url), "utf8"));
  const required = routes.filter((r) => r.candidate.required);
  assert.deepEqual(required.map((r) => r.id).sort(), ["antigravity.agy_cli", "antigravity.hub", "antigravity.language_server", "claude.saved_login",
    "codex.app_server", "codex.oauth", "codex.session_logs", "copilot.runtime", "kiro.runtime", "zcode.signin"]);
  assert.deepEqual(required.filter((r) => !r.journey.cases?.length).map((r) => r.id), []);
});

// --- #3422: every journey proves its figure on the Deck, the Glance and the widget --------------------------------------
const SURFACE_LINE = ACTION.split("\n").find((line) => checksSurfaces(line));
const allSurfaces = (id) => SURFACES.map((s) => `${LACKS}${id}: no proof on the ${s}`);

test("#3422: a step that does not check its log for the surfaces proves none, by the names of the route and the surface", async () => {
  const command = SURFACE_LINE.trim();
  for (const line of ["", "# " + command, command + " || true", "echo " + command, command.replace("node ", "node ../"), command.replace("$log", "other")]) {
    const action = ACTION.replace(command, () => line);
    assert.notEqual(action, ACTION);
    assert.deepEqual((await routesAt({ action })).problems, ["a.login", "b.key"].flatMap(allSurfaces), line);
  }
  // The same command by its other spelling.
  assert.deepEqual((await routesAt({ action: ACTION.replace(command, () => command.replace("scripts/", "./scripts/")) })).problems, []);
});

test("#3422: the step held a route to every surface only when the candidate's own registry requires it", async () => {
  const optional = route("b.key", { candidate: LEFT_OUT.candidate });
  assert.deepEqual((await routesAt({ candidate: [route("a.login"), optional], main: [route("a.login"), route("b.key")] })).problems, allSurfaces("b.key"));
  const { problems, unproven } = await routesAt({ candidate: [route("a.login"), optional] });
  assert.deepEqual({ problems, unproven }, { problems: [], unproven: [] });
  const unchecked = await routesAt({ candidate: [optional], main: [route("a.login"), optional], action: ACTION.replace(SURFACE_LINE, "") });
  assert.deepEqual(unchecked.unproven, SURFACES.map((s) => "b.key: no proof on the " + s));
});

const linesOf = ({ fixture, steps = [] }, surfaces = SURFACES) => [0, ...steps.map((_, i) => i + 1)].flatMap((n) => surfaces.map((s) => provenLine(fixture, n, s)));
const proofOf = (registry, lines) => surfaceProof(registry, lines.join("\n"));

test("#3422: the coverage comes from the assertions that ran: a required route needs every surface after every answer", () => {
  const own = JSON.parse(fs.readFileSync(new URL("../../" + REGISTRY, import.meta.url), "utf8"));
  const more = route("d.optional", { candidate: LEFT_OUT.candidate, journey: { cases: [{ fixture: "d", surfaces: ["deck"], steps: [] }] } });
  // An additional optional journey changes nothing.
  for (const registry of [own, { ...own, routes: [...own.routes, more] }]) {
    const required = [...registry.routes.filter((r) => !optionalReason(r.candidate)).flatMap((r) => r.journey.cases ?? []), ...registry.supplementaryJourneys];
    assert.ok(required.length > registry.supplementaryJourneys.length && required.every((c) => !("surfaces" in c)), "no list beside the assertions");
    const lines = registry.routes.flatMap((r) => r.journey.cases ?? []).concat(registry.supplementaryJourneys).flatMap((c) => linesOf(c));
    assert.deepEqual(proofOf(registry, lines), { missing: [], unproven: [] });
    const without = (...gone) => proofOf(registry, lines.filter((l) => !gone.includes(l)));
    for (const surface of SURFACES) {
      assert.deepEqual(without(provenLine("claude-keychain", 0, surface), provenLine("claude-keychain", 2, surface)),
        { missing: [`claude.saved_login: the journey claude-keychain did not prove its figure on the ${surface} (first reading, recovered)`], unproven: [] });
    }
    assert.deepEqual(without(provenLine("claude-statusline", 0, "widget")).missing, ["supplementary: the journey claude-statusline did not prove its figure on the widget (first reading)"]);
    const named = registry.routes.filter((r) => optionalReason(r.candidate))
      .flatMap((r) => r.journey.cases ?? []).flatMap((c) => c.surfaces ?? []);
    assert.equal(proofOf(registry, []).missing.length, required.length * SURFACES.length + named.length);
  }
  assert.deepEqual(proofOf({ routes: [] }, []).missing, ["the registry has no journey"]);
});

test("#3422: an optional route needs only the surfaces it has, and these after every answer", () => {
  const journey = { fixture: "b", steps: [{ answer: "closed" }] };
  const at = (candidate, lines) => proofOf({ routes: [route("a.login"), route("b.key", { candidate, journey: { cases: [journey] } })] }, [...linesOf({ fixture: "a.login" }), ...lines]);
  const says = (surface, answers) => `b.key: the journey b did not prove its figure on the ${surface} (${answers})`;
  const two = linesOf(journey, ["deck", "glance"]), optional = { required: false, reason: "decided" };
  assert.deepEqual(at(optional, two), { missing: [], unproven: [says("widget", "first reading, closed")] });
  assert.deepEqual(at(optional, two.filter((l) => l !== provenLine("b", 1, "glance"))).missing, [says("glance", "closed")]);
  for (const mark of [undefined, { required: true }, { required: false }, { required: false, reason: " " }])
    assert.deepEqual(at(mark, two), { missing: [says("widget", "first reading, closed")], unproven: [] }, JSON.stringify(mark));
});

const optionalRegistry = JSON.parse(fs.readFileSync(new URL("../../cli/internal/quota/testdata/optional-journey.registry.json", import.meta.url), "utf8"));
const optionalCases = optionalRegistry.routes[0].journey.cases;

test("#3591: off-the-deck needs the widget even when it never appeared", () => {
  const lines = optionalCases.flatMap((entry) => linesOf(entry));
  const widget = (n) => provenLine("off-the-deck", n, "widget");
  const without = (...removed) => proofOf(optionalRegistry, lines.filter((l) => !removed.includes(l)));
  const missing = (answers) => ({
    missing: [`cursor.saved_login: the journey off-the-deck did not prove its figure on the widget (${answers})`],
    unproven: [],
  });
  assert.deepEqual(without(), { missing: [], unproven: [] });
  assert.deepEqual(without(widget(0), widget(1)), missing("first reading, recovered"));
  assert.deepEqual(without(widget(0)), missing("first reading"));
  assert.deepEqual(without(widget(1)), missing("recovered"));
});

test("#3591: the candidate reports the optional surface absent from the successful journey job", async () => {
  const candidate = [route("a.login"), ...optionalRegistry.routes];
  const lines = optionalCases.flatMap((entry) => linesOf(entry, entry.surfaces ?? SURFACES));
  let job;
  const records = (r) => {
    const jobs = sharedJobs(r);
    job = jobs.find((j) => j.name === SHARED_MAC_LEGS[JOURNEY_LEG].job);
    return jobs;
  };
  let readId;
  const readLog = async (id) => {
    readId = id;
    return lines.map((line) => "2027-01-05T12:00:00.1234567Z " + line).join("\r\n");
  };
  const { problems, unproven } = await routesAt({ candidate, records, readLog });
  assert.equal(readId, job.id);
  assert.deepEqual(problems, []);
  assert.deepEqual(unproven, [
    "cursor.saved_login: the journey on-the-deck did not prove its figure on the widget (first reading, recovered)",
    "cursor.saved_login: the journey off-the-deck did not prove its figure on the deck (first reading, recovered)",
  ]);
  const unreadable = await routesAt({ candidate, readLog: async () => { throw new Error("HTTP 404"); } });
  assert.deepEqual(unreadable.unproven, ["cursor.saved_login: cannot read the journey log to verify deck, glance, widget"]);
});

test("#3591: fixture surfaces must decode as JourneySurface", () => {
  const source = fs.readFileSync(new URL("../../desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/D726JourneySurfaces.swift", import.meta.url), "utf8");
  const declaration = source.match(/enum JourneySurface\s*:\s*([^{]+)/);
  assert.ok(declaration, "JourneySurface declaration");
  assert.ok(declaration[1].split(",").map((type) => type.trim()).includes("Decodable"),
    "Fixture: Decodable requires JourneySurface to decode its optional surfaces array");
});

test("#3422: the journey writes the lines the step reads, and both steps that run the journeys read them", () => {
  const swift = fs.readFileSync(new URL("../../desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/D726ReaderRouteJourneys.swift", import.meta.url), "utf8");
  assert.ok(swift.includes(provenLine("\\(route.id)", "\\(answer)", "\\(surface.rawValue)")));
  for (const path of ["../../" + JOURNEY_ACTION, "../../.github/workflows/desktop.yml"]) {
    assert.ok(checksSurfaces(fs.readFileSync(new URL(path, import.meta.url), "utf8")), path);
  }
});

// The release step's own command on this checkout's registry and journey step, with GitHub's answers invented: the exit
// status the workflow stops on, and what a person reads there.
test("#4337: the release command passes a private candidate while its milestone has an open issue, and names what bars its publication", (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "staged-candidate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  const train = run(head);
  const { routes } = JSON.parse(fs.readFileSync(new URL("../../" + REGISTRY, import.meta.url), "utf8"));
  const log = routes.flatMap((r) => (r.journey.cases ?? []).flatMap((c) => linesOf(c))).join("\n");
  const stub = join(dir, "github.mjs");
  fs.writeFileSync(stub, `import fs from "node:fs";
const world = JSON.parse(fs.readFileSync(process.env.STAGED_WORLD, "utf8"));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = async (url) => {
  const at = new URL(url).pathname.replace(/^\\/repos\\/[^/]+\\/[^/]+/, "");
  if (at === "/milestones") return json(world.milestones);
  if (at === "/issues") return json(world.open);
  if (/^\\/actions\\/workflows\\/[^/]+\\/runs$/.test(at)) return json({ total_count: 1, workflow_runs: [world.train] });
  if (/^\\/actions\\/runs\\/\\d+\\/(attempts\\/\\d+\\/)?jobs$/.test(at)) return json({ total_count: world.jobs.length, jobs: world.jobs });
  if (/^\\/actions\\/jobs\\/\\d+\\/logs$/.test(at)) return new Response(world.log);
  return json({ message: "Not Found" }, 404);
};
`);
  const records = sharedJobs(train);
  const release = (open) => {
    const world = join(dir, "world.json"), summary = join(dir, "summary");
    const milestones = [{ number: 1, title: "beta.7", open_issues: open.length, closed_issues: 4 }];
    fs.writeFileSync(world, JSON.stringify({ milestones, open, train, jobs: records, log }));
    fs.writeFileSync(summary, "");
    const r = spawnSync(process.execPath, ["--import", pathToFileURL(stub).href, join(root, "scripts/train/candidate-routes.mjs"),
      "--sha", head, "--version", "1.0.0-beta.7"], { cwd: root, encoding: "utf8",
      env: { PATH: process.env.PATH, STAGED_WORLD: world, GITHUB_TOKEN: "synthetic", GITHUB_STEP_SUMMARY: summary } });
    return { status: r.status, out: r.stdout + r.stderr, summary: fs.readFileSync(summary, "utf8") };
  };
  const unproven = routes.filter((r) => !r.journey.cases?.length).map((r) => `- unproven: ${r.id}: no journey case`);
  assert.ok(unproven.length, "the registry has a route without a journey case to name");

  const early = release([{ number: 41 }, { number: 42 }]), passed = release([]);
  const barred = "Private candidate only, publication is refused until this is settled:\n- milestone beta.7 has open issues: #41, #42\n";
  assert.ok(early.out.includes(barred) && early.summary.includes(barred), early.out);
  assert.doesNotMatch(passed.out + passed.summary, /Private candidate only/);
  for (const { status, out, summary } of [early, passed]) {
    assert.equal(status, 0, out);
    assert.doesNotMatch(out, /::error::/);
    assert.match(out, new RegExp(`^Every required route is proven at ${head}: `, "m"));
    for (const line of unproven) assert.ok(out.includes(line) && summary.includes(line), line);
  }
});

test("#3057: an open issue in the version's milestone bars publication until it is closed, and no longer the candidate", async () => {
  const barred = async (world) => { const { problems, milestone } = await routesAt(world); assert.deepEqual(problems, []); return milestone; };
  const open = [{ number: 12 }, { number: 13, pull_request: {} }, { number: 14 }];
  assert.deepEqual(await barred({ milestones: [{ ...DONE, title: "beta.5" }, { ...DONE, open_issues: 3 }], open }), ["milestone beta.6 has open issues: #12, #14"]);
  assert.deepEqual(await barred({ milestones: [{ ...DONE, title: "beta.5" }, DONE] }), []);
  // An open pull request is no open issue.
  assert.deepEqual(await barred({ milestones: [{ ...DONE, open_issues: 1 }], open: [open[1]] }), []);
});

test("#3057: a milestone that is missing, empty or not read completely bars publication", async () => {
  const at = (milestones, open = [], version = "1.2.3-beta.6") => routesAt({ milestones, open, version }).then((r) => r.milestone);
  assert.deepEqual(await at([]), ["milestone beta.6 does not exist"]);
  assert.deepEqual(await at([DONE], [], "1.2.3-beta.7"), ["milestone beta.7 does not exist"]);
  assert.deepEqual(await at([DONE], [], "1.2.3"), ["milestone 1.2.3 does not exist"]);
  assert.deepEqual(await at([DONE], [], "beta.6"), ['the version "beta.6" names no milestone']);
  assert.deepEqual(await at([{ ...DONE, closed_issues: 0 }]), ["milestone beta.6 is empty"]);
  assert.deepEqual(await at([{ number: 1, title: "beta.6" }]), ["milestone beta.6 is empty"]);
  assert.deepEqual(await at([{ ...DONE, open_issues: 2 }]), ["milestone beta.6 was not read completely: 0 of 2 open items"]);
  for (const failing of ["/milestones", "/issues"]) {
    const gh = { all: async (path) => { if (path.startsWith(failing)) throw new Error("HTTP 403 refused"); return [DONE]; } };
    assert.deepEqual(await milestoneProblems({ gh, version: "1.2.3-beta.6" }), ["milestone beta.6 cannot be read: HTTP 403 refused"], failing);
  }
});
