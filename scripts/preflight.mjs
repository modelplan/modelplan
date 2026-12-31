// SPDX-License-Identifier: MIT
// Local push preflight (D481): the quick look before a push. It runs only the cheap checks that matter for the diff against
// origin/main, with bounded Node test concurrency. Only a complete pass writes a stamp.
//   node scripts/preflight.mjs [--strict] [--all-webkit] [--pr-body <file>] [--te-proto-diff[=strict]]
// Also the pr-format step (D664): the PR-body checks (check-pr-body rules, the Visual-change line) on a draft body when one exists, and
// third-party notices (python3 scripts/third-party-notices.py) whenever its inputs change. The notices step runs with GOPROXY=off so it
// A selected script test that the repo-checks `checks` job runs in full for the change is left to that job (#3450).
// never downloads modules; if go cannot resolve them from the local cache the step is a recorded SKIP and prevents a stamp.
// Selected by the diff alone: skill copies, GUI-map script tests, and up to 3 WebKit specs that changed, import a changed
// module or exercise a changed page. "CI will run" names the remaining specs. Missing WebKit prevents a stamp. A change under desktop/, schema/ or testdata/ runs the whole cockpit unit suite. The PR-body check runs main's gate code and tables.
// Every affected reader route has its registered inputs checked. Reader route contracts run locally only for routes whose own files changed (reader, fixtures, own test), up to 3; contracts
// affected through shared files, and routes past the cap, are counted in a "CI will run" note (ci.yml runs every affected one).
// Go runs -short tests for changed packages and vets those packages plus importers (all packages for a module change).
// Cheap repository checks CI runs, each selected by its inputs (#2872): the provider literal inventory (needs go), the native test
// partition check (python3), the workflow policy tests (PyYAML) and the label rules. A missing tool is a recorded SKIP and prevents a stamp.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// A gate can throw while loading a working-tree registry. Invalidate the old
// receipt before loading any repository modules, only when invoked as a CLI.
const cli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const startup = cli ? prepareRun() : null;
const { findRouteContracts, replayPassed, routeContracts } = await import("./merge-gates/route-contracts.mjs");
const { portTouch, referenceGroups } = await import("./merge-gates/rules.mjs");
const { parseVisualChange, visualPathsChanged } = await import("./merge-gates/visual.mjs");
const { missingDeclaration, parseDeclaration, readCaptures, SCENE_DIR } = await import("./design-captures-plan.mjs");
const { client } = await import("./merge-gates/github.mjs");
const { isAncestor } = await import("./merge-gates/git.mjs");
const { copyTest, selectsCopyTest } = await import("./desktop-surface-copy.mjs");
const { controllers } = await import("./controller-size.mjs");
const { isTarget } = await import("./approved-target.mjs");

export const STAMP_HEADER = "preflight v1";
const COCKPIT_UNIT = "desktop/tests/cockpit/unit/";
const LANGUAGE_AUDIT = `${COCKPIT_UNIT}host-strings.test.mjs`;
const BROWSER = "desktop/tests/cockpit/browser/";
// Many cockpit unit tests read files outside desktop/cockpit (#2933), so any change here runs all of them.
const COCKPIT_SUITE_INPUTS = /^(desktop|schema|testdata)\//;
export const WEBKIT_CAP = 3;
export const NODE_TEST_CONCURRENCY = 4;
export const ROUTE_CAP = 3;
const SKILL_PATHS = ["skills/model-plan/", "claude-code/skills/", "codex/skills/", "scripts/package-skill.mjs"];
const GUI_MAP_PATHS = [/^desktop\/native\/.*\.swift$/, /^desktop\/native\/tools\/ci\/gui-test-map\.json$/, /^scripts\/merge-gates\//];
const GENERIC_NAMES = new Set(["index.html", "main.ts", "package.json"]);
// Inputs of scripts/third-party-notices.py; the same list repo-checks.yml scopes its notices step by.
export const NOTICE_INPUTS = /^(desktop|cli|clients|LICENSES)\/|^go\.work(\.sum)?$|(^|\/)Package\.(swift|resolved)$|^\.github\/workflows\/(release|repo-checks)\.yml$|^scripts\/third-party-notices\.py$|^scripts\/tests\/test_third_party_notices\.py$/;
// The same scripts repo-checks.yml (provider literals, workflow policy), ci.yml (label rules) and desktop.yml (partition) run.
const PROVIDER_LITERAL_TEST = `${COCKPIT_UNIT}provider-literal-baseline.test.mjs`;
const PARTITION_SCRIPT = "desktop/native/tools/ci/native_test_partition.py";
const WORKFLOW_TEST = "scripts/tests/workflow-policy.test.mjs";
const LABEL_TEST = "scripts/tests/lbl-coverage.test.mjs";
const SWIFT_TEXTS = "scripts/swift-texts.mjs";
const OWN_STEP_TESTS = [WORKFLOW_TEST, LABEL_TEST]; // the script-test selections leave these to their own steps
// Inputs of the scanner, the engine inventory and the workflow that runs the check.
const PROVIDER_LITERAL_INPUTS = /^desktop\/cockpit\/src\/|^desktop\/native\/.*\.swift$|^cli\/(internal\/(?!.*testdata\/)|cmd\/provider-inventory\/|go\.(mod|sum)$)|^desktop\/tests\/cockpit\/unit\/provider-(id-inventory\.json|literal-baseline\.test\.mjs)$|^\.github\/workflows\/repo-checks\.yml$/;
const PARTITION_INPUTS = /^desktop\/native\/(.*\.swift$|tools\/ci\/((native-test-partition|gui-left-out|gui-unstable)\.json|native_test_partition\.py)$)|^desktop\/tests\/cockpit\/rocket-frozen\.json$/;
const WORKFLOW_INPUTS = /^docs\/install-beta\.md$|^\.github\/(workflows|actions)\/|^scripts\/(workflow-policy\.mjs|step-timeout-baseline\.json|tests\/workflow-policy\.test\.mjs|mac-compile\/|train\/|pr-review\/sol\.mjs)/;
const LABEL_INPUTS = /^desktop\/native\/.*\.swift$|^desktop\/cockpit\/src\/.*\.ts$|^scripts\/tests\/lbl-coverage\.test\.mjs$/;
const SWIFT_TEXTS_INPUTS = /^desktop\/native\/.*\.swift$|^scripts\/swift-texts\.mjs$|^\.github\/workflows\/repo-checks\.yml$/;
const stem = (p) => basename(p).replace(/\.(test\.)?[^.]+$/, "");

// Which WebKit specs relate to the changed files, best first. Score 4: quota state coverage. 3: the spec itself changed. 2: it imports a changed
// module (or a file below a changed directory). 1: it names a changed file (e.g. cockpit.css, a string-table file) in its
// text, or shares its stem with a changed cockpit file. Returns [{spec, score}] sorted by score, then path.
// The notices script reports a failed `go list` as "notice check failed: Command '['go', ...". With GOPROXY=off that is a missing module cache, not a notice problem.
export const NOTICE_GO_FAILURE = /notice check failed: Command '\['go',/;
export const NOTICE_CACHE_SKIP = "pr-format: third-party notices: Go module cache missing; CI runs this check";
// A failed run step whose output matches c.skipWhen is a SKIP (returns c.skipNote); any other failure stays a failure (null).
export function stepSkip(c, output) {
  return c.skipWhen && c.skipWhen.test(output) ? (c.skipNote ?? c.name) : null;
}

export function relatedWebkitSpecs(changed, browserSpecs) {
  const changedSet = new Set(changed);
  const watched = changed.filter((f) => /^desktop\/cockpit\/(src|web|study|shared)\//.test(f));
  const mentionable = watched.map((f) => basename(f)).filter((n) => n.length >= 8 && !GENERIC_NAMES.has(n));
  // Page state specs exercise the rendered UI through Playwright, without importing its implementation.
  // The quota table covers both the Deck page and its wording, including the five-hour heading.
  const pages = new Set(watched.filter((f) => /^desktop\/cockpit\/src\/(skins\/te\/|strings\/te\/)/.test(f)).map(stem));
  const quotaPage = [...pages].some((page) => page === "quota" || page.startsWith("quota-"));
  const out = [];
  for (const [spec, text] of Object.entries(browserSpecs)) {
    let score = 0;
    if (quotaPage && spec === `${BROWSER}quota-states.spec.mjs`) score = 4;
    else if (changedSet.has(spec)) score = 3;
    else {
      const imports = importedPaths(spec, text).flatMap((p) => [p, ...changed.filter((c) => c.startsWith(`${p}/`))]);
      const page = stem(spec).replace(/\.spec$/, "").replace(/-states$/, "");
      const pageSpec = pages.has(page) || (page.startsWith("te-") && pages.has(page.slice(3)));
      if (imports.some((p) => changedSet.has(p)) || pageSpec) score = 2;
      else if (mentionable.some((n) => text.includes(n)) || watched.some((c) => stem(c) === stem(spec).replace(/\.spec$/, ""))) score = 1;
    }
    if (score) out.push({ spec, score });
  }
  return out.sort((a, b) => b.score - a.score || a.spec.localeCompare(b.spec));
}

// Relative module paths a test file mentions: import/export-from, dynamic import and new URL('...', import.meta.url).
export function importedPaths(testPath, text) {
  const found = new Set();
  const re = /(?:from\s*|import\s*\(?\s*|new\s+URL\(\s*)['"`](\.{1,2}\/[^'"`]+)['"`]/g;
  for (const m of text.matchAll(re)) {
    const p = posix.normalize(posix.join(posix.dirname(testPath), m[1]));
    found.add(p);
    // The cockpit compiles to <cockpit>/.tmp/compiled/<src path>.js (tsconfig rootDir "."): map back to the TypeScript source.
    const c = p.match(/^(.*?)\/\.tmp\/compiled\/(.+)\.js$/);
    if (c) found.add(`${c[1]}/${c[2]}.ts`);
  }
  return [...found];
}

// Local go test runs -short (the fsync-heavy tests skip themselves; CI's full Check runs without -short) with a per-package
// timeout, so one slow package fails by name instead of consuming the whole step. The step itself gets room for many packages.
export const GO_TEST_FLAGS = ["-short", "-timeout", "600s"];
export const GO_STEP_TIMEOUT_MS = 3600000;

// The changed Go directories plus every directory that imports one of them, directly or through other packages (closure over
// goImporters {dir: [imported dirs]}). Deleted directories stay in the result; the caller drops those that no longer exist.
export function goAffectedDirs(changedDirs, goImporters = {}) {
  const affected = new Set(changedDirs);
  for (let grew = true; grew;) {
    grew = false;
    for (const [dir, imps] of Object.entries(goImporters)) {
      if (!affected.has(dir) && imps.some((i) => affected.has(i))) { affected.add(dir); grew = true; }
    }
  }
  return [...affected];
}

// Per-package result lines of a go test run ("ok  pkg 12.3s", "FAIL pkg 600.0s", timeouts), for the preflight log.
export function goPackageLines(output, json = false) {
  const lines = [];
  for (const line of output.split("\n")) {
    if (json && line.startsWith("{")) {
      // The quota run uses -json. Its failure can be far above the log tail.
      try {
        const event = JSON.parse(line);
        if (event.Action === "fail" && event.Test) lines.push(`--- FAIL: ${event.Test}`);
      } catch {
        // A failed command can end with a partial event. Keep its diagnostic.
        lines.push(line);
      }
    } else if (/^(ok|FAIL|\?)\s|^--- FAIL|panic: test timed out after/.test(line)) {
      lines.push(line.trimEnd());
    }
  }
  return lines;
}

// A file that selects every route contract is shared; any other selecting file is a route's own reader, fixture or test.
// run: up to ROUTE_CAP routes with a changed own file, in registry order. ci: how many other affected routes are left to CI.
export function localRouteContracts(changed) {
  const own = new Set(changed.map((file) => findRouteContracts([file]))
    .filter((routes) => routes.length < routeContracts.length).flat().map(({ id }) => id));
  const run = routeContracts.filter(({ id }) => own.has(id)).slice(0, ROUTE_CAP);
  return { run, ci: findRouteContracts(changed).length - run.length };
}

// The go test steps route-contracts.mjs runs for one route; mustPass names the test that has to report a pass.
function routeContractChecks({ id, test }) {
  // ZCode routes also replay the differential pilot.
  const names = id.startsWith("zcode.") ? [test.name, "TestD702ZCodeDifferential"] : [test.name];
  return names.map((name) => {
    const parts = [name, test.subtest].filter(Boolean);
    const selector = parts.map((part) => `^${part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`).join("/");
    return { name: `reader route contract ${id}`, kind: "run", cmd: "go", args: ["test", "-json", "-count=1", "-run", selector, test.package],
      cwd: "cli", timeoutMs: GO_STEP_TIMEOUT_MS, mustPass: parts.join("/") };
  });
}

// The script tests the `checks` job of repo-checks.yml runs in full for this change, read from that job's commands (#3450). A
// step is certain only without a condition or with these: not cancelled; no reuse (reuse needs a passed full run of the same
// head and base); process-tests, when a changed file matches the job's own scope pattern. Anything else, a command with other
// arguments, a nested line or continue-on-error leaves the test to preflight.
export function checksCovered(workflow, changed) {
  const job = workflow.split(/^  checks:\n/m)[1]?.split(/^  [\w-]+:\n/m)[0] ?? "";
  const scope = /grep -qzE '([^']+)' "\$changed"/.exec(job)?.[1];
  const holds = ["!cancelled()", "steps.proof.outputs.reuse != 'true'"];
  if (scope && changed.some((f) => new RegExp(scope).test(f))) holds.push("steps.scope.outputs.process-tests != 'false'");
  const covered = new Set();
  for (const step of job.split(/^ {6}- /m).slice(1)) {
    const condition = /^(?: {8})?if: (.*)$/m.exec(step)?.[1].replace(/^\$\{\{ (.*) \}\}$/, "$1");
    if (condition && !condition.split(" && ").every((part) => holds.includes(part))) continue;
    if (/^(?: {8})?continue-on-error:/m.test(step)) continue;
    // A one-line run, or the outermost lines of a run block; && chains fail the job like separate lines do.
    for (const [, line] of step.matchAll(/^(?: {8}run: | {10}(?! ))(.+)$/gm)) {
      for (const command of line.split(" && ")) {
        const files = /^node --test((?: scripts\/[\w./-]+\.test\.mjs)+)$/.exec(command)?.[1];
        for (const file of files?.trim().split(" ") ?? []) covered.add(file);
      }
    }
  }
  return covered;
}

// Pure selection. input: changed (repo-relative paths), cockpitTests [unit test paths],
// scriptTests {path: file text}, goAvailable. Returns [{name, kind: "run"|"note", cmd?, args?, cwd?, note?}].
export function selectChecks({ changed, cockpitTests = [], scriptTests = {}, goAvailable = false, pythonAvailable = true, yamlAvailable = true, cockpitDepsInstalled = true, goExistingDirs = null, goImporters = {}, browserSpecs = {}, rocketSpecs = [], webkitAvailable = true, allWebkit = false, teProtoDiff = false, teProtoDiffOut = null, base = null, bodyFile = null, repoChecks = "" }) {
  const checks = [
    { name: "source policy", kind: "run", cmd: "node", args: ["scripts/check-source-policy.mjs"] },
    { name: "changelog fragments", kind: "run", cmd: "node", args: ["scripts/changelog.mjs", "--check"] },
  ];
  const changedSet = new Set(changed);
  // Match the hosted clock for time-of-day assertions. Individual tests can set their own zone.
  const nodeTest = (name, files, env = {}) => files.length && checks.push({
    name, kind: "run", cmd: "node", args: ["--test", ...files], env: { TZ: "UTC", ...env },
  });
  const cockpitSuite = changed.some((f) => COCKPIT_SUITE_INPUTS.test(f));
  if (controllers.some((path) => changedSet.has(path))) {
    nodeTest("controller size", ["scripts/tests/controller-size.test.mjs"], base ? { CONTROLLER_SIZE_BASE: base } : {});
  }
  if (changed.some(isTarget)) {
    checks.push({
      name: "approved target", kind: "run", cmd: "node",
      args: ["scripts/approved-target.mjs", "--preflight", base, "HEAD", ...(bodyFile ? [bodyFile] : [])],
      skipStatus: 2,
    });
  }
  const providerInSuite = cockpitSuite && cockpitTests.includes(PROVIDER_LITERAL_TEST);

  if (cockpitSuite) {
    // Unit tests import the compiled output; rebuild it from this commit's TypeScript (what `npm test` does) so a missing
    // build cannot fail and a stale ignored build cannot pass.
    const cockpit = "desktop/cockpit";
    if (!cockpitDepsInstalled) checks.push({ name: "cockpit dependencies", kind: "run", cmd: "npm", args: ["ci", "--ignore-scripts"], cwd: cockpit });
    checks.push({ name: "cockpit wire check", kind: "run", cmd: "node", args: ["generate-wire.mjs", "--check"], cwd: cockpit });
    checks.push({ name: "cockpit livery check", kind: "run", cmd: "node", args: ["sync-livery.mjs", "--check"], cwd: cockpit });
    checks.push({ name: "cockpit compile", kind: "run", cmd: "node", args: ["node_modules/typescript/bin/tsc"], cwd: cockpit, clean: `${cockpit}/.tmp/compiled` });
    checks.push({ name: "cockpit language audit", kind: "run", cmd: "node", args: ["--test", LANGUAGE_AUDIT] });
    nodeTest("cockpit unit tests (whole suite)", cockpitTests.filter((t) => t !== LANGUAGE_AUDIT).sort(), {
      ...(base ? { PROVIDER_LITERAL_BASE: base } : {}),
      ...(providerInSuite && goAvailable ? { PROVIDER_LITERAL_CHECK_INVENTORY: "1" } : {}),
    });
  }
  if (changed.some((f) => f.startsWith("desktop/native/") || f.startsWith("desktop/cockpit/study/rocket-r1/strings/") || f.startsWith("desktop/cockpit/shared/runtime/strings/") || f.startsWith("scripts/check-i18n-pairs") || f === "scripts/i18n-pairs-allow.json")) {
    checks.push({ name: "i18n pairs", kind: "run", cmd: "node", args: ["scripts/check-i18n-pairs.mjs"] });
  }
  if (changed.some((f) => NOTICE_INPUTS.test(f))) {
    // pr-format (D664): the third-party notices check repo-checks runs; it reads Go module metadata, so it needs go.
    if (goAvailable && pythonAvailable) checks.push({ name: "pr-format: third-party notices", kind: "run", cmd: "python3", args: ["scripts/third-party-notices.py"], env: { GOPROXY: "off" }, skipWhen: NOTICE_GO_FAILURE, skipNote: NOTICE_CACHE_SKIP });
    else checks.push({ name: "pr-format: third-party notices", kind: "note", skipped: true, note: "files covered by third-party notices changed; scripts/third-party-notices.py needs go and python3 (not both on PATH), so CI will run it" });
  }
  if (changed.some((f) => SKILL_PATHS.some((p) => f.startsWith(p)))) {
    checks.push({ name: "skill copies", kind: "run", cmd: "node", args: ["scripts/package-skill.mjs", "--check"] });
  }
  const covered = checksCovered(repoChecks, changed);
  const runsHere = (t) => !OWN_STEP_TESTS.includes(t) && !covered.has(t);
  let scriptRelated = [];
  if (changed.some((f) => f.startsWith("scripts/") || f.startsWith(".github/"))) {
    const names = changed.filter((f) => f.startsWith("scripts/") || f.startsWith(".github/")).map((f) => basename(f));
    scriptRelated = Object.keys(scriptTests)
      .filter((t) => changedSet.has(t) || names.some((n) => n !== basename(t) && scriptTests[t].includes(n)))
      .sort();
  }
  if (Object.hasOwn(scriptTests, copyTest) && selectsCopyTest(changed) && !scriptRelated.includes(copyTest)) {
    scriptRelated.push(copyTest);
  }
  nodeTest("script tests for changed files", scriptRelated.filter(runsHere));
  let guiTests = [];
  if (changed.some((f) => GUI_MAP_PATHS.some((re) => re.test(f)))) {
    // The GUI map test plus every script test that reads the map; tests the check above already runs are not run twice.
    guiTests = Object.keys(scriptTests)
      .filter((t) => t === "scripts/tests/gui-test-map.test.mjs" || scriptTests[t].includes("gui-test-map"))
      .filter((t) => !scriptRelated.includes(t))
      .sort();
    nodeTest("GUI map tests", guiTests.filter(runsHere));
  }
  const touches = (inputs) => changed.some((f) => inputs.test(f));
  // Also run when the name or GUI-map selection above picked the test.
  const picked = (test) => scriptRelated.includes(test) || guiTests.includes(test);
  const skip = (name, note) => checks.push({ name, kind: "note", skipped: true, note });
  if (touches(PROVIDER_LITERAL_INPUTS) || providerInSuite) {
    const name = "provider literal inventory";
    if (!goAvailable) skip(name, "provider literal inventory needs go, which is not on PATH; CI runs it");
    else if (!providerInSuite) checks.push({ name, kind: "run", cmd: "node", args: [PROVIDER_LITERAL_TEST, "--check-inventory"], ...(base ? { env: { PROVIDER_LITERAL_BASE: base } } : {}) });
  }
  // #3314: the same comparison repo checks runs; the body draft carries a `Swift-texts:` line when a surface grows.
  if (touches(SWIFT_TEXTS_INPUTS)) checks.push({ name: "Swift-chosen texts", kind: "run", cmd: "node", args: [SWIFT_TEXTS], env: { ...(base ? { SWIFT_TEXTS_BASE: base } : {}), ...(bodyFile ? { SWIFT_TEXTS_BODY_FILE: bodyFile } : {}) } });
  if (touches(PARTITION_INPUTS)) {
    const name = "native test partition";
    // Run before other checks generate files in the snapshot.
    if (pythonAvailable) checks.unshift({ name, kind: "run", cmd: "python3", args: [PARTITION_SCRIPT, "check"], mergedPartition: true });
    else skip(name, "native test partition check needs python3, which is not on PATH; CI runs it");
  }
  if (touches(WORKFLOW_INPUTS) || picked(WORKFLOW_TEST)) {
    const name = "workflow policy tests";
    if (yamlAvailable) checks.push({ name, kind: "run", cmd: "node", args: ["--test", WORKFLOW_TEST], env: { MODELPLAN_REQUIRE_YAML: "1" } });
    else skip(name, "workflow policy tests need PyYAML (python3 -m pip install pyyaml==6.0.2), which is not installed; CI runs them");
  }
  if (touches(LABEL_INPUTS) || picked(LABEL_TEST)) checks.push({ name: "label rules", kind: "run", cmd: "node", args: ["--test", LABEL_TEST] });
  if (allWebkit || changed.some((f) => /^desktop\/cockpit\/(src|web|study|shared)\//.test(f) || f.startsWith(BROWSER))) {
    const related = relatedWebkitSpecs(changed, browserSpecs)
      .filter(({ spec }) => !rocketSpecs.includes(basename(spec)));
    // --all-webkit: every spec CI runs (minus the frozen rocket ones), not only the related ones.
    const run = allWebkit ? Object.keys(browserSpecs).filter((s) => !rocketSpecs.includes(basename(s))).sort() : related.filter(({ score }) => score >= 2).slice(0, WEBKIT_CAP).map((r) => r.spec);
    const rest = allWebkit ? [] : related.slice(run.length).map((r) => basename(r.spec));
    if (!related.length && !allWebkit) checks.push({ name: "webkit", kind: "note", note: "no WebKit spec relates to the changed cockpit files (CI runs the full WebKit suite)" });
    if (run.length && !webkitAvailable) checks.push({ name: "webkit", kind: "note", skipped: true, note: `Playwright WebKit is not installed; CI will run ${run.length} selected spec(s): ${run.map((spec) => basename(spec)).join(", ")}. Install with: npx playwright install webkit (in desktop/cockpit)` });
    else if (run.length) {
      const cockpit = "desktop/cockpit";
      if (!cockpitDepsInstalled && !checks.some((c) => c.name === "cockpit dependencies")) checks.push({ name: "cockpit dependencies", kind: "run", cmd: "npm", args: ["ci", "--ignore-scripts"], cwd: cockpit });
      // build.mjs already runs the wire check and compiles the same modules. Build once, before
      // unit tests, and retain the compile step's clean directory and shared module links.
      const compile = checks.find((c) => c.name === "cockpit compile");
      const build = { name: "cockpit official build", kind: "run", cmd: "node", args: ["build.mjs", "--official"], cwd: cockpit };
      if (compile) {
        checks.splice(checks.findIndex((c) => c.name === "cockpit wire check"), 1);
        checks[checks.indexOf(compile)] = { ...build, clean: compile.clean };
      } else checks.push(build);
      for (const spec of run) {
        checks.push({ name: "webkit spec", kind: "run", cmd: "node", args: ["node_modules/@playwright/test/cli.js", "test", "--config", "../tests/cockpit/playwright.config.mjs", `browser/${basename(spec).replace(/\./g, "\\.")}$`], cwd: cockpit });
      }
    }
    if (rest.length) checks.push({ name: "webkit", kind: "note", note: `CI will run ${rest.length} more related spec(s): ${rest.join(", ")}` });
  }
  // The hosted runner's input check for every affected route, the ones left to CI included. It selects from its own
  // --no-renames diff against base, so the old path of a renamed fixture counts.
  if (base) checks.push({ name: "reader route inputs", kind: "run", cmd: "node", args: ["scripts/merge-gates/route-contracts.mjs", "--inputs-only", "--base", base] });
  const routes = localRouteContracts(changed);
  if (routes.run.length) {
    if (goAvailable) checks.push(...routes.run.flatMap(routeContractChecks));
    else checks.push({ name: "reader route contracts", kind: "note", skipped: true, note: `Go is unavailable; hosted CI runs ${routes.run.length} reader route contract(s): ${routes.run.map(({ id }) => id).join(", ")}` });
  }
  if (routes.ci) checks.push({ name: "reader route contracts", kind: "note", note: `CI will run ${routes.ci} affected route contract(s) not run here (shared files changed, or more than ${ROUTE_CAP} routes)` });
  const goFiles = changed.filter((f) => f.startsWith("cli/") && f.endsWith(".go"));
  const goModChanged = changed.some((f) => f === "cli/go.mod" || f === "cli/go.sum");
  const reader = goFiles.some((f) => /^cli\/internal\/(quota|readers)\//.test(f) && !f.endsWith("_test.go"));
  if (goModChanged || goFiles.length) {
    if (goAvailable) {
      const dirOf = (f) => posix.relative("cli", posix.dirname(f)) || ".";
      const changedDirs = new Set(goFiles.map(dirOf));
      const packages = (dirs) => dirs.filter((d) => !goExistingDirs || goExistingDirs.has(d)).sort().map((d) => (d === "." ? "." : `./${d}`));
      // Surviving packages that import a deleted package must still build.
      const vet = goModChanged ? ["./..."] : packages(goAffectedDirs(changedDirs, goImporters));
      const testDirs = new Set(changedDirs);
      if (reader) testDirs.add("internal/quota");
      const tests = packages([...testDirs]);
      if (vet.length) checks.push({ name: goModChanged ? "go vet (all packages)" : "go vet (changed packages and importers)", kind: "run", cmd: "go", args: ["vet", ...vet], cwd: "cli" });
      else checks.push({ name: "go", kind: "note", note: "only deleted Go packages changed and nothing imports them" });
      for (const pkg of tests) {
        const verifyReader = reader && pkg === "./internal/quota";
        const args = ["test", ...GO_TEST_FLAGS, ...(verifyReader ? ["-json"] : []), pkg];
        checks.push({ name: "go test (changed packages)", kind: "run", cmd: "go", args, cwd: "cli", timeoutMs: GO_STEP_TIMEOUT_MS, perPackage: true, reader: verifyReader, ...(verifyReader ? { env: { GOFLAGS: "" } } : {}) });
      }
    } else skip("go", "Go files or module metadata changed; Go checks run in CI (go is not on PATH)");
  }
  if (teProtoDiff) {
    // Opt-in (--te-proto-diff[=strict] or TE_PROTO_DIFF=1|strict): renders the version 5 prototype (evidence, not the measure) and the built TE cockpit side by side and writes
    // a report. A missing prototype page is a recorded SKIP; strict also fails on unexplained differences. docs: desktop/cockpit/README.md.
    const cockpit = "desktop/cockpit";
    if (!cockpitDepsInstalled && !checks.some((c) => c.name === "cockpit dependencies")) checks.push({ name: "cockpit dependencies", kind: "run", cmd: "npm", args: ["ci", "--ignore-scripts"], cwd: cockpit });
    checks.push({ name: "te-proto-diff", kind: "run", cmd: "node", args: [`${cockpit}/tools/te-proto-diff.mjs`, ...(teProtoDiff === "strict" ? ["--strict"] : []), ...(teProtoDiffOut ? ["--out", teProtoDiffOut] : [])],
      timeoutMs: 1800000, skipWhen: /te-proto-diff: SKIP/, skipNote: "te-proto-diff: prototype page not found (set TE_PROTO_DIR to the directory of the pinned prototype); step skipped" });
  }
  checks.push({ name: "swift", kind: "note", note: "Swift is never checked here (not available on Linux); it runs in Mac CI" });
  return checks;
}

// Opt-in TE prototype diff: --te-proto-diff, --te-proto-diff=strict, or TE_PROTO_DIFF=1|strict. Returns false | "report" | "strict".
export function teProtoDiffMode(argv = [], env = {}) {
  const flag = argv.find((a) => a === "--te-proto-diff" || a.startsWith("--te-proto-diff="));
  const v = flag ? (flag.split("=")[1] ?? "1") : env.TE_PROTO_DIFF;
  return v === "strict" ? "strict" : v && v !== "0" ? "report" : false;
}

// A free loopback port for this run's cockpit WebKit server (passed to the specs as COCKPIT_TEST_PORT), so parallel
// preflights never collide on the fixed CI port.
export function freePort() {
  return new Promise((ok, no) => {
    const s = createServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); });
  });
}

// Runs a command in its own process group so a timeout, a signal or our own exit kills the whole tree (playwright's web
// server is a grandchild). Resolves {status, stdout, stderr, error, timedOut}; never rejects.
const groups = new Set();
const killGroup = (pid) => { try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ } };
const sweepGroups = () => { for (const pid of groups) killGroup(pid); groups.clear(); };
process.on("exit", sweepGroups);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { sweepGroups(); process.exit(130); });
const STEP_TIMEOUT_MS = 600000;

// TAP results can be split across stdout chunks. Only a complete result extends the watchdog.
export function watchTestProgress(timer, playwright = false) {
  // The list reporter marks a test only on completion. Test starts, arbitrary
  // output and a stalled browser must not keep the process group alive.
  const result = playwright ? /^\s*(?:✓|✘|ok|x)\s+\d+\s/ : /^(?:not )?ok \d+ /;
  let pending = "";
  return (chunk) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    if (lines.some((line) => result.test(line))) timer.refresh();
  };
}

export function runGrouped(cmd, args, { cwd, env, timeoutMs = STEP_TIMEOUT_MS } = {}) {
  return new Promise((ok) => {
    const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let error = null;
    let timedOut = false;
    groups.add(child.pid);
    // A batch has no wall-clock budget. The group watchdog still kills a blocked
    // runner that stops reporting results.
    const timer = setTimeout(() => { timedOut = true; killGroup(child.pid); }, timeoutMs);
    const playwright = args.includes("--reporter=list");
    const progress = args[0] === "--test" || playwright ? watchTestProgress(timer, playwright) : null;
    child.stdout.on("data", (d) => {
      stdout += d;
      progress?.(d);
    });
    child.stderr.on("data", (d) => { stderr += d; });
    child.once("error", (e) => { error = e; });
    child.once("close", (status) => {
      clearTimeout(timer);
      killGroup(child.pid); // sweep stragglers the command left in its group
      groups.delete(child.pid);
      ok({ status: timedOut ? null : status, stdout, stderr, error, timedOut });
    });
  });
}

// The PR body draft to check: --pr-body <path>, else PR_BODY_FILE, else .pr-body.md in the worktree root (gitignored), else
// PR_BODY.md in the git common dir (.git/PR_BODY.md), else null.
// The PR-body gate runs main's copy of its code and tables (merge-gates.yml checks out the default branch), so a PR that edits
// reference-map.json or the rules is judged by the old ones, exactly as the gate does. args[0] is the script path in the repo.
export function runBodyCheck(root, baseRef, args, env) {
  return withSnapshotAsync(root, git(["rev-parse", baseRef], root), (gate) => runGrouped("node", [resolve(gate, args[0]), ...args.slice(1)], { cwd: root, env }));
}

export function prBodyFile(root, env = process.env, exists = existsSync, argv = [], common = null) {
  const i = argv.indexOf("--pr-body");
  if (i >= 0 && argv[i + 1]) return resolve(root, argv[i + 1]);
  if (env.PR_BODY_FILE) return resolve(root, env.PR_BODY_FILE);
  for (const p of [resolve(root, ".pr-body.md"), ...(common ? [resolve(common, "PR_BODY.md")] : [])]) if (exists(p)) return p;
  return null;
}

// pr-format (D664): the body rules that scripts/check-pr-body.mjs does not cover, from the gate's own code, plus what a body
// must contain for this diff. Reference:/Ported from:/Deviations: (D239, D507) and Decisions: test titles (D493) are checked by
// check-pr-body.mjs (bodyVerdict). paths: changed repo-relative paths. body: the draft text, or null when there is no draft.
// Returns {fails: [string], needs: [string]}; needs is what the body must contain, printed when there is no draft.
export function prFormatReport(body, paths, captures = readCaptures()) {
  const fails = [];
  const needs = [];
  const groups = referenceGroups(paths);
  if (groups.length) {
    needs.push(`Reference: <app>@<sha> <path>  (areas: ${groups.map((g) => g.name).join(", ")}), or Reference: none (<reason of 20+ characters>)`);
    if (portTouch(paths)) needs.push("Ported from: (one '- <app>@<sha> <their path>:<fn> -> <our path>:<fn>' line per behaviour) and Deviations: none, or one line per deviation with its reason");
  }
  if (visualPathsChanged(paths)) {
    needs.push("Visual-change: <area> (areas in desktop/tests/cockpit/visual-areas.json), or Visual-change: none");
    if (body !== null && !parseVisualChange(body).present) fails.push("visual paths changed but the PR body has no Visual-change: line. Fix: add 'Visual-change: <area>' (areas in desktop/tests/cockpit/visual-areas.json) or 'Visual-change: none'.");
  }
  if (missingDeclaration("", paths, captures)) needs.push("Design-captures: <id>[, <id>...] (docs/design-captures.md), or Visual-change: none");
  if (body !== null) {
    const { error } = parseDeclaration(body, captures);
    const undeclared = missingDeclaration(body, paths, captures);
    if (error) fails.push(error);
    if (undeclared) fails.push(undeclared);
  }
  needs.push("Decisions: D<n> ... (if you cite decisions): each D<n> needs an added test whose title names it as a delimited token, or write 'D<n> (no-build)'");
  return { fails, needs };
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

// Go directories (relative to cli/) present in the tree, and for each the cli packages it imports.
function goInfo(root) {
  const files = git(["ls-files", "cli"], root).split("\n").filter((f) => f.endsWith(".go"));
  const mod = (readFileSync(resolve(root, "cli/go.mod"), "utf8").match(/^module\s+(\S+)/m) || [])[1];
  const goExistingDirs = new Set();
  const goImporters = {};
  for (const f of files) {
    const d = posix.relative("cli", posix.dirname(f)) || ".";
    goExistingDirs.add(d);
    if (!mod) continue;
    const text = readFileSync(resolve(root, f), "utf8");
    const set = (goImporters[d] ??= []);
    for (const m of text.matchAll(new RegExp(`"${mod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:/([^"]+))?"`, "g"))) set.push(m[1] ?? ".");
  }
  return { goExistingDirs, goImporters };
}

// Runs fn(snapshotDir) inside a temporary detached worktree of exactly `sha`, and always removes it. Checks read this
// snapshot, never the user's worktree, so the user can switch branches mid-run and the receipt still describes `sha`.
export function withSnapshot(root, sha, fn) {
  const { snap, cleanup } = openSnapshot(root, sha);
  try {
    return fn(snap);
  } finally {
    cleanup();
  }
}

// Same, for an async fn (the checks run in process groups and are awaited).
export async function withSnapshotAsync(root, sha, fn) {
  const { snap, cleanup } = openSnapshot(root, sha);
  try {
    return await fn(snap);
  } finally {
    cleanup();
  }
}

function openSnapshot(root, sha) {
  const common = resolve(root, git(["rev-parse", "--git-common-dir"], root));
  // The body gate can open the same commit inside the outer snapshot.
  const parent = resolve(common, "preflight");
  mkdirSync(parent, { recursive: true });
  const snap = mkdtempSync(resolve(parent, `snap-${sha.slice(0, 12)}-`));
  git(["worktree", "add", "--detach", "--force", snap, sha], root);
  const cleanup = () => {
    try { git(["worktree", "remove", "--force", snap], root); } catch { /* fall through */ }
    rmSync(snap, { recursive: true, force: true });
    try { git(["worktree", "prune"], root); } catch { /* best effort */ }
  };
  return { snap, cleanup };
}

// Reuse the changed-package run. A successful package exit alone cannot prove that
// the reader tests compiled and passed (e.g. a build tag excluded a test file).
export const READER_TESTS = ["read_again_table_test.go", "read_again_rule_test.go"];
export function readerResults(output, sources) {
  const passed = new Set();
  for (const line of output.split("\n")) {
    if (!line.startsWith("{")) continue;
    const event = JSON.parse(line);
    if (event.Action === "pass" && event.Test) passed.add(event.Test);
  }
  return READER_TESTS.map((file) => {
    const names = [...(sources[file] ?? "").matchAll(/^func (Test\w+)\(t \*testing\.T\)/gm)].map((m) => m[1]);
    const missing = names.filter((name) => !passed.has(name));
    return { file, passed: names.length > 0 && !missing.length, missing };
  });
}

const webkitInstalled = () => {
  const dir = process.env.PLAYWRIGHT_BROWSERS_PATH || resolve(process.env.HOME ?? "", ".cache/ms-playwright");
  return existsSync(dir) && readdirSync(dir).some((d) => /^webkit-\d+$/.test(d));
};

function prepareRun() {
  const root = git(["rev-parse", "--show-toplevel"], process.cwd());
  const head = git(["rev-parse", "HEAD"], root);
  const common = resolve(root, git(["rev-parse", "--git-common-dir"], root));
  const stamp = resolve(common, "preflight", `${head}.ok`);
  rmSync(stamp, { force: true });
  return { root, head, common, stamp };
}

async function main() {
  const { root, head, common, stamp } = startup;
  if (git(["status", "--porcelain"], root)) {
    console.error("preflight: refusing to run with uncommitted changes. Commit (or move them out) first; the checks read a commit.");
    return 2;
  }
  const teProtoDiff = teProtoDiffMode(process.argv, process.env);
  const branch = git(["branch", "--show-current"], root);
  const base = git(["merge-base", "origin/main", head], root);
  const bodyFile = prBodyFile(root, process.env, existsSync, process.argv, common);
  const result = await withSnapshotAsync(root, head, (snap) => runChecks({ root, snap, head, branch, base, bodyFile, teProtoDiff, common }));
  if (!result) return 1;
  mkdirSync(dirname(stamp), { recursive: true });
  writeFileSync(stamp, `${STAMP_HEADER}\n${result.join("\n")}\n`);
  console.log(`preflight: all ${result.length} check(s) passed; stamp ${stamp}`);
  return 0;
}

// A single TAP summary cannot distinguish a skipped file from a passing neighbor.
// Keep the existing process bound, with one independently checked report per file.
async function runNodeBatch(files, options) {
  const pending = [...files];
  const failures = [];
  let timedOut = false;
  async function worker() {
    while (pending.length) {
      const file = pending.shift();
      const result = await runGrouped("node", ["--test", "--test-reporter=tap", file], options);
      timedOut ||= result.timedOut;
      const passed = /^# pass [1-9]\d*$/m.test(result.stdout);
      // Only the three comparisons against the optional external prototype may skip.
      const prototypeSkips = file === `${COCKPIT_UNIT}te-params.test.mjs` && !options.env.TE_PROTO_DIR &&
        /^# skipped 3$/m.test(result.stdout) &&
        result.stdout.match(/^ok \d+ - .* # SKIP no prototype \(set TE_PROTO_DIR\)$/gm)?.length === 3;
      const complete = /^# skipped 0$/m.test(result.stdout) || prototypeSkips;
      if (result.status === 0 && passed && complete) continue;
      const reason = result.timedOut ? "timed out" : !passed ? "no passing tests reported" : !complete ? "skipped tests" : "failed";
      failures.push(`${file}: ${reason}\n${result.stdout}\n${result.stderr}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(files.length, NODE_TEST_CONCURRENCY) }, worker));
  return { status: failures.length ? 1 : 0, timedOut, stdout: failures.join("\n"), stderr: "" };
}

// The PR identifies the base branch. Only the local head includes unpushed repairs.
async function partitionBase(snap, branch, main, head) {
  if (!branch) throw new Error("no current branch");
  const repo = process.env.GITHUB_REPOSITORY || "modelplan/modelplan";
  const gh = client({ repo, token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN });
  const path = `/pulls?state=open&head=${encodeURIComponent(repo.split("/")[0] + ":" + branch)}`;
  const { items: pulls, complete } = await gh.pages(path, undefined, 2);
  const [pr] = pulls;
  if (!complete || pulls.length > 1 || (pr && pr.head.ref !== branch)) throw new Error("ambiguous pull request");
  if (!pr || pr.base.ref === "main") return main;
  const ref = pr.base.ref;
  git(["fetch", "--no-tags", "origin", `refs/heads/${ref}`], snap);
  const base = git(["rev-parse", "FETCH_HEAD^{commit}"], snap);
  if (!isAncestor(snap, base, head)) throw new Error(`the local head does not contain the current parent '${ref}'; update the stack`);
  return base;
}

// Checks that compare the PR merge use the same parent and merged tree as CI.
async function withMergedTree(snap, target, head, run) {
  if (isAncestor(snap, target, head)) return run(head);
  const tree = git(["merge-tree", "--write-tree", target, head], snap);
  git(["read-tree", "-m", "-u", head, tree], snap);
  try {
    return await run(tree);
  } finally {
    git(["read-tree", "-m", "-u", tree, head], snap);
  }
}

async function runPartition(snap, check, options) {
  try {
    git(["fetch", "--no-tags", "origin", "main:refs/remotes/origin/main"], snap);
  } catch {
    return { status: 1, stdout: "", stderr: "Cannot fetch main to check the pull request base and partition policy. Reconnect and rerun preflight." };
  }
  const main = git(["rev-parse", "refs/remotes/origin/main^{commit}"], snap);
  const head = git(["rev-parse", "HEAD"], snap);
  const args = [...check.args, "--rocket-frozen-ref", main];
  console.log(`native test partition: trusted main ${main}`);
  let target;
  try {
    target = await partitionBase(snap, check.branch, main, head);
  } catch (error) {
    return { status: 1, stdout: "", stderr: `Cannot determine the pull request base or parent from GitHub. Check the connection and stack, then rerun preflight. ${error.message}` };
  }
  return withMergedTree(snap, target, head, (tree) => {
    if (tree !== head) console.log(`native test partition: merged tree ${tree}`);
    return runGrouped(check.cmd, args, options);
  });
}

export async function runStep(snap, check, inherited = process.env) {
  const env = { ...inherited, ...check.env };
  const options = { cwd: resolve(snap, check.cwd ?? "."), env, timeoutMs: check.timeoutMs };
  if (check.mergedPartition) return runPartition(snap, check, options);
  if (check.args[0] === "--test") return runNodeBatch(check.args.slice(1), options);
  if (check.name === "webkit spec") {
    // The server otherwise gives the caller's bundle precedence over the checked commit.
    env.COCKPIT_TEST_ROOT = resolve(snap, "desktop/cockpit/.tmp/official");
    env.COCKPIT_TEST_PORT = String(await freePort());
    env.PLAYWRIGHT_FORCE_TTY = "0";
    env.FORCE_COLOR = "0";
    return runGrouped(check.cmd, [...check.args, "--reporter=list"], options);
  }
  return runGrouped(check.cmd, check.args, options);
}

// Historical replays can use the same checks on a detached checkout, without issuing a push stamp.
export async function runChecks({ root, snap, head, branch, base, bodyFile = null, teProtoDiff = false, common }) {
  const changed = git(["diff", "--name-only", "--no-renames", "-z", `${base}..${head}`], snap).split("\0").filter(Boolean);
  const goAvailable = spawnSync("go", ["version"], { stdio: "ignore" }).status === 0;
  const ran = [];
  const skipped = [];
  let failed = 0;
  // One source of truth for PR-body rules: the gate's own code (scripts/check-pr-body.mjs). It reads the body file and the diff
  // against origin/main, so it runs in the worktree (clean, HEAD committed) rather than the snapshot.
  const captures = readCaptures(resolve(snap, SCENE_DIR));
  const format = prFormatReport(bodyFile ? readFileSync(bodyFile, "utf8") : null, changed, captures);
  if (!bodyFile) {
    console.log("NOTE  pr-format: no PR body draft (--pr-body <file>, PR_BODY_FILE, .pr-body.md or .git/PR_BODY.md); not checked. For this diff the PR body must contain:");
    for (const n of format.needs) console.log(`        - ${n}`);
  } else {
    for (const f of format.fails) { failed++; console.log(`FAIL  pr-format: ${f}`); }
    if (!format.fails.length) { console.log("PASS  pr-format: Visual-change and Design-captures lines"); ran.push("pr-format: Visual-change and Design-captures lines"); }
    const args = ["scripts/check-pr-body.mjs", "--body-file", bodyFile, "--base", "origin/main"];
    const r = await runBodyCheck(root, "origin/main", args, process.env);
    const label = `pr body: node ${args.join(" ")}`;
    if (r.status === 0) { console.log(`PASS  ${label}`); ran.push(label); }
    else if (r.status === 3) {   // citations unverified: the gate would hold the PR pending, so this is a skip, never a pass
      const note = "PR body citations could not be verified (offline or GitHub unreachable); re-run with network access, or the gate will hold the PR pending";
      console.log(`SKIP  pr body: ${note}`);
      process.stdout.write(`${r.stdout ?? ""}${r.stderr ?? ""}`);
      skipped.push(note);
    } else { failed++; console.log(`FAIL  ${label}`); process.stdout.write(`${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `${r.error.message}\n` : ""}`); }
  }
  // Install from the snapshot's lockfile. A user's ignored node_modules can belong to another commit.
  const list = (dir, ok) => (existsSync(resolve(snap, dir)) ? readdirSync(resolve(snap, dir)).filter(ok).map((f) => `${dir}${f}`) : []);
  const cockpitTests = list(COCKPIT_UNIT, (f) => f.endsWith(".test.mjs"));
  const scriptTests = Object.fromEntries(
    [...list("scripts/tests/", (f) => f.endsWith(".test.mjs")), ...list("scripts/", (f) => f.endsWith(".test.mjs"))].map((t) => [t, readFileSync(resolve(snap, t), "utf8")]),
  );
  const browserSpecs = Object.fromEntries(
    list(BROWSER, (f) => f.endsWith(".spec.mjs")).map((t) => [t, readFileSync(resolve(snap, t), "utf8")]),
  );
  const frozen = resolve(snap, "desktop/tests/cockpit/rocket-frozen.json");
  const rocketSpecs = existsSync(frozen) ? JSON.parse(readFileSync(frozen, "utf8")).browserSpecs : [];
  const { goExistingDirs, goImporters } = goInfo(snap);
  const workflow = resolve(snap, ".github/workflows/repo-checks.yml");
  const repoChecks = existsSync(workflow) ? readFileSync(workflow, "utf8") : "";
  const checks = selectChecks({
    changed, base, bodyFile, repoChecks, cockpitTests, scriptTests, goAvailable, goExistingDirs, goImporters,
    pythonAvailable: spawnSync("python3", ["--version"], { stdio: "ignore" }).status === 0,
    yamlAvailable: spawnSync("python3", ["-I", "-c", "import yaml"], { stdio: "ignore" }).status === 0,
    cockpitDepsInstalled: false, browserSpecs, rocketSpecs, webkitAvailable: webkitInstalled(),
    allWebkit: process.argv.includes("--all-webkit"), teProtoDiff,
    teProtoDiffOut: teProtoDiff ? resolve(common, "preflight", "te-proto-diff") : null,
  });
  let prBase = base;
  const comparesTarget = (check) => ["controller size", "approved target"].includes(check.name);
  if (checks.some(comparesTarget) && branch && git(["remote"], snap).split("\n").includes("origin")) {
    try {
      prBase = await partitionBase(snap, branch, git(["rev-parse", "origin/main"], snap), head);
    } catch {
      const note = "CI comparison base could not be read from GitHub; checking the local branch point";
      console.log(`SKIP  PR base: ${note}`);
      skipped.push(note);
    }
  }
  console.log(`preflight: ${changed.length} changed file(s) vs ${base.slice(0, 9)}, HEAD ${head.slice(0, 9)}, checked in a detached snapshot of that commit`);
  for (const [index, c] of checks.entries()) {
    if (c.kind === "note") {
      console.log(`${c.skipped ? "SKIP" : "NOTE"}  ${c.name}: ${c.note}`);
      if (c.skipped) skipped.push(c.note);
      continue;
    }
    if (c.clean) {
      rmSync(resolve(snap, c.clean), { recursive: true, force: true });
      // Compiled modules also import the checked-in study and shared JavaScript, which tsc does not emit.
      const compiled = resolve(snap, c.clean);
      mkdirSync(compiled, { recursive: true });
      for (const dir of ["study", "shared"]) symlinkSync(resolve(snap, c.cwd, dir), resolve(compiled, dir), "dir");
    }
    const label = `${c.name}: ${[c.cmd, ...c.args].join(" ")}`;
    const started = Date.now();
    const r = comparesTarget(c) ? await withMergedTree(snap, prBase, head, (tree) =>
      runStep(snap, c.name === "controller size" ? { ...c, env: { ...c.env, CONTROLLER_SIZE_BASE: prBase } }
        : { ...c, args: [...c.args.slice(0, 2), prBase, tree, ...c.args.slice(4)] }))
      : await runStep(snap, c.mergedPartition ? { ...c, branch } : c);
    const took = `${Math.round((Date.now() - started) / 1000)}s`;
    if (c.reader && r.status === 0) {
      const sources = {};
      for (const file of READER_TESTS) {
        const path = resolve(snap, "cli/internal/quota", file);
        if (existsSync(path)) sources[file] = readFileSync(path, "utf8");
      }
      const results = readerResults(r.stdout, sources);
      for (const result of results) {
        const detail = result.file in sources ? result.missing.join(", ") || "no tests found" : "missing from this commit";
        console.log(result.passed ? `PASS  ${result.file}` : `FAIL  ${result.file}: ${detail}`);
      }
      if (results.some((result) => !result.passed)) {
        failed++;
        continue;
      }
    }
    const output = `${r.stdout}\n${r.stderr}`;
    const perPackage = c.perPackage ? goPackageLines(output, c.reader) : [];
    if (perPackage.length) console.log(perPackage.map((l) => `      ${l}`).join("\n"));
    if (r.timedOut) {
      failed++;
      console.log(`FAIL  ${label} (step timed out after ${took}; process group killed)`);
      // The bundle test removes the official output before rebuilding it. If interrupted
      // there, restore it for the remaining browser checks without clearing the failure.
      if (c.name === "cockpit unit tests (whole suite)" && checks.some((step) => step.name === "webkit spec") &&
          !existsSync(resolve(snap, "desktop/cockpit/.tmp/official/bundle-manifest.json"))) {
        checks.splice(index + 1, 0, { name: "restore cockpit official build", kind: "run", cmd: "node", args: ["build.mjs", "--official"], cwd: "desktop/cockpit" });
      }
      continue;
    }
    // go test can exit zero without running the named test, so a route contract also needs its pass event.
    if (r.status === 0 && (!c.mustPass || replayPassed(r.stdout, c.mustPass))) { console.log(`PASS  ${label} (${took})`); ran.push(label); }
    else if (c.skipStatus && r.status === c.skipStatus) {
      const note = r.stdout.trim().split("\n").at(-1);
      console.log(`SKIP  ${label}: ${note}`);
      skipped.push(note);
    } else if (stepSkip(c, output)) {
      const note = stepSkip(c, output);
      console.log(`SKIP  ${label}: ${note}`);
      skipped.push(note);
    } else {
      failed++;
      console.log(`FAIL  ${label} (${took})`);
      const lines = `${output}${r.error ? `${r.error.message}\n` : ""}`.split("\n");
      // In a long batch the failure may be far above the summary.
      const failures = lines.flatMap((line, index) => {
        if (line.startsWith("not ok ")) return lines.slice(index, index + 12);
        return /^\s*\d+\) |^--- FAIL/.test(line) ? [line] : [];
      });
      const incomplete = lines.filter((line) => /: (?:no passing tests reported|skipped tests|timed out)$/.test(line));
      console.log([...incomplete, ...failures, ...lines.slice(-40)].join("\n"));
    }
  }
  if (failed || skipped.length) {
    console.error(`preflight: ${failed} check(s) failed, ${skipped.length} skipped; no stamp written`);
    return null;
  }
  return ran;
}

if (cli) process.exit(await main());
