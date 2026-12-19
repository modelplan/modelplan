// SPDX-License-Identifier: MIT
// WP4 (D552): the native review the modelplan-reviewer GitHub App submits beside the VERDICT comment. Pure functions; the
// I/O is app-review.mjs. While the switch vars.REVIEWER_APP_PRS is unset nothing here runs and the VERDICT comment is the
// only review record; the comment stays the gate's input either way (rules.mjs reads the App review as the same lane's
// VERDICT, so both agree by construction).
import { createHash } from "node:crypto";
import { codexState, codexQuota, findingSeverity, isCodexBot, requestMark } from "../merge-gates/codex.mjs";
import { APP_REVIEW_LANES, isShadowLane, isTrusted } from "../merge-gates/rules.mjs";

const SHA = /^[0-9a-f]{40}$/;
const LANE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// PR selection switches: unset, empty or "off" = off; "all" = every PR the workflow reviews; otherwise a comma or space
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
    `REVIEWER-APP: ${job.verdict} @ ${job.head} ${lane}`,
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

// Connector translation is independent of the legacy Sol lane markers during the pilot.
// GitHub's own thread resolution is authoritative. Only a completed current-head summary
// can produce a verdict, including when a blocking finding is present.
export function connectorDecision({ head, comments, reviewComments, threads, automaticSince }) {
  if (!SHA.test(head) || !Array.isArray(comments) || !Array.isArray(threads) || !Array.isArray(reviewComments)) return null;
  const state = codexState(comments);
  if (state?.unreadable) return null;
  if (state?.sha !== head || state.status !== "completed") {
    const since = state?.sha === head && !state.unreadable ? state.at :
      (comments.filter((c) => isTrusted(c.user) && String(c.body).includes(requestMark(head))).map((c) => c.created_at).sort().at(-1) ?? automaticSince);
    if (since && codexQuota(comments, since) && comments.some((c) => isCodexBot(c.user) &&
      c.created_at >= since && !String(c.body).includes("codex-pull-request-review-summary") && /(?:usage limit|quota|credits|rate limit).{0,80}(?:reached|exhausted|exceeded|used up|depleted)|(?:reached|exceeded|out of).{0,80}(?:usage limit|quota|credits)/i.test(c.body))) {
      return { fallback: true };
    }
    return null;
  }
  if (typeof state.unresolved !== "boolean" || typeof state.any !== "boolean" || (state.unresolved && !state.any)) return null;
  const findings = reviewComments.filter((c) => isCodexBot(c.user) && !c.in_reply_to_id);
  // A complete thread read must also have its root comments. Without those,
  // a missing connector finding could be mistaken for a clean review.
  const commentIds = new Set(reviewComments.map((c) => c.id));
  if (threads.some((t) => !commentIds.has(t.firstCommentId))) return null;
  const evidence = [];
  for (const finding of findings) {
    const thread = threads.find((t) => t.firstCommentId === finding.id);
    const severity = findingSeverity(finding.body);
    if (!thread || typeof thread.resolved !== "boolean" || !severity) return null;
    if (thread.outdated === true && finding.original_commit_id !== head && !state.unresolved) continue;
    evidence.push([finding.id, severity, thread.resolved, finding.body]);
  }
  const open = evidence.filter((f) => !f[2]);
  if (state.any && !evidence.length) return null;
  const event = open.some((f) => ["P0", "P1"].includes(f[1])) ? "REQUEST_CHANGES" : "APPROVE";
  // The summary names the current head. An older finding alone cannot account
  // for its unresolved flag, even if that older thread has been resolved. A
  // current-head finding can be resolved after Codex last updated the flag.
  if (event === "APPROVE" && state.unresolved && !findings.some((c) => c.original_commit_id === head)) return null;
  const fingerprint = createHash("sha256").update(JSON.stringify([head, state.unresolved, evidence.sort((a, b) => a[0] - b[0])])).digest("hex");
  return { commit_id: head, event, body: `CODEX-TRANSLATOR: ${fingerprint}\n\nCodex connector completed its review of ${head}. ${event === "APPROVE" ? "No unresolved P0/P1 findings." : "Unresolved P0/P1 findings remain."}` };
}
