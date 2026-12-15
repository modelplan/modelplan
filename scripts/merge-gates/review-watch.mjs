// SPDX-License-Identifier: MIT
// Verdict watch (owner question 2026-12-04, WP4b): a review that finished but carries no machine-readable verdict never waits
// silently. Example: #1467 @ 25ca5113, 2026-12-03 22:10Z: macrev2 posted a full re-review (a HOLD) with no
// "VERDICT: merge|block @ <sha> (lane)" line and the PR sat for 3+ hours.
// Rule: a review-shaped comment by the trusted account that names the current head and has no VERDICT line for it gets ONE
// verdict-only re-request to that lane ("VERDICT-REQUEST: (<lane>) @ <head>"); if the lane still has no verdict at the head 30
// minutes after the request, ONE "VERDICT-FALLBACK: (<lane>) @ <head>" note is posted and the workflow reviewer is dispatched
// (pr-review-sol.yml: GLM routing on a routine head, Sol on a D520 / IMPORTANT one). Pure functions; codex-request.mjs acts.
// Codex's own verdict-less completion (an unreadable review state) is handled in codex.mjs (codexNext: fallback "unreadable").
import { isTrusted } from "./rules.mjs";

export const WATCH_WAIT_MS = 30 * 60 * 1000;
const SHA = /^[0-9a-f]{40}$/;
const LANE = "[a-z0-9]+(?:-[a-z0-9]+)*";
// First lines the review lanes use (interactive Sol/Terra panes, the workflow reviewer's no-verdict note), or a body that
// carries the review record.
const REVIEW_FIRST = /^(?:\*\*)?(?:Complete review of|Delta re-review of|Final delta check of|Re-review of|R\d+\/D\d+ re-review at|HOLD:|review answer invalid, no verdict @)/i;
const REVIEW_BODY = /^(?:Re-review contract|Record: [0-9a-f]{40})\s*$/m;
export const isReviewShaped = (body) => {
  const b = String(body ?? "");
  return REVIEW_FIRST.test(b.split("\n")[0].trim()) || REVIEW_BODY.test(b);
};
const verdictLanes = (body, head) => {
  const out = new Set();
  for (const l of String(body ?? "").split("\n")) {
    const m = new RegExp(`^VERDICT: (?:merge|block) @ ([0-9a-f]{40})\\b(?: \\((${LANE})\\))?`, "i").exec(l.replace(/\r$/, ""));
    if (m && m[1] === head) out.add(m[2] ? `(${m[2].toLowerCase()})` : "(unnamed)");
  }
  return out;
};
// The lane a verdict-less review belongs to: the "(lane)" of a no-verdict note, else the most frequent finding-ID prefix
// ("<lane>-<pr>-<n>", e.g. macrev2-1467-3), else the latest "REVIEWER: <lane>" assignment, else (unnamed).
export function reviewLane(body, pr, items = []) {
  const b = String(body ?? "");
  const note = new RegExp(`^review answer invalid, no verdict @ [0-9a-f]{40} \\((${LANE})\\)`).exec(b.split("\n")[0]);
  if (note) return `(${note[1]})`;
  const counts = new Map();
  for (const m of b.matchAll(new RegExp(`\\b(${LANE})-${Number(pr)}-\\d+\\b`, "g"))) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  const top = [...counts].sort((x, y) => y[1] - x[1])[0];
  if (top) return `(${top[0]})`;
  let lane = null;
  for (const x of items) if (x.kind === "comment") for (const l of String(x.body).split("\n")) {
    const m = new RegExp(`^REVIEWER: \\(?(${LANE})\\)?\\s*$`, "i").exec(l);
    if (m) lane = `(${m[1].toLowerCase()})`;
  }
  return lane ?? "(unnamed)";
}

export const requestLine = (lane, sha) => `VERDICT-REQUEST: ${lane} @ ${sha}`;
export const fallbackLine = (lane, sha) => `VERDICT-FALLBACK: ${lane} @ ${sha}`;
export const requestNote = (lane, sha, url = "") => [requestLine(lane, sha), "",
  `${lane}: your review of ${sha}${url ? ` (${url})` : ""} has no machine-readable verdict. Reply with exactly one line:`, "",
  "```", `VERDICT: merge|block @ ${sha} ${lane}`, "```", "",
  "If none arrives within 30 minutes, the fallback reviewer (GLM on a routine head, Sol on a D520 risk head) reviews this head."].join("\n");
export const fallbackNote = (lane, sha, runUrl = "") => [fallbackLine(lane, sha), "",
  `No verdict from ${lane} at this head 30 minutes after the verdict-only request; the workflow reviewer (GLM on a routine head, Sol on a D520 risk head) reviews it instead.${runUrl ? ` Run: ${runUrl}` : ""}`].join("\n");
const firstLineIs = (c, line) => isTrusted(c.user) && String(c.body ?? "").split("\n")[0].trim() === line;
export const watchFallbackMarked = (comments = [], sha) => comments.some((c) => isTrusted(c.user) && new RegExp(`^VERDICT-FALLBACK: \\(${LANE}\\) @ ${sha}$`).test(String(c.body ?? "").split("\n")[0].trim()));

// comments: REST issue comments of the PR (oldest first by created_at). Returns { action: none|rerequest|fallback, lane, url, reason }.
export function verdictWatch({ pr, comments = [], items = [], now = Date.now(), waitMs = WATCH_WAIT_MS }) {
  const none = (reason) => ({ action: "none", reason });
  const head = String(pr?.head?.sha ?? "");
  if (!SHA.test(head)) return none("no head");
  if (pr.state !== "open" || pr.draft) return none("not an open ready PR");
  const sorted = [...comments].filter((c) => isTrusted(c.user)).sort((a, b) => (String(a.created_at) < String(b.created_at) ? -1 : 1));
  // The newest review-shaped comment at this head decides; a later verdict of its lane (or any VERDICT in it) settles it.
  let open = null;
  for (const c of sorted) {
    const b = String(c.body ?? "");
    const lanes = verdictLanes(b, head);
    if (open && (lanes.has(open.lane) || lanes.has("(unnamed)"))) open = null;
    if (isReviewShaped(b) && b.includes(head) && !lanes.size) open = { lane: reviewLane(b, pr.number, items), at: String(c.created_at), url: String(c.html_url ?? "") };
  }
  if (!open) return none("no verdict-less review at this head");
  if (sorted.some((c) => firstLineIs(c, fallbackLine(open.lane, head)))) return none("fallback already taken");
  const req = sorted.find((c) => firstLineIs(c, requestLine(open.lane, head)) && String(c.created_at) >= open.at);
  if (!req) return { action: "rerequest", lane: open.lane, url: open.url, reason: "review without a verdict" };
  if (now - Date.parse(req.created_at) > waitMs) return { action: "fallback", lane: open.lane, url: open.url, reason: "no verdict 30 min after the request" };
  return none("waiting for the verdict-only reply");
}
