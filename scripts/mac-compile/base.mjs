// SPDX-License-Identifier: MIT
// #4305: whether a pull request Mac build proves its head although the merge base with main has moved since. The planner
// (pr.mjs) and the merge gate (merge-gates/evaluate.mjs) both ask macBaseCovers, so they cannot disagree.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensure, git, gitEnv, provesAncestor, timeFor } from "../merge-gates/git.mjs";
import { macAffected } from "../merge-gates/rules.mjs";
import { forHosted, LEFT_OUT, plan, ROOT, withTestTargets } from "./plan.mjs";

const ROCKET = "desktop/tests/cockpit/rocket-frozen.json";
const PLANNER = "scripts/mac-compile/plan.mjs";
const TREES = [ROOT, "clients/swift", "desktop/official-visuals", "desktop/third-party"];
export const GUI_STEP = "App integration tests, GUI classes that name a changed type";
// pr-gui-classes.sh stops at 280 s (GUI_SECONDS) and then names classes that did not fit. A shorter step ran them all.
export const GUI_UNCAPPED_MS = 270_000;
const GUI_CODE = ["pr-gui-classes.sh", "gui_test_selection.py", "native_test_partition.py"].map((name) => `${ROOT}/tools/ci/${name}`);
const UNSTABLE = `${ROOT}/tools/ci/gui-unstable.json`;
const GUI_READS = ["**/*.swift", "**/Package.resolved", `${ROOT}/tools/ci/native-test-partition.json`,
  "desktop/tests/shared/**/*.json", "schema/app-cli/surfaces/scenes.json"].map((glob) => `:(glob)${glob}`);
const list = (cwd, ...args) => git(cwd, args).split("\0").filter(Boolean);

export const changedPaths = (cwd, base, sha) => list(cwd, "diff", "--no-renames", "--name-only", "-z", base, sha);

// D709: what a plan leaves out comes from a commit of main, never from the head.
export function exclusions(cwd, main) {
  const json = (file) => list(cwd, "ls-tree", "-z", "--name-only", main, "--", file).includes(file)
    ? JSON.parse(git(cwd, ["show", `${main}:${file}`])) : {};
  return { rocket: json(ROCKET), skips: json(LEFT_OUT).skips ?? {} };
}

// What a plan of this head reads beside its changed paths and the exclusions.
export function planInputs(cwd, sha) {
  const files = list(cwd, "ls-tree", "-r", "-z", "--name-only", sha, "--", ...TREES);
  const texts = new Map();
  const read = (file) => {
    if (!texts.has(file)) texts.set(file, git(cwd, ["show", `${sha}:${file}`]));
    return texts.get(file);
  };
  return { files, read };
}

export const planRows = ({ changed, files, read, rocket, skips }) =>
  forHosted(withTestTargets(plan(changed, files, read, rocket, macAffected, skips), files, changed, read, { affected: macAffected }));

// Whether the rows of one plan build and test all that the rows of another do. More changed paths do not mean more tests:
// past APP_INTEGRATION_MAX_CLASSES touched classes a package is only built.
export function rowsCover(older, today) {
  const names = (text) => text.split("|").filter(Boolean);
  const within = (some, all) => names(some).every((name) => names(all).includes(name));
  return today.every((row) => {
    const had = older.find((r) => r.dir === row.dir && (r.flags ?? "") === (row.flags ?? ""));
    if (!had) return false;
    if (row.mode === "build-tests") return true;
    if (!within(had.skip, row.skip)) return false;
    return had.mode === "skip" || row.mode === "filter" && had.mode === "filter" && within(row.filter, had.filter);
  });
}

// The gate's clone has no file contents. A diff fetches what it reads together, not one file at a time.
const emptyTree = (cwd) => git(cwd, ["hash-object", "-t", "tree", "/dev/null"]).trim();
const fetchTogether = (cwd, from, to, paths) => git(cwd, ["diff", "--no-renames", "--shortstat", from, to, "--", ...paths]);

// The plan was made from some main between the recorded base and the one the job merged into. Every state of the
// exclusions in that range has to give a plan that covers today's.
function plansCover(cwd, { recorded, merged, main, sha, older, today }) {
  const between = (to, ...files) => git(cwd, ["log", "--first-parent", "-m", "--format=%H", `${recorded}..${to}`, "--", ...files]).split("\n").filter(Boolean);
  if (between(main, PLANNER).length) return `${PLANNER} has changed on main since`;
  const inputs = planInputs(cwd, sha);
  const now = planRows({ changed: today, ...inputs, ...exclusions(cwd, main) });
  for (const then of new Set([recorded, merged, ...between(merged, ROCKET, LEFT_OUT)]))
    if (!rowsCover(planRows({ changed: older, ...inputs, ...exclusions(cwd, then) }), now)) return "the build left out a test that today's changed files select";
  return null;
}

// The files of GUI_READS at a tree, as plain files: nothing else of a pull request is written, and none of it is run.
function writeSources(cwd, treeish, root) {
  const files = list(cwd, "diff", "--no-renames", "--no-abbrev", "--raw", "-z", emptyTree(cwd), treeish, "--", ...GUI_READS);
  const entries = [];
  for (let i = 0; i < files.length; i += 2) {
    const [, mode, , oid] = files[i].split(" ");
    if (!mode.startsWith("100")) throw new Error(`${files[i + 1]} is no plain file`);
    entries.push({ oid, file: path.join(root, files[i + 1]) });
  }
  const out = execFileSync("git", ["cat-file", "--batch"], { cwd, env: gitEnv(), input: entries.map((e) => e.oid + "\n").join(""), maxBuffer: 256 << 20, timeout: timeFor(120_000) });
  let at = 0;
  for (const { oid, file } of entries) {
    const end = out.indexOf(10, at), [name, type, size] = out.toString("latin1", at, end).split(" ");
    if (name !== oid || type !== "blob") throw new Error(`cannot read ${oid}`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, out.subarray(end + 1, end + 1 + Number(size)));
    at = end + 2 + Number(size);
  }
}

// The GUI classes of the job (pr-gui-classes.sh) are chosen by changed lines, not by files: a line that landed and that the
// head took back is in today's diff only.
function guiCovers(cwd, { merged, main, current, sha, step }) {
  const tree = git(cwd, ["merge-tree", "--write-tree", "--no-messages", merged, sha]).trim().split("\n")[0];
  for (const file of GUI_CODE)
    if (git(cwd, ["rev-parse", `${tree}:${file}`]) !== git(cwd, ["rev-parse", `${main}:${file}`])) return `${file} has changed on main since`;
  // gui_order.py takes an unreadable list for an empty one, so an error has to show here.
  for (const commit of [merged, main]) if (list(cwd, "ls-tree", "-z", "--name-only", commit, "--", UNSTABLE).length) git(cwd, ["show", `${commit}:${UNSTABLE}`]);
  const dir = mkdtempSync(path.join(tmpdir(), "mac-base-"));
  try {
    for (const [from, to] of [[sha, tree], [merged, tree], [current, sha]]) fetchTogether(cwd, from, to, GUI_READS);
    const asked = [{ root: path.join(dir, "then"), base: merged, head: tree, main: merged, past: true },
      { root: path.join(dir, "now"), base: current, head: sha, main, past: false }];
    for (const { root, head } of asked) writeSources(cwd, head, root);
    const [then, now] = JSON.parse(execFileSync("python3", ["-I", fileURLToPath(new URL("gui_order.py", import.meta.url)), JSON.stringify(asked)], {
      encoding: "utf8", maxBuffer: 64 << 20, timeout: timeFor(120_000), stdio: ["ignore", "pipe", "pipe"],
      env: { ...gitEnv(), GIT_DIR: git(cwd, ["rev-parse", "--absolute-git-dir"]).trim() } }));
    if (!now.order.length) return null;
    if (step?.conclusion !== "success") return "the build has no result of its GUI classes";
    if (JSON.stringify(then.reasons) !== JSON.stringify(now.reasons)) return "what main lets the GUI classes leave out has changed since";
    const missed = now.order.find((name) => !then.order.includes(name));
    if (missed) return `the build did not select the GUI class ${missed}`;
    const took = Date.parse(step.completed_at) - Date.parse(step.started_at);
    if (!(took >= 0 && took < GUI_UNCAPPED_MS) && now.order.some((name, i) => name !== then.order[i]))
      return "the GUI classes of the build may not have fitted into its time cap";
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A build `job` against main at `recorded` proves `sha` against today's merge base `current` when a pull request that the
// head contains has landed in between, and the build left out nothing that a build against `current` would test. What the
// build did is taken from its own steps and from main as it was then, not from today's rules.
// Anything Git cannot answer is a refusal. -> { ok, why, unreadable? }
export function macBaseCovers(cwd, recorded, current, sha, job, main = "origin/main") {
  const no = (why) => ({ ok: false, why });
  try {
    const step = (name) => (job?.steps ?? []).filter((s) => name.test(s.name));
    const merges = step(new RegExp(`^Merge head ${sha} into base [0-9a-f]{40}$`));
    if (merges.length !== 1 || merges[0].conclusion !== "success") return no("the build does not say which main it merged");
    const merged = merges[0].name.slice(-40);
    main = git(cwd, ["rev-parse", `${main}^{commit}`]).trim();
    if (![recorded, current, sha, merged].every((commit) => ensure(cwd, commit))) return { ...no("commit not found"), unreadable: true };
    if (!provesAncestor(cwd, recorded, current)) return no("the recorded base is not an ancestor of the merge base");
    if (!provesAncestor(cwd, current, sha)) return no("the head does not contain the merge base");
    if (!provesAncestor(cwd, recorded, merged) || !provesAncestor(cwd, merged, main)) return no("the main that the build merged does not lie between the recorded base and today's main");
    const older = changedPaths(cwd, recorded, sha), today = changedPaths(cwd, current, sha);
    // The head can undo what the landed pull request changed: such a file differs from today's base only.
    const missed = today.find((file) => !older.includes(file));
    if (missed) return no(`the build did not count ${missed} as changed`);
    fetchTogether(cwd, emptyTree(cwd), sha, GUI_READS);
    const left = plansCover(cwd, { recorded, merged, main, sha, older, today })
      ?? guiCovers(cwd, { merged, main, current, sha, step: step(new RegExp(`^${GUI_STEP}$`))[0] });
    return left ? no(left) : { ok: true, why: "the recorded base is an ancestor, nothing was left out" };
  } catch (error) {
    return { ...no(`the comparison cannot be read: ${String(error?.stderr || error?.message).trim().split("\n").at(-1)}`), unreadable: true };
  }
}
