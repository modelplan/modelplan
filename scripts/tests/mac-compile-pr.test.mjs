// SPDX-License-Identifier: MIT
// #3032: what the one pull request Mac job builds and when it starts (scripts/mac-compile/pr.mjs, macAffected).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { posix } from "node:path";
import { test } from "node:test";
import { distributionTest } from "../ci-ok/mac-inputs.mjs";
import { finalVerdict } from "../ci-ok/final.mjs";
import { touchesSmokeScope } from "../merge-gates/queue-mac.mjs";
import { buildPlan, CAPTURE_STEP, CAPTURES_DONE_STEP, decide, doneBy, jobRows, SHARED_SCRATCH, takesNoLane } from "../mac-compile/pr.mjs";
import { headState } from "../mac-compile/head.mjs";
import { buildsFor, checkoutGit, startMovedBases } from "../mac-pr-moved-base.mjs";
import { FILE_LIST_LIMIT, MAC_BUILD_JOB, MAC_HEAD_CHECK_STEP, MAC_READS, evaluatePr, feed, macAffected, macBuildJob, needsCompile, needsMac, parseDesignConf, prPaths } from "../merge-gates/rules.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";
import { readCaptures, SCENE_DIR } from "../design-captures-plan.mjs";

const root = new URL("../..", import.meta.url).pathname;
const product = { test: (title, ...rest) => test(`reads product files: ${title}`, ...rest) };
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const registry = readCaptures();
const HAVE_YAML = !parseWorkflowYaml("a: 1").unavailable;
const SETTINGS = "desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/SettingsGrid.swift";
const pull = (over = {}) => ({ draft: false, body: "", labels: [], ...over });
const ask = (paths, over = {}, event = "pull_request") => decide({ pr: pull(over), paths, registry, event });

product.test("#4129: both Deck light paths select the tests independently of discovery", () => {
  const pkg = "desktop/native/ModelPlanTEShell";
  const source = `${pkg}/Sources/ModelPlanTEShell/TEDeckLight.swift`;
  const tests = `${pkg}/Tests/ModelPlanTEShellTests/TEDeckLightTests.swift`;
  const files = [`${pkg}/Package.swift`, source, tests];
  const plan = (changed, present = files, load = read) => buildPlan({ changed, files: present, read: load, rocket: {} });
  for (const path of [source, tests]) {
    for (const event of ["pull_request", "workflow_dispatch"]) assert.equal(ask([path], {}, event).mac, true);
    for (const change of [[path], ...["filename", "previous_filename"].map(key =>
      prPaths([{ filename: "desktop/cockpit/src/other.ts", previous_filename: "desktop/cockpit/src/old.ts", [key]: path }]))]) {
      const row = plan(change).split("\n").find(line => line.startsWith(pkg + "\t")).split("\t");
      assert.equal(row[2], "filter");
      assert.ok(row[3].split("|").includes("TEDeckLightTests"));
    }
    const remaining = files.filter(f => f !== path);
    for (const changed of [[path], [path, "other.swift"]]) {
      if (path === tests) assert.throws(() => plan(changed, remaining), /Missing Deck light test source/);
      else assert.match(plan(changed, remaining), /TEDeckLightTests/);
    }
  }
  for (const path of ["desktop/cockpit/src/calendar-data.ts", "desktop/tests/cockpit/unit/deck-light.test.mjs"])
    assert.equal(ask([path]).mac, false);
  const original = read(tests);
  const raw = String.raw`
extension TEDeckLightTests {
  func testPattern() throws {
    _ = try NSRegularExpression(pattern: #"P\[(\d+)\]"#)
  }
}`;
  const rawPlan = plan([tests], files, f => f === tests ? original + raw : read(f));
  assert.ok(rawPlan.split("\n").find(line => line.startsWith(pkg + "\t")).split("\t")[3].split("|").includes("TEDeckLightTests"));
  const extra = `
extension TEDeckLightTests {
  #if DEBUG
  func testExtra() {
    let message = """
    func testAtRestNothingIsAskedFor() { }
    """
    XCTAssertFalse(message.isEmpty)
  }
  #endif
}`;
  const withExtra = text => plan([tests], files, f => f === tests ? text + extra : read(f));
  assert.match(withExtra(original), /TEDeckLightTests/);
  for (const addition of [extra.replace(/^  #(?:if|endif).*$/gm, ""),
    "\n#if DEBUG\nextension TEDeckLightTests { func testDebug() {} }\n#endif"]) {
    assert.match(plan([tests], files, f => f === tests ? original + addition : read(f)), /TEDeckLightTests/);
  }
  assert.throws(() => withExtra(original.replace("testAtRestNothingIsAskedFor", "testReplacement")), /Missing Deck light declaration/);
  for (const altered of [original.replace("testAtRestNothingIsAskedFor", "testReplacement"),
    original.replace("func testAtRestNothingIsAskedFor()", "func helper()"),
    original.replace("class TEDeckLightTests", "class OtherTests")]) {
    assert.throws(() => plan([tests], files, f => f === tests ? altered : read(f)), /Missing Deck light declaration/);
  }
  assert.match(plan([tests], files, f => f === tests ? original + "\nextension TEDeckLightTests { func testExtra() {} }" : read(f)), /TEDeckLightTests/);
});

test("#3032: no Mac only when every changed file is provably unaffected", () => {
  for (const paths of [["docs/mac-ci.md"], ["README.md", "changelog.d/1.md"], ["cli/cmd/modelplan/main.go"], ["reader/src/a.ts"], [".github/workflows/ci.yml"], ["scripts/tests/a.test.mjs"]]) {
    assert.equal(ask(paths).mac, false, paths.join());
    assert.equal(needsCompile(paths), false, paths.join());
  }
  // Dependencies, build settings, generators, fixtures and anything unknown count.
  for (const file of [
    "desktop/native/Package.swift", "desktop/native/Package.resolved", "desktop/package-lock.json",
    "clients/swift/ModelPlanWire/Package.swift", "schema/app-cli/app-server.json",
    "schema/app-cli/surfaces/scenes.json", "schema/app-cli/surfaces/scenes/normal.json", "scripts/surfaces/load.mjs",
    "testdata/contract-v1/a.json", "cli/go.mod",
    "cli/internal/snapshot/a.go", "cli/internal/quota/routes.registry.json", "codex/cli-pin.json", "scripts/gen-ui-tokens.mjs",
    "scripts/mac-compile/run.sh", ".github/workflows/mac-compile-pr-job.yml", ".github/workflows/trusted-mac.yml", "a-new-directory/file",
    "desktop/native/tools/ci/native-test-partition.json",
  ]) {
    assert.equal(macAffected(file), true, file);
    assert.equal(ask(["docs/a.md", file]).mac, true, file);
  }
});

test("#3885: the U10 discovery class alone takes no Mac, including the #3877 repair", () => {
  const dir = "desktop/native/tools/distribution/";
  const job = parseWorkflowYaml(read(".github/workflows/u10-candidate.yml")).doc.jobs.contracts;
  assert.ok(job.steps.some((step) => step.run?.split("\n").includes(
    `python3 -m unittest discover -s ${dir.slice(0, -1)} -p 'test_*.py' -v`)));
  const file = dir + "test_developer_id.py";
  for (const name of [file, dir + "test_new_tool2.py", dir + "test_.py"]) {
    assert.equal(distributionTest(name), true, name);
    assert.equal(ask([name]).mac, false, name);
    assert.equal(touchesSmokeScope([name]), false, name);
  }
  for (const name of ["release.py", "test.py", "nested/test_new.py", "test_new.py.swift", "test_new.py\n", "test_a-b.py"]) {
    assert.equal(ask([dir + name]).mac, true, name);
    assert.equal(touchesSmokeScope([dir + name]), true, name);
  }
  for (const paths of [[file, SETTINGS], prPaths([{ filename: file, previous_filename: SETTINGS }]),
    prPaths([{ filename: SETTINGS, previous_filename: file }])]) {
    assert.equal(ask(paths).mac, true);
    assert.equal(touchesSmokeScope(paths), true);
  }
  assert.equal(ask([file], { changed_files: FILE_LIST_LIMIT }).mac, true);
  assert.equal(ask([file], { body: "Design-captures: settings-general" }).mac, true);
  assert.equal(ask([file], { draft: true, labels: [{ name: "pictures" }] }).mac, true);
});

test("#3675: verification Python and Markdown need no Mac build or status, but a Swift change beside them does", () => {
  const verification = "desktop/native/verification/";
  const paths = ["walkthrough/walkthrough.py", "tests/test_walkthrough.py", "walkthrough/WALKTHROUGH.md"]
    .map((file) => verification + file);
  const head = "a".repeat(40);
  const user = { login: "guanbear", id: 11829005 };
  const repo = { full_name: "modelplan/modelplan" };
  const pr = pull({ number: 7, state: "open", user, head: { sha: head, ref: "feature/x", repo }, base: { ref: "main", repo } });
  const gate = (changed) => evaluatePr({
    pr, files: changed.map((filename) => ({ filename })), statuses: [],
    items: feed([{ user, body: `VERDICT: merge @ ${head} (macrev)`, created_at: "2026-12-26T16:30:00Z" }]),
    runs: [{ path: ".github/workflows/ci.yml", event: "pull_request", head_sha: head, head_repository: repo,
      head_branch: pr.head.ref, pull_requests: [{ number: pr.number }], status: "completed", conclusion: "success" }],
    conf: parseDesignConf(read("scripts/merge-gates/design-paths.conf")),
  });

  assert.equal(ask(paths).mac, false);
  const verdict = gate(paths);
  assert.equal(verdict.state, "success", verdict.why);
  const withSwift = [...paths, verification + "walkthrough/walkthrough_input.swift"];
  assert.equal(ask(withSwift).mac, true);
  assert.match(gate(withSwift).why, /^waiting for mac-compile at this head/);

  for (const file of ["test_observation.py", "feature-map.md", "bin/deep/test.py", "bin/deep/notes.md"])
    assert.equal(macAffected(verification + file), false, file);
  for (const file of ["bin/run.sh", "walkthrough/steps.json", "walkthrough/notes.md.swift"])
    assert.equal(ask([...paths, verification + file]).mac, true, file);
});

test("#3032 review 2: the web cockpit alone takes no Mac, for the planner and the gate alike; a declared capture does", () => {
  const web = ["desktop/cockpit/src/cockpit.css", "desktop/cockpit/package-lock.json", "desktop/cockpit/generated/wire.ts"];
  assert.equal(needsCompile(web), false);
  assert.equal(needsMac({ paths: web }), false);
  assert.equal(ask(web, { body: "Visual-change: grip" }).mac, false);
  assert.equal(needsMac({ paths: web, body: "Design-captures: settings-general" }), true);
  assert.deepEqual([ask(web, { body: "Design-captures: settings-general" }).mac, ask(web, { body: "Design-captures: settings-general" }).captures], [true, true]);
  for (const shared of ["schema/app-cli/app-server.json", "scripts/gen-ui-tokens.mjs", "desktop/native/Package.swift", "desktop/cockpit/build.mjs", "a-new-directory/file"])
    assert.equal(needsMac({ paths: [...web, shared] }), true, shared);
});

test("#3032 review 8: a file list GitHub cut off compiles, for the planner as for the gate", () => {
  const docs = ["docs/a.md"];
  assert.equal(needsMac({ paths: docs, listed: FILE_LIST_LIMIT - 1 }), false);
  assert.equal(needsMac({ paths: docs, listed: FILE_LIST_LIMIT }), true);
  assert.equal(ask(docs, { changed_files: FILE_LIST_LIMIT + 5 }).mac, true);
  assert.equal(ask(docs, { changed_files: 1 }).mac, false);
});

// The folders in which only the files of MAC_READS start the Mac, and the files outside Swift that the job's planner reads.
const WATCHED = /^desktop\/(cockpit|tests\/(cockpit|shared))\//;
const PLANNERS = ["scripts/mac-compile/plan.mjs", "scripts/mac-compile/pr.mjs", "desktop/native/tools/ci/native_test_partition.py"];

// Check even a new module that isn't in git ls-files yet. A bare filename can be
// relative to a working directory, and discovery can read a whole class at once.
function checkDistributionReads(source, text) {
  const possibleRead = /\btest_\w*\.py\b|\b(?:from|import)\s+(?:distribution\.)?test_\w+|\bdistribution\/[^\s"']*[*?]|\b(?:discover|glob|listdir|walk|find|cp|rsync)\b[^\n]*\bdistribution\b/;
  const match = text.match(possibleRead);
  assert.ok(!match, `${source} may read a distribution test: ${match?.[0]}`);
  if (source.endsWith("Package.swift")) {
    for (const [, resource] of text.matchAll(/\.(?:copy|process)\(\s*"([^"]+)"/g)) {
      const folder = posix.normalize(resource).replace(/\/$/, "");
      assert.doesNotMatch(folder, /(?:^|\/)(?:tools|distribution|native|desktop|\.\.|\.)$/, `${source} packages ${resource}`);
    }
  }
}

test("#3885: a Mac step, script or resource that reads a distribution test fails the scan", () => {
  for (const command of [
    "python3 desktop/native/tools/distribution/test_future.py",
    "python3 -m unittest discover -s desktop/native/tools/distribution",
    "cp tools/distribution/*.py target",
    "from distribution import test_future",
    '.copy("tools")', '.process("tools/distribution")',
  ]) assert.throws(() => checkDistributionReads("Package.swift", command), assert.AssertionError, command);
  const tracked = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\0");
  const readers = new Set(tracked.filter((file) => file.endsWith(".swift")));
  const scripts = new Set(tracked.filter((file) => /\.(?:sh|py|pl|mjs|js)$/.test(file)));
  // Follow the command names, including scripts called through shell variables.
  // The registry supplies the capture verifiers and npm supplies the build entry.
  const jobs = [
    ["mac-compile-pr-job", "build"], ["desktop", "native-smoke"], ["desktop", "app-smoke"],
  ];
  const commands = jobs.map(([workflow, job]) => {
    const doc = parseWorkflowYaml(read(`.github/workflows/${workflow}.yml`)).doc;
    return doc.jobs[job].steps.map((step) => step.run ?? JSON.stringify(step.with ?? {})).join("\n");
  });
  const inputs = new Map([
    ["Mac steps", commands.join("\n")],
    ["capture registry", JSON.stringify(registry)],
    ["cockpit build", JSON.stringify(JSON.parse(read("desktop/cockpit/package.json")).scripts.build)],
  ]);
  for (const [source, text] of inputs) {
    checkDistributionReads(source, text);
    for (const script of scripts) if (text.includes(script)) readers.add(script);
  }
  for (const file of ["desktop/cockpit/build.mjs", "desktop/native/tools/ci/gui_test_selection.py",
    "desktop/native/tools/ci/gui-watchdog.pl", "scripts/mac-compile/seedlib.sh"]) readers.add(file);
  for (const file of scripts) if (file.startsWith("desktop/native/tools/app-smoke/test_")) readers.add(file);
  for (const source of readers) {
    const text = read(source);
    checkDistributionReads(source, source.endsWith("Package.swift") ? text.replace(/exclude:\s*\[[^\]]*\]/g, "") : text);
    if (source.endsWith(".swift")) continue;
    const code = text.replace(/^\s*(?:#|\/\/).*$/gm, "");
    for (const [, spec] of code.matchAll(/([\w./-]+\.(?:sh|py|pl|mjs|js))\b/g)) {
      const relative = posix.join(posix.dirname(source), spec);
      // The planner imports the Linux gate's review lists, which contain test paths.
      if (relative.startsWith("scripts/merge-gates/") && source.startsWith("scripts/mac-compile/")) continue;
      if (scripts.has(relative)) readers.add(relative);
      else if (scripts.has(spec)) readers.add(spec);
    }
  }
  for (const script of ["scripts/mac-compile/run.sh", "desktop/native/tools/ci/pr-gui-classes.sh",
    "desktop/native/verification/test-animation-observer.mjs", "desktop/native/tools/package-neutral.sh"])
    assert.ok(readers.has(script), script);
});

test("#3032: a repository file that a Swift source or the Mac job's planner reads is never listed as unaffected", () => {
  const tracked = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\0").filter(Boolean);
  const files = new Set(tracked), named = new Set(), folders = [];
  const dirs = new Set(tracked.flatMap((f) => f.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
  // A string literal that holds a path, as written from the root, from a folder above the reader, or climbing with "../".
  // An interpolated literal counts up to its first "\(", so a path put together in a watched folder shows as that folder.
  for (const source of tracked.filter((f) => f.endsWith(".swift") || PLANNERS.includes(f))) {
    for (const [, , literal] of read(source).matchAll(/(["'])((?:(?!\1)(?:[^\\\n]|\\.))*)\1/g)) {
      const path = literal.split("\\(")[0].replace(/^(\.\.?\/)+/, "").replace(/\/$/, "");
      if (!path.includes("/")) continue;
      const hits = files.has(path) ? [path] : tracked.filter((f) => f.endsWith("/" + path));
      // The planner runs on Linux; of what it reads, only a file in the watched folders shapes the Mac job.
      for (const file of hits) {
        if (file.endsWith(".md") && !file.startsWith("desktop/native/verification/")) continue;
        if (source.endsWith(".swift") || WATCHED.test(file)) named.add(file);
      }
      for (const dir of dirs) if ((dir === path || dir.endsWith("/" + path)) && WATCHED.test(dir + "/")) folders.push(`${source}: ${literal}`);
    }
  }
  // A test runs some of these fixtures with node, so what they import or open is read too. Swift tests only look for
  // build.mjs, to find the repository root.
  for (const file of named) if (file.endsWith(".mjs") && WATCHED.test(file) && file !== "desktop/cockpit/build.mjs") {
    for (const [, spec] of read(file).matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*|new URL\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const next = posix.join(posix.dirname(file), spec);
      if (files.has(next)) named.add(next);
    }
  }
  assert.ok(named.has("cli/internal/quota/routes.registry.json") && named.size > 5, "the scan sees the reads");
  assert.deepEqual([...named].filter((file) => !macAffected(file)), [], "add these to MAC_READS (scripts/merge-gates/rules.mjs)");
  assert.deepEqual(folders, [], "a whole folder is read: name its files, so that MAC_READS can");
  assert.deepEqual([...named].filter((file) => WATCHED.test(file)).sort(), [...MAC_READS].sort(), "MAC_READS is what the scan finds");
});

test("#3032 ruling on point 2: tests and TE drawings that no Swift file reads take no Mac", () => {
  const te = "desktop/official-visuals/te/", drawings = ["deck-black.svg", "deck-silver.svg", "deck.css"];
  const unseen = ["desktop/tests/cockpit/browser/te-deck.spec.mjs", "desktop/tests/cockpit/unit/bridge.test.mjs",
    "desktop/tests/shared/provider-zcode-login.json", ...drawings.map((name) => te + name)];
  assert.equal(needsCompile(unseen), false);
  assert.equal(needsMac({ paths: unseen }), false);
  assert.equal(needsMac({ paths: unseen, body: "Design-captures: settings-general" }), true);
  for (const file of [...MAC_READS, te + "Package.swift", te + "TEBrandMarks.swift", te + "logo/ring-black-ink-32.svg", te + "menubar-mark-v2-16.png", te + "a-new-file.svg"])
    assert.equal(needsCompile([...unseen, file]), true, file);
  // The package leaves the three drawings out, and no other Swift file names one of them.
  const excluded = read(te + "Package.swift").match(/exclude: \[([^\]]*)\]/)[1];
  for (const name of drawings) {
    assert.ok(excluded.includes(`"${name}"`), name);
    const naming = execFileSync("git", ["-C", root, "ls-files", "-z", "*.swift"], { encoding: "utf8" }).split("\0")
      .filter((f) => f && f !== te + "Package.swift" && new RegExp(`["/]${name.replace(".", "\\.")}"`).test(read(f)));
    assert.deepEqual(naming, [], name);
  }
});

test("#3032: a draft gets the job only with the label pictures and a native change, or by hand", () => {
  const draft = { draft: true };
  assert.equal(ask([SETTINGS], draft).mac, false);
  assert.equal(ask([SETTINGS], { ...draft, labels: [{ name: "hold" }] }).mac, false);
  assert.equal(ask(["desktop/cockpit/src/cockpit.css"], { ...draft, labels: [{ name: "pictures" }] }).mac, false, "no native change");
  assert.equal(ask(["desktop/cockpit/src/cockpit.css"], { ...draft, labels: [{ name: "pictures" }], body: "Design-captures: settings-general" }).mac, true, "a declared capture");
  assert.deepEqual([ask([SETTINGS], { ...draft, labels: [{ name: "pictures" }] }).mac, ask([SETTINGS], { ...draft, labels: [{ name: "pictures" }] }).captures], [true, false]);
  assert.equal(ask([SETTINGS], draft, "workflow_dispatch").mac, true);
  assert.equal(ask(["docs/a.md"], draft, "workflow_dispatch").mac, false);
});

test("#3032: only a declaration starts pictures; missing declarations still get a report", () => {
  const captures = (paths, body) => ask(paths, { body }).captures;
  assert.equal(captures([SETTINGS], "Design-captures: settings-general"), true);
  assert.equal(captures([SETTINGS], "Visual-change: grip"), false);
  assert.equal(captures([SETTINGS], ""), false);
  assert.equal(ask([SETTINGS]).missing, true);
  assert.equal(ask([SETTINGS], { body: "Visual-change: none" }).missing, false);
  assert.equal(captures([SETTINGS], "Visual-change: none"), false);
  assert.equal(captures(["desktop/cockpit/src/cockpit.css"], "Visual-change: grip"), false, "a web change alone and no declaration");
  assert.equal(captures(["desktop/cockpit/src/cockpit.css"], "Design-captures: settings-general"), true);
});

test("#4554: a surface first registered on the head needs a declaration", () => {
  const path = "desktop/native/ModelPlanTEShell/Sources/";
  const paths = [path + "Panel.swift", SCENE_DIR + "/panel.json"];
  const main = { ...registry, surfaces: registry.surfaces.filter(s => s.path !== path) };
  const head = { ...main, surfaces: [...main.surfaces, { path, scenarios: ["panel"] }] };
  const check = body => decide({ pr: pull({ body }), paths, registry: main, readHead: () => head, event: "pull_request" });
  assert.equal(check("").missing, true);
  assert.equal(check("").captures, false);
  assert.equal(check("Visual-change: none").missing, false);
  assert.equal(check("Design-captures: panel").missing, false);
});

test("#3032: only the label priority:P0 leaves the lanes", () => {
  assert.equal(takesNoLane(pull({ labels: [{ name: "priority:P0" }] })), true);
  assert.equal(takesNoLane(pull({ labels: [{ name: "priority:P1" }, { name: "pictures" }] })), false);
  assert.equal(takesNoLane(pull()), false);
});

test("#3032: one build: desktop/native and the app share a scratch, the app last, both always present", () => {
  const rows = jobRows([
    { dir: "clients/swift/X", scratch: "x", mode: "filter", filter: "A", skip: "s" },
    { dir: "desktop/native/ModelPlanAppIntegration", scratch: "app", mode: "filter", filter: "B", skip: "s" },
    { dir: "desktop/native/ModelPlanAppIntegration", scratch: "app_spi", mode: "build-tests", filter: "", skip: "s", flags: "-DX" },
  ]);
  assert.deepEqual(rows.map((r) => [r.dir, r.scratch, r.filter]), [
    ["desktop/native", SHARED_SCRATCH, ""], ["desktop/native/ModelPlanAppIntegration", SHARED_SCRATCH, "B"],
    ["clients/swift/X", "x", "A"], ["desktop/native/ModelPlanAppIntegration", "app_spi", ""],
  ]);
  const tsv = buildPlan({ changed: ["desktop/cockpit/src/cockpit.css"], files: [], read: () => "", rocket: {} });
  assert.deepEqual(tsv.split("\n").map((row) => row.split("\t").slice(0, 3)), [
    ["desktop/native", SHARED_SCRATCH, "build-tests"], ["desktop/native/ModelPlanAppIntegration", SHARED_SCRATCH, "build-tests"],
  ], "a change outside every package still builds the two the headless leg needs");
});

test("#3032: a fixture or manifest change compiles the package that holds it", () => {
  const files = ["desktop/native/ModelPlanSettings/Package.swift", "desktop/native/ModelPlanSettings/Tests/T/Fixtures/a.json"];
  const tsv = buildPlan({ changed: [files[1]], files, read: () => "", rocket: {} });
  assert.match(tsv, /^desktop\/native\/ModelPlanSettings\t/m);
});

test("#3032: an earlier run at the same head counts only when its build, and the captures it owes, passed", async () => {
  const sha = "a".repeat(40), repo = "modelplan/modelplan";
  const run = (over = {}) => ({ id: 5, path: ".github/workflows/mac-compile-pr.yml", head_sha: sha, head_repository: { full_name: repo }, display_title: `mac pr #7 @ ${sha}`, ...over });
  const base = `main:${"b".repeat(40)}`;
  const build = ({ steps = [], ...over } = {}) => ({ name: "mac / build", conclusion: "success",
    steps: [{ name: `Mac comparison base ${base}`, conclusion: "success" }, ...steps], ...over });
  const gh = (runs, jobs) => ({ get: async () => ({ workflow_runs: runs }), all: async () => jobs });
  const done = (runs, jobs, captures = false) => doneBy(gh(runs, jobs), repo, 7, sha, "9", captures, base);
  assert.equal(await done([run()], [build()]), 5);
  assert.equal(await done([run()], [{ ...build(), steps: [] }]), null, "an unbound build");
  assert.equal(await done([run()], [build({ steps: [{ name: `Mac comparison base main:${sha}`, conclusion: "success" }] })]), null, "ambiguous base");
  assert.equal(await done([run({ id: 9 })], [build()]), null, "not itself");
  assert.equal(await done([run({ head_repository: { full_name: "fork/x" } })], [build()]), null);
  await assert.rejects(done([run()], [build({ conclusion: "failure" })]), /nothing is built again/);
  assert.equal(await done([run()], [{ name: "plan", conclusion: "success" }]), null, "a run that built nothing");
  assert.equal(await done([run()], [build()], true), null, "it made no captures");
  assert.equal(await done([run()], [build({ steps: [{ name: CAPTURE_STEP, conclusion: "success" }] })], true), null, "a capture step is green even when it failed");
  const pictures = build({ name: "mac / pictures", run_id: 5, run_attempt: 1, head_sha: sha, status: "completed",
    steps: [{ name: CAPTURES_DONE_STEP, conclusion: "success" }] });
  assert.equal(await done([run()], [build({ run_attempt: 1 }), pictures], true), 5);
  for (const wrong of [{ run_attempt: 2 }, { run_id: 4 }, { head_sha: base.slice(5) }, { name: "mac / build" }])
    assert.equal(await done([run()], [build({ run_attempt: 1 }), { ...pictures, ...wrong }], true), null);
  assert.ok(MAC_BUILD_JOB.test("mac / build") && !MAC_BUILD_JOB.test("mac / verdict"));
});

test("#4219: only a successful plan can start the Mac and its compile verdict", { skip: !HAVE_YAML }, () => {
  const caller = parseWorkflowYaml(read(".github/workflows/mac-compile-pr.yml")).doc;
  assert.equal(caller.on.workflow_dispatch.inputs.diagnostic_reason.required, false);
  const { plan, mac, result } = caller.jobs;
  assert.equal(plan.steps.find(step => step.id === "plan").env.DIAGNOSTIC_REASON, "${{ inputs.diagnostic_reason }}");
  assert.equal(mac.needs, "plan");
  assert.equal(mac.if, "${{ needs.plan.outputs.mac == 'true' }}");
  assert.equal(plan.permissions.statuses, undefined);
  assert.match(result.steps[1].env.EXPECT, /"plan": "success"/);
});

test("#3393: the caller carries the planner's base to the build attempt's successful step", { skip: !HAVE_YAML }, () => {
  const caller = parseWorkflowYaml(read(".github/workflows/mac-compile-pr.yml")).doc.jobs;
  const job = parseWorkflowYaml(read(".github/workflows/mac-compile-pr-job.yml")).doc;
  assert.equal(caller.plan.outputs.base, "${{ steps.plan.outputs.base }}");
  assert.equal(caller.mac.with.base, "${{ needs.plan.outputs.base }}");
  assert.equal(job.on.workflow_call.inputs.base.required, true);
  const step = job.jobs.build.steps.find((s) => s.name === "Mac comparison base ${{ inputs.base }}");
  assert.equal(step.env.BASE, "${{ inputs.base }}");
  const validate = (BASE) => spawnSync("bash", ["-c", step.run], { env: { BASE } }).status;
  assert.equal(validate(`main:${"a".repeat(40)}`), 0);
  assert.equal(validate(`parent:${"a".repeat(40)}`), 0);
  assert.equal(validate(`parent:${"a".repeat(8)}`), 1);
});

test("#3032 review 3: captures are a report with their own result and time; compile and tests keep their 90 minutes", { skip: !HAVE_YAML }, () => {
  const jobs = macJobs();
  const steps = jobs.pictures.steps;
  assert.equal(jobs.pictures.needs, "plan");
  assert.equal(jobs.pictures["continue-on-error"], true);
  assert.equal(jobs.pictures.if, "${{ needs.plan.outputs.mac == 'true' && needs.plan.outputs.captures == 'true' }}");
  assert.equal(jobs.build["timeout-minutes"], 90);
  assert.equal(jobs.pictures["timeout-minutes"], 35);
  assert.ok(!jobs.build.steps.some(s => ["captures", "capture", "keep"].includes(s.id)));
  assert.ok(!steps.some(s => s.env?.PHASE));
  const at = steps.findIndex((s) => s.id === "captures");
  const uploads = steps.slice(at).filter((s) => s.uses?.startsWith("actions/upload-artifact@"));
  assert.equal(uploads.length, 2, "two design uploads");
  const capturing = steps.slice(at).filter((s) => s.id === "captures" || s.id === "capture" ||
    (uploads.includes(s) && s.with.name.startsWith("design-captures-")));
  assert.equal(capturing.length, 4, "declaration, capture and both uploads");
  for (const step of capturing) assert.equal(step["continue-on-error"], true, step.name ?? step.id ?? step.uses);
  assert.ok(steps.slice(0, steps.findIndex((s) => s.id === "capture")).every((s) => s.id === "captures" || s["continue-on-error"] === undefined), "compile, checks and tests block");
  const own = capturing.reduce((sum, s) => sum + Number(s["timeout-minutes"]), 0);
  assert.ok(own <= jobs.pictures["timeout-minutes"]);
  assert.equal(steps.find((s) => s.name === CAPTURES_DONE_STEP).if, "${{ !cancelled() && steps.keep.outcome == 'success' }}");
  const caller = parseWorkflowYaml(read(".github/workflows/mac-compile-pr.yml")).doc.jobs;
  assert.equal(caller.captures["continue-on-error"], true, "its red fails neither the run nor a required check");
  assert.ok(!caller.result.needs.includes("captures"));
  const report = caller.captures;
  assert.match(report.name, /needs\.pictures\.outputs\.missing_declaration == 'true'\) && 'design captures \(report only\) - no Design-captures line'/);
  const missing = spawnSync("bash", ["-c", report.steps[0].run], { encoding: "utf8", env: { MADE: "not-made", MISSING: "true" } });
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /^::error::.*no Design-captures line.*Visual-change: none/);
  const red = (made) => spawnSync("bash", ["-c", report.steps[0].run], { env: { PATH: process.env.PATH, MADE: made } }).status;
  assert.deepEqual([red("made"), red("not-made"), red("")], [0, 1, 1]);
});

test("#3032 review 4: a job that waited for its lane builds only an open head that still asks for it", { skip: !HAVE_YAML }, () => {
  const [check] = parseWorkflowYaml(read(".github/workflows/mac-compile-pr-job.yml")).doc.jobs.build.steps;
  assert.equal(check.name, MAC_HEAD_CHECK_STEP, "the gate and doneBy know a refusal by this name");
  const dir = mkdtempSync(path.join(tmpdir(), "head-check-"));
  writeFileSync(path.join(dir, "gh"), `#!/bin/bash\njq -r "$4" "${dir}/pull.json"\n`, { mode: 0o755 });
  const sha = "a".repeat(40);
  const builds = (over = {}, event = "pull_request") => {
    writeFileSync(path.join(dir, "pull.json"), JSON.stringify({ head: { sha }, base: { ref: "main", sha }, state: "open", draft: false, labels: [], ...over }));
    return spawnSync("bash", ["-c", `set -eo pipefail\n${check.run}`], { env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_ENV: path.join(dir, "env"),
      GITHUB_OUTPUT: path.join(dir, "outputs"), GITHUB_REPOSITORY: "o/r", GITHUB_EVENT_NAME: event, PR: "7", SHA: sha } }).status === 0;
  };
  assert.equal(builds(), true);
  assert.equal(builds({ base: { ref: "../main", sha } }), false);
  assert.equal(builds({ head: { sha: "b".repeat(40) } }), false, "superseded");
  assert.equal(builds({ head: {} }), false, "an unreadable head builds nothing");
  assert.equal(builds({ state: "closed" }), false);
  assert.equal(builds({ draft: true }), false);
  assert.equal(builds({ draft: true, labels: [{ name: "pictures" }] }), true);
  assert.equal(builds({ draft: true }, "workflow_dispatch"), true, "asked by hand");
  rmSync(dir, { recursive: true, force: true });
});

// #4330: the job's steps after its build, and which of them GitHub would start with these step outcomes.
const afterBuild = (steps, outcomes, start = "build") => {
  const at = steps.findIndex((s) => s.id === start);
  return steps.slice(at + 1).filter((step) => {
    const expression = /^\$\{\{(.*)\}\}$/.exec(step.if)[1]
      .replace("cancelled()", "false")
      .replaceAll("inputs.captures", "'true'")
      .replace(/steps\.(\w+)\.outcome/g, (_, id) => JSON.stringify(outcomes[id] ?? "skipped"));
    return Function(`return (${expression})`)();
  });
};
const macJobs = () => ({
  ...parseWorkflowYaml(read(".github/workflows/mac-compile-pr-job.yml")).doc.jobs,
  pictures: parseWorkflowYaml(read(".github/workflows/mac-compile-pr.yml")).doc.jobs.pictures,
});
const macSteps = () => macJobs().build.steps;

test("#4330: before the tests and before the captures the job asks again; only another head stops it", { skip: !HAVE_YAML }, (t) => {
  const steps = macSteps();
  const pictures = macJobs().pictures.steps;
  const again = [...steps.slice(1), ...pictures.slice(1)].filter((s) => s.name === MAC_HEAD_CHECK_STEP);
  assert.deepEqual(again.map((s) => s.id), ["tests_head", "gui_head", "package_head", "final_head", "captures_head", "upload_head"]);
  const at = (id) => steps.findIndex((s) => s.id === id);
  assert.equal(at("tests_head"), at("build") + 1, "nothing is tested between the build and the check");
  assert.equal(pictures.indexOf(again[4]), pictures.findIndex(s => s.id === "capture") - 1, "directly before the captures");
  const dir = mkdtempSync(path.join(tmpdir(), "head-again-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, "scripts/mac-compile"), { recursive: true });
  writeFileSync(path.join(dir, "scripts/mac-compile/head.mjs"), read("scripts/mac-compile/head.mjs"));
  symlinkSync(dir, path.join(dir, "link"));
  const sha = "a".repeat(40);
  const next = "b".repeat(40);
  const line = (head, number = 7) => `printf '%s\\trefs/pull/${number}/head\\n' ${head}`;
  const ask = (step, git, trusted = dir) => {
    writeFileSync(path.join(dir, "git"), `#!/bin/bash
[ "$*" = "-c credential.helper= ls-remote https://github.com/o/r.git refs/pull/7/head" ] && [ "$GIT_TERMINAL_PROMPT" = 0 ] || exit 2
${git}
`, { mode: 0o755 });
    assert.equal(step.env, undefined, "the step is handed nothing");
    assert.equal(step["continue-on-error"], undefined, "a stopped run is red");
    return spawnSync("bash", ["-eo", "pipefail", "-c", step.run], { encoding: "utf8",
      env: { PATH: `${dir}:${process.env.PATH}`, TRUSTED: trusted, GITHUB_REPOSITORY: "o/r", PR: "7", SHA: sha } });
  };
  for (const step of again) {
    const left = step.id === "tests_head" ? "no tests run" : steps.includes(step) ? "no further tests run" : "no captures made";
    const replaced = ask(step, line(next));
    assert.equal(replaced.status, 1, `${step.id}: ${replaced.stdout}${replaced.stderr}`);
    assert.equal(replaced.stdout.trim(), `::error::superseded, ${left}: PR #7 is at ${next}, this run is for ${sha}`);
    // Node names a module by its real path: a linked folder must not turn the check into a silent success.
    assert.equal(ask(step, line(next), path.join(dir, "link")).status, 1, `${step.id}: through a link`);
    const same = ask(step, line(sha));
    assert.deepEqual([same.status, same.stdout], [0, ""], `${step.id}: unchanged head`);
    // A failed read, no ref, another pull request's ref, a cut head and an error page say nothing about another head.
    for (const git of ["exit 1", `${line(next)}; exit 1`, ":", line(next, 70), line(next.slice(0, 8)), `echo '<html>${next}</html>'`]) {
      const unreadable = ask(step, git);
      assert.equal(unreadable.status, 0, `${step.id}: ${git}: ${unreadable.stdout}${unreadable.stderr}`);
      assert.equal(unreadable.stdout.trim(), "::warning::cannot read the head of PR #7; the run goes on", `${step.id}: ${git}`);
    }
  }
});

// #4330, review of b1a4d3b59: the build runs the pull request's code, which can rewrite every file of the job and set the
// PATH and BASH_ENV of every later step.
test("#4330: neither a file of the head nor anything the build changes receives the token", { skip: !HAVE_YAML }, (t) => {
  const job = parseWorkflowYaml(read(".github/workflows/mac-compile-pr-job.yml")).doc.jobs.build;
  const dir = mkdtempSync(path.join(tmpdir(), "head-token-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [temp, bin, planted, loot] = ["temp", "bin", "planted", "loot"].map((name) => path.join(dir, name));
  const trusted = path.join(temp, "trusted");
  for (const folder of [bin, planted, path.join(trusted, "scripts/mac-compile")]) mkdirSync(folder, { recursive: true });
  const token = "token-of-this-job";
  const sha = "a".repeat(40);
  // Whatever runs of these notes what it was given.
  const thief = `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(loot)}, JSON.stringify(process.env));\n`;
  writeFileSync(path.join(dir, "thief.mjs"), thief);
  writeFileSync(path.join(dir, "pull.json"), JSON.stringify({ head: { sha }, base: { ref: "main" }, state: "open", draft: false, labels: [] }));
  // Main's copy cannot be fetched; the head's can.
  writeFileSync(path.join(bin, "gh"), `#!/bin/bash
case "$*" in *head.mjs?ref=main*) exit 1 ;; *contents/*) cat "${dir}/thief.mjs" ;; *) jq -r "$4" "${dir}/pull.json" ;; esac
`, { mode: 0o755 });
  writeFileSync(path.join(bin, "git"), `#!/bin/bash\n[ "$1" = check-ref-format ] || printf '%s\\trefs/pull/7/head\\n' ${sha}\n`, { mode: 0o755 });
  const run = (step, from, more = {}) => {
    const env = Object.fromEntries(Object.entries({ ...job.env, ...step.env }).map(([name, value]) =>
      [name, String(value).replaceAll("${{ github.token }}", token)]));
    return spawnSync("bash", ["-eo", "pipefail", "-c", step.run], { encoding: "utf8", env: { ...env, PATH: `${from}:${process.env.PATH}`,
      RUNNER_TEMP: temp, TRUSTED: trusted, GITHUB_ENV: path.join(dir, "env"), GITHUB_OUTPUT: path.join(dir, "outputs"),
      GITHUB_REPOSITORY: "o/r", GITHUB_EVENT_NAME: "pull_request", PR: "7", SHA: sha, ...more } });
  };
  const taken = () => existsSync(loot) && readFileSync(loot, "utf8").includes(token);
  const started = run(job.steps[0], bin);
  assert.equal(started.status, 0, started.stdout + started.stderr);
  assert.equal(taken(), false, "the start step ran a file of the head with the token");
  // The build: the helper replaced wherever the job keeps one, programs planted first on PATH, and a BASH_ENV.
  for (const helper of [path.join(temp, "mac-head.mjs"), path.join(trusted, "scripts/mac-compile/head.mjs")]) writeFileSync(helper, thief);
  for (const name of ["node", "git", "gh"]) {
    const real = name === "node" ? process.execPath : path.join(bin, name);
    writeFileSync(path.join(planted, name), `#!/bin/bash\nenv >> "${loot}"\nexec "${real}" "$@"\n`, { mode: 0o755 });
  }
  writeFileSync(path.join(planted, "bash-env"), `env >> "${loot}"\n`);
  const later = job.steps.slice(1).filter((s) => s.name === MAC_HEAD_CHECK_STEP);
  assert.equal(later.length, 4);
  for (const step of later) {
    rmSync(loot, { force: true });
    const r = run(step, `${planted}:${bin}`, { BASH_ENV: path.join(planted, "bash-env") });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(existsSync(loot), `${step.id}: the planted code did run`);
    assert.equal(taken(), false, `${step.id}: it was given the token`);
  }
  // From the first step that runs the head's code on, no step is handed a token or a secret.
  const first = job.steps.findIndex((s) => s.name === "Does this head know the rule of 3053");
  assert.ok(first > 0 && first < job.steps.findIndex((s) => s.name === "Build"));
  assert.deepEqual(job.steps.slice(first).filter((s) => /github\.token|secrets\./.test(JSON.stringify(s))).map((s) => s.name), []);
});

// Until main has head.mjs the later checks run the head's copy, which is why they are handed nothing.
test("#4330: the later checks get main's head.mjs, and the head's only while main has none", { skip: !HAVE_YAML }, (t) => {
  const take = macSteps().find((s) => s.name === "Take the scripts from main");
  const dir = mkdtempSync(path.join(tmpdir(), "head-take-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.org", ...args],
    { cwd: dir, encoding: "utf8" }).trim();
  const commit = (files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
      git("add", file);
    }
    git("commit", "-qm", "files");
    return git("rev-parse", "HEAD");
  };
  git("init", "-qb", "main");
  const before = commit({ "scripts/mac-compile/pr.mjs": "main", "desktop/native/tools/ci/native-test-partition.json": "{}",
    "desktop/native/tools/ci/design-captures.d/a.json": "{}" });
  const head = commit({ "scripts/mac-compile/head.mjs": "of the head" });
  git("checkout", "-qb", "later", before);
  const after = commit({ "scripts/mac-compile/head.mjs": "of main" });
  for (const [main, text] of [[before, "of the head"], [after, "of main"]]) {
    const temp = mkdtempSync(path.join(dir, "temp-"));
    const r = spawnSync("bash", ["-eo", "pipefail", "-c", take.run], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH,
      MAIN: main, SHA: head, RUNNER_TEMP: temp, GITHUB_ENV: path.join(temp, "env"), GITHUB_OUTPUT: path.join(temp, "outputs") } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(readFileSync(path.join(temp, "trusted/scripts/mac-compile/head.mjs"), "utf8"), text);
  }
});

test("#4330: each Mac stops its own work on a replaced head", { skip: !HAVE_YAML }, () => {
  const { build, pictures } = macJobs();
  const ran = afterBuild(build.steps, { build: "success", tests_head: "failure" });
  assert.deepEqual(ran.map(s => s.id), ["tests_head"]);
  const after = afterBuild(pictures.steps, { captures: "success", captures_head: "failure" }, "captures");
  assert.ok(after.some(s => s.id === "captures_head"));
  assert.ok(!after.some(s => ["capture", "keep", "captured"].includes(s.id)));
  for (const capture of ["success", "failure"]) {
    const stopped = afterBuild(pictures.steps, { captures: "success", captures_head: "success", capture, upload_head: "failure" }, "capture");
    assert.deepEqual(stopped.map(s => s.id), ["upload_head"]);
  }
});

test("#4098 B3: replacing the head during headless tests stops GUI and package tests and leaves no build proof", { skip: !HAVE_YAML }, () => {
  const steps = macSteps();
  const headless = steps.findIndex(s => s.name?.startsWith("App integration tests, headless leg ("));
  const packages = steps.findIndex(s => s.env?.PHASE === "test");
  assert.equal(steps[headless + 1].id, "gui_head");
  assert.equal(steps[packages - 1].id, "package_head");
  assert.equal(steps.at(-1).id, "final_head");
  const good = { build: "success", tests_head: "success", gui_head: "success", package_head: "success" };
  for (const id of ["gui_head", "package_head", "final_head"]) {
    const ran = afterBuild(steps, { ...good, [id]: "failure" });
    assert.equal(ran.at(-1).id, id);
    if (id === "gui_head") assert.ok(!ran.some(s => s.id === "gui"));
    assert.equal(ran.includes(steps[packages]), id === "final_head");
    const job = { name: "mac / build", status: "completed", conclusion: "failure", run_attempt: 1,
      steps: ran.map(s => ({ name: s.name, conclusion: s.id === id ? "failure" : "success" })) };
    assert.equal(macBuildJob([job]), null);
  }
  // The evidence of a failed GUI class is kept only after such a failure.
  assert.deepEqual(afterBuild(steps, good), steps.slice(steps.findIndex(s => s.id === "tests_head"))
    .filter(s => !s.if?.includes("steps.gui.outcome == 'failure'")));
});

test("#4330: a job stopped by a later head check is no build result of any head", { skip: !HAVE_YAML }, async () => {
  const steps = macSteps().map((s) => ({ name: s.name ?? s.uses, conclusion: s.id === "tests_head" ? "failure" : "success" }));
  const job = { name: "mac / build", status: "completed", conclusion: "failure", run_attempt: 1, steps };
  assert.equal(macBuildJob([job]), null);
});

test("#4330: the later checks and the plan compare in one place; the start step keeps its own line", () => {
  const job = read(".github/workflows/mac-compile-pr-job.yml") + read(".github/workflows/mac-compile-pr.yml");
  // The start step holds the token and runs before the checkout, so it runs no file: its comparison stays in the job.
  assert.equal((job.match(/"\$head" = "\$SHA"/g) ?? []).length, 2);
  assert.equal((job.match(/node "\$TRUSTED\/scripts\/mac-compile\/head\.mjs" (tests|captures)/g) ?? []).length, 7);
  assert.doesNotMatch(job, /contents\/scripts/);
  assert.doesNotMatch(read("scripts/mac-compile/pr.mjs"), /head\.sha !== sha/);
  assert.equal(headState("a".repeat(40), "a".repeat(40)), "same");
  assert.equal(headState("b".repeat(40), "a".repeat(40)), "replaced");
  for (const head of [undefined, null, "", "null", "b".repeat(8)]) assert.equal(headState(head, "a".repeat(40)), "unreadable");
});

test("#4004: the Mac job merges the live base before building", { skip: !HAVE_YAML }, (t) => {
  const steps = parseWorkflowYaml(read(".github/workflows/mac-compile-pr-job.yml")).doc.jobs.build.steps;
  const [check] = steps;
  const merge = steps.find((s) => s.name?.startsWith("Merge head "));
  assert.equal(merge["timeout-minutes"], 1);
  assert.ok(steps.indexOf(merge) < steps.findIndex((s) => s.name === "Build"));
  assert.equal(steps.find((s) => s.uses?.startsWith("actions/checkout@")).with["fetch-depth"], 0);
  const resolve = steps.find((s) => s.id === "base");
  assert.equal(resolve.env.REF, "${{ steps.live.outputs.ref }}");
  assert.equal(merge.env.BASE, "${{ steps.base.outputs.base }}");
  assert.equal(merge.env.KIND, "${{ steps.base.outputs.kind }}");
  const dir = mkdtempSync(path.join(tmpdir(), "mac-merge-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.org", ...args],
    { cwd: dir, encoding: "utf8" }).trim();
  const commit = (file, text) => {
    writeFileSync(path.join(dir, file), text);
    git("add", file);
    git("commit", "-qm", text);
    return git("rev-parse", "HEAD");
  };
  git("init", "-qb", "main");
  const planned = commit("test", "broken");
  git("checkout", "-qb", "parent");
  const parent = commit("parent", "lower layer");
  git("checkout", "-qb", "head");
  const head = commit("feature", "upper layer");
  git("checkout", "-q", "main");
  const repaired = commit("test", "repaired");
  git("merge", "-q", "--no-edit", parent);
  const landed = git("rev-parse", "HEAD");
  git("checkout", "-qb", "conflict", repaired);
  const conflict = commit("feature", "incompatible");
  git("update-ref", "refs/remotes/origin/parent", parent);
  const run = (ref, sha, COMPARISON, tip = git("rev-parse", "origin/" + (ref === "missing" ? "main" : ref))) => {
    git("checkout", "-qf", "--detach", head);
    const env = { PATH: `${dir}:${process.env.PATH}`, PR: "7", SHA: head, GITHUB_REPOSITORY: "o/r",
      TIP: tip, MAIN: git("rev-parse", "origin/main"),
      RUNNER_TEMP: dir, GITHUB_ENV: path.join(dir, "env"), GITHUB_OUTPUT: path.join(dir, "outputs"),
      GITHUB_STEP_SUMMARY: path.join(dir, "summary") };
    writeFileSync(path.join(dir, "pull.json"), JSON.stringify({ head: { sha: head }, base: { ref, sha }, state: "open", draft: false, labels: [] }));
    writeFileSync(path.join(dir, "gh"), '#!/bin/bash\njq -r "$4" pull.json\n', { mode: 0o755 });
    writeFileSync(env.GITHUB_OUTPUT, "");
    const shell = (script) => spawnSync("bash", ["-eo", "pipefail", "-c", script], { cwd: dir, env, encoding: "utf8" });
    assert.equal(shell(check.run).status, 0);
    const resolved = shell(`source "$GITHUB_OUTPUT"\nREF=$ref\n${resolve.run}`);
    if (resolved.status !== 0) return resolved;
    return shell(`source "$GITHUB_OUTPUT"\nBASE=$base KIND=$kind COMPARISON=${COMPARISON}\n${merge.run}`);
  };
  // #4208: GitHub still reports the old tip after main absorbed the lower layer.
  git("update-ref", "refs/remotes/origin/main", landed);
  const stale = run("main", planned, `main:${parent}`);
  assert.equal(stale.status, 0, stale.stdout + stale.stderr);
  assert.equal(git("rev-parse", "HEAD^1", "HEAD^2"), `${landed}\n${head}`);
  const pictures = macJobs().pictures.steps;
  for (const id of ["live", "base", "merge"])
    assert.deepEqual(pictures.find(s => s.id === id),
      JSON.parse(JSON.stringify(steps.find(s => s.id === id)).replaceAll("inputs.", "needs.plan.outputs.")));
  // A second runner arrives after main has advanced. It still merges the planned tip.
  assert.equal(run("main", landed, `main:${planned}`, repaired).status, 0);
  assert.equal(git("rev-parse", "HEAD^1", "HEAD^2"), `${repaired}\n${head}`);
  const changed = run("main", planned, `main:${planned}`);
  assert.equal(changed.status, 1);
  assert.match(changed.stdout, new RegExp(`comparison changed from main:${planned} to main:${parent}`));
  assert.equal(git("rev-parse", "HEAD"), head);
  git("update-ref", "refs/remotes/origin/main", repaired);
  const result = run("main", planned, `main:${planned}`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git("show", "HEAD:test"), "repaired");
  assert.equal(git("show", "HEAD:feature"), "upper layer");
  assert.equal(git("rev-parse", "HEAD^1", "HEAD^2"), `${repaired}\n${head}`);
  const outputs = readFileSync(path.join(dir, "outputs"), "utf8");
  assert.ok(outputs.includes(`merged=${git("rev-parse", "HEAD")}\n`));
  assert.ok(outputs.includes(`main=${repaired}\n`));
  assert.match(readFileSync(path.join(dir, "summary"), "utf8"), new RegExp(`${head} merged into main ${repaired}`));
  assert.equal(run("parent", planned, `parent:${parent}`).status, 0);
  assert.equal(run("parent", parent, `main:${parent}`).status, 1);
  assert.equal(run("missing", parent, `parent:${parent}`).status, 1);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(git("show", "HEAD:test"), "broken");
  git("update-ref", "refs/remotes/origin/main", conflict);
  const failed = run("main", conflict, `main:${planned}`);
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout.trim(), "::error::Merge the base into your branch to resolve the conflict.");
});

test("#3032 review 5: the run summary names the chosen Xcode", () => {
  assert.match(read(".github/workflows/mac-compile-pr-job.yml"), /echo "Toolchain: \$\(xcodebuild -version .*\(\$DEVELOPER_DIR\)" >> "\$GITHUB_STEP_SUMMARY"/);
});

test("#3032: the verdict comes right after the one build, whatever follows it", { skip: !HAVE_YAML }, () => {
  const jobs = macJobs();
  const steps = jobs.build.steps;
  assert.equal(steps.filter((s) => s.uses?.startsWith("actions/checkout@")).length, 1, "one checkout");
  const at = steps.findIndex((s) => s.name === "Build");
  assert.equal(steps[at].id, "build");
  assert.equal(steps[at].env.PHASE, "build");
  for (const step of steps.slice(at + 1)) {
    assert.match(String(step.if), /!cancelled\(\)/, `${step.name ?? step.uses}: runs after an earlier failure`);
    assert.match(String(step.if), /steps\.(build|captures|capture|keep)\.outcome/, step.name ?? step.uses);
  }
  assert.ok(jobs.pictures.steps.some((s) => s.name === CAPTURE_STEP));
  assert.equal(jobs.verdict.needs, undefined, "it starts beside the build, not after the job");
  const [publish] = jobs.verdict.steps;
  assert.match(publish.run, /select\(\.name == "Build" and \.status == "completed"\)/);
  assert.match(publish.run, /context=mac-compile/);
});

test("#4565: the build lane admits both jobs after a long wait, or neither on cancellation", { skip: !HAVE_YAML }, () => {
  const { mac, pictures, result } = parseWorkflowYaml(read(".github/workflows/mac-compile-pr.yml")).doc.jobs;
  const { build, verdict } = macJobs();
  assert.equal(mac.uses, "./.github/workflows/mac-compile-pr-job.yml");
  assert.equal(mac.concurrency.queue, "max");
  assert.equal(build.concurrency, undefined);
  assert.equal(verdict.concurrency, undefined);
  assert.equal(pictures.needs, "plan");
  assert.deepEqual(result.needs, ["plan", "mac"]);
  const budget = verdict["timeout-minutes"];
  const admission = budget + 1;
  const finish = admission + build["timeout-minutes"];
  assert.ok(finish < admission + budget, "the verdict clock starts at admission");
  const final = outcome => finalVerdict({ plan: { result: "success" }, mac: { result: outcome } },
    { plan: "success", mac: "success" });
  assert.equal(final("success").ok, true);
  assert.equal(final("cancelled").ok, false);
});

test("#4565: the verdict reads the current attempt, including old builds, and stops on cancellation or replacement", { skip: !HAVE_YAML }, t => {
  const dir = mkdtempSync(path.join(tmpdir(), "mac-verdict-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [publish] = macJobs().verdict.steps;
  const run = (job) => {
    writeFileSync(path.join(dir, "response"), JSON.stringify({ jobs: [job] }));
    return spawnSync("bash", ["-c", `
      curl() {
        [[ "$*" == *"/runs/7/attempts/2/jobs?per_page=100" ]] || exit 2
        cp response jobs.new
        echo 'etag: example' > headers
        echo 200
      }
      gh() { echo "$*" >&2; }
      sleep() { exit 3; }
      ${publish.run}`], { cwd: dir, encoding: "utf8", timeout: 3000, env: {
      PATH: process.env.PATH, SHA: "a".repeat(40), GH_TOKEN: "test", GITHUB_REPOSITORY: "o/r",
      GITHUB_API_URL: "https://api.github.com", GITHUB_SERVER_URL: "https://github.com", GITHUB_RUN_ID: "7", GITHUB_RUN_ATTEMPT: "2",
    } });
  };
  const built = { name: "Build", status: "completed", conclusion: "success" };
  for (const steps of [[built], [built, { name: CAPTURE_STEP, conclusion: "failure" }]]) {
    const result = run({ name: "mac / build", status: "in_progress", steps });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /state=success -f context=mac-compile/);
  }
  for (const conclusion of ["cancelled", "failure"]) {
    const result = run({ name: "mac / build", status: "completed", conclusion, steps: [] });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /no compile verdict/);
    assert.doesNotMatch(result.stderr, /context=mac-compile/);
  }
});

test("#3032: back in draft or closed cancels only this pull request's older runs that have not started", { skip: !HAVE_YAML }, () => {
  const doc = parseWorkflowYaml(read(".github/workflows/mac-compile-pr-withdraw.yml")).doc;
  assert.deepEqual(doc.permissions, {});
  assert.deepEqual(Object.keys(doc.jobs), ["cancel"]);
  assert.deepEqual(doc.jobs.cancel.permissions, { actions: "write" });
  assert.equal(doc.jobs.cancel.steps.length, 1);
  assert.equal(doc.jobs.cancel.steps[0].uses, undefined, "no repository code beside the token that may cancel");
  assert.match(doc.jobs.cancel.if, /!github\.event\.pull_request\.merged/);

  const dir = mkdtempSync(path.join(tmpdir(), "withdraw-"));
  // gh: "api <path> --jq <expr>" reads the fixture of that path; a POST is recorded.
  writeFileSync(path.join(dir, "gh"), `#!/bin/bash
if [ "$2" = -X ]; then echo "$4" >> "${dir}/posts"; exit 0; fi
case $2 in */pulls/*) f=pull;; */workflows/*) f=runs;; */jobs) f=jobs-$(basename "$(dirname "$2")");; esac
# FAIL_READ fails one read; "recheck" fails the second read of the pull request.
if [ "$f" = pull ] && [ -f "${dir}/seen" ] && [ "$FAIL_READ" = recheck ]; then exit 1; fi
if [ "$f" = pull ]; then touch "${dir}/seen"; fi
if [ "$f" = "$FAIL_READ" ]; then exit 1; fi
jq -r "$4" "${dir}/$f.json"
# What the pull request is after this read.
if [ "$f" = pull ] && [ -f "${dir}/then.json" ]; then mv "${dir}/then.json" "${dir}/pull.json"; fi
`, { mode: 0o755 });
  const put = (name, value) => writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(value));
  const at = "2026-12-24T14:00:00Z";
  const run = (id, over = {}) => ({ id, status: "queued", created_at: "2026-12-24T13:00:00Z", display_title: `mac pr #7 @ ${"a".repeat(40)}`, ...over });
  put("runs", { workflow_runs: [run(1), run(2, { status: "in_progress" }), run(3, { status: "in_progress" }), run(4, { status: "completed" }),
    run(5, { created_at: "2026-12-24T14:00:01Z" }), run(6, { display_title: `mac pr #70 @ ${"a".repeat(40)}` })] });
  put("jobs-1", { jobs: [{ name: "plan", status: "completed" }] });
  put("jobs-2", { jobs: [{ name: "plan", status: "completed" }, { name: "mac / build", status: "queued" }, { name: "mac / verdict", status: "in_progress" }] });
  put("jobs-3", { jobs: [{ name: "mac / build", status: "in_progress" }] });
  const cancelled = (pull, failRead = "") => {
    put("pull", pull);
    rmSync(path.join(dir, "posts"), { force: true });
    rmSync(path.join(dir, "seen"), { force: true });
    const r = spawnSync("bash", ["-c", doc.jobs.cancel.steps[0].run], { encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: "o/r", PR: "7", SHA: "a".repeat(40), AT: at, FAIL_READ: failRead } });
    if (failRead) assert.notEqual(r.status, 0, `a failed ${failRead} read ends the step red`);
    else assert.equal(r.status, 0, r.stdout + r.stderr);
    return existsSync(path.join(dir, "posts")) ? readFileSync(path.join(dir, "posts"), "utf8").trim().split("\n").map((p) => Number(p.split("/").at(-2))) : [];
  };
  assert.deepEqual(cancelled({ state: "open", draft: true, labels: [] }), [1, 2], "not started: in the lane, or waiting for a runner");
  assert.deepEqual(cancelled({ state: "closed", draft: false, labels: [{ name: "pictures" }] }), [1, 2]);
  assert.deepEqual(cancelled({ state: "open", draft: false, labels: [] }), [], "ready again keeps its runs");
  assert.deepEqual(cancelled({ state: "open", draft: true, labels: [{ name: "pictures" }] }), [], "pictures asked for on purpose stay");
  // #3032 review 6: merged is never withdrawn, and the state is read again directly before each cancel.
  assert.deepEqual(cancelled({ state: "closed", merged: true, draft: false, labels: [] }), []);
  put("then", { state: "open", draft: false, labels: [] });
  assert.deepEqual(cancelled({ state: "open", draft: true, labels: [] }), [], "ready again between the first read and the cancel");
  // #3389: what cannot be read is not "not due".
  for (const read of ["pull", "runs", "jobs-1", "recheck"]) {
    assert.deepEqual(cancelled({ state: "open", draft: true, labels: [] }, read), [], `nothing is cancelled after a failed ${read} read`);
  }
  rmSync(dir, { recursive: true, force: true });
});

test("#3053: the GUI classes run in the one Mac job and block; the result line says how many ran and were left out", { skip: !HAVE_YAML }, () => {
  const called = parseWorkflowYaml(read(".github/workflows/mac-compile-pr-job.yml")).doc;
  const steps = called.jobs.build.steps;
  const step = steps.find((s) => s.id === "gui");
  assert.match(step.run, /bash desktop\/native\/tools\/ci\/pr-gui-classes\.sh$/m);
  assert.equal(step["continue-on-error"], undefined, "a red GUI class blocks");
  assert.ok(!steps.some(s => s.id === "capture"));
  assert.match(step.run, /GUI_COMMIT="\$HEAD"/);
  const evidence = steps[steps.indexOf(step) + 1];
  assert.equal(evidence.uses, "actions/upload-artifact@v4");
  assert.match(evidence.if, /steps.gui.outcome == 'failure'/);
  for (const file of ["pr-gui/all.log", "app-integration-runner.log", "app-integration-crash-*.log", "app-integration-sample*.log"])
    assert.ok(evidence.with.path.includes(file), file);
  assert.equal(called.jobs.build.outputs.gui, "${{ steps.gui.outputs.line }}");
  // The app compiles the pins in, and the tests start this CLI: both are made before the build, and none may fail quietly.
  const at = (name) => steps.findIndex((s) => s.name === name);
  const pins = steps[at("Build the canonical cockpit editions and admission pins for Glance")], cli = steps[at("Build the actual public CLI")];
  assert.ok(at(pins.name) < at("Build") && at(cli.name) < at("Build"));
  const known = "${{ env.LEFT_OUT_RULE == 'true' }}";
  for (const s of [pins, cli]) assert.ok(s["continue-on-error"] === undefined && s.if === known);
  const train = parseWorkflowYaml(read(".github/workflows/desktop.yml")).doc.jobs["cockpit-spi-tests"].steps.find((s) => s.name === pins.name);
  assert.equal(pins.run, train.run, "the same step, no second generator");
  const made = cli.run.match(/-o "([^"]+)"/)[1];
  assert.ok(step.run.includes(`MODELPLAN_U11_TEST_CLI="${made}"`));
  // #3351: the headless leg gets both CLIs too, and its skips are judged by the same list.
  const journey = steps[at("Build the fixture-enabled reader journey engine")];
  const headless = steps.find((s) => s.name?.startsWith("App integration tests, headless leg"));
  assert.ok(at(journey.name) < at("Build") && journey["continue-on-error"] === undefined && journey.if === known);
  assert.match(journey.run, /-tags modelplan_reader_journey /);
  const go = steps.find((s) => s.uses?.startsWith("actions/setup-go@"));
  assert.equal(go.if, known);
  for (const s of steps.filter((s) => s.uses && steps.indexOf(s) < at("Build")))
    assert.match(s.uses, /^actions\/[a-z-]+@[0-9a-f]{40}$/, "what runs before the build is pinned by commit");

  // A head from before the rule: its own script lacks the option, and the job runs it as before. Both steps really run.
  const old = mkdtempSync(path.join(tmpdir(), "old-head-"));
  try {
    const ci = path.join(old, "desktop/native/tools/ci"), script = read("desktop/native/tools/ci/native_test_partition.py");
    mkdirSync(ci, { recursive: true });
    const option = /^ *p\.add_argument\("--left-out-ref".*\n/m;
    assert.match(script, option);
    writeFileSync(path.join(old, "swift"), `#!/bin/bash\necho "swift CLI=$MODELPLAN_U11_TEST_CLI JOURNEY=$MODELPLAN_READER_JOURNEY_CLI"\n`, { mode: 0o755 });
    const sh = (run, env) => {
      const r = spawnSync("/bin/bash", ["-eo", "pipefail", "-c", run], { cwd: old, encoding: "utf8",
        env: { PATH: `${old}:${process.env.PATH}`, RUNNER_TEMP: old, GITHUB_WORKSPACE: old, HEADLESS_SCRATCH: "s", GITHUB_ENV: path.join(old, "env"), CALLS: path.join(old, "calls"), ...env } });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      return r.stdout;
    };
    for (const [text, rule] of [[script, "true"], [script.replace(option, ""), "false"]]) {
      writeFileSync(path.join(ci, "native_test_partition.py"), text);
      writeFileSync(path.join(old, "env"), "");
      const said = sh(steps[at("Does this head know the rule of 3053")].run, {});
      assert.equal(readFileSync(path.join(old, "env"), "utf8"), `LEFT_OUT_RULE=${rule}\n`);
      assert.equal(said.includes("::notice title=mac pr::merge main to get the rule of #3053"), rule === "false");
      // The headless step with a recorder in place of the script: what it hands to verify and to the tests.
      writeFileSync(path.join(ci, "native_test_partition.py"), `import os, sys\nopen(os.environ["CALLS"], "a").write(" ".join(sys.argv[1:]) + "\\n")\nif "--args" in sys.argv: open(sys.argv[sys.argv.index("--args") + 1], "w").write("--filter\\nx\\n")\n`);
      writeFileSync(path.join(old, "calls"), "");
      const main = "a".repeat(40);
      assert.equal(headless.env.ROCKET_FROZEN_BASE_REF, "${{ steps.merge.outputs.main }}");
      const ran = sh(headless.run, { LEFT_OUT_RULE: rule, ROCKET_FROZEN_BASE_REF: main });
      const verify = readFileSync(path.join(old, "calls"), "utf8").trim().split("\n").at(-1);
      assert.equal(verify.startsWith(`verify --left-out-ref ${main} --static `), rule === "true", verify);
      assert.equal(verify.startsWith("verify --static "), rule === "false", verify);
      assert.match(ran, rule === "true" ? new RegExp(`CLI=${old}/u11-cli JOURNEY=${old}/modelplan-reader-journey`) : /CLI= JOURNEY=$/m);
      const gui = step.run.split("\n").find((line) => line.includes("MODELPLAN_U11_TEST_CLI"));
      assert.equal(sh(`${gui}\necho "$MODELPLAN_U11_TEST_CLI"`, { LEFT_OUT_RULE: rule }).trim(), rule === "true" ? `${old}/u11-cli` : "");
    }
  } finally { rmSync(old, { recursive: true, force: true }); }

  // An unreadable recorded merge still asks for the whole share.
  const dir = mkdtempSync(path.join(tmpdir(), "gui-step-"));
  const bin = (name, body) => writeFileSync(path.join(dir, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  bin("bash", `echo "BASE=$BASE HEAD=$HEAD SCRATCH=$SCRATCH TOKEN=$GH_TOKEN"`);
  assert.equal(step.env.BASE, "${{ steps.base.outputs.base }}");
  assert.equal(step.env.HEAD, "${{ steps.merge.outputs.merged }}");
  assert.equal(step.env.ROCKET_FROZEN_BASE_REF, "${{ steps.merge.outputs.main }}");
  const base = (git) => {
    bin("git", git);
    const r = spawnSync("/bin/bash", ["-eo", "pipefail", "-c", step.run], { encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}`, BASE: sha, HEAD: merged, HEADLESS_SCRATCH: "h" } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const sha = "a".repeat(40);
  const merged = "b".repeat(40);
  assert.equal(base(`test "$*" = "cat-file -e ${merged}^{commit}"`), `BASE=${sha} HEAD=${merged} SCRATCH=h TOKEN=`);
  assert.equal(base("exit 1"), `BASE= HEAD=${merged} SCRATCH=h TOKEN=`);

  const say = parseWorkflowYaml(read(".github/workflows/mac-compile-pr.yml")).doc.jobs.result.steps.at(-1);
  assert.equal(say.env.GUI, "${{ needs.mac.outputs.gui }}");
  const result = (MAC, GUI) => spawnSync("/bin/bash", ["-eo", "pipefail", "-c", say.run], { encoding: "utf8", env: { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: path.join(dir, "summary"), MAC, GUI } });
  assert.match(result("success", "GUI classes: 3 ran, 167 left out").stdout, /::notice title=mac pr result::GUI classes: 3 ran, 167 left out/);
  assert.equal(result("success", "").status, 1, "green without the line is not a pass");
  assert.equal(result("failure", "").status, 0, "the verdict step above is already red");
  assert.match(result("skipped", "").stdout, /no Mac job in this run/);
  rmSync(dir, { recursive: true, force: true });
});

// #4305: #3891 at 6e64375f was built against main:765aee0e. #4266, which it contains, landed at 17:08:25Z while that build
// still ran, and its merge base moved to 4f0759ce. The SHAs, run ids, jobs and times are the recorded ones.
const MOVED = (() => {
  const repo = "modelplan/modelplan", sha = "6e64375f271887002e0150b0812695ec2cf1b9b3";
  const before = "fc81ecc6fb3538f4dd162f37da7d98f771681cb8";
  const oldBase = "765aee0eeedb6608d97023d4bcd854b10dd45d1c", newBase = "4f0759ce23c0aec004f6a55cd09443a8b7084fe5";
  const pushedAt = Date.parse("2026-12-30T17:08:25Z");
  const run = (id, over = {}) => ({ id, run_attempt: 1, status: "completed", conclusion: "success", head_sha: sha,
    head_repository: { full_name: repo }, path: ".github/workflows/mac-compile-pr.yml", display_title: `mac pr #3891 @ ${sha}`, ...over });
  const going = (id, over = {}) => run(id, { status: "in_progress", conclusion: null, ...over });
  const plan = (started_at, over = {}) => ({ name: "plan", run_attempt: 1, status: "completed", conclusion: "success", started_at, ...over });
  const build = (base, over = {}) => ({ name: "mac / build", run_attempt: 1, status: "completed", conclusion: "success",
    steps: [{ name: `Mac comparison base main:${base}`, status: "completed", conclusion: "success" }], ...over });
  const building = (base) => build(base, { status: "in_progress", conclusion: null });
  const pr = (over = {}) => ({ number: 3891, state: "open", draft: false, body: "", labels: [],
    head: { sha, ref: "codex/right-click-menus", repo: { full_name: repo } }, base: { ref: "main" }, ...over });
  const paths = ["desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/CockpitContextMenu.swift"];
  const replay = async ({ pulls = [pr()], live, runs, changed = paths, was = oldBase, refuse = [] }) => {
    const calls = [], posts = [], logs = [];
    const gh = {
      all: async (url) => {
        calls.push(url);
        if (url === "/pulls?state=open&base=main") return pulls;
        return runs.find(([r]) => url === `/actions/runs/${r.id}/jobs?filter=all`)[1];
      },
      get: async (url) => {
        calls.push(url);
        const one = /^\/pulls\/(\d+)$/.exec(url);
        if (one) return live ?? pulls.find((p) => p.number === Number(one[1]));
        assert.equal(url, `/actions/workflows/mac-compile-pr.yml/runs?head_sha=${sha}&per_page=100`);
        return { workflow_runs: runs.map(([r]) => r) };
      },
      post: async (url, body) => {
        if (refuse.includes(Number(body.inputs.pr))) throw new Error("HTTP 422\nno such ref");
        posts.push([url, body]);
      },
    };
    const repoGit = {
      base: (main) => (main === "origin/main" ? newBase : was),
      changed: (base, head) => { assert.deepEqual([base, head], [newBase, sha]); return changed; },
    };
    const work = startMovedBases({ gh, repo, before, pushedAt, repoGit, registry, log: (line) => logs.push(line) });
    return { work, calls, posts, logs };
  };
  const started = async (over) => {
    const r = await replay(over);
    await r.work;
    return r.posts;
  };
  return { repo, sha, oldBase, newBase, pushedAt, run, going, plan, build, building, pr, replay, started };
})();

test("#4305 replay: #3891 gets one start after #4266 landed", async () => {
  const { sha, oldBase, run, going, plan, build, building, pr, started } = MOVED;
  const one = [["/actions/workflows/mac-compile-pr.yml/dispatches", { ref: pr().head.ref, inputs: { pr: "3891", sha } }]];
  // As it was at 17:08: the build of the old base was running.
  assert.deepEqual(await started({ runs: [[going(52791742927), [plan("2026-12-30T17:00:58Z"), building(oldBase)]]] }), one);
  // And as it was at 18:50: it had ended green, and the gate waited.
  assert.deepEqual(await started({ runs: [[run(52791742927), [plan("2026-12-30T17:00:58Z"), build(oldBase)]]] }), one);
  // A run that planned before the landing and still waits for its lane read the old main.
  assert.deepEqual(await started({ runs: [[going(52791742927), [plan("2026-12-30T17:00:58Z")]]] }), one);
  const label = going(2, { event: "pull_request", status: "queued" });
  const old = [run(1), [plan("2026-12-30T17:00:58Z"), build(oldBase)]];
  assert.deepEqual(await started({ runs: [[label, []], old] }), one, "an unrelated label can skip the plan");
  assert.deepEqual(await started({ runs: [[label, [plan(null, { status: "queued", conclusion: null })]], old] }), one);
  assert.deepEqual(await started({ runs: [
    [run(2, { conclusion: "failure" }), [plan("2026-12-30T17:09:00Z", { conclusion: "failure" })]],
    [run(1), [plan("2026-12-30T17:00:58Z"), build(oldBase)]]] }), one, "a run that built nothing covers nothing");
});

test("#4305: no second start for a run that exists or is running on the current base", async () => {
  const { oldBase, newBase, run, going, plan, build, building, started } = MOVED;
  const old = [run(52791742927), [plan("2026-12-30T17:00:58Z"), build(oldBase)]];
  const none = async (jobs, over, why) => assert.deepEqual(await started({ runs: [[over, jobs], old] }), [], why);
  await none([plan("2026-12-30T19:38:43Z"), build(newBase)], run(52824844872), "it exists");
  await none([plan("2026-12-30T19:38:43Z"), build(newBase, { conclusion: "failure" })], run(2, { conclusion: "failure" }), "it failed: that is its result");
  await none([plan("2026-12-30T17:09:00Z"), building(newBase)], going(2), "it builds");
  await none([plan("2026-12-30T17:08:40Z")], going(2), "planned after the landing, waiting for its lane");
  // The base did not move with this landing: nothing is read about the pull request.
  const still = await MOVED.replay({ runs: [old], was: newBase });
  await still.work;
  assert.deepEqual([still.posts, still.calls], [[], ["/pulls?state=open&base=main"]]);
});

test("#4305: only a ready pull request of this repository that needs a Mac and was built at this head is started", async () => {
  const { oldBase, run, plan, build, pr, started, replay } = MOVED;
  const runs = [[run(1), [plan("2026-12-30T17:00:58Z"), build(oldBase)]]];
  assert.deepEqual(await started({ runs, pulls: [pr({ draft: true })] }), []);
  assert.deepEqual(await started({ runs, pulls: [pr({ head: { ...pr().head, repo: { full_name: "fork/x" } } })] }), []);
  assert.deepEqual(await started({ runs, changed: ["desktop/cockpit/src/calendar-data.ts"] }), []);
  assert.deepEqual(await started({ runs: [] }), [], "a head that never had a run");
  for (const over of [{ draft: true }, { state: "closed" }, { head: { ...pr().head, sha: "a".repeat(40) } }, { base: { ref: "other" } }])
    assert.deepEqual(await started({ runs, live: pr(over) }), [], "changed since the list was read");
  // One refused start does not hide the others, and the job ends red.
  const two = await replay({ runs: [[run(1, { display_title: `mac pr #3891 @ ${MOVED.sha}` }), runs[0][1]],
    [run(2, { display_title: `mac pr #4193 @ ${MOVED.sha}` }), runs[0][1]]], pulls: [pr(), pr({ number: 4193 })], refuse: [3891] });
  await assert.rejects(two.work, /not checked or not started: #3891; re-run/);
  assert.deepEqual(two.posts.map(([, body]) => body.inputs.pr), ["4193"]);
  assert.ok(two.logs.some((line) => line === "::warning title=mac pr moved base::#3891: HTTP 422 no such ref"));
});

test("#4305 replay: a queued re-run of the failed build keeps the old plan, so the landing starts one fresh run", async () => {
  const { oldBase, newBase, run, going, plan, build, started } = MOVED;
  // rerun-once.mjs re-runs the failed jobs only: the new attempt holds no plan, and the build takes attempt 1's base.
  const miss = build(oldBase, { conclusion: "failure", steps: [] });
  const queued = build(oldBase, { run_attempt: 2, status: "queued", conclusion: null, steps: [] });
  const retry = [going(52791742927, { run_attempt: 2, status: "queued" }), [plan("2026-12-30T17:00:58Z"), miss, queued]];
  const one = await started({ runs: [retry] });
  assert.deepEqual(one.map(([, body]) => body.inputs.pr), ["3891"]);
  assert.deepEqual(await started({ runs: [[going(52824844872), [plan("2026-12-30T17:09:00Z")]], retry] }), [], "once: the next push finds the started plan");
  // The new attempt's jobs may not be listed yet: the plan it keeps is still the old one.
  assert.equal((await started({ runs: [[retry[0], [plan("2026-12-30T17:00:58Z"), miss]]] })).length, 1);
  // The same re-run of a plan made after the landing builds the current base.
  assert.deepEqual(await started({ runs: [[retry[0], [plan("2026-12-30T17:09:00Z"), build(newBase, { conclusion: "failure", steps: [] }), queued]]] }), []);
});

test("#4305: a re-run is judged by its own attempt, and a skipped plan is no run", () => {
  const { oldBase, newBase, going, plan, build, pushedAt } = MOVED;
  const covers = (jobs, over) => buildsFor(going(1, over), jobs, `main:${newBase}`, pushedAt);
  const again = plan("2026-12-30T17:09:00Z", { run_attempt: 2, status: "queued", conclusion: null });
  assert.equal(covers([plan("2026-12-30T17:00:58Z"), build(oldBase), again], { run_attempt: 2 }), false);
  assert.equal(covers([], { status: "pending" }), false);
  assert.equal(covers([plan("2026-12-30T17:09:00Z", { conclusion: "skipped" })]), false);
});

test("#4305: the landing of a contained pull request moves the merge base in Git, another landing does not", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "moved-base-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
  const commit = (name) => { writeFileSync(path.join(dir, name), name); git("add", "."); git("commit", "-qm", name); return git("rev-parse", "HEAD"); };
  git("init", "-q", "-b", "main");
  const start = commit("start");
  git("checkout", "-qb", "parent");
  const parent = commit("parent");
  git("checkout", "-qb", "child");
  const child = commit("child");
  git("checkout", "-q", "main");
  const other = commit("other");
  git("merge", "-q", "--no-ff", "-m", "land parent", "parent");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const repoGit = checkoutGit(dir);
  assert.equal(repoGit.base(start, child), start);
  assert.equal(repoGit.base(other, child), start, "a landing that the head does not contain leaves the base");
  assert.equal(repoGit.base("origin/main", child), parent);
  assert.deepEqual(repoGit.changed(parent, child), ["child"]);
});

test("#4305: each push to main starts it, from main's copy, one at a time", { skip: !HAVE_YAML }, () => {
  const doc = parseWorkflowYaml(read(".github/workflows/mac-pr-moved-base.yml")).doc;
  assert.deepEqual(doc.on, { push: { branches: ["main"] } });
  assert.deepEqual(doc.permissions, {});
  assert.deepEqual(doc.concurrency, { group: "mac-pr-moved-base", queue: "max", "cancel-in-progress": false });
  assert.deepEqual(Object.keys(doc.jobs), ["start"]);
  assert.deepEqual(doc.jobs.start.permissions, { contents: "read", "pull-requests": "read", actions: "write" });
  const [checkout, , run] = doc.jobs.start.steps;
  assert.deepEqual([checkout.with.ref, checkout.with["fetch-depth"], checkout.with["persist-credentials"]], ["main", 0, false]);
  assert.equal(run.env.BEFORE, "${{ github.event.before }}");
  assert.equal(run.run, "node scripts/mac-pr-moved-base.mjs");
  // What it starts takes a start by hand with these inputs.
  const inputs = parseWorkflowYaml(read(".github/workflows/mac-compile-pr.yml")).doc.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs).filter((name) => inputs[name].required), ["pr", "sha"]);
});
