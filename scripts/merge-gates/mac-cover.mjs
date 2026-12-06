// SPDX-License-Identifier: MIT
// WP3.2 prep (merge-pipeline-v2, AUD-03): the ONE reader of D547 macOS covers, for both evaluators. modelplan-gates
// (evaluate.mjs readMacCovers) and ci-ok mac-ok (run.mjs) must read a deferred queue run's cover the same way and judge it with
// the same rules.mjs macCoversState, so they can never disagree on one combined SHA (AUD-03: ci-ok read "skipped" as success
// without verifying the cover). This module only reads; rules.mjs decides. I/O is injected, so tests and both callers share it.
//
//   const runs = await readMacCovers(sha, queueRuns, deps);   // annotates each MAC_TAIL_WORKFLOWS run: jobs | jobsUnreadable, macCover
//   const verdict = macCoversState(runs, { groupSha: sha, repo });   // rules.mjs, unchanged
//   // or both at once:
//   const verdict = await macCoversVerdict(sha, queueRuns, deps);
//
// deps:
//   repo                         "owner/name" (queueRunScope, macCoverCandidate)
//   runJobs(run)                 -> the run's jobs (latest attempt); throws when unreadable
//   mergeGroupRuns(workflowFile) -> merge_group runs of that workflow, newest first; throws when unreadable
//   contains(groupSha, coverSha) -> true when coverSha's history contains groupSha (git); false when unknown
//   log(obj)                     optional
//   rethrow(e)                   optional: true for errors the caller must see (the gate's RateLimitError)
// Unreadable jobs of a deferred run keep the verdict pending; an unreadable or missing cover is null, which never passes.
import { MAC_TAIL_WORKFLOWS, REPO, SUCCESS, latestRuns, macCoverCandidate, macCoverRunState, macCovered, macCoversState, queueRunScope } from "./rules.mjs";

const wf = (r) => String(r?.path ?? "").split("@")[0];

export async function readMacCover(sha, run, workflow, { repo = REPO, runJobs, mergeGroupRuns, contains, log = () => {}, rethrow = () => false }) {
  try {
    for (const c of await mergeGroupRuns(workflow.split("/").pop())) {
      if (!macCoverCandidate(c, { workflow, repo, runId: run.id, groupSha: sha })) continue;
      if (!(await contains(sha, c.head_sha))) continue;
      const jobs = await runJobs(c);
      if (macCoverRunState(c, jobs, workflow).state !== SUCCESS) continue;
      log({ group: sha, macCover: c.id, workflow });
      return { run: c, jobs, contains: true };
    }
    log({ group: sha, macCover: "no covering run of " + workflow });
  } catch (e) { if (rethrow(e)) throw e; log({ group: sha, macCover: "unreadable" }); }
  return null;
}

export async function readMacCovers(sha, queueRuns, deps) {
  const { repo = REPO, runJobs, log = () => {}, rethrow = () => false } = deps;
  for (const r of latestRuns(queueRuns, queueRunScope(repo))) {
    const workflow = wf(r);
    if (!MAC_TAIL_WORKFLOWS.includes(workflow)) continue;
    if (!Array.isArray(r.jobs)) {
      try { r.jobs = await runJobs(r); }
      catch (e) { if (rethrow(e)) throw e; r.jobsUnreadable = true; log({ run: r.id, jobs: "unreadable" }); continue; }
    }
    if (!macCovered(r.jobs)) continue;
    r.macCover = await readMacCover(sha, r, workflow, deps);
  }
  return queueRuns;
}

export async function macCoversVerdict(sha, queueRuns, deps) {
  await readMacCovers(sha, queueRuns, deps);
  return macCoversState(queueRuns, { groupSha: sha, repo: deps.repo ?? REPO });
}
