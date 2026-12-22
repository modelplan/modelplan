// SPDX-License-Identifier: MIT
// Local push preflight (D481): runs only the cheap checks that matter for the diff against origin/main, one at a time,
// and on success writes <git-common-dir>/preflight/<HEAD sha>.ok for the push guard.
//   node scripts/preflight.mjs [--cloud] [--strict] [--all-webkit] [--stress] [--pr-body <file>] [--te-proto-diff[=strict]]
// Hosted CI remains the evidence; this stamp is for the push guard.
// Also the pr-format step (D664): the PR-body checks (check-pr-body rules, the Visual-change line) on a draft body when one exists, and
// third-party notices (python3 scripts/third-party-notices.py) whenever its inputs change. The notices step runs with GOPROXY=off so it
// never downloads modules; if go cannot resolve them from the local cache the step is a recorded SKIP (CI runs it), not a failure.
// Selected by the diff alone: skill copies, GUI-map script tests, and up to 3 WebKit specs that changed or import a changed
// module (one file at a time; "CI will run" names the other related specs; --all-webkit runs every spec). Missing WebKit skips selected specs;
// --strict refuses the stamp. A change under desktop/cockpit/src runs the whole cockpit unit suite. The PR-body check runs main's gate code and tables.
// Every affected reader route has its registered inputs checked. Reader route contracts run locally only for routes whose own files changed (reader, fixtures, own test), up to 3; contracts
// affected through shared files, and routes past the cap, are counted in a "CI will run" note (ci.yml runs every affected one).
// Go runs -short tests for changed packages and vets those packages plus importers (all packages for a module change).
// Go checks run on CI's Go 1.24 (GOTOOLCHAIN under a newer Go). Go, app-contract and plugin, data and skill changes also run
// their ci.yml commands through scripts/ci-ok/linux-ci.sh. --stress (or a timing/flake fix) repeats the selected tests 5 times.
// --cloud (D913, cloud attempts only, never guessed from the environment) replaces the narrow D891 selection: full Go vet and
// tests, every affected route contract and all canaries for Go changes, and the full behaviour WebKit suite for cockpit
// changes. A check that cannot run is reported UNAVAILABLE, never passed.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findRouteContracts, replayPassed, routeContracts } from "./merge-gates/route-contracts.mjs";
import { portTouch, referenceGroups } from "./merge-gates/rules.mjs";
import { parseVisualChange, visualPathsChanged } from "./merge-gates/visual.mjs";

export const STAMP_HEADER = "preflight v1";
const COCKPIT_UNIT = "desktop/tests/cockpit/unit/";
const LANGUAGE_AUDIT = `${COCKPIT_UNIT}host-strings.test.mjs`;
const BROWSER = "desktop/tests/cockpit/browser/";
export const WEBKIT_CAP = 3;
export const ROUTE_CAP = 3;
const SKILL_PATHS = ["skills/model-plan/", "claude-code/skills/", "codex/skills/", "scripts/package-skill.mjs"];
const GUI_MAP_PATHS = [/^desktop\/native\/.*\.swift$/, /^desktop\/native\/tools\/ci\/gui-test-map\.json$/, /^scripts\/merge-gates\//];
const GENERIC_NAMES = new Set(["index.html", "main.ts", "package.json"]);
// Inputs of scripts/third-party-notices.py; the same list repo-checks.yml scopes its notices step by.
export const NOTICE_INPUTS = /^(desktop|cli|clients|LICENSES)\/|^go\.work(\.sum)?$|(^|\/)Package\.(swift|resolved)$|^\.github\/workflows\/(release|repo-checks)\.yml$|^scripts\/third-party-notices\.py$|^scripts\/tests\/test_third_party_notices\.py$/;
const stem = (p) => basename(p).replace(/\.(test\.)?[^.]+$/, "");

// Which WebKit specs relate to the changed files, best first. Score 3: the spec itself changed. 2: it imports a changed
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
  const out = [];
  for (const [spec, text] of Object.entries(browserSpecs)) {
    let score = 0;
    if (changedSet.has(spec)) score = 3;
    else {
      const imports = importedPaths(spec, text).flatMap((p) => [p, ...changed.filter((c) => c.startsWith(`${p}/`))]);
      if (imports.some((p) => changedSet.has(p))) score = 2;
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
// ci.yml's go-version "1.24" resolves to the newest 1.24 patch.
export const CI_GO_TOOLCHAIN = "go1.24.13";
// The canary packages of linux-ci.sh; a local run takes only the changed ones.
const CANARY_DIRS = ["internal/testenv", "internal/quota", "internal/connections", "cmd/modelplan"];

// What the cloud preflight treats as a cockpit change: the paths u11-cockpit.yml watches in the queue, the shared cockpit
// sources and the workflow itself.
export const CLOUD_COCKPIT_PATHS = /^(desktop\/(cockpit|tests\/cockpit|shared|official-visuals|third-party\/fonts)\/|schema\/app-cli\/|source-policy\.json$|scripts\/(check-source-policy|check-visual-pack|workflow-policy|check-porthole-pack|check-font-pack|visual-pack-format|merge-gates\/visual)\.mjs$|\.github\/workflows\/u11-cockpit\.yml$)/;

// The environment for the Go checks, from `go version` output: GOTOOLCHAIN (fetched once) under another Go that can switch
// (1.21+). Empty for a local 1.24, and for an older or unreadable Go, which runs as it is.
export function goCheckEnv(versionOutput) {
  const minor = Number(/\bgo1\.(\d+)/.exec(versionOutput ?? "")?.[1]);
  return minor >= 21 && minor !== 24 ? { GOTOOLCHAIN: CI_GO_TOOLCHAIN } : {};
}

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
export function goPackageLines(output) {
  return output.split("\n").filter((l) => /^(ok|FAIL|\?)\s/.test(l) || /^--- FAIL/.test(l) || /panic: test timed out after/.test(l)).map((l) => l.trimEnd());
}

// A file that selects every route contract is shared; any other selecting file is a route's own reader, fixture or test.
// run: up to ROUTE_CAP routes with a changed own file, in registry order. ci: how many other affected routes are left to CI.
export function localRouteContracts(changed) {
  const own = new Set(changed.map((file) => findRouteContracts([file]))
    .filter((routes) => routes.length < routeContracts.length).flat().map(({ id }) => id));
  const run = routeContracts.filter(({ id }) => own.has(id)).slice(0, ROUTE_CAP);
  return { run, ci: findRouteContracts(changed).length - run.length };
}

// Only recognize specific environmental diagnostics. A timeout, assertion, compiler
// error or missing test is a failure even when another package could not download.
export function checkOutcome(step, result) {
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (result.timedOut) return "failed";
  if (stepSkip(step, output)) return "unavailable";
  // go test can exit zero without running the named test, so a route contract also needs its pass event.
  if (result.status === 0) return !step.mustPass || replayPassed(result.stdout, step.mustPass) ? "passed" : "failed";
  if (/^--- FAIL:|^not ok |^✖ |^\s+\d+ (?:failed|flaky)\b|panic:|AssertionError|error TS\d+/m.test(output)) return "failed";
  if (result.error?.code === "ENOENT" || result.status === 127 ||
      /module lookup disabled by GOPROXY|(?:https?:.*(?:dial tcp|i\/o timeout|TLS handshake timeout|403 Forbidden|502 Bad Gateway|connection refused))|(?:ENETUNREACH|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ETIMEDOUT)|npm (?:ERR!|error) code E(?:403|502)|Executable doesn't exist at|Download failed: server returned code (?:403|407|429|5\d\d)|Host system is missing dependencies|toolchain not available|go: download go1\.\d+|UNAVAILABLE: toolchain|checksums\.txt (?:403|429|5\d\d)|UND_ERR_CONNECT_TIMEOUT/i.test(output)) return "unavailable";
  return "failed";
}

// Whether a check that did not pass still allows the stamp: a recorded skip, or an unavailable check marked optional.
export function stampAllows(step, result) {
  return checkOutcome(step, result) === "unavailable" && Boolean(step.optional || stepSkip(step, `${result.stdout ?? ""}\n${result.stderr ?? ""}`));
}

function linuxCheck(name, key, { args = [], ...options } = {}) {
  return { name, kind: "run", cmd: "bash", args: ["scripts/ci-ok/linux-ci.sh", key, ...args], timeoutMs: GO_STEP_TIMEOUT_MS, ...options };
}

// A ci.yml plugin, data or skill command on the Node major CI uses. It may need a download, so it is optional when unavailable.
function nodeMatrixCheck(name, key, major) {
  const step = linuxCheck(name, key, { optional: true });
  if (Number(process.versions.node.split(".")[0]) === major) return step;
  return { ...step, cmd: "npm", args: ["exec", "--yes", `--package=node@${major}`, "--", step.cmd, ...step.args] };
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

// Pure selection. input: changed (repo-relative paths), cockpitTests {path: [imported paths]},
// scriptTests {path: file text}, goAvailable. Returns [{name, kind: "run"|"note", cmd?, args?, cwd?, note?}].
export function selectChecks({ changed, cockpitTests = {}, scriptTests = {}, goAvailable = false, pythonAvailable = true, cockpitDepsInstalled = true, goExistingDirs = null, goImporters = {}, browserSpecs = {}, rocketSpecs = [], webkitAvailable = true, allWebkit = false, teProtoDiff = false, teProtoDiffOut = null, base = null, goEnv = {}, stress = false, cloud = false }) {
  const checks = [
    { name: "source policy", kind: "run", cmd: "node", args: ["scripts/check-source-policy.mjs"] },
    { name: "changelog fragments", kind: "run", cmd: "node", args: ["scripts/changelog.mjs", "--check"] },
  ];
  const changedSet = new Set(changed);
  const nodeTest = (name, files) => files.length && checks.push({ name, kind: "run", cmd: "node", args: ["--test", ...files] });

  if (!cloud && changed.some((f) => f.startsWith("desktop/cockpit/") || f.startsWith(COCKPIT_UNIT))) {
    // Unit tests import the compiled output; rebuild it from this commit's TypeScript (what `npm test` does) so a missing
    // build cannot fail and a stale ignored build cannot pass.
    const cockpit = "desktop/cockpit";
    if (!cockpitDepsInstalled) checks.push({ name: "cockpit dependencies", kind: "run", cmd: "npm", args: ["ci", "--ignore-scripts"], cwd: cockpit });
    checks.push({ name: "cockpit wire check", kind: "run", cmd: "node", args: ["generate-wire.mjs", "--check"], cwd: cockpit });
    checks.push({ name: "cockpit livery check", kind: "run", cmd: "node", args: ["sync-livery.mjs", "--check"], cwd: cockpit });
    checks.push({ name: "cockpit compile", kind: "run", cmd: "node", args: ["node_modules/typescript/bin/tsc"], cwd: cockpit, clean: `${cockpit}/.tmp/compiled` });
    checks.push({ name: "cockpit language audit", kind: "run", cmd: "node", args: ["--test", LANGUAGE_AUDIT] });
    // A change under src/ or shared/ runs the whole suite (13 s on a hosted runner): guards such as bundle.test.mjs read every source file
    // and import none, so no import graph selects them.
    const wholeSuite = changed.some((f) => f.startsWith("desktop/cockpit/src/") || f.startsWith("desktop/cockpit/shared/"));
    const related = Object.keys(cockpitTests)
      .filter((t) => t !== LANGUAGE_AUDIT)
      .filter((t) => {
        if (wholeSuite || changedSet.has(t)) return true;
        const imports = cockpitTests[t].flatMap((p) => [p, ...changed.filter((c) => c.startsWith(`${p}/`))]);
        return imports.some((p) => changedSet.has(p)) || changed.some((c) => c.startsWith("desktop/cockpit/") && stem(c) === stem(t));
      })
      .sort();
    nodeTest(wholeSuite ? "cockpit unit tests (whole suite)" : "cockpit unit tests for changed files", related);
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
  let scriptRelated = [];
  if (changed.some((f) => f.startsWith("scripts/") || f.startsWith(".github/"))) {
    const names = changed.filter((f) => f.startsWith("scripts/") || f.startsWith(".github/")).map((f) => basename(f));
    scriptRelated = Object.keys(scriptTests)
      .filter((t) => changedSet.has(t) || names.some((n) => n !== basename(t) && scriptTests[t].includes(n)))
      .sort();
    nodeTest("script tests for changed files", scriptRelated);
  }
  if (changed.some((f) => GUI_MAP_PATHS.some((re) => re.test(f)))) {
    // The GUI map test plus every script test that reads the map; tests the check above already runs are not run twice.
    const guiTests = Object.keys(scriptTests)
      .filter((t) => t === "scripts/tests/gui-test-map.test.mjs" || scriptTests[t].includes("gui-test-map"))
      .filter((t) => !scriptRelated.includes(t))
      .sort();
    nodeTest("GUI map tests", guiTests);
  }
  if (!cloud && (allWebkit || changed.some((f) => /^desktop\/cockpit\/(src|web|study|shared)\//.test(f) || f.startsWith(BROWSER)))) {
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
      checks.push({ name: "cockpit official build", kind: "run", cmd: "node", args: ["build.mjs", "--official"], cwd: cockpit });
      for (const spec of run) {
        checks.push({ name: "webkit spec", kind: "run", cmd: "node", args: ["node_modules/@playwright/test/cli.js", "test", "--config", "../tests/cockpit/playwright.config.mjs", `browser/${basename(spec).replace(/\./g, "\\.")}$`, ...(stress ? ["--repeat-each=5"] : [])], cwd: cockpit, ...(stress ? { timeoutMs: GO_STEP_TIMEOUT_MS } : {}) });
      }
    }
    if (rest.length) checks.push({ name: "webkit", kind: "note", note: `CI will run ${rest.length} more related spec(s): ${rest.join(", ")}` });
  }
  // The hosted runner's input check for every affected route, the ones left to CI included. It selects from its own
  // --no-renames diff against base, so the old path of a renamed fixture counts.
  if (base) checks.push({ name: "reader route inputs", kind: "run", cmd: "node", args: ["scripts/merge-gates/route-contracts.mjs", "--inputs-only", "--base", base] });
  const routes = cloud ? { run: [], ci: 0 } : localRouteContracts(changed);
  if (routes.run.length) {
    if (goAvailable) checks.push(...routes.run.flatMap(routeContractChecks).map((c) => ({ ...c, env: goEnv })));
    else checks.push({ name: "reader route contracts", kind: "note", skipped: true, note: `Go is unavailable; hosted CI runs ${routes.run.length} reader route contract(s): ${routes.run.map(({ id }) => id).join(", ")}` });
  }
  if (routes.ci) checks.push({ name: "reader route contracts", kind: "note", note: `CI will run ${routes.ci} affected route contract(s) not run here (shared files changed, or more than ${ROUTE_CAP} routes)` });
  const goFiles = changed.filter((f) => f.startsWith("cli/") && f.endsWith(".go"));
  const goModChanged = changed.some((f) => f === "cli/go.mod" || f === "cli/go.sum");
  if (!cloud && (goModChanged || goFiles.length)) {
    if (goAvailable) {
      const dirOf = (f) => posix.relative("cli", posix.dirname(f)) || ".";
      const changedDirs = new Set(goFiles.map(dirOf));
      const packages = (dirs) => dirs.filter((d) => !goExistingDirs || goExistingDirs.has(d)).sort().map((d) => (d === "." ? "." : `./${d}`));
      // Surviving packages that import a deleted package must still build.
      const vet = goModChanged ? ["./..."] : packages(goAffectedDirs(changedDirs, goImporters));
      const tests = packages([...changedDirs]);
      if (vet.length) checks.push({ name: goModChanged ? "go vet (all packages)" : "go vet (changed packages and importers)", kind: "run", cmd: "go", args: ["vet", ...vet], cwd: "cli", env: goEnv });
      else checks.push({ name: "go", kind: "note", note: "only deleted Go packages changed and nothing imports them" });
      if (tests.length) checks.push({ name: "go test (changed packages)", kind: "run", cmd: "go", args: ["test", ...GO_TEST_FLAGS, ...tests], cwd: "cli", env: goEnv, timeoutMs: GO_STEP_TIMEOUT_MS, perPackage: true });
      const canaries = tests.filter((t) => CANARY_DIRS.includes(t.slice(2)));
      if (canaries.length) checks.push(linuxCheck("reader canaries (changed packages)", "canaries", { args: canaries, env: goEnv, perPackage: true }));
      if (stress && tests.length) checks.push(linuxCheck("Go timing stress (5 repetitions, changed packages)", "go-stress", { args: tests, env: goEnv, perPackage: true }));
    } else checks.push({ name: "go", kind: "note", skipped: true, note: "Go files or module metadata changed; Go checks run in CI (go is not on PATH)" });
  }
  const ciScript = changed.some((f) => f === "scripts/ci-ok/linux-ci.sh" || f === ".github/workflows/ci.yml");
  const workflows = ciScript || changed.some((f) => f.startsWith(".github/workflows/"));
  const goSource = goModChanged || goFiles.length > 0;
  const contractInput = changed.some((f) => f === "Makefile" || f.startsWith("schema/app-cli/"));
  const shared = (name, key, options = {}) => (goAvailable ? checks.push(linuxCheck(name, key, { env: goEnv, ...options }))
    : checks.push({ name, kind: "note", skipped: true, note: "go is not on PATH; CI runs it" }));
  if (!cloud) {
    if (goSource || ciScript) shared("release source guard", "releaseguard");
    if (goSource || ciScript || contractInput) shared("real-binary app contract", "app-contract");
  } else if (workflows || changed.some((f) => f.startsWith("cli/") || /^go\.work(\.sum)?$/.test(f) || f === "Makefile") || findRouteContracts(changed).length) {
    // D913: the full ci.yml commands, through the script CI runs.
    shared("reader route contracts", "routes", { env: { ...goEnv, ROUTE_BASE: base ?? "" } });
    shared("go vet and test (full suite)", "go-tests", { perPackage: true });
    shared("reader canaries", "canaries", { perPackage: true });
    shared("release source guard", "releaseguard");
    shared("real-binary app contract", "app-contract");
    if (stress) shared("Go timing stress (5 repetitions)", "go-stress", { args: ["./..."], perPackage: true });
  } else if (contractInput) shared("real-binary app contract", "app-contract");
  if (cloud && (allWebkit || changed.some((f) => CLOUD_COCKPIT_PATHS.test(f)))) {
    checks.push(nodeMatrixCheck("cockpit types and unit tests", "cockpit", 22));
    checks.push({ ...nodeMatrixCheck("cockpit full WebKit suite", "cockpit-webkit", 22), timeoutMs: 2 * GO_STEP_TIMEOUT_MS });
    if (stress) checks.push({ ...nodeMatrixCheck("WebKit timing stress (5 repetitions)", "cockpit-stress", 22), timeoutMs: 10 * GO_STEP_TIMEOUT_MS });
  }
  if (workflows || changed.some((f) => f.startsWith("codex/"))) {
    for (const major of [22, 24]) checks.push(nodeMatrixCheck(`Codex plugin Node ${major}`, "codex-matrix", major));
  }
  if (workflows || changed.some((f) => /^(claude-code|codex)\//.test(f))) {
    for (const key of ["claude-tests", "handshake-tests", "pin-cli", "pin-codexbar"]) checks.push(nodeMatrixCheck(key, key, 24));
  }
  if (workflows) {
    for (const key of ["data", "skill-package", "skill-evals"]) checks.push(nodeMatrixCheck(key, key, 24));
  }
  if (teProtoDiff) {
    // Opt-in (--te-proto-diff[=strict] or TE_PROTO_DIFF=1|strict): renders the D24 prototype and the built TE cockpit side by side and writes
    // a report. A missing prototype page is a recorded SKIP; strict also fails on unexplained differences. docs: desktop/cockpit/README.md.
    const cockpit = "desktop/cockpit";
    if (!cockpitDepsInstalled && !checks.some((c) => c.name === "cockpit dependencies")) checks.push({ name: "cockpit dependencies", kind: "run", cmd: "npm", args: ["ci", "--ignore-scripts"], cwd: cockpit });
    checks.push({ name: "te-proto-diff", kind: "run", cmd: "node", args: [`${cockpit}/tools/te-proto-diff.mjs`, ...(teProtoDiff === "strict" ? ["--strict"] : []), ...(teProtoDiffOut ? ["--out", teProtoDiffOut] : [])],
      timeoutMs: 1800000, skipWhen: /te-proto-diff: SKIP/, skipNote: "te-proto-diff: prototype page not found (set TE_PROTO_HTML or pass --proto); step skipped" });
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
export function runGrouped(cmd, args, { cwd, env, timeoutMs = 600000 } = {}) {
  return new Promise((ok) => {
    const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let error = null;
    let timedOut = false;
    groups.add(child.pid);
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.once("error", (e) => { error = e; });
    const timer = setTimeout(() => { timedOut = true; killGroup(child.pid); }, timeoutMs);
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
export function prFormatReport(body, paths) {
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
  needs.push("Decisions: D<n> ... (if you cite decisions): each D<n> needs an added test whose title names it as a delimited token, or write 'D<n> (no-build)'");
  return { fails, needs };
}

const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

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
  const snap = resolve(common, "preflight", `snap-${sha.slice(0, 12)}-${process.pid}`);
  mkdirSync(dirname(snap), { recursive: true });
  git(["worktree", "add", "--detach", "--force", snap, sha], root);
  const cleanup = () => {
    try { git(["worktree", "remove", "--force", snap], root); } catch { /* fall through */ }
    rmSync(snap, { recursive: true, force: true });
    try { git(["worktree", "prune"], root); } catch { /* best effort */ }
  };
  return { snap, cleanup };
}

const webkitInstalled = () => {
  const dir = process.env.PLAYWRIGHT_BROWSERS_PATH || resolve(process.env.HOME ?? "", ".cache/ms-playwright");
  return existsSync(dir) && readdirSync(dir).some((d) => /^webkit-\d+$/.test(d));
};

async function main() {
  const strict = process.argv.includes("--strict");
  const root = git(["rev-parse", "--show-toplevel"], process.cwd());
  if (git(["status", "--porcelain"], root)) {
    console.error("preflight: refusing to run with uncommitted changes. Commit (or move them out) first; the stamp must describe a commit.");
    return 2;
  }
  const head = git(["rev-parse", "HEAD"], root);
  const teProtoDiff = teProtoDiffMode(process.argv, process.env);
  const base = git(["merge-base", "origin/main", head], root);
  const changed = git(["diff", "--no-renames", "--name-only", `${base}..${head}`], root).split("\n").filter(Boolean);
  const goVersion = spawnSync("go", ["version"], { encoding: "utf8" });
  const goAvailable = goVersion.status === 0;
  const goEnv = goCheckEnv(goVersion.stdout);
  const cloud = process.argv.includes("--cloud");
  const userModules = resolve(root, "desktop/cockpit/node_modules");
  const common = resolve(root, git(["rev-parse", "--git-common-dir"], root));
  const ran = [];
  const skipped = [];
  let failed = 0;
  const port = String(await freePort());
  // One source of truth for PR-body rules: the gate's own code (scripts/check-pr-body.mjs). It reads the body file and the diff
  // against origin/main, so it runs in the worktree (clean, HEAD committed) rather than the snapshot.
  const bodyFile = prBodyFile(root, process.env, existsSync, process.argv, common);
  const format = prFormatReport(bodyFile ? readFileSync(bodyFile, "utf8") : null, changed);
  if (!bodyFile) {
    console.log("NOTE  pr-format: no PR body draft (--pr-body <file>, PR_BODY_FILE, .pr-body.md or .git/PR_BODY.md); not checked. For this diff the PR body must contain:");
    for (const n of format.needs) console.log(`        - ${n}`);
  } else {
    for (const f of format.fails) { failed++; console.log(`FAIL  pr-format: ${f}`); }
    if (!format.fails.length) { console.log("PASS  pr-format: Visual-change line"); ran.push("pr-format: Visual-change line"); }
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
  await withSnapshotAsync(root, head, async (snap) => {
    // Reuse the user's installed cockpit dependencies read-only through a symlink; never mutate the user's tree.
    const snapModules = resolve(snap, "desktop/cockpit/node_modules");
    // Not in cloud mode: its `npm ci` would empty the user's directory through the link.
    if (!cloud && existsSync(resolve(userModules, "typescript")) && !existsSync(snapModules)) symlinkSync(userModules, snapModules);
    const list = (dir, ok) => (existsSync(resolve(snap, dir)) ? readdirSync(resolve(snap, dir)).filter(ok).map((f) => `${dir}${f}`) : []);
    const cockpitTests = Object.fromEntries(
      list(COCKPIT_UNIT, (f) => f.endsWith(".test.mjs")).map((t) => [t, importedPaths(t, readFileSync(resolve(snap, t), "utf8"))]),
    );
    const scriptTests = Object.fromEntries(
      [...list("scripts/tests/", (f) => f.endsWith(".test.mjs")), ...list("scripts/", (f) => f.endsWith(".test.mjs"))].map((t) => [t, readFileSync(resolve(snap, t), "utf8")]),
    );
    const browserSpecs = Object.fromEntries(
      list(BROWSER, (f) => f.endsWith(".spec.mjs")).map((t) => [t, readFileSync(resolve(snap, t), "utf8")]),
    );
    const frozen = resolve(snap, "desktop/tests/cockpit/rocket-frozen.json");
    const rocketSpecs = existsSync(frozen) ? JSON.parse(readFileSync(frozen, "utf8")).browserSpecs : [];
    const cockpitDepsInstalled = existsSync(resolve(snapModules, "typescript"));
    const { goExistingDirs, goImporters } = goInfo(snap);
    const checks = selectChecks({ changed, base, cockpitTests, scriptTests, goAvailable, pythonAvailable: spawnSync("python3", ["--version"], { stdio: "ignore" }).status === 0, cockpitDepsInstalled, goExistingDirs, goImporters, browserSpecs, rocketSpecs, webkitAvailable: webkitInstalled(), allWebkit: process.argv.includes("--all-webkit"), teProtoDiff, teProtoDiffOut: teProtoDiff ? resolve(common, "preflight", "te-proto-diff") : null, goEnv, cloud, stress: process.argv.includes("--stress") || /timing|flak|race|timeout/i.test(git(["log", "--format=%s", `${base}..${head}`], root)) });
    console.log(`preflight: ${changed.length} changed file(s) vs ${base.slice(0, 9)} (merge-base with origin/main), HEAD ${head.slice(0, 9)}, checked in a detached snapshot of that commit`);
    for (const c of checks) {
      if (c.kind === "note") {
        console.log(`${c.skipped ? "UNAVAILABLE" : "NOTE"}  ${c.name}: ${c.note}`);
        if (c.skipped) skipped.push(c.note);
        continue;
      }
      if (c.clean) rmSync(resolve(snap, c.clean), { recursive: true, force: true });
      if (c.name === "cockpit compile") {
        // Compiled modules also import the checked-in study and shared JavaScript, which tsc does not emit.
        const compiled = resolve(snap, c.clean);
        mkdirSync(compiled, { recursive: true });
        for (const dir of ["study", "shared"]) symlinkSync(resolve(snap, c.cwd, dir), resolve(compiled, dir), "dir");
      }
      const label = `${c.name}: ${[c.cmd, ...c.args].join(" ")}`;
      const args = c.args[0] === "--test" ? ["--test", "--test-concurrency=1", ...c.args.slice(1)] : c.args; // never parallel
      const started = Date.now();
      const r = await runGrouped(c.cmd, args, { cwd: resolve(snap, c.cwd ?? "."), env: { ...process.env, COCKPIT_TEST_PORT: port, npm_config_fetch_retries: "1", npm_config_fetch_timeout: "30000", ...(c.env ?? {}) }, ...(c.timeoutMs ? { timeoutMs: c.timeoutMs } : {}) });
      const took = `${Math.round((Date.now() - started) / 1000)}s`;
      const perPackage = c.perPackage ? goPackageLines(`${r.stdout ?? ""}\n${r.stderr ?? ""}`) : [];
      if (perPackage.length) console.log(perPackage.map((l) => `      ${l}`).join("\n"));
      const outcome = checkOutcome(c, r);
      const skip = stepSkip(c, `${r.stdout ?? ""}${r.stderr ?? ""}`);
      if (outcome === "passed") { console.log(`PASS  ${label} (${took})`); ran.push(label); }
      else if (stampAllows(c, r)) {
        const note = skip ?? label;
        console.log(`UNAVAILABLE  ${label}${skip ? `: ${skip}` : ` (${took})`}`);
        skipped.push(note);
      } else {
        failed++;
        console.log(`${outcome === "unavailable" ? "UNAVAILABLE" : "FAIL"}  ${label} (${took}${r.timedOut ? "; timed out, process group killed" : ""})`);
        process.stdout.write(`${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `${r.error.message}\n` : ""}`.split("\n").slice(-40).join("\n"));
      }
    }
  });
  console.log(`preflight advisory results: ${ran.length} passed, ${failed} failed or blocking, ${skipped.length} unavailable. GitHub CI remains the evidence.`);
  if (failed) {
    rmSync(resolve(common, "preflight", `${head}.ok`), { force: true });   // an earlier passing stamp for this head no longer attests
    console.error(`preflight: ${failed} check(s) failed or could not run; no stamp written`);
    return 1;
  }
  if (strict && skipped.length) { rmSync(resolve(common, "preflight", `${head}.ok`), { force: true }); console.error(`preflight: --strict and ${skipped.length} check(s) skipped; no stamp written`); return 1; }
  const dir = resolve(common, "preflight");
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, `${head}.ok`), `${STAMP_HEADER}\n${ran.join("\n")}\n${skipped.map((n) => `${cloud ? "unavailable" : "skipped"}: ${n}`).join("\n")}${skipped.length ? "\n" : ""}`);
  console.log(`preflight: all ${ran.length} check(s) passed; stamp ${resolve(dir, `${head}.ok`)}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main());
