#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #4305: a pull request lands on main and the comparison base of a ready one that contains it moves. Its head is the same,
// so no pull_request event follows. This starts its "mac pr" by dispatch; the planner (mac-compile/pr.mjs) plans and
// dedupes it as a start by hand. It decides no proof: the merge gate accepts what it accepted before.
//
//   env GITHUB_TOKEN, GITHUB_REPOSITORY, BEFORE (main before the push), RUN_ID (this run)
//   The checkout is main's, with full history.
import { pathToFileURL } from "node:url";
import { readCaptures } from "./design-captures-plan.mjs";
import { decide } from "./mac-compile/pr.mjs";
import { ensure, git, mergeBase } from "./merge-gates/git.mjs";
import { client } from "./merge-gates/github.mjs";
import { MAC_PR_WORKFLOW, macBuildJob, macBuildMatchesBase, macComparison, macPrRunsOf } from "./merge-gates/rules.mjs";

const WORKFLOW = `/actions/workflows/${MAC_PR_WORKFLOW.split("/").pop()}`;
const RECORD = /^Mac comparison base (main|parent):[0-9a-f]{40}$/;
const NOT_STARTED = new Set(["queued", "waiting", "pending"]);

// Does this run build the head against `comparison`, or is it still to? A running attempt that has recorded no base yet
// counts only once its plan started after the push: a queued label event may skip the plan. A plan from before the push
// read the old one. A re-run of the failed jobs runs no plan again, so its build takes the newest earlier plan's base.
// Where that cannot be told apart, this starts: a second start costs less than a head that nothing builds.
export function buildsFor(run, jobs, comparison, pushedAt) {
  if (run.status === "completed") {
    const build = macBuildJob(jobs);
    return build !== null && macBuildMatchesBase(build, comparison);
  }
  const latest = jobs.filter((j) => (j.run_attempt ?? 1) === (run.run_attempt ?? 1));
  const record = macBuildJob(latest)?.steps?.find((s) => RECORD.test(s.name));
  if (record) return record.name === `Mac comparison base ${comparison}`;
  const plan = jobs.filter((j) => j.name === "plan").sort((a, b) => (b.run_attempt ?? 1) - (a.run_attempt ?? 1))[0];
  if (!plan || NOT_STARTED.has(plan.status)) return false;
  return plan.conclusion !== "skipped" && Date.parse(plan.started_at) >= pushedAt;
}

// -> the numbers of the pull requests that got a start. repoGit: { base(a, b), changed(base, sha) }.
export async function startMovedBases({ gh, repo, before, pushedAt, repoGit, registry, log = console.log }) {
  const started = [], failed = [];
  for (const pr of await gh.all("/pulls?state=open&base=main")) {
    if (pr.draft || pr.head.repo?.full_name !== repo) continue;
    const { number, head: { sha } } = pr;
    try {
      const base = repoGit.base("origin/main", sha);
      if (base === repoGit.base(before, sha)) continue;
      if (!decide({ pr, paths: repoGit.changed(base, sha), registry, event: "workflow_dispatch" }).mac) continue;
      const { workflow_runs: all } = await gh.get(`${WORKFLOW}/runs?head_sha=${sha}&per_page=100`);
      // A head that never had a run has no build that the move made stale.
      const runs = macPrRunsOf(all, { number, head: sha, repo });
      if (!runs.length) continue;
      const comparison = macComparison(pr, base);
      let covered = false;
      for (const run of runs) {
        covered = buildsFor(run, await gh.all(`/actions/runs/${run.id}/jobs?filter=all`, "jobs"), comparison, pushedAt);
        if (covered) break;
      }
      if (covered) continue;
      // Read again: a start for a replaced head would take the place of the newer head's waiting run.
      const live = await gh.get(`/pulls/${number}`);
      if (live.state !== "open" || live.draft || live.head.sha !== sha || live.base.ref !== "main") continue;
      await gh.post(`${WORKFLOW}/dispatches`, { ref: live.head.ref, inputs: { pr: String(number), sha } }, { retry: false });
      log(`#${number} at ${sha.slice(0, 8)}: started mac pr against ${comparison}`);
      started.push(number);
    } catch (error) {
      log(`::warning title=mac pr moved base::#${number}: ${String(error?.message).replace(/[\r\n]+/g, " ")}`);
      failed.push(number);
    }
  }
  if (failed.length) throw new Error(`not checked or not started: ${failed.map((n) => `#${n}`).join(", ")}; re-run this job`);
  return started;
}

export const checkoutGit = (cwd) => ({
  base(a, sha) {
    const found = ensure(cwd, sha) && mergeBase(cwd, a, sha);
    if (!found) throw new Error(`no merge base of ${a} and ${sha}`);
    return found;
  },
  changed: (base, sha) => git(cwd, ["diff", "--no-renames", "--name-only", "-z", base, sha]).split("\0").filter(Boolean),
});

async function main() {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_API_URL: api, BEFORE, RUN_ID } = process.env;
  if (!/^[0-9a-f]{40}$/.test(BEFORE ?? "")) throw new Error("need main's commit before the push");
  const gh = client({ repo, token, api });
  // This run was created by the push, so its creation time is the time of the move.
  const pushedAt = Date.parse((await gh.get(`/actions/runs/${RUN_ID}`)).created_at);
  if (!Number.isFinite(pushedAt)) throw new Error("cannot read the time of this run");
  const started = await startMovedBases({ gh, repo, before: BEFORE, pushedAt, repoGit: checkoutGit("."), registry: readCaptures() });
  console.log(`Started: ${started.length ? started.map((n) => `#${n}`).join(", ") : "none"}.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((error) => {
  console.log(`::error title=mac pr moved base::${error.message.replace(/[\r\n]+/g, " ")}`);
  process.exitCode = 1;
});
