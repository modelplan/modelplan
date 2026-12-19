// SPDX-License-Identifier: MIT
// WP4 (D552): the native review the modelplan-reviewer GitHub App submits beside the VERDICT comment. Pure functions; the
// I/O is app-review.mjs. While the switch vars.REVIEWER_APP_PRS is unset nothing here runs and the VERDICT comment is the
// only review record; the comment stays the gate's input either way (rules.mjs reads the App review as the same lane's
// VERDICT, so both agree by construction).
import { APP_REVIEW_LANES, isShadowLane } from "../merge-gates/rules.mjs";

const SHA = /^[0-9a-f]{40}$/;
const LANE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// vars.REVIEWER_APP_PRS: unset, empty or "off" = off; "all" = every PR the workflow reviews; otherwise a comma or space
// separated list of PR numbers (the acceptance runs on one named PR). Anything unreadable selects nothing (fail closed).
export function appReviewSelected(setting, pr) {
  const s = String(setting ?? "").trim().toLowerCase();
  if (!s || s === "off") return false;
  if (s === "all") return true;
  const n = Number(pr);
  if (!Number.isInteger(n) || n <= 0) return false;
  return s.split(/[\s,]+/).filter(Boolean).some((x) => /^[1-9][0-9]*$/.test(x) && Number(x) === n);
}

// The job sol-post.mjs hands to app-review.mjs (a file in the runner temp): which PR, which commit, which verdict and lane,
// and where the VERDICT comment is. Returns a problem string or null.
export function appJobProblem(job) {
  if (!job || typeof job !== "object") return "no job";
  if (!Number.isInteger(job.pr) || job.pr <= 0) return "bad pr";
  if (!SHA.test(String(job.head ?? ""))) return "bad head";
  if (job.approvalBase != null && !SHA.test(job.approvalBase)) return "bad reviewed base";
  if (job.verdict !== "merge" && job.verdict !== "block") return "bad verdict";
  if (!LANE.test(String(job.lane ?? ""))) return "bad lane";
  if (!/^https:\/\/github\.com\/[^\s]+$/.test(String(job.comment ?? ""))) return "bad comment url";
  return null;
}

// The review request: bound to the reviewed commit (commit_id), APPROVE for merge and REQUEST_CHANGES for block on a
// counting lane, COMMENT on a shadow lane (it then counts for nothing; rules.mjs reads only APPROVED/CHANGES_REQUESTED).
// The body is written here from fixed text only: no model output, so nothing the model wrote reaches the App's review.
export function appReviewRequest(job, runUrl = "") {
  const problem = appJobProblem(job);
  if (problem) throw new Error(`app review: ${problem}`);
  const lane = `(${job.lane})`;
  const counting = !isShadowLane(lane) && APP_REVIEW_LANES.includes(lane);
  const event = !counting ? "COMMENT" : job.verdict === "merge" ? "APPROVE" : "REQUEST_CHANGES";
  const body = [
    `REVIEWER-APP: ${job.verdict} @ ${job.head} ${lane}${job.approvalBase ? ` base ${job.approvalBase}` : ""}`,
    "",
    `Review record (findings and the VERDICT line): ${job.comment}`,
    ...(/^https:\/\/github\.com\/[^\s]+$/.test(runUrl) ? [`Run: ${runUrl}`] : []),
    "",
    counting
      ? "modelplan-gates reads this review as the same lane's VERDICT at this exact commit; a later push makes it stale."
      : "Shadow or non-counting lane: this review is a comment and counts for nothing.",
  ].join("\n");
  return { commit_id: job.head, event, body };
}
