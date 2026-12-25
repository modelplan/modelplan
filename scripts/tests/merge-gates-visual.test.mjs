// SPDX-License-Identifier: MIT
// The Visual-change line, the cockpit path lists and the TE captures of U11 cockpit web's `visual` job.
import test from "node:test";
import assert from "node:assert/strict";
import * as V from "../merge-gates/visual.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("Visual-change lines: names and aliases, commas or spaces, bold, several lines, none", () => {
  assert.deepEqual(V.parseVisualChange("Decision: D489\nVisual-change: grip, band\n"), { present: true, areas: ["grip", "band"] });
  assert.deepEqual(V.parseVisualChange("**Visual-change:** Levers  Canopy"), { present: true, areas: ["levers", "canopy"] });
  assert.deepEqual(V.parseVisualChange("Visual-change: grip\r\nvisual-change: `tape`"), { present: true, areas: ["grip", "tape"] });
  assert.deepEqual(V.parseVisualChange("Visual-change: none"), { present: true, areas: [] });
  assert.deepEqual(V.parseVisualChange("Visual change: grip\nsee Visual-change: grip in text"), { present: false, areas: [] }, "the key starts the line, hyphenated");
  assert.deepEqual(V.parseVisualChange(null), { present: false, areas: [] });
});

test("cockpit paths: a watched change counts, another does not, an unreadable list counts", () => {
  assert.ok(V.visualPathsChanged(["desktop/cockpit/web/cockpit.css"]) && !V.visualPathsChanged(["README.md"]) && V.visualPathsChanged(null));
});

const workflow = readFileSync(new URL("../../.github/workflows/u11-cockpit.yml", import.meta.url), "utf8");
// The shell of the first `run: |` block after the step that starts with this line.
function stepScript(first) {
  const lines = workflow.split("\n"), at = lines.findIndex((l) => l.trim() === first);
  assert.ok(at >= 0, `no step ${first}`);
  const run = lines.findIndex((l, i) => i > at && l.trim() === "run: |");
  const out = [];
  for (let i = run + 1; i < lines.length && (lines[i].startsWith("          ") || !lines[i].trim()); i++) out.push(lines[i].slice(10));
  return out.join("\n");
}
const scopeScript = () => stepScript("- id: scope");

test("queue-scope: the visual path list is the gate's; the visual job runs on the group's own watched changes", () => {
  // WP3.1: the visual job's own scope list (VISUAL_PATHS) mirrors the gate's; QUEUE_PATHS (the other checks) may add the shared
  // scripts they import, so it must cover every visual path too.
  const visualPaths = /VISUAL_PATHS: (.*)$/m.exec(workflow)[1];
  assert.equal(visualPaths, V.VISUAL_PATHS, "VISUAL_PATHS mirrors u11-cockpit.yml's visual scope");
  const queuePaths = /QUEUE_PATHS: (.*)$/m.exec(workflow)[1];
  for (const part of V.VISUAL_PATHS.slice(2, -1).split("|")) assert.ok(queuePaths.includes(part), part + " is in QUEUE_PATHS too");
  const visualJob = workflow.slice(workflow.indexOf("\n  visual:\n"));
  assert.match(visualJob, /if: \$\{\{ !cancelled\(\) && \(needs\.queue-scope\.outputs\.visual == 'true' \|\| inputs\.queue_visual == 'true'\) \}\}/);
  assert.doesNotMatch(visualJob.split("\n").slice(0, 6).join("\n"), /outputs\.run/, "the visual job never follows the tree-equal reuse");
});

test("queue-scope replay: tree-equal group whose head reverts a cockpit change main made since -> visual and tests run", () => {
  const dir = mkdtempSync(join(tmpdir(), "queue-scope-"));
  const g = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } }).trim();
  const scope = (base) => {
    const out = join(dir, ".out");
    writeFileSync(out, "");
    execFileSync("bash", ["-c", scopeScript()], { cwd: dir, env: { ...process.env, BASE: base, EVENT: "merge_group", GITHUB_WORKSPACE: fileURLToPath(new URL("../..", import.meta.url)), GITHUB_OUTPUT: out, QUEUE_PATHS: /QUEUE_PATHS: (.*)$/m.exec(workflow)[1], VISUAL_PATHS: V.VISUAL_PATHS, RUNNER_TEMP: dir }, stdio: ["ignore", "ignore", "inherit"] });
    return Object.fromEntries(readFileSync(out, "utf8").trim().split("\n").map((l) => l.split("=")));
  };
  try {
    g("init", "-q", "-b", "main");
    mkdirSync(join(dir, "desktop/cockpit/web"), { recursive: true });
    writeFileSync(join(dir, "desktop/cockpit/web/cockpit.css"), ".grip{color:#fff}\n"); writeFileSync(join(dir, "README.md"), "a\n");
    g("add", "-A"); g("commit", "-qm", "A");
    writeFileSync(join(dir, "desktop/cockpit/web/cockpit.css"), ".grip{color:#f00}\n");
    g("commit", "-qam", "B: main changes the grip"); const B = g("rev-parse", "HEAD");
    g("update-ref", "refs/remotes/origin/main", B);
    g("checkout", "-qb", "pr");
    writeFileSync(join(dir, "desktop/cockpit/web/cockpit.css"), ".grip{color:#fff}\n");
    g("commit", "-qam", "H: PR reverts the grip"); const H = g("rev-parse", "HEAD");
    g("checkout", "-q", "--detach", B); g("merge", "-q", "--no-ff", "--no-edit", H);
    assert.equal(g("rev-parse", "HEAD^{tree}"), g("rev-parse", `${H}^{tree}`), "tree-equal group");
    assert.deepEqual(scope(B), { visual: "true", run: "true" }, "both checks run against the queue base");
    // a group whose head changes no watched path against its base skips the visual job
    g("checkout", "-q", "--detach", B); writeFileSync(join(dir, "README.md"), "b\n"); g("commit", "-qam", "docs"); const D = g("rev-parse", "HEAD");
    g("checkout", "-q", "--detach", B); g("merge", "-q", "--no-ff", "--no-edit", D);
    assert.equal(scope(B).visual, "false");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// #2503: the TE step runs at the exact PR head, and a head from before #2442 has no capture tests to run. The step's own
// shell runs here as in the job: a shallow checkout that must learn whether the captures commit is an ancestor of the
// head. `node` and `npx` are stubs, and the npx stub fails as Playwright does when --grep matches no test.
const SPEC = "desktop/tests/cockpit/browser/te-models.spec.mjs", U11 = ".github/workflows/u11-cockpit.yml";
const captureSpec = "test(`TE display visual evidence: ${finish} ${locale}`, async () => {});\n";
const plainSpec = "test('TE pages', async () => {});\n";
const oldWorkflow = "name: U11 cockpit web\n";

// main: one commit before the captures, then the merge that brought them (standing in for #2442's merge commit). The head
// branches from `from` and changes `files` there (null removes one); two more commits keep that merge out of reach of a
// shallow fetch. since: what the step is told the captures commit is, if not that merge.
function runTeStep({ from, files = {}, since }) {
  const dir = mkdtempSync(join(tmpdir(), "te-step-"));
  const origin = join(dir, "origin"), ws = join(dir, "ws"), bin = join(dir, "bin"), temp = join(dir, "runner-temp");
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
  const g = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
  const put = (root, path, text, mode) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), text, { mode }); };
  const commit = (tree, message) => {
    for (const [path, text] of Object.entries(tree)) text === null ? rmSync(join(origin, path)) : put(origin, path, text);
    g(origin, "add", "-A"); g(origin, "commit", "-q", "--allow-empty", "-m", message);
    return g(origin, "rev-parse", "HEAD");
  };
  try {
    mkdirSync(origin); g(origin, "init", "-q", "-b", "main");
    for (const key of ["uploadpack.allowFilter", "uploadpack.allowAnySHA1InWant"]) g(origin, "config", key, "true");
    const main = { before: commit({ "desktop/cockpit/build.mjs": "\n", [SPEC]: plainSpec, [U11]: oldWorkflow }, "before the captures") };
    g(origin, "checkout", "-qb", "captures"); commit({ [SPEC]: captureSpec, [U11]: workflow }, "capture the TE pages");
    g(origin, "checkout", "-q", "main"); g(origin, "merge", "-q", "--no-ff", "--no-edit", "captures");
    main.after = g(origin, "rev-parse", "HEAD");
    g(origin, "checkout", "-qb", "head", main[from]);
    commit(files, "the PR"); commit({}, "more"); const head = commit({}, "and more");
    // The job's checkout: depth 2 of main, without the head's commit.
    execFileSync("git", ["clone", "-q", "--depth=2", "--single-branch", "--branch=main", `file://${origin}`, ws], { env, stdio: "ignore" });
    mkdirSync(join(ws, ".tmp/visual"), { recursive: true }); mkdirSync(temp);
    put(bin, "node", "#!/bin/sh\n", 0o755);
    put(bin, "npx", `#!/bin/sh
echo "$@" >> "$NPX_LOG"
grep -q 'TE display visual evidence' ../tests/cockpit/browser/te-models.spec.mjs || { echo 'Error: No tests found' >&2; exit 1; }
mkdir -p "$COCKPIT_TE_VISUAL_OUT"
`, 0o755);
    const output = join(dir, "output"), summary = join(dir, "summary"), npxLog = join(dir, "npx.log"), captures = join(ws, ".tmp/visual/te");
    for (const f of [output, summary, npxLog]) writeFileSync(f, "");
    const run = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", stepScript("- name: Render TE pages at the exact PR head")], { cwd: ws, encoding: "utf8",
      env: { ...env, PATH: `${bin}:${process.env.PATH}`, HEAD_SHA: head, TE_CAPTURES_SINCE: since ?? main.after, RUNNER_TEMP: temp, GITHUB_WORKSPACE: ws,
        COCKPIT_TE_VISUAL_OUT: captures, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, NPX_LOG: npxLog } });
    const headSha = join(captures, "head-sha.txt");
    return { head, status: run.status, log: run.stdout + run.stderr, output: readFileSync(output, "utf8"), summary: readFileSync(summary, "utf8"),
      npx: readFileSync(npxLog, "utf8"), headSha: existsSync(headSha) ? readFileSync(headSha, "utf8") : null };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("#2503 TE captures: a head from before #2442 is skipped with a recorded reason, not failed", () => {
  const r = runTeStep({ from: "before" });
  assert.equal(r.status, 0, r.log);
  const reason = `TE captures skipped: PR head ${r.head} is from before #2442 and has no capture tests. Merge main into the branch to get them.`;
  assert.ok(r.log.includes(`::notice title=TE captures skipped::${reason}\n`), r.log);
  assert.equal(r.summary, `${reason}\n`);
  assert.equal(r.output, "captures=skipped\n");
  assert.equal(r.npx, "", "nothing rendered");
  assert.equal(r.headSha, null);
});

test("#2503 TE captures: a head from #2442 on renders them as before", () => {
  const r = runTeStep({ from: "after" });
  assert.equal(r.status, 0, r.log);
  assert.match(r.npx, /^playwright test .* te-models\.spec\.mjs --grep TE display visual evidence\n$/);
  assert.equal(r.headSha, `${r.head}\n`);
  assert.equal(r.output, "");
  assert.equal(r.summary, "");
});

test("#2503 TE captures: a head from #2442 on that removes or renames the capture tests fails, never skips", () => {
  for (const [why, files] of [["renamed", { [SPEC]: plainSpec }], ["spec file removed", { [SPEC]: null }],
    ["tests and their workflow part removed", { [SPEC]: plainSpec, [U11]: oldWorkflow }]]) {
    const r = runTeStep({ from: "after", files });
    assert.equal(r.status, 1, `${why}: ${r.log}`);
    assert.match(r.log, /No tests found/, why);
    assert.equal(r.output, "", why);
    assert.equal(r.summary, "", why);
  }
});

test("#2503 TE captures: ancestry that cannot be determined renders as for a new head", () => {
  // An old head and a captures commit the remote does not have: a failed lookup must not read as "not an ancestor".
  const r = runTeStep({ from: "before", since: "0".repeat(39) + "1" });
  assert.equal(r.status, 1, r.log);
  assert.match(r.log, /::warning::cannot tell whether PR head [0-9a-f]{40} is from before #2442; rendering it/);
  assert.match(r.log, /No tests found/);
  assert.equal(r.output, "");
  assert.equal(r.summary, "");
});

test("#2503 TE captures: the pivot is #2442's merge commit on main", () => {
  assert.match(workflow, /^          TE_CAPTURES_SINCE: 6e8ff1f77d07f901da6067265e9b0e4da48d3998$/m);
});

test("#2503 TE captures: only a recorded skip drops the upload; a missing capture stays a hard failure", () => {
  const upload = workflow.slice(workflow.indexOf("- name: Preserve the TE captures"), workflow.indexOf("\n  # Native required check"));
  assert.match(upload, /^        if: github\.event_name == 'pull_request' && steps\.te\.outputs\.captures != 'skipped'$/m);
  assert.match(upload, /if-no-files-found: error/);
  assert.match(workflow, /- name: Render TE pages at the exact PR head\n        id: te\n/);
});
