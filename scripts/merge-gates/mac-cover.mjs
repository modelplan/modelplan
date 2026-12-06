// SPDX-License-Identifier: MIT
// WP3.2 (merge-pipeline-v2, AUD-03): the ONE reader of deferred macOS and GUI evidence, for both evaluators. modelplan-gates
// (evaluate.mjs readQueueCommit) and ci-ok mac-ok (scripts/ci-ok/run.mjs) read a queue commit's D547 macOS covers and its D488 GUI
// cover here, and judge them with the same rules.mjs verdicts (macCoversState, guiLegState/guiCoverState), so the two can never
// disagree on one combined SHA. AUD-03 (December 5): ci-ok read a run with skipped macOS legs as green without verifying the cover.
// This module only reads; rules.mjs decides. I/O is injected (deps), so tests and both callers share the code.
//
//   await readMacCovers(sha, queueRuns, deps)   annotates each MAC_TAIL_WORKFLOWS run: jobs | jobsUnreadable, and macCover
//   macCoversState(queueRuns, { groupSha: sha, repo, now })                   rules.mjs
//   const guiCover = await readGuiCover(sha, desktopJobs, deps)               the D488 record, re-read; null never passes
//   guiLegState(desktopJobs, { cover: guiCover, groupSha: sha, runId, repo, now })   rules.mjs
//
// deps:
//   repo                         "owner/name"
//   runJobs(run)                 -> the run's jobs (its latest attempt); throws when unreadable
//   mergeGroupRuns(workflowFile) -> merge_group runs of that workflow, newest first; throws when unreadable
//   contains(groupSha, coverSha) -> true when coverSha's history contains groupSha (git); false when unknown
//   annotations(checkRunId)      -> the check run's annotations; throws when unreadable
//   getRun(runId)                -> one workflow run; throws when unreadable
//   log(obj)                     optional
//   rethrow(e)                   optional: true for errors the caller must see (the gate's RateLimitError)
//
// Pending deferral (WP3.6 releases the waiting runners later): a cover that exists, contains the group and is still running is
// returned as the cover, and the rules answer pending until it finishes (then green or red), within the cover deadline.
// Unreadable jobs of a deferred run keep the verdict pending; a missing, unreadable or refuted cover never passes.
import { GUI_COVER_TITLE, GUI_DEFER_JOB, MAC_TAIL_JOB, MAC_TAIL_WORKFLOWS, REPO, SUCCESS, latestRuns, macCoverCandidate, macCoverRunState, macCovered, parseCoverRecord, queueRunScope } from "./rules.mjs";

const wf = (r) => String(r?.path ?? "").split("@")[0];
const quiet = () => {};
const never = () => false;

// D547: a later merge_group run of the same workflow whose commit contains this group commit and ran its macOS legs green. Without
// a green one, the newest containing candidate that is still running (pending deferral); otherwise null.
export async function readMacCover(sha, run, workflow, { repo = REPO, runJobs, mergeGroupRuns, contains, log = quiet, rethrow = never }) {
  try {
    let running = null;
    for (const c of await mergeGroupRuns(workflow.split("/").pop())) {
      if (!macCoverCandidate(c, { workflow, repo, runId: run.id, groupSha: sha })) continue;
      if (!(await contains(sha, c.head_sha))) continue;
      if (c.status !== "completed") { running ??= c; continue; }
      const jobs = await runJobs(c);
      if (macCoverRunState(c, jobs, workflow).state !== SUCCESS) continue;
      log({ group: sha, macCover: c.id, workflow });
      return { run: c, jobs, contains: true };
    }
    if (running) {
      log({ group: sha, macCover: running.id, workflow, pending: true });
      return { run: running, jobs: await runJobs(running), contains: true };
    }
    log({ group: sha, macCover: "no covering run of " + workflow });
  } catch (e) { if (rethrow(e)) throw e; log({ group: sha, macCover: "unreadable" }); }
  return null;
}

export async function readMacCovers(sha, queueRuns, deps) {
  const { repo = REPO, runJobs, log = quiet, rethrow = never } = deps;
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

// D488: the gui-defer job names its covering desktop run in one notice annotation (GUI_COVER_TITLE). Read that run (its current
// attempt) and its jobs, and prove with git that its commit contains this group commit; rules.mjs guiCoverState checks the rest.
export async function readGuiCover(groupSha, desktopJobs, { annotations, getRun, runJobs, contains, log = quiet, rethrow = never }) {
  const job = (desktopJobs ?? []).find((j) => j.name === GUI_DEFER_JOB && j.conclusion === "success");
  if (!job) return null;
  try {
    const notes = (await annotations(job.id)).filter((a) => a.title === GUI_COVER_TITLE && a.annotation_level === "notice");
    const record = notes.length === 1 ? parseCoverRecord(notes[0].message) : null;
    if (!record) { log({ group: groupSha, guiCover: "no single valid " + GUI_COVER_TITLE + " record" }); return null; }
    const run = await getRun(record.runId);
    const jobs = await runJobs(run);
    const inside = run.head_sha !== groupSha && (await contains(groupSha, run.head_sha));
    log({ group: groupSha, guiCover: record.runId, coverSha: run.head_sha, contains: inside });
    return { record, run, jobs, contains: inside };
  } catch (e) { if (rethrow(e)) throw e; log({ group: groupSha, guiCover: "unreadable" }); return null; }
}

export { MAC_TAIL_JOB };
