// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { parseWorkflowYaml } from "../workflow-policy.mjs";
import { plan, readCaptures, SCENE_DIR } from "../design-captures-plan.mjs";

const registry = readCaptures();

const sceneFiles = new URL("../../" + SCENE_DIR + "/", import.meta.url);

const SETTINGS = "desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/SettingsGrid.swift";

// Runs the Mac job's capture step with stubbed tools for a non-2417 PR that lists both scenarios. The step runs in the
// pull request's checkout. The scripts are in $TRUSTED and the head's archive is in $SCENES.

const HAVE_YAML = !parseWorkflowYaml("a: 1").unavailable;
const HAVE_JQ = spawnSync("jq", ["--version"]).status === 0;
const jobSteps = () => parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/mac-compile-pr.yml", import.meta.url), "utf8")).doc.jobs.pictures.steps;
const stepEnv = (dir) => ({ TRUSTED: path.join(dir, "trusted"), SCENES: path.join(dir, "own-scenes"), GITHUB_ENV: path.join(dir, "env"),
  GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
});

test("main's planner reads an older head only when it has no scene files", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "old-head-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const scenes = path.join(dir, path.basename(SCENE_DIR));
  const file = path.join(dir, "design-capture-registry.json");
  fs.writeFileSync(file, JSON.stringify({ default: "older", scenarios: { older: registry.scenarios[registry.default] } }));
  for (const input of [scenes, file]) assert.equal(plan("", readCaptures(input), [], registry).scenarios[0].id, "older");
  fs.cpSync(sceneFiles, scenes, { recursive: true });
  assert.equal(readCaptures(scenes).default, registry.default);
  fs.writeFileSync(path.join(scenes, "broken.json"), "{}");
  assert.throws(() => readCaptures(scenes), /invalid scene id/);
});

test("the Mac job bootstraps the scene reader before main has the directory and uses main's reader afterwards", { skip: !HAVE_YAML }, t => {
  const step = jobSteps().find(s => s.name === "Take the scripts from main");
  const planner = "scripts/design-captures-plan.mjs";
  for (const layout of ["bootstrap", "split", "legacy-head"]) {
    const migrated = layout !== "bootstrap";
    const legacyHead = layout === "legacy-head";
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capture-bootstrap-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
      { cwd: dir, encoding: "utf8" });
    const commit = name => {
      assert.equal(git("add", ".").status, 0);
      assert.equal(git("commit", "-qm", name).status, 0);
    };
    assert.equal(git("init", "-qb", "main").status, 0);
    assert.equal(git("remote", "add", "origin", ".").status, 0);
    fs.mkdirSync(path.join(dir, "scripts/mac-compile"), { recursive: true });
    fs.writeFileSync(path.join(dir, "scripts/mac-compile/pr.mjs"), "main");
    const reader = fs.readFileSync(new URL("../../" + planner, import.meta.url), "utf8");
    const mainReader = legacyHead ? reader : "main";
    fs.writeFileSync(path.join(dir, planner), mainReader);
    const partition = "desktop/native/tools/ci/native-test-partition.json";
    fs.cpSync(new URL("../../" + partition, import.meta.url), path.join(dir, partition));
    if (migrated) fs.cpSync(sceneFiles, path.join(dir, SCENE_DIR), { recursive: true });
    commit("main");
    assert.equal(git("switch", "-qc", "head").status, 0);
    fs.writeFileSync(path.join(dir, "scripts/mac-compile/pr.mjs"), "head");
    fs.writeFileSync(path.join(dir, planner), legacyHead ? "head" : reader);
    if (!migrated) fs.cpSync(sceneFiles, path.join(dir, SCENE_DIR), { recursive: true });
    if (legacyHead) {
      fs.rmSync(path.join(dir, SCENE_DIR), { recursive: true });
      const legacy = path.join(dir, path.dirname(SCENE_DIR), "design-capture-registry.json");
      fs.writeFileSync(legacy, JSON.stringify({ ...registry, default: "2417-settings-alerts" }));
    }
    const harness = registry.scenarios[registry.default].harnessFiles[0];
    fs.cpSync(new URL("../../" + harness, import.meta.url), path.join(dir, harness));
    commit("head");
    const env = { ...process.env, ...stepEnv(dir), RUNNER_TEMP: dir, GITHUB_OUTPUT: path.join(dir, "output"),
      MAIN: git("rev-parse", "main").stdout.trim(), SHA: git("rev-parse", "HEAD").stdout.trim() };
    const r = spawnSync("bash", ["-e", "-o", "pipefail", "-c", step.run], { cwd: dir, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(env.TRUSTED, "scripts/mac-compile/pr.mjs"), "utf8"), "main");
    assert.equal(fs.readFileSync(path.join(env.TRUSTED, planner), "utf8"),
      migrated ? mainReader : fs.readFileSync(path.join(dir, planner), "utf8"));
    assert.equal(fs.existsSync(path.join(env.TRUSTED, SCENE_DIR)), migrated);
    if (!migrated || legacyHead) {
      const captures = jobSteps().find(s => s.id === "captures");
      const body = legacyHead ? "Visual-change: none" : "Design-captures: settings-general";
      fs.writeFileSync(path.join(dir, "gh"), "#!/bin/bash\necho '" + body + "'\n", { mode: 0o755 });
      const planned = spawnSync("bash", ["-e", "-o", "pipefail", "-c", captures.run], {
        cwd: dir, encoding: "utf8", env: { ...env, PATH: dir + ":" + env.PATH },
      });
      assert.equal(planned.status, 0, planned.stderr);
      const output = fs.readFileSync(env.GITHUB_OUTPUT, "utf8");
      if (legacyHead) assert.match(output, /"id":"2417-settings-alerts"/);
      else assert.match(output, /"id":"settings-general"/);
    }
  }
});

function stagedRun(t, { realVerifier = false, basePilot = false } = {}) {
    const step = jobSteps().find((item) => item.name === "Capture the declared scenarios");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "design-captures-step-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const tests = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests";
    const git = (cwd, ...args) => assert.equal(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd }).status, 0, args.join(" "));
    for (const [repo, tag] of [["trusted", "trusted"], ["capture-subject", "pr"]]) {
      const root = path.join(dir, repo);
      fs.mkdirSync(path.join(root, tests), { recursive: true });
      for (const name of ["HostedDesignCapture.swift", "G1SettingsJourneys.swift"]) fs.writeFileSync(path.join(root, tests, name), tag);
      fs.writeFileSync(path.join(root, tests, "PRTest.swift"), tag);
      if (repo === "capture-subject") {
        fs.mkdirSync(path.join(root, "desktop/native/tools/ci/design-capture-pilot"), { recursive: true });
        for (const name of ["DesignCapture2417.swift", "DesignCapture2487.swift", "DesignCapture3561.swift"]) fs.writeFileSync(path.join(root, "desktop/native/tools/ci/design-capture-pilot", name), tag);
        fs.cpSync(path.join(root, "desktop"), path.join(stepEnv(dir).SCENES, "desktop"), { recursive: true });
      }
      git(root, "init", "-q");
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "x");
    }
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(dir, "trusted/scripts/mac-compile"), { recursive: true });
    fs.writeFileSync(path.join(dir, "trusted/scripts/mac-compile/head.mjs"), "");
    const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    for (const name of ["sw_vers", "xcodebuild", "launchctl", "npm"]) stub(name, "true");
    stub("swift", String.raw`
d=${tests}
if [ "$1" = build ]; then exit 0; fi
{ echo "ARGS $*"; for f in $(ls $d); do echo "FILE $f=$(cat $d/$f)"; done; } >> "$LOG"
for f in settings-general.png manifest.json; do echo x > "$MODELPLAN_DESIGN_CAPTURE_OUT/$f"; done`.replace("${tests}", tests));
    if (realVerifier) {
      const ci = "desktop/native/tools/ci";
      const planner = "scripts/design-captures-plan.mjs";
      fs.cpSync(new URL("../../" + planner, import.meta.url), path.join(stepEnv(dir).TRUSTED, planner));
      fs.cpSync(sceneFiles, path.join(stepEnv(dir).SCENES, SCENE_DIR), { recursive: true });
      for (const file of ["design-capture-pilot/verify.py", "design-capture-pilot/verify2487.py"]) {
        fs.copyFileSync(new URL(`../../${ci}/${file}`, import.meta.url), path.join(stepEnv(dir).SCENES, ci, file));
      }
      if (basePilot) {
        // The verifier on #4232's base ignores --picture-names.
        const file = registry.scenarios["2417-settings-alerts"].verifier;
        const base = execFileSync("git", ["show", `c0753163e2f1bca228b8c2df903d62cf11d3632c:${file}`], {
          cwd: fileURLToPath(new URL("../../", import.meta.url)),
        });
        fs.writeFileSync(path.join(stepEnv(dir).SCENES, file), base);
      }
    } else {
      stub("python3", 'if [ "$2" = --picture-names ]; then echo pilot.png; else echo "VERIFY $* PR=$MODELPLAN_DESIGN_CAPTURE_PR" >> "$LOG"; fi');
    }
    const head = spawnSync("git", ["-C", path.join(dir, "capture-subject"), "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
    return { dir, head, bin, tests, step, stub };
}

test("#4098: a scene changing its environment cannot change the package tests", { skip: !HAVE_YAML || !HAVE_JQ }, t => {
  const jobs = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/mac-compile-pr-job.yml", import.meta.url), "utf8")).doc.jobs;
  const { dir, head, bin, step, stub } = stagedRun(t);
  const build = path.join(dir, "build");
  const pictures = path.join(dir, "capture-subject");
  fs.cpSync(pictures, build, { recursive: true });
  const run = (cwd, script, extra) => spawnSync("bash", ["-eo", "pipefail", "-c", script], {
    cwd, encoding: "utf8", env: { ...process.env, RUNNER_TEMP: cwd, GITHUB_ENV: path.join(cwd, "env"), ...extra },
  });
  stub("swift", `echo "PHASE=changed" >> "$GITHUB_ENV"
    echo changed > desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/PRTest.swift
    echo x > "$MODELPLAN_DESIGN_CAPTURE_OUT/settings-general.png"
    echo x > "$MODELPLAN_DESIGN_CAPTURE_OUT/manifest.json"`);
  const captured = run(pictures, step.run, {
    ...stepEnv(pictures), TRUSTED: stepEnv(dir).TRUSTED, SCENES: stepEnv(dir).SCENES, PATH: bin + ":" + process.env.PATH,
    MERGED: head, PLAN: JSON.stringify(plan("Design-captures: settings-general", registry)),
  });
  assert.equal(captured.status, 0, captured.stdout + captured.stderr);
  assert.match(fs.readFileSync(path.join(pictures, "env"), "utf8"), /PHASE=changed/);
  const testStep = jobs.build.steps.find(s => s.env?.PHASE === "test");
  const trusted = path.join(build, "trusted");
  const runner = path.join(trusted, "scripts/mac-compile/run.sh");
  fs.mkdirSync(path.dirname(runner), { recursive: true });
  fs.writeFileSync(runner, `echo "$PHASE"
    cat desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/PRTest.swift`);
  const tested = run(build, testStep.run, { TRUSTED: trusted, PHASE: testStep.env.PHASE, SHA: head });
  assert.equal(tested.status, 0, tested.stderr);
  assert.equal(tested.stdout, "test\npr");
  assert.ok(!fs.existsSync(path.join(build, "env")));
});

test("prepare uses the merged harness when the PR trails main", { skip: !HAVE_YAML || !HAVE_JQ }, t => {
  const { dir, tests, step } = stagedRun(t);
  const cwd = path.join(dir, "capture-subject");
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd });
  const shared = path.join(tests, "HostedDesignCapture.swift");
  const changed = "desktop/native/tools/ci/design-capture-pilot/DesignCapture2417.swift";
  const write = (file, content) => fs.writeFileSync(path.join(cwd, file), content);
  const lines = (first, last) => [first, "a", "b", "c", "d", last, ""].join("\n");
  write(changed, lines("base", "base"));
  git("commit", "-qam", "base");
  git("switch", "-qc", "pr");
  write(changed, lines("pr", "base"));
  git("commit", "-qam", "pr");
  const { SCENES } = stepEnv(dir);
  fs.cpSync(path.join(cwd, "desktop"), path.join(SCENES, "desktop"), { recursive: true });
  git("switch", "-qc", "main", "HEAD^");
  write(shared, "main");
  write(changed, lines("base", "main"));
  git("commit", "-qam", "main");
  git("merge", "-q", "--no-edit", "pr");
  const prepare = step.run.match(/^prepare\(\) \{[\s\S]*?^\}/m)[0];
  const result = spawnSync("bash", ["-ec", prepare + "\nprepare"], {
    cwd, encoding: "utf8",
    env: { ...process.env, SCENES, MERGED: "HEAD", s: JSON.stringify(registry.scenarios["2417-settings-alerts"]) },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(cwd, shared), "utf8"), "main");
  assert.equal(fs.readFileSync(path.join(cwd, tests, path.basename(changed)), "utf8"), lines("pr", "main"));
});

for (const order of [["2417-settings-alerts", "settings-general"], ["settings-general", "2417-settings-alerts"]]) {
  test(`scenarios isolate their harness files and carry the PR number (${order.join(", ")})`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    const { dir, head, bin, step } = stagedRun(t);
    assert.equal(step.env.MERGED, "${{ steps.merge.outputs.merged }}");
    const cwd = path.join(dir, "capture-subject");
    assert.equal(spawnSync("git", ["read-tree", "--empty"], { cwd }).status, 0);
    const p = plan(`Design-captures: ${order.join(", ")}`, registry);
    const log = path.join(dir, "log");
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", step.run], {
      cwd: path.join(dir, "capture-subject"), encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir, LOG: log, PLAN: JSON.stringify(p), ...stepEnv(dir),
        MERGED: head, MODELPLAN_DESIGN_CAPTURE_SHA: head, MODELPLAN_DESIGN_CAPTURE_PR: "4242" },
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const runs = fs.readFileSync(log, "utf8").split(/^(?=ARGS )/m).filter((r) => r.startsWith("ARGS"));
    assert.equal(runs.length, 2);
    order.forEach((id, i) => {
      const run = runs[i];
      const alerts = id === "2417-settings-alerts";
      assert.equal(run.includes("DesignCapture2417.swift"), alerts, run);
      assert.equal(run.includes("-DMODELPLAN_TEST_ONLY_SPI"), alerts, run);
      assert.ok(run.includes("HostedDesignCapture.swift=pr") && run.includes("G1SettingsJourneys.swift=pr"), run);
      if (alerts) assert.ok(run.includes("DesignCapture2417.swift=pr"), run);
      assert.ok(run.includes("PRTest.swift=pr"), run);
      assert.equal(run.includes("VERIFY"), alerts);
    });
    assert.match(fs.readFileSync(log, "utf8"), /VERIFY \S*\/own-scenes\/desktop\/native\/tools\/ci\/design-capture-pilot\/verify\.py PR=4242/);
  });
}

function runStep(t, ids, override = {}, options = {}) {
  const { dir, head, bin, step, stub } = stagedRun(t, options);
  for (const [name, body] of Object.entries(override)) {
    if (name === "swift") stub(name, `if [ "$1" = build ]; then\n${options.build ?? "true"}\nexit $?\nfi\n${body}`);
    else stub(name, body);
  }
  for (const folder of ["design-captures", "design-captures-passed"]) {
    const stale = path.join(dir, folder, "settings-general");
    fs.mkdirSync(stale, { recursive: true });
    fs.writeFileSync(path.join(stale, "settings-general.png"), "old head");
  }
  const log = path.join(dir, "log");
  const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", step.run], {
    cwd: path.join(dir, "capture-subject"), encoding: "utf8",
    env: { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_WORKSPACE: path.join(dir, "capture-subject"), LOG: log, PLAN: JSON.stringify(plan(`Design-captures: ${ids}`, registry)), ...stepEnv(dir),
      MERGED: head, MODELPLAN_DESIGN_CAPTURE_SHA: head, MODELPLAN_DESIGN_CAPTURE_PR: "4242",
      MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA: head, GITHUB_RUN_ATTEMPT: "1" },
  });
  return { dir, result, out: result.stdout + result.stderr, log: fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "" };
}

test("capture builds share flags and preserve unchanged pilot sources across clean", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const ids = ["2487-te-deck", "2487-te-deck-waiting", "settings-general", "2487-te-usage"];
  const { dir, log, out } = runStep(t, ids.join(", "), { swift: 'echo "TEST $*" >> "$LOG"' }, { build: `
    echo "BUILD $*" >> "$LOG"
    file=desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/DesignCapture2487.swift
    if [ -f "$file" ]; then
      node -e 'console.log(require("fs").statSync(process.argv[1], {bigint:true}).mtimeNs.toString())' "$file" >> "$LOG"
      node -e 'require("fs").utimesSync(process.argv[1], 1, 1)' "$file"
    else
      echo absent >> "$LOG"
    fi
  ` });
  const lines = log.trim().split("\n");
  const builds = lines.filter(line => line.startsWith("BUILD "));
  const tests = lines.filter(line => line.startsWith("TEST "));
  assert.equal(builds.length, ids.length, out);
  assert.equal(tests.length, ids.length, out);
  const scratch = line => /--scratch-path (\S+)/.exec(line)[1];
  const key = createHash("sha256").update(JSON.stringify(registry.scenarios[ids[0]].swiftFlags) + "\n").digest("hex");
  const shared = path.join(dir, "design-capture-build-" + key);
  assert.deepEqual(builds.map(scratch), [shared, shared, scratch(builds[2]), shared]);
  assert.notEqual(scratch(builds[2]), shared);
  assert.deepEqual(tests.map(scratch), builds.map(scratch));
  assert.ok(builds.every(line => line.includes("--build-tests")));
  assert.ok(tests.every(line => line.includes("--skip-build")));
  const times = lines.filter(line => /^(\d+|absent)$/.test(line));
  assert.equal(times.length, ids.length);
  assert.equal(times[1], "1000000000");
  assert.equal(times[2], "absent");
  assert.notEqual(times[3], times[1]);
  const summary = fs.readFileSync(stepEnv(dir).GITHUB_STEP_SUMMARY, "utf8");
  assert.equal(summary.match(/build: \d+s, pictures: \d+s/g).length, ids.length);
});

test("a failed build reports its compiler error and never runs a stale test binary", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const { result, out, log } = runStep(t, "2487-te-deck", { swift: 'echo ran >> "$LOG"' },
    { build: 'echo "Deck.swift:1: error: failed to compile"; exit 1' });
  assert.equal(result.status, 1);
  assert.match(out, /Design capture 2487-te-deck::.*Deck.swift:1: error: failed to compile/);
  assert.doesNotMatch(log, /ran/);
});

// swift test --filter is a regular expression: run 50859940687 (and 50851137178) also ran ...2487DeckWaiting for ...2487Deck.
test("each scenario's filter selects its own test only", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const names = [...new Set(Object.values(registry.scenarios).map((s) => `ModelPlanAppIntegrationTests.${s.filter}`))];
  const { log } = runStep(t, "2487-te-deck", { swift: 'echo "ARGS $*" >> "$LOG"; exit 1' });
  const filter = / --filter (\S+)/.exec(log)[1];
  assert.deepEqual(names.filter((n) => new RegExp(filter).test(n)), [`ModelPlanAppIntegrationTests.${registry.scenarios["2487-te-deck"].filter}`]);
});

for (const [why, swift, reason] of [
  ["a harness that does not compile", 'echo "error: emit-module command failed"; echo "$GITHUB_WORKSPACE/X.swift:14:21: error: does not conform"; echo "error: fatalError"; exit 1',
    "X.swift:14:21: error: does not conform"],
  ["a failed test", 'echo "/r/Y.swift:190: error: -[G1SettingsJourneys t] : failed - Timed out waiting for key-sub-1"; exit 1', "Timed out waiting for key-sub-1"],
  ["a crash", 'echo "Y.swift:3: Fatal error: nil"; exit 1', "Fatal error: nil"],
  ["a silent exit", "exit 7", "swift test failed"],
  ["a missing image", "true", "missing or empty output settings-general.png"],
]) {
  test(`a failed capture names the scenario and the reason: ${why}`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    const { result, out } = runStep(t, "settings-general", { swift });
    assert.notEqual(result.status, 0, out);
    const error = out.split("\n").find((l) => l.startsWith("::error title=Design capture settings-general::"));
    assert.ok(error?.includes(reason), out);
  });
}

for (const empty of [false, true]) {
  const state = empty ? "an empty" : "a missing";
  test(`${state} side file warns and keeps the pictures in the complete upload`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    const swift = 'echo picture > "$MODELPLAN_DESIGN_CAPTURE_OUT/settings-general.png"\n'
      + (empty ? 'touch "$MODELPLAN_DESIGN_CAPTURE_OUT/manifest.json"' : "");
    const { result, out, dir } = runStep(t, "settings-general", { swift });
    assert.equal(result.status, 0, out);
    assert.match(out, /::warning title=Design capture settings-general::.*missing or empty output manifest.json/);
    const upload = jobSteps().find((step) => step.id === "keep");
    assert.equal(upload.if, "${{ !cancelled() && steps.upload_head.outcome == 'success' && steps.capture.outcome == 'success' }}");
    const scene = path.join(upload.with.path.replace("${{ runner.temp }}", dir), "settings-general");
    assert.deepEqual(fs.readdirSync(scene), ["settings-general.png"]);
    assert.equal(fs.readFileSync(path.join(scene, "settings-general.png"), "utf8"), "picture\n");
  });

  test(`${state} picture fails the capture and keeps every other picture in the partial upload`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    const id = "3561-te-knob-focus";
    const [missing, ...pictures] = registry.scenarios[id].outputs.filter((name) => name.endsWith(".png"));
    const swift = `cd "$MODELPLAN_DESIGN_CAPTURE_OUT"
      echo x > manifest.json
      for file in ${pictures.join(" ")}; do echo picture > "$file"; done
      ${empty ? `touch "${missing}"` : ""}`;
    const { result, out, dir } = runStep(t, id, { swift });
    assert.equal(result.status, 1, out);
    assert.ok(out.includes(`::error title=Design capture ${id}::${id}: missing or empty output ${missing}`), out);
    const upload = jobSteps().at(-1);
    const scene = path.join(upload.with.path.replace("${{ runner.temp }}", dir), id);
    assert.deepEqual(fs.readdirSync(scene).sort(), pictures.sort());
  });
}

test("a missing side file before the registered pictures keeps the full set", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const id = "2487-te-deck";
  const outputs = registry.scenarios[id].outputs;
  const side = "manifest.json";
  assert.equal(outputs[0], side);
  const made = outputs.filter((name) => name !== side);
  const swift = `cd "$MODELPLAN_DESIGN_CAPTURE_OUT"
    for file in ${made.join(" ")}; do echo x > "$file"; done`;
  const { result, out, dir } = runStep(t, id, { swift });
  assert.equal(result.status, 0, out);
  assert.ok(out.includes(`missing or empty output ${side}`), out);
  assert.deepEqual(fs.readdirSync(path.join(dir, "design-captures", id)).sort(), made.sort());
});

test("a verifier rejecting an incomplete inventory still leaves the finished picture for upload", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const id = "2487-te-deck";
  const [made, missing] = registry.scenarios[id].outputs.filter((name) => name.endsWith(".png"));
  const { result, out, dir } = runStep(t, id, {
    swift: `echo picture > "$MODELPLAN_DESIGN_CAPTURE_OUT/${made}"`,
    python3: "echo incomplete inventory; exit 1",
  });
  assert.equal(result.status, 1, out);
  assert.ok(out.includes(`missing or empty output ${missing}`), out);
  assert.match(out, /verifier: incomplete inventory/);
  assert.deepEqual(fs.readdirSync(path.join(dir, "design-captures-passed", id)), [made]);
});

function assertVerifierFailure(t, id, swift, reason, pictures, basePilot = false) {
  const { result, out, dir } = runStep(t, id, { swift }, { realVerifier: true, basePilot });
  assert.equal(result.status, 1, out);
  assert.ok(out.includes(`::error title=Design capture ${id}::${id}: verifier: ${reason}`), out);
  const steps = jobSteps();
  assert.equal(steps.find((step) => step.id === "keep").if, "${{ !cancelled() && steps.upload_head.outcome == 'success' && steps.capture.outcome == 'success' }}");
  const partial = steps.at(-1);
  assert.equal(partial.if, "${{ !cancelled() && steps.upload_head.outcome == 'success' && steps.capture.outcome != 'success' && steps.capture.outcome != 'skipped' }}");
  const scene = path.join(partial.with.path.replace("${{ runner.temp }}", dir), id);
  assert.ok(fs.existsSync(scene), `No partial upload for ${id}`);
  assert.deepEqual(fs.readdirSync(scene).sort(), [...pictures].sort());
  for (const name of pictures) assert.equal(fs.readFileSync(path.join(scene, name), "utf8"), name);
  const summary = fs.readFileSync(stepEnv(dir).GITHUB_STEP_SUMMARY, "utf8");
  const status = id === "2417-settings-alerts" ? `partial (${pictures.length}/${pictures.length + 1})` : "complete";
  assert.ok(summary.includes(`${id}: ${status} (failed)`), summary);
}

for (const empty of [false, true]) {
  test(`the models verifier rejects ${empty ? "an empty" : "a missing"} manifest and all pictures reach the partial upload`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    const id = "2525-te-models";
    const pictures = registry.scenarios[id].outputs.filter((name) => name.endsWith(".png"));
    assert.equal(pictures.length, 188);
    for (const locale of ["en-US", "zh-CN"]) {
      for (const state of ["pending", "successor", "earlier-score", "earlier-score-successor", "undrawn-3d"])
        assert.ok(pictures.includes(`deck-models-${state}-silver-${locale}.png`));
    }
    assert.equal(pictures.filter(name => name.includes("compare-close")).length, 2);
    assert.ok(!pictures.some(name => name.includes("preview-restored")));
    const swift = `cd "$MODELPLAN_DESIGN_CAPTURE_OUT"
      for name in ${pictures.join(" ")}; do printf %s "$name" > "$name"; done
      touch empty.png
      ${empty ? "touch manifest.json" : ""}`;
    assertVerifierFailure(t, id, swift, empty ? "json.decoder.JSONDecodeError:" : "FileNotFoundError:", pictures);
  });
}

// The verifier on #4232's base names the About page that this head's verifier names General.
function pilotInventory(basePilot) {
  const page = basePilot ? "about" : "general";
  const scenes = [...["current", "checking", "available", "automatic-off", "updater-unavailable", "after-read"].map((state) => `${page}-${state}`),
    "diagnostics", "menubar-unread", "menubar-read", "te-deck-closed-unread", "te-deck-alerts-unread",
    "te-deck-closed-read", "te-deck-alerts-read"];
  if (!basePilot) scenes.push(`${page}-failed`, "te-deck-alerts-summary");
  const ids = scenes.flatMap((scene) => ["silver", "black"].flatMap((finish) =>
    ["en-US", "zh-CN"].map((locale) => `${scene}-${finish}-${locale}`)));
  return ids.map((scenarioID) => {
    const name = `${scenarioID}.png`;
    const teFinish = scenarioID.includes("-black-") ? "black" : "silver";
    const dark = teFinish === "black" || scenarioID.startsWith("te-deck-");
    return {
      scenarioID, teFinish, runAttempt: 1,
      appearance: dark ? "NSAppearanceNameDarkAqua" : "NSAppearanceNameAqua",
      locale: scenarioID.endsWith("-zh-CN") ? "zh-CN" : "en-US",
      sha256: { [name]: createHash("sha256").update(name).digest("hex") },
    };
  });
}

for (const basePilot of [true, false]) {
  const version = basePilot ? "base" : "updated";
  const id = "2417-settings-alerts";
  const captures = pilotInventory(basePilot);
  const pictures = captures.map(({ scenarioID }) => `${scenarioID}.png`);
  const swift = `case "$*" in *SettingsGeneral*) echo "error: settings failed"; exit 1;; esac
    cd "$MODELPLAN_DESIGN_CAPTURE_OUT"
    for name in ${pictures.join(" ")}; do printf %s "$name" > "$name"; done
    jq -n --arg head "$MODELPLAN_DESIGN_CAPTURE_SHA" --argjson captures '${JSON.stringify(captures)}' \
      '{subjectPR: 4242, headSHA: $head, harnessSHA: $head, runAttempt: 1, captures: ($captures | map(.headSHA = $head))}' > manifest.json`;

  test(`#4232: a later failure keeps the ${version} pilot's verified pictures and supporting files`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    assert.equal(pictures.length, basePilot ? 52 : 60);
    const { result, out, dir } = runStep(t, `${id}, settings-general`, { swift }, { realVerifier: true, basePilot });
    assert.equal(result.status, 1, out);
    assert.match(out, /Design capture settings-general::.*settings failed/);
    assert.doesNotMatch(out, /::error title=Design capture 2417-settings-alerts/);
    const scene = path.join(dir, "design-captures-passed", id);
    const expected = [...pictures, "manifest.json"];
    if (basePilot) {
      // The historical verifier also writes a supporting file. Check that it reaches the upload.
      const source = path.join(dir, "design-captures", id);
      const extra = fs.readdirSync(source).filter(name => !expected.includes(name));
      assert.equal(extra.length, 1);
      assert.deepEqual(fs.readFileSync(path.join(scene, extra[0])), fs.readFileSync(path.join(source, extra[0])));
      expected.push(extra[0]);
    }
    assert.deepEqual(fs.readdirSync(scene).sort(), expected.sort());
    for (const name of pictures) assert.equal(fs.readFileSync(path.join(scene, name), "utf8"), name);
    const manifest = JSON.parse(fs.readFileSync(path.join(scene, "manifest.json"), "utf8"));
    assert.equal(manifest.captures.length, pictures.length);
    assert.match(fs.readFileSync(stepEnv(dir).GITHUB_STEP_SUMMARY, "utf8"), /2417-settings-alerts: complete \(\d+s, including build\)\n/);
  });

  test(`#4232: the ${version} pilot verifier rejects an incomplete inventory and keeps the unregistered pictures`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    assert.ok(registry.scenarios[id].outputs.every((name) => !name.endsWith(".png")));
    assertVerifierFailure(t, id, `${swift}\nrm ${pictures[0]}`, "Capture directory does not match the pilot inventory", pictures.slice(1), basePilot);
  });

  test(`#4232: the ${version} pilot keeps finished pictures when Swift fails before the manifest`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    const { result, out, dir } = runStep(t, id, {
      swift: `cd "$MODELPLAN_DESIGN_CAPTURE_OUT"
        echo finished > ${pictures[0]}
        touch ${pictures[1]}
        ln -s ${pictures[0]} ${pictures[2]}
        echo unrelated > unrelated.png
        exit 1`,
    }, { realVerifier: true, basePilot });
    assert.equal(result.status, 1, out);
    assert.match(out, /Design capture 2417-settings-alerts::.*swift test failed/);
    assert.deepEqual(fs.readdirSync(path.join(dir, "design-captures-passed", id)), [pictures[0]]);
    assert.ok(fs.readFileSync(stepEnv(dir).GITHUB_STEP_SUMMARY, "utf8").includes(`2417-settings-alerts: partial (1/${pictures.length}) (failed)`));
  });
}

test("a scene that made nothing fails without staging an upload", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const { result, out, dir } = runStep(t, "settings-general", { swift: "true" });
  assert.equal(result.status, 1, out);
  assert.match(out, /missing or empty output settings-general.png/);
  assert.equal(fs.existsSync(path.join(dir, "design-captures-passed")), false);
  assert.match(fs.readFileSync(stepEnv(dir).GITHUB_STEP_SUMMARY, "utf8"), /settings-general: none \(failed\)/);
  assert.equal(jobSteps().at(-1).with["if-no-files-found"], "ignore");
});

test("a failed verifier names the scenario and what it said", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const { result, out } = runStep(t, "2417-settings-alerts", { python3: 'echo "Capture directory does not match the registered inventory" >&2; exit 1' });
  assert.notEqual(result.status, 0, out);
  assert.match(out, /::error title=Design capture 2417-settings-alerts::.*does not match the registered inventory/);
});

test("the images of scenarios that passed survive a later failure with no finished pictures", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const swift = 'case "$*" in *SettingsGeneral*) touch "$MODELPLAN_DESIGN_CAPTURE_OUT/settings-general.png"; exit 1;; esac\n'
    + 'echo x > "$MODELPLAN_DESIGN_CAPTURE_OUT/manifest.json"';
  const { result, out, dir } = runStep(t, "2417-settings-alerts, settings-general", { swift });
  assert.notEqual(result.status, 0, out);
  assert.deepEqual(fs.readdirSync(path.join(dir, "design-captures-passed")), ["2417-settings-alerts"]);
  assert.ok(fs.existsSync(path.join(dir, "design-captures-passed/2417-settings-alerts/manifest.json")));
  const upload = jobSteps().at(-1);
  assert.equal(upload.if, "${{ !cancelled() && steps.upload_head.outcome == 'success' && steps.capture.outcome != 'success' && steps.capture.outcome != 'skipped' }}");
  assert.match(upload.with.name, /^design-captures-partial-pr-/);
  assert.equal(upload.with.path, "${{ runner.temp }}/design-captures-passed/");
});

test("#4452: killing the capture step during the next scene keeps the passed scene", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const swift = `
    if [[ "$MODELPLAN_DESIGN_CAPTURE_OUT" == */settings-general ]]; then
      echo unfinished > "$MODELPLAN_DESIGN_CAPTURE_OUT/settings-general.png"
      kill -KILL "$PPID"
      exit 1
    fi
    echo picture > "$MODELPLAN_DESIGN_CAPTURE_OUT/pilot.png"
    echo words > "$MODELPLAN_DESIGN_CAPTURE_OUT/manifest.json"
  `;
  const { result, dir, out } = runStep(t, "2417-settings-alerts, settings-general", { swift });
  assert.equal(result.signal, "SIGKILL", out);
  const partial = jobSteps().at(-1);
  const saved = partial.with.path.replace("${{ runner.temp }}", dir);
  assert.deepEqual(fs.readdirSync(saved), ["2417-settings-alerts"]);
  assert.equal(fs.readFileSync(path.join(saved, "2417-settings-alerts/pilot.png"), "utf8"), "picture\n");
  assert.equal(fs.readFileSync(path.join(saved, "2417-settings-alerts/manifest.json"), "utf8"), "words\n");
  const summary = fs.readFileSync(stepEnv(dir).GITHUB_STEP_SUMMARY, "utf8");
  assert.match(summary, /2417-settings-alerts: complete \(\d+s, including build\)/);
});

test("#4228: all failures are reported even when the last scene passes", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const { result, out } = runStep(t, "settings-general, 3561-te-knob-focus, 2417-settings-alerts", {
    swift: 'case "$*" in *2417*) echo picture > "$MODELPLAN_DESIGN_CAPTURE_OUT/pilot.png";; *KnobFocus*) exit 7;; esac',
  });
  assert.equal(result.status, 1, out);
  assert.match(out, /Design capture settings-general::.*missing or empty output/);
  assert.match(out, /Design capture 3561-te-knob-focus::.*swift test failed/);
  assert.match(out, /::group::2417-settings-alerts/);
});

test("#4228: a failed Swift scene keeps its finished pictures and the next scene runs once", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const middle = "3561-te-knob-focus";
  const pictures = registry.scenarios[middle].outputs.filter(name => name.endsWith(".png"));
  const swift = `cd "$MODELPLAN_DESIGN_CAPTURE_OUT"
    echo "${'$'}{PWD##*/}" >> "$LOG"
    echo side > manifest.json
    case "$*" in
      *KnobFocus*)
        echo "$MODELPLAN_DESIGN_CAPTURE_SHA" > ${pictures[0]}
        touch ${pictures[1]}
        ln -s manifest.json ${pictures[2]}
        echo unfinished > frame.png.tmp
        echo unrelated > unrelated.png
        echo "error: timed out"
        exit 1;;
      *SettingsGeneral*) echo first > settings-general.png;;
      *) echo last > pilot.png;;
    esac`;
  const ids = ["settings-general", middle, "2417-settings-alerts"];
  const { result, out, dir, log } = runStep(t, ids.join(", "), { swift });
  assert.equal(result.status, 1, out);
  assert.match(out, /Design capture 3561-te-knob-focus::.*timed out/);
  assert.deepEqual(log.trim().split("\n").filter(line => !line.startsWith("VERIFY")), ids);
  const partial = path.join(dir, "design-captures-passed");
  assert.deepEqual(fs.readdirSync(path.join(partial, middle)), [pictures[0]]);
  assert.match(fs.readFileSync(path.join(partial, middle, pictures[0]), "utf8"), /^[0-9a-f]{40}\n$/);
  assert.ok(fs.existsSync(path.join(partial, ids[0], "settings-general.png")));
  assert.ok(fs.existsSync(path.join(partial, ids[2], "pilot.png")));
  const summary = fs.readFileSync(stepEnv(dir).GITHUB_STEP_SUMMARY, "utf8");
  assert.match(summary, /settings-general.*complete/);
  assert.ok(summary.includes(`${middle}: partial (1/${pictures.length})`), summary);
  assert.match(summary, /2417-settings-alerts.*complete/);
});

test("the job's declaration step fails before any capture on a missing declaration", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const step = jobSteps().find((item) => item.id === "captures");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "design-captures-plan-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const file of ["scripts/design-captures-plan.mjs", SCENE_DIR]) {
    fs.cpSync(new URL(`../../${file}`, import.meta.url), path.join(dir, "trusted", file), { recursive: true });
  }
  const output = path.join(dir, "output");
  fs.cpSync(path.join(dir, "trusted", "desktop"), path.join(dir, "desktop"), { recursive: true });
  const fixture = registry.scenarios[registry.default].harnessFiles[0];
  fs.cpSync(new URL(`../../${fixture}`, import.meta.url), path.join(dir, fixture));
  for (const args of [["init", "-q"], ["add", "desktop"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "head"]]) {
    assert.equal(spawnSync("git", args, { cwd: dir }).status, 0);
  }
  for (const [body, status] of [["Visual-change: deck", 1], ["Visual-change: none", 0], ["Design-captures: 2487-te-settings", 0]]) {
    fs.writeFileSync(output, "");
    fs.writeFileSync(path.join(dir, "gh"), `#!/bin/bash\ncase "$*" in *"/pulls/7/files"*) echo ${SETTINGS};; *) echo '${body}';; esac\n`, { mode: 0o755 });
    const r = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", step.run], { cwd: dir, encoding: "utf8",
      env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "o/r", PR: "7", SHA: "HEAD", ...stepEnv(dir) } });
    assert.equal(r.status, status, body + r.stdout + r.stderr);
    assert.equal(/^::error::This PR changes .*Design-captures: <id>/m.test(r.stdout), body === "Visual-change: deck", r.stdout);
    assert.equal(fs.readFileSync(output, "utf8").includes("missing_declaration=true"), body === "Visual-change: deck");
    assert.equal(fs.readFileSync(output, "utf8").includes("plan="), status === 0);
  }
});

test("the declaration step refuses a scene added on main after the head, before the build", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const steps = jobSteps();
  const step = steps.find((s) => s.id === "captures");
  assert.ok(steps.indexOf(step) < steps.findIndex((s) => s.id === "capture"));
  const { dir, bin, stub } = stagedRun(t);
  const file = SCENE_DIR + "/2417-settings-alerts.json";
  const subject = path.join(dir, "capture-subject");
  fs.cpSync(sceneFiles, path.join(subject, SCENE_DIR), { recursive: true });
  fs.unlinkSync(path.join(subject, file));
  for (const args of [["add", SCENE_DIR], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "older"]]) {
    assert.equal(spawnSync("git", args, { cwd: subject }).status, 0);
  }
  for (const source of ["scripts/design-captures-plan.mjs", SCENE_DIR]) {
    fs.cpSync(new URL(`../../${source}`, import.meta.url), path.join(dir, "trusted", source), { recursive: true });
  }
  stub("gh", `case "$*" in *"/files"*) echo ${SETTINGS};; *) echo 'Design-captures: settings-general, 2417-settings-alerts';; esac`);
  const output = path.join(dir, "output");
  const r = spawnSync("bash", ["-e", "-o", "pipefail", "-c", step.run], { cwd: subject, encoding: "utf8",
    env: { ...stepEnv(dir), PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_OUTPUT: output, PR: "7", SHA: "HEAD" } });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout.trim(), "::error::merge main: scene 2417-settings-alerts came after this branch");
  assert.ok(!fs.existsSync(output));
});

test("the declaration step takes the head's registry and harness even for a product-only change", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const step = jobSteps().find((item) => item.id === "captures");
  const registryFile = SCENE_DIR + "/9999-own.json", pilot = "desktop/native/tools/ci/design-capture-pilot/DesignCapture9999.swift";
  const tests = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/";
  for (const changed of [registryFile, `${tests}HostedDesignCapture.swift`, `${tests}G1SettingsJourneys.swift`,
    "desktop/native/tools/ci/design-capture-pilot/verify2487.py", `${tests}OtherTests.swift`, SETTINGS]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "design-captures-own-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const head = path.join(dir, "head");
    for (const file of ["scripts/design-captures-plan.mjs", SCENE_DIR]) {
      fs.cpSync(new URL(`../../${file}`, import.meta.url), path.join(dir, "trusted", file), { recursive: true });
    }
    fs.mkdirSync(path.join(head, path.dirname(pilot)), { recursive: true });
    fs.mkdirSync(path.join(dir, "trusted", path.dirname(pilot)), { recursive: true });
    fs.writeFileSync(path.join(dir, "trusted", pilot), "newer main");
    fs.mkdirSync(path.join(head, "desktop/native/ModelPlanAppIntegration/Tests"), { recursive: true });
    fs.writeFileSync(path.join(head, "desktop/native/ModelPlanAppIntegration/Tests/a.swift"), "head");
    fs.writeFileSync(path.join(head, pilot), "head");
    fs.cpSync(sceneFiles, path.join(head, SCENE_DIR), { recursive: true });
    const scene = { ...registry.scenarios[registry.default], id: "9999-own", surfaces: [], harnessFiles: [pilot] };
    fs.writeFileSync(path.join(head, registryFile), JSON.stringify(scene));
    if (changed !== registryFile) {
      const newer = { ...scene, filter: "Newer/testNewer" };
      fs.writeFileSync(path.join(dir, "trusted", registryFile), JSON.stringify(newer));
    }
    const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: head, encoding: "utf8" });
    for (const args of [["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "x"]]) assert.equal(git(...args).status, 0);
    const sha = git("rev-parse", "HEAD").stdout.trim();
    fs.writeFileSync(path.join(head, pilot), "merged");
    assert.equal(git("commit", "-qam", "merged").status, 0);
    fs.writeFileSync(path.join(dir, "gh"), `#!/bin/bash\ncase "$*" in *"/pulls/7/files"*) echo ${changed};; *) echo 'Design-captures: 9999-own';; esac\n`, { mode: 0o755 });
    const env = stepEnv(dir);
    const r = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", step.run], { cwd: head, encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}`,
      RUNNER_TEMP: dir, GITHUB_OUTPUT: path.join(dir, "output"), GITHUB_REPOSITORY: "o/r", PR: "7", SHA: sha, STARTED: String(Math.floor(Date.now() / 1000)), ...env } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const output = fs.readFileSync(path.join(dir, "output"), "utf8");
    assert.equal(JSON.parse(output.split("\n")[0].slice("plan=".length)).scenarios[0].filter, scene.filter);
    const from = path.join(dir, "own-scenes");
    assert.match(fs.readFileSync(env.GITHUB_ENV, "utf8"), new RegExp(`^SCENES=${from}$`, "m"), changed);
    assert.match(fs.readFileSync(env.GITHUB_ENV, "utf8"), new RegExp(`^MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA=${sha}$`, "m"));
    assert.equal(fs.readFileSync(path.join(from, pilot), "utf8"), "head");
  }
});
