// SPDX-License-Identifier: MIT
// WP3.2 prep (AUD-03): paired fixtures for the shared macOS cover reader (scripts/merge-gates/mac-cover.mjs). Each case is one
// queue commit G whose ci.yml (and, in the tail case, repo-checks.yml) run deferred its macOS legs to a later group C. Both
// evaluators must reach the same verdict on G: modelplan-gates (rules.mjs queueCommitState / macCoversState) and ci-ok mac-ok.
import { MAC_COVERED_STEP, MAC_RAN_STEP, MAC_TAIL_JOB } from "../../merge-gates/rules.mjs";

export const REPO = "modelplan/modelplan";
export const G = "1".repeat(40), C = "c".repeat(40), M = "2".repeat(40), X = "d".repeat(40);
const CI = ".github/workflows/ci.yml", RC = ".github/workflows/repo-checks.yml";
const LEG = { [CI]: "claude-code-macos", [RC]: "notices-macos" };
let id = 1000;
const job = (name, conclusion = "success", steps = []) => ({ id: id++, name, status: "completed", conclusion, steps: steps.map((s) => ({ name: s, conclusion: "success" })) });
const run = (path, sha, pr, over = {}) => ({ id: id++, workflow_id: path, path, name: path.split("/").pop(), event: "merge_group", status: "completed", conclusion: "success", run_attempt: 2,
  head_sha: sha, head_branch: "gh-readonly-queue/main/pr-" + pr + "-" + M, head_repository: { full_name: REPO }, created_at: "2026-12-06T09:00:00Z", ...over });
// G's deferred run: green, the macOS leg skipped, the defer job records "covered by a later group".
const deferred = (path) => ({ run: run(path, G, 7), jobs: [job("checks"), job(MAC_TAIL_JOB, "success", [MAC_COVERED_STEP]), job(LEG[path], "skipped")] });
// C's covering run: its macOS legs selected and run (leg conclusion as given).
const covering = (path, leg = "success", over = {}) => ({ run: run(path, C, 8, over), jobs: [job("checks"), job(MAC_TAIL_JOB, "success", [MAC_RAN_STEP]), job(LEG[path], leg)] });

// expect: the verdict both evaluators must give on G. contains: which cover SHAs contain G.
export function cases() {
  const one = (name, expect, { cover = covering(CI), covers = cover ? [cover] : [], contains = [C], unreadable = null, why = null } = {}) =>
    ({ name, expect, why, workflows: [CI], deferred: [deferred(CI)], covers, contains, unreadable });
  return [
    one("valid tail coverage", "success"),
    one("missing cover (no later merge_group run)", "failure", { cover: null, why: /no covering run/ }),
    one("unreadable cover list", "failure", { unreadable: "covers", why: /no covering run/ }),
    one("unreadable jobs of the deferred run", "pending", { unreadable: "deferred-jobs", why: /jobs not read/ }),
    one("discarded cover (its commit does not contain G)", "failure", { contains: [], why: /no covering run/ }),
    one("red cover (macOS leg failed)", "failure", { cover: covering(CI, "failure"), why: /no covering run/ }),
    one("skipped tail leg in the cover", "failure", { cover: covering(CI, "skipped"), why: /no covering run/ }),
    one("cover from another repository", "failure", { cover: covering(CI, "success", { head_repository: { full_name: "someone/fork" } }), why: /no covering run/ }),
    // Two deferred workflows, one tail group C runs one macOS leg set for both.
    { name: "one Mac leg set covers both deferred workflows", expect: "success", workflows: [CI, RC], deferred: [deferred(CI), deferred(RC)],
      covers: [covering(CI), covering(RC)], contains: [C], unreadable: null, oneLegSet: C },
  ];
}

// The injected I/O for one case (mac-cover.mjs deps).
export function depsFor(c) {
  const all = [...c.deferred, ...c.covers];
  const jobsOf = new Map(all.map((x) => [x.run.id, x.jobs]));
  return {
    repo: REPO,
    runJobs: async (r) => {
      if (c.unreadable === "deferred-jobs" && c.deferred.some((d) => d.run.id === r.id)) throw new Error("HTTP 502");
      if (!jobsOf.has(r.id)) throw new Error("unknown run");
      return jobsOf.get(r.id);
    },
    mergeGroupRuns: async (file) => {
      if (c.unreadable === "covers") throw new Error("HTTP 502");
      return c.covers.map((x) => x.run).filter((r) => r.path.endsWith("/" + file));
    },
    contains: async (groupSha, coverSha) => groupSha === G && c.contains.includes(coverSha),
  };
}
// G's queue runs as the evaluators see them (fresh copies; the reader annotates them).
export const queueRunsFor = (c) => c.deferred.map((d) => ({ ...d.run }));
