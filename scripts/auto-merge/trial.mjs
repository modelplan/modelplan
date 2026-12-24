// SPDX-License-Identifier: MIT
import { TRIAL_EXCLUDED_PRS } from "./decide.mjs";
import { FILE_LIST_LIMIT, prPaths, sensitiveReview, TRUSTED } from "../merge-gates/rules.mjs";
import { visualPathsChanged } from "../merge-gates/visual.mjs";

const SHA = /^[0-9a-f]{40}$/;

function completeFile(file) {
  if (typeof file?.filename !== "string" || !file.filename || typeof file.status !== "string" ||
    (["renamed", "copied"].includes(file.status) && (typeof file.previous_filename !== "string" || !file.previous_filename)))
    return false;
  // The sensitive classifier inspects changed CI lines. Reject a truncated patch rather than classifying only a prefix.
  const { additions, deletions, patch } = file;
  if (!Number.isSafeInteger(additions) || additions < 0 || !Number.isSafeInteger(deletions) || deletions < 0) return false;
  if (typeof patch !== "string") return additions === 0 && deletions === 0;
  const lines = patch.split("\n");
  return lines.filter(l => l.startsWith("+")).length === additions && lines.filter(l => l.startsWith("-")).length === deletions;
}

// The files endpoint is mutable and capped. Bind the complete file list to the observed head and base on both sides
// of pagination; unknown evidence returns the PR to ordinary lander control.
export async function trialEligibility(gh, pr) {
  if (!TRIAL_EXCLUDED_PRS.includes(pr.number)) return null;
  try {
    const path = `/pulls/${pr.number}`;
    const before = await gh.get(path);
    const head = before?.head?.sha;
    const base = before?.base?.sha;
    const count = before?.changed_files;
    if (before?.number !== pr.number || before.state !== "open" || head !== pr.headRefOid ||
      !SHA.test(head ?? "") || !SHA.test(base ?? "") || !Number.isSafeInteger(count) || count < 1 || count >= FILE_LIST_LIMIT)
      return false;
    const { items: files, complete } = await gh.pages(`${path}/files`, undefined, FILE_LIST_LIMIT);
    const after = await gh.get(path);
    if (complete !== true || !Array.isArray(files) || files.length !== count || after?.number !== pr.number ||
      after.state !== "open" || after.head?.sha !== head || after.base?.sha !== base || after.changed_files !== count ||
      files.some(f => !completeFile(f)) ||
      new Set(files.map(f => f.filename)).size !== count)
      return false;
    return !visualPathsChanged(prPaths(files)) && !sensitiveReview({ files }).sensitive;
  } catch {
    return false;
  }
}

// Release freeze and lost trial eligibility withdraw native requests before the trial exclusion.
// Withdrawals are independent of readiness and queue removal history, but GitHub owns queued entries.
// Preserve the author-token trust boundary when an ineligible trial PR has an outstanding request.
export function trialDecision(pr, { repo, trialEligible, releaseFreeze }) {
  if ((trialEligible === false || (trialEligible === true && releaseFreeze)) &&
    pr.state === "OPEN" && !pr.isInMergeQueue && pr.autoMergeRequest &&
    pr.author?.login === TRUSTED.login && Number(pr.author?.databaseId) === TRUSTED.id &&
    !pr.isCrossRepository && pr.headRepository?.nameWithOwner === repo)
    return { action: "disarm", why: releaseFreeze ? "armed but freeze" : "GitHub auto-merge trial eligibility lost or unverified (#2565)" };
  if (trialEligible === true) return { action: "none", why: "GitHub auto-merge trial (#2565)" };
  return null;
}
