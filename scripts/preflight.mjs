// SPDX-License-Identifier: MIT
// Advisory Linux preflight in a detached snapshot of HEAD.
// node scripts/preflight.mjs [--strict] [--all-webkit] [--stress] [--pr-body <file>] [--te-proto-diff[=strict]]
// Hosted CI remains the evidence. The local stamp is for the push guard.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findRouteContracts } from "./merge-gates/route-contracts.mjs";
import { portTouch, referenceGroups } from "./merge-gates/rules.mjs";
import { parseVisualChange, visualPathsChanged } from "./merge-gates/visual.mjs";

export const STAMP_HEADER = "preflight v1";
const SKILL_PATHS = ["skills/model-plan/", "claude-code/skills/", "codex/skills/", "scripts/package-skill.mjs"];
const GUI_MAP_PATHS = [/^desktop\/native\/.*\.swift$/, /^desktop\/native\/tools\/ci\/gui-test-map\.json$/, /^scripts\/merge-gates\//];
// Inputs of scripts/third-party-notices.py; the same list repo-checks.yml scopes its notices step by.
export const NOTICE_INPUTS = /^(desktop|cli|clients|LICENSES)\/|^go\.work(\.sum)?$|(^|\/)Package\.(swift|resolved)$|^\.github\/workflows\/(release|repo-checks)\.yml$|^scripts\/third-party-notices\.py$|^scripts\/tests\/test_third_party_notices\.py$/;

// The notices script reports a failed `go list` as "notice check failed: Command '['go', ...". With GOPROXY=off that is a missing module cache, not a notice problem.
export const NOTICE_GO_FAILURE = /notice check failed: Command '\['go',/;
export const NOTICE_CACHE_SKIP = "pr-format: third-party notices: Go module cache missing; CI runs this check";
// A failed run step whose output matches c.skipWhen is a SKIP (returns c.skipNote); any other failure stays a failure (null).
export function stepSkip(c, output) {
  return c.skipWhen && c.skipWhen.test(output) ? (c.skipNote ?? c.name) : null;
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

// Per-package result lines of a go test run ("ok  pkg 12.3s", "FAIL pkg 600.0s", timeouts), for the preflight log.
export function goPackageLines(output) {
  return output.split("\n").filter((l) => /^(ok|FAIL|\?)\s/.test(l) || /^--- FAIL/.test(l) || /panic: test timed out after/.test(l)).map((l) => l.trimEnd());
}

export const CI_TIMEOUT_MS = 3600000;

// ci.yml's go-version "1.24" resolves to the newest 1.24 patch.
export const CI_GO_TOOLCHAIN = "go1.24.13";
// The environment that runs the Go checks on CI's Go, from `go version` output: {} for a local 1.24, GOTOOLCHAIN (fetched once)
// for another Go 1.21 or newer. null when there is no Go that can switch toolchains.
export function goCheckEnv(versionOutput) {
  const minor = Number(/\bgo1\.(\d+)/.exec(versionOutput ?? "")?.[1]);
  if (!(minor >= 21)) return null;
  return minor === 24 ? {} : { GOTOOLCHAIN: CI_GO_TOOLCHAIN };
}

// Only recognize specific environmental diagnostics. A timeout, assertion, compiler
// error or missing test is a failure even when another package could not download.
export function checkOutcome(step, result) {
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (result.timedOut) return "failed";
  if (stepSkip(step, output)) return "unavailable";
  if (result.status === 0) return "passed";
  if (/^--- FAIL:|^not ok |^✖ |panic:|AssertionError|error TS\d+/m.test(output)) return "failed";
  if (result.error?.code === "ENOENT" || result.status === 127 ||
      /module lookup disabled by GOPROXY|(?:https?:.*(?:dial tcp|i\/o timeout|TLS handshake timeout|403 Forbidden|502 Bad Gateway|connection refused))|(?:ENETUNREACH|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ETIMEDOUT)|npm (?:ERR!|error) code E(?:403|502)|Executable doesn't exist at|Host system is missing dependencies|toolchain not available|go: download go1\.\d+|UNAVAILABLE: toolchain|checksums\.txt (?:403|429|5\d\d)|UND_ERR_CONNECT_TIMEOUT/i.test(output)) return "unavailable";
  return "failed";
}

function linuxCheck(name, key, options = {}) {
  return { name, kind: "run", cmd: "bash", args: ["scripts/ci-ok/linux-ci.sh", key], timeoutMs: CI_TIMEOUT_MS, ...options };
}

const NO_GO_NOTE = "no Go 1.21 or newer on PATH to run CI's Go 1.24";

function nodeMatrixCheck(name, key, major) {
  const step = linuxCheck(name, key);
  if (Number(process.versions.node.split(".")[0]) === major) return step;
  return { ...step, cmd: "npm", args: ["exec", "--yes", `--package=node@${major}`, "--", step.cmd, ...step.args] };
}

// Pure selection. input: changed (repo-relative paths),
// scriptTests {path: file text}, goAvailable. Returns [{name, kind: "run"|"note", cmd?, args?, cwd?, note?}].
export function selectChecks({ changed, scriptTests = {}, goAvailable = false, goEnv = {}, pythonAvailable = true, cockpitDepsInstalled = true, allWebkit = false, teProtoDiff = false, teProtoDiffOut = null, base = null, stress = false }) {
  const checks = [
    { name: "source policy", kind: "run", cmd: "node", args: ["scripts/check-source-policy.mjs"] },
    { name: "changelog fragments", kind: "run", cmd: "node", args: ["scripts/changelog.mjs", "--check"] },
  ];
  const changedSet = new Set(changed);
  const nodeTest = (name, files) => files.length && checks.push({ name, kind: "run", cmd: "node", args: ["--test", ...files] });

  const workflows = changed.some((f) => f.startsWith(".github/workflows/") || f === "scripts/ci-ok/linux-ci.sh");
  const cockpit = allWebkit || changed.some((f) => /^(desktop\/(cockpit|tests\/cockpit|shared|official-visuals)\/|\.github\/workflows\/u11-cockpit\.yml$)/.test(f));
  if (cockpit) checks.push(nodeMatrixCheck("cockpit full WebKit suite", "cockpit", 22));
  if (cockpit && stress) checks.push(nodeMatrixCheck("WebKit timing stress (5 repetitions)", "cockpit-stress", 22));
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
  if (base) checks.push({ name: "reader route inputs", kind: "run", cmd: "node", args: ["scripts/merge-gates/route-contracts.mjs", "--inputs-only", "--base", base] });
  const goChanged = changed.some((f) => f.startsWith("cli/") || /^go\.work(\.sum)?$/.test(f) || f === "Makefile");
  if (goChanged || workflows || findRouteContracts(changed).length) {
    for (const [name, key] of [["reader route contracts", "routes"], ["go vet and test (full suite)", "go-tests"],
      ["reader canaries", "canaries"], ["release source guard", "releaseguard"], ["real-binary app contract", "app-contract"]]) {
      if (goAvailable) checks.push(linuxCheck(name, key, { env: { ...goEnv, ROUTE_BASE: base ?? "" }, perPackage: true }));
      else checks.push({ name, kind: "note", skipped: true, note: NO_GO_NOTE });
    }
  }
  if (goChanged && stress) {
    const packages = ["./..."];
    if (goAvailable) checks.push(linuxCheck("Go timing stress (5 repetitions)", "go-stress", { args: ["scripts/ci-ok/linux-ci.sh", "go-stress", ...packages], env: goEnv }));
    else checks.push({ name: "Go timing stress", kind: "note", skipped: true, note: NO_GO_NOTE });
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
  const goEnv = goCheckEnv(goVersion.stdout);
  const goAvailable = goEnv !== null;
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
      console.log(`UNAVAILABLE  pr body: ${note}`);
      process.stdout.write(`${r.stdout ?? ""}${r.stderr ?? ""}`);
      skipped.push(note);
    } else { failed++; console.log(`FAIL  ${label}`); process.stdout.write(`${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `${r.error.message}\n` : ""}`); }
  }
  await withSnapshotAsync(root, head, async (snap) => {
    const list = (dir, ok) => (existsSync(resolve(snap, dir)) ? readdirSync(resolve(snap, dir)).filter(ok).map((f) => `${dir}${f}`) : []);
    const scriptTests = Object.fromEntries(
      [...list("scripts/tests/", (f) => f.endsWith(".test.mjs")), ...list("scripts/", (f) => f.endsWith(".test.mjs"))].map((t) => [t, readFileSync(resolve(snap, t), "utf8")]),
    );
    const checks = selectChecks({ changed, base, scriptTests, goAvailable, goEnv: goEnv ?? {}, pythonAvailable: spawnSync("python3", ["--version"], { stdio: "ignore" }).status === 0, cockpitDepsInstalled: false, allWebkit: process.argv.includes("--all-webkit"), stress: process.argv.includes("--stress") || /timing|flak|race|timeout/i.test(git(["log", "--format=%s", `${base}..${head}`], root)), teProtoDiff, teProtoDiffOut: teProtoDiff ? resolve(common, "preflight", "te-proto-diff") : null });
    console.log(`preflight: ${changed.length} changed file(s) vs ${base.slice(0, 9)} (merge-base with origin/main), HEAD ${head.slice(0, 9)}, checked in a detached snapshot of that commit`);
    for (const c of checks) {
      if (c.kind === "note") {
        console.log(`${c.skipped ? "UNAVAILABLE" : "NOTE"}  ${c.name}: ${c.note}`);
        if (c.skipped) skipped.push(`${c.name}: ${c.note}`);
        continue;
      }
      const label = `${c.name}: ${[c.cmd, ...c.args].join(" ")}`;
      const args = c.args[0] === "--test" ? ["--test", "--test-concurrency=1", ...c.args.slice(1)] : c.args; // never parallel
      const started = Date.now();
      const r = await runGrouped(c.cmd, args, { cwd: resolve(snap, c.cwd ?? "."), env: { ...process.env, COCKPIT_TEST_PORT: port, npm_config_fetch_retries: "1", npm_config_fetch_timeout: "30000", ...(c.env ?? {}) }, ...(c.timeoutMs ? { timeoutMs: c.timeoutMs } : {}) });
      const took = `${Math.round((Date.now() - started) / 1000)}s`;
      const perPackage = c.perPackage ? goPackageLines(`${r.stdout ?? ""}\n${r.stderr ?? ""}`) : [];
      if (perPackage.length) console.log(perPackage.map((l) => `      ${l}`).join("\n"));
      const outcome = checkOutcome(c, r);
      if (outcome === "passed") { console.log(`PASS  ${label} (${took})`); ran.push(label); }
      else {
        if (outcome === "unavailable") {
          console.log(`UNAVAILABLE  ${label} (${took})`);
          skipped.push(label);
        } else {
          failed++;
          console.log(`FAIL  ${label} (${took}${r.timedOut ? "; timed out" : ""})`);
        }
        process.stdout.write(`${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `${r.error.message}\n` : ""}`.split("\n").slice(-40).join("\n"));
      }
    }
  });
  console.log(`preflight advisory results: ${ran.length} passed, ${failed} failed, ${skipped.length} unavailable. GitHub CI remains the evidence.`);
  if (failed) {
    rmSync(resolve(common, "preflight", `${head}.ok`), { force: true });   // an earlier passing stamp for this head no longer attests
    console.error(`preflight: ${failed} check(s) failed; no stamp written`);
    return 1;
  }
  if (strict && skipped.length) { rmSync(resolve(common, "preflight", `${head}.ok`), { force: true }); console.error(`preflight: --strict and ${skipped.length} check(s) unavailable; no stamp written`); return 1; }
  const dir = resolve(common, "preflight");
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, `${head}.ok`), `${STAMP_HEADER}\n${ran.join("\n")}\n${skipped.map((n) => `unavailable: ${n}`).join("\n")}${skipped.length ? "\n" : ""}`);
  console.log(`preflight: advisory stamp ${resolve(dir, `${head}.ok`)}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main());
