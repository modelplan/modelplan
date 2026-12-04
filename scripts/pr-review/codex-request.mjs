// SPDX-License-Identifier: MIT
// codex-review.yml: the ready-when-green Codex request and its fallback (WP4b, vars.CODEX_REVIEW_MODE), and the verdict watch
// (review-watch.mjs, vars.VERDICT_WATCH_MODE): a review at the head with no machine-readable verdict gets one verdict-only
// re-request, then after 30 minutes one VERDICT-FALLBACK note and a dispatch of the workflow reviewer. The official Codex app reviews a PR by itself
// only when it is opened, so for every later head this asks once with "@codex review" after ci.yml passed there; if no Codex
// review of the head arrives within 30 minutes of the request, or Codex answers that its quota/usage limit is out, it posts
// one "CODEX-FALLBACK: timeout|quota @ <head>" marker and dispatches pr-review-sol.yml, whose GLM routing then reviews the head.
// Routine (NORMAL tier-1/2) heads only: IMPORTANT heads keep the Sol review and tier 0 needs none.
//
// Runs main's code only (checkout of main, no PR code); the PR is read through the API. The owner's comment token (GH_TOKEN,
// environment pr-review) is the only credential: Codex answers the owner's request, and pr-review-sol.yml accepts a dispatch
// only from the owner. It is used for the API only and never printed.
//   PR_INPUT + TRIGGER_SHA: one PR (a ci completion at that head); neither: every open PR into main (the 10-minute sweep).
import { appendFileSync } from "node:fs";
import { client } from "../merge-gates/github.mjs";
import { feed, isShadowLane, isTrusted, TRUSTED, verdicts } from "../merge-gates/rules.mjs";
import { codexNext, fallbackBody, requestBody } from "../merge-gates/codex.mjs";
import { prRoute } from "./sol.mjs";
import { fallbackNote, requestNote, verdictWatch } from "../merge-gates/review-watch.mjs";

const env = process.env;
const repo = env.GITHUB_REPOSITORY;
const say = (s) => { console.log(`codex-request: ${s}`); if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, s + "\n"); };
const fail = (s) => { console.error(`codex-request: ${s}`); process.exit(1); };
if (!env.GH_TOKEN) fail("PR_REVIEW_COMMENT_TOKEN is not set in the pr-review environment");
const api = env.GITHUB_API_URL || "https://api.github.com";
const gh = client({ token: env.GH_TOKEN, repo, api });
const me = await gh.get(`${api}/user`);
if (!isTrusted(me)) fail("the comment token does not belong to the trusted account");
const now = env.CODEX_NOW ? Date.parse(env.CODEX_NOW) : Date.now();
const runUrl = env.RUN_URL ?? "";
const codexOn = env.CODEX_REVIEW_MODE === "on";
const watchOn = env.VERDICT_WATCH_MODE === "on";
const dispatchReviewer = (n) => gh.post(`/actions/workflows/pr-review-sol.yml/dispatches`, { ref: "main", inputs: { pr: String(n) } });

async function one(n, triggerSha = "") {
  const pr = await gh.get(`/pulls/${n}`);
  const head = String(pr?.head?.sha ?? "");
  if (triggerSha && triggerSha !== head) return say(`#${n}: the trigger was for ${triggerSha.slice(0, 8)}, head is ${head.slice(0, 8)}`);
  const [files, comments, reviews] = await Promise.all([gh.all(`/pulls/${n}/files`), gh.all(`/issues/${n}/comments`), gh.all(`/pulls/${n}/reviews`)]);
  const items = feed(comments, reviews);
  const { tier, cls } = prRoute(pr, files, items);
  let ciGreen = !!triggerSha;
  if (!ciGreen && /^[0-9a-f]{40}$/.test(head)) {
    const runs = (await gh.get(`/actions/workflows/ci.yml/runs?head_sha=${head}&event=pull_request&per_page=20`)).workflow_runs ?? [];
    const last = runs.sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
    ciGreen = !!last && last.status === "completed" && last.conclusion === "success";
  }
  // Verdict watch (every tier and class): a review at this head without a machine-readable verdict.
  if (watchOn) {
    const w = verdictWatch({ pr, comments, items, now });
    if (w.action !== "none") {
      if ((await gh.get(`/pulls/${n}`))?.head?.sha !== head) return say(`#${n}: head moved; nothing posted`);
      if (w.action === "rerequest") {
        // AUD-07: a workflow lane answers a dispatch, not a comment, and the request note is what later sweeps read as "asked": it is
        // posted only after the dispatch was accepted, so a failed dispatch leaves nothing behind and the next sweep asks again.
        if (/^\(gh[a-z]+\)$/.test(w.lane)) await dispatchReviewer(n);
        await gh.post(`/issues/${n}/comments`, { body: requestNote(w.lane, head, w.url) });
        say(`#${n} @ ${head.slice(0, 8)}: ${w.lane} review has no verdict; asked once for a verdict-only reply`);
      } else {
        // AUD-07: the marker is the proof that the fallback happened (verdictWatch stops on it), so it follows the accepted dispatch.
        await dispatchReviewer(n);
        await gh.post(`/issues/${n}/comments`, { body: fallbackNote(w.lane, head, runUrl) });
        say(`#${n} @ ${head.slice(0, 8)}: no verdict from ${w.lane} 30 min after the request; fallback reviewer dispatched`);
      }
      return;
    }
  }
  if (!codexOn) return;
  const reviewed = [...verdicts(items, head, [])].some(([l]) => !isShadowLane(l) && l !== "(codex)");
  const next = codexNext({ pr, comments, routine: cls === "normal" && (tier === 1 || tier === 2), ciGreen, reviewed, now });
  if (next.action === "none") return say(`#${n} @ ${head.slice(0, 8)}: ${next.reason}`);
  // Re-read right before writing: a newer head makes this action stale.
  if ((await gh.get(`/pulls/${n}`))?.head?.sha !== head) return say(`#${n}: head moved; nothing posted`);
  if (next.action === "request") {
    await gh.post(`/issues/${n}/comments`, { body: requestBody(head) });
    return say(`#${n} @ ${head.slice(0, 8)}: asked Codex to review`);
  }
  // AUD-07: same order as above: the CODEX-FALLBACK marker (codexNext stops on it) is posted only after the dispatch was accepted. If the
  // marker post then fails, the next sweep dispatches once more, which only repeats a review of the same head.
  await dispatchReviewer(n);
  await gh.post(`/issues/${n}/comments`, { body: fallbackBody(next.reason, head, runUrl) });
  say(`#${n} @ ${head.slice(0, 8)}: Codex fallback (${next.reason}); dispatched the workflow reviewer`);
}

const input = String(env.PR_INPUT ?? "").trim();
if (input) {
  if (!/^[1-9][0-9]*$/.test(input)) fail("PR_INPUT is not a PR number");
  await one(Number(input), String(env.TRIGGER_SHA ?? "").toLowerCase());
} else {
  const open = await gh.all("/pulls?state=open&base=main", null, 300);
  for (const p of open.filter((x) => !x.draft && isTrusted(x.user) && x.user?.id === TRUSTED.id)) {
    try { await one(p.number); } catch (e) { console.error(`codex-request: #${p.number}: ${String(e?.message || e).slice(0, 200)}`); }
  }
}
