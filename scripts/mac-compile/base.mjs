// SPDX-License-Identifier: MIT
// #4305: whether a pull request Mac build proves its head although the merge base with main has moved since. The planner
// (pr.mjs) and the merge gate (merge-gates/evaluate.mjs) both ask macBaseCovers, so they cannot disagree.
import { ensure, git, isAncestor } from "../merge-gates/git.mjs";
import { macAffected } from "../merge-gates/rules.mjs";
import { forHosted, plan, ROOT, withTestTargets } from "./plan.mjs";

const ROCKET = "desktop/tests/cockpit/rocket-frozen.json";
const TREES = [ROOT, "clients/swift", "desktop/official-visuals", "desktop/third-party"];
const list = (cwd, ...args) => git(cwd, args).split("\0").filter(Boolean);

export const changedPaths = (cwd, base, sha) => list(cwd, "diff", "--no-renames", "--name-only", "-z", base, sha);

// What a plan of this head reads beside its changed paths.
export function planInputs(cwd, sha) {
  const files = list(cwd, "ls-tree", "-r", "-z", "--name-only", sha, "--", ...TREES);
  // D709: only exclusions already on main can take effect.
  const main = git(cwd, ["rev-parse", "origin/main"]).trim();
  const rocket = list(cwd, "ls-tree", "-z", "--name-only", main, "--", ROCKET).includes(ROCKET)
    ? JSON.parse(git(cwd, ["show", `${main}:${ROCKET}`])) : {};
  const texts = new Map();
  const read = (file) => {
    if (!texts.has(file)) texts.set(file, git(cwd, ["show", `${sha}:${file}`]));
    return texts.get(file);
  };
  return { files, rocket, read };
}

export const planRows = ({ changed, files, read, rocket }) =>
  forHosted(withTestTargets(plan(changed, files, read, rocket, macAffected), files, changed, read, { affected: macAffected }));

// Whether the rows of one plan build and test all that the rows of another do. More changed paths do not mean more tests:
// past APP_INTEGRATION_MAX_CLASSES touched classes a package is only built.
export function rowsCover(older, today) {
  const classes = (row) => row.filter.split("|");
  return today.every((row) => {
    const had = older.find((r) => r.dir === row.dir && (r.flags ?? "") === (row.flags ?? ""));
    if (!had) return false;
    if (row.mode === "build-tests" || had.mode === "skip") return true;
    return row.mode === "filter" && had.mode === "filter" && classes(row).every((name) => classes(had).includes(name));
  });
}

// A build against main at `recorded` proves `sha` against today's merge base `current` when a pull request that the head
// contains has landed in between, and the build left out nothing that a build against `current` would test.
// Anything Git cannot answer is a refusal. -> { ok, why, unreadable? }
export function macBaseCovers(cwd, recorded, current, sha) {
  const no = (why) => ({ ok: false, why });
  try {
    if (![recorded, current, sha].every((commit) => ensure(cwd, commit))) return { ...no("commit not found"), unreadable: true };
    if (!isAncestor(cwd, recorded, current)) return no("the recorded base is not an ancestor of the merge base");
    if (!isAncestor(cwd, current, sha)) return no("the head does not contain the merge base");
    const older = changedPaths(cwd, recorded, sha), today = changedPaths(cwd, current, sha);
    // The head can undo what the landed pull request changed: such a file differs from today's base only.
    const missed = today.find((path) => !older.includes(path));
    if (missed) return no(`the build did not count ${missed} as changed`);
    if (older.length === today.length) return { ok: true, why: "same changed files" };
    // The gate's clone has no file contents. One diff against the empty tree fetches them together, not one by one.
    const empty = git(cwd, ["hash-object", "-t", "tree", "/dev/null"]).trim();
    git(cwd, ["diff", "--shortstat", empty, sha, "--", ...TREES.map((dir) => `:(glob)${dir}/**/*.swift`)]);
    const inputs = planInputs(cwd, sha);
    if (!rowsCover(planRows({ changed: older, ...inputs }), planRows({ changed: today, ...inputs })))
      return no("the build left out a test that today's changed files select");
    return { ok: true, why: "the recorded base is an ancestor, nothing was left out" };
  } catch (error) {
    return { ...no(`the comparison cannot be read: ${String(error?.message).split("\n")[0]}`), unreadable: true };
  }
}
