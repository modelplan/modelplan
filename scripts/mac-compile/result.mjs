// SPDX-License-Identifier: MIT
import { appendFileSync } from "node:fs";
import { client } from "../merge-gates/github.mjs";
import { COMPILE_CONTEXT } from "../merge-gates/rules.mjs";
import { compileRunIdentityProblem, compileRunProblem, compileStatusRun, isMacPrRun } from "../pr-review/sol.mjs";
import { INFRA } from "../rerun-once.mjs";

const missingRun = (error) => {
  if (error.message.includes(": HTTP 404 ")) return null;
  throw error;
};

export async function activeCompileRuns(gh) {
  const workflow = "/actions/workflows/mac-compile.yml";
  const pages = await Promise.all(["queued", "in_progress", "waiting", "pending", "requested"].map(
    (status) => gh.pages(`${workflow}/runs?status=${status}`, "workflow_runs", 1000)));
  if (pages.some(({ complete }) => !complete)) throw new Error("incomplete active Mac compile list");
  return pages.flatMap(({ items }) => items);
}

// Older reports sometimes published the runner disposition directly in the commit status.
const RUNNER_FAULT_REPORT = /^COMPILE fail(?: @ [0-9a-f]{8})? \((?:runner[ _-]+)?(?:abandoned|lost|not[ _-]+(?:acquired|assigned)), (?:owner|hosted)\)$/i;
const runnerSignatures = INFRA.filter(({ kind }) => kind.startsWith("runner-"));

async function finishedFailure(gh, path, run, status) {
  if (RUNNER_FAULT_REPORT.test(status.description ?? "")) return false;
  // A rerun keeps its URL. Use the attempt that could have written the status.
  const reportedAt = Date.parse(status.created_at);
  let attempt = run;
  for (let n = run.run_attempt; n > 1 && Date.parse(attempt?.run_started_at) > reportedAt; n--) {
    attempt = await gh.get(`${path}/attempts/${n - 1}`).catch(missingRun);
  }
  if (attempt?.status !== "completed" || !Number.isInteger(attempt.run_attempt)) return false;
  const jobs = await gh.all(`${path}/attempts/${attempt.run_attempt}/jobs`, "jobs").catch(missingRun) ?? [];
  // "mac / build" is the pull request job (mac-compile-pr.yml); "compile-hosted" wrote statuses before #3032.
  const compile = jobs.find((job) => ["compile", "compile-hosted", "mac / build"].includes(job.name) &&
    job.status === "completed" && ["failure", "timed_out", "cancelled"].includes(job.conclusion));
  if (!compile || (!compile.runner_id && !compile.runner_name && !compile.steps?.length)) return false;
  const annotations = await gh.all(`/check-runs/${compile.id}/annotations`).catch(missingRun);
  return annotations !== null && !annotations.some(({ message }) => runnerSignatures.some(({ re }) => re.test(message ?? "")));
}

export async function compileResult(gh, repo, sha, pr, { retryFailure = false, ignoreActive = false, activeRuns } = {}) {
  const history = await gh.all(`/commits/${sha}/statuses`, undefined, Infinity);
  const pending = { context: COMPILE_CONTEXT, state: "pending" };
  const runs = new Map();
  const failures = [];
  let result = null;
  for (const status of history) {
    if (status.context !== COMPILE_CONTEXT) continue;
    const link = compileStatusRun(status, repo);
    if (!link.ok) continue;
    const path = `/actions/runs/${link.runId}`;
    if (!runs.has(path)) runs.set(path, await gh.get(path).catch(missingRun));
    const run = runs.get(path);
    if (compileRunIdentityProblem(run, repo, sha, pr)) continue;
    // #3032: the pull request job publishes a success right after its build step, while its tests still run.
    if (!ignoreActive && run.status !== "completed" && !(status.state === "success" && isMacPrRun(run))) return pending;
    if (status.state === "success") {
      let proof = run;
      // A rerun retains its run ID. An older completed attempt can still back a success.
      for (let attempt = run.run_attempt - 1; compileRunProblem(proof, repo, sha, pr) && attempt >= 1; attempt--) {
        proof = await gh.get(`${path}/attempts/${attempt}`).catch(missingRun);
      }
      if (!compileRunProblem(proof, repo, sha, pr)) {
        // Keep the verified source even if the gate's head run list was cut short.
        result = isMacPrRun(run) ? { ...status, macPr: true } : status;
        break;
      }
    }
    if (!retryFailure && ["failure", "error"].includes(status.state)) failures.push({ path, run, status });
  }
  if (!result) for (const { path, run, status } of failures) {
    if (await finishedFailure(gh, path, run, status)) {
      result = status;
      break;
    }
  }
  if (!ignoreActive && result && activeRuns &&
      (await activeRuns()).some((run) => !compileRunIdentityProblem(run, repo, sha, pr) && run.status !== "completed")) return pending;
  return result;
}

export async function effectiveCompileStatuses(gh, repo, sha, pr, statuses, activeRuns) {
  if (!statuses.some((status) => status.context === COMPILE_CONTEXT)) return statuses;
  const effective = await compileResult(gh, repo, sha, pr, { activeRuns });
  const others = statuses.filter((status) => status.context !== COMPILE_CONTEXT);
  return effective ? [...others, effective] : others;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { GITHUB_REPOSITORY: repo, GH_TOKEN: token, GITHUB_API_URL: api, SHA, PR, GITHUB_EVENT_NAME,
    GITHUB_RUN_ATTEMPT, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
  const result = await compileResult(client({ repo, token, api }), repo, SHA, PR, {
    retryFailure: GITHUB_EVENT_NAME === "workflow_dispatch" || Number(GITHUB_RUN_ATTEMPT) > 1,
    ignoreActive: true,
  });
  if (result) {
    appendFileSync(GITHUB_OUTPUT, "already_done=true\n");
    if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY,
      `Nothing was compiled in this run. Reused a finished mac-compile result (${result.state}) for ${SHA.slice(0, 8)}.\n`);
  }
}
