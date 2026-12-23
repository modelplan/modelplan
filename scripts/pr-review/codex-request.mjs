// SPDX-License-Identifier: MIT
// codex-review.yml: the ready-when-green Codex request and its fallback (WP4b, vars.CODEX_REVIEW_MODE), and the verdict watch
// (review-watch.mjs, vars.VERDICT_WATCH_MODE): a review at the head with no machine-readable verdict gets one verdict-only
// re-request, then after 30 minutes one VERDICT-FALLBACK note and a dispatch of the workflow reviewer. Automatic Codex reviews
// run on every push. After the 30-minute CI grace period, ask once with "@codex review" if no usable review arrives.
// A queued or running review also gets an hour from its last update. Confirmed quota exhaustion or a timed-out request follows the workflow fallback.
// Routine (NORMAL tier-1/2) heads only: sensitive IMPORTANT heads (D566: credentials, privacy/consent, CI trust) keep the Sol review and tier 0 needs none.
//
// With vars.AUTO_REVIEW_PROVIDER "claude" (#2802) the heads of rules.mjs claudeReviews are never asked of Codex: the ci run starts
// the Claude jobs of pr-review-sol.yml, and the sweep starts them again for a green head without a Claude verdict (claudeNext).
// Automatic Codex reviews are off then, so every other head is asked at once.
//
// Runs main's code only (checkout of main, no PR code); the PR is read through the API. The owner's comment token (GH_TOKEN,
// environment pr-review) is the only credential: Codex answers the owner's request, and pr-review-sol.yml accepts a dispatch
// only from the owner. It is used for the API only and never printed.
//   PR_INPUT + TRIGGER_SHA: one PR (a ci completion at that head); neither: every open PR into main (the 10-minute sweep).
import { appendFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { client, firstCompletedAttempt } from "../merge-gates/github.mjs";
import { claudeReviews, claudeSelected, connectorReviewScope, dataSyncProblem, dataSyncRunId, feed, highRiskLabel, isTrusted, parseGlmTiers, parseLocalScope, prRunScope, TRUSTED, verdicts, withoutPreFallbackVerdicts, withoutStaleGlm } from "../merge-gates/rules.mjs";
import { closeOutdatedCodexThreads, codexNext, codexState, fallbackBody, readCodexForLoop, readDataSyncEvidence, requestBody, reviewSettled } from "../merge-gates/codex.mjs";
import { prRoute } from "./sol.mjs";
import { claudeNext } from "./claude.mjs";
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
const autoReview = env.CODEX_AUTO_REVIEW === "on";
const codexOn = autoReview || env.CODEX_REVIEW_MODE === "on" || ["off", "minimal"].includes(env.LOCAL_REVIEW_SCOPE);
const localScope = parseLocalScope(env.LOCAL_REVIEW_SCOPE, codexOn);
const claudeOn = claudeSelected(env.AUTO_REVIEW_PROVIDER);
const watchOn = env.VERDICT_WATCH_MODE === "on";
const reviewerWorkflow = ".github/workflows/pr-review-sol.yml";
const dispatchReviewer = (n, fallback = {}) => gh.post("/actions/workflows/pr-review-sol.yml/dispatches", {
  ref: "main", inputs: { pr: String(n), ...fallback }, ...(fallback.fallback_head ? { return_run_details: true } : {}),
});

// The reviewer runs since `since` that can hold a Claude attempt; the ci-started ones only from the last hours (attempts still
// running). Null when a list was cut short: then nothing is started.
async function claudeRuns(since) {
  const list = (event, from) => gh.pages(`/actions/workflows/pr-review-sol.yml/runs?event=${event}&created=${encodeURIComponent(`>=${new Date(from).toISOString()}`)}`, "workflow_runs", 1000);
  const [dispatched, automatic] = await Promise.all([list("workflow_dispatch", since), list("workflow_run", Math.max(since, now - 3 * 3600000))]);
  return dispatched.complete && automatic.complete ? [...dispatched.items, ...automatic.items] : null;
}

async function one(n, triggerSha = "") {
  const pr = await gh.get(`/pulls/${n}`);
  const head = String(pr?.head?.sha ?? "");
  if (triggerSha && triggerSha !== head) return say(`#${n}: the trigger was for ${triggerSha.slice(0, 8)}, head is ${head.slice(0, 8)}`);
  const [files, comments, reviews] = await Promise.all([gh.all(`/pulls/${n}/files`), gh.all(`/issues/${n}/comments`), gh.all(`/pulls/${n}/reviews`)]);
  const connectorScope = connectorReviewScope(localScope, files);
  const highRisk = autoReview && highRiskLabel(pr.labels);
  const items = feed(comments, reviews);
  const syncCandidate = (highRisk || connectorScope) && dataSyncRunId(pr);
  // A bot-opened, labelled PR is eligible only through the same admission proof as the merge gate.
  const admittedDataSync = !!syncCandidate &&
    !dataSyncProblem({ pr, files, items, sync: await readDataSyncEvidence(gh, pr), requireVerdict: !connectorScope });
  if (syncCandidate && !admittedDataSync) return say(`#${n}: waiting for data-sync admission and its local review`);
  if (autoReview) {
    const resolved = await closeOutdatedCodexThreads({ gh, repo, pr, comments, admittedDataSync });
    if (resolved) say(`#${n} @ ${head.slice(0, 8)}: resolved ${resolved} outdated Codex thread(s)`);
  }
  const { tier, cls, codexDecided, localOnly, connectorOnly, connectorFallback } = prRoute(pr, files, items, codexOn, admittedDataSync && !connectorScope ? null : localScope);
  let ciGreen = !!triggerSha;
  let ciSucceededAt, ciStartedAt, ciFirstAt;
  if (/^[0-9a-f]{40}$/.test(head)) {
    const event = admittedDataSync ? "workflow_dispatch" : "pull_request";
    const runs = (await gh.get(`/actions/workflows/ci.yml/runs?head_sha=${head}&event=${event}&per_page=20`)).workflow_runs ?? [];
    const scoped = runs.filter(prRunScope(pr));
    ciFirstAt = scoped.map((r) => r.created_at).sort()[0];
    const last = scoped.sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
    const success = !!last && last.status === "completed" && last.conclusion === "success";
    ciGreen ||= success;
    if (success) {
      ciSucceededAt = last.updated_at;
      ciStartedAt = last.created_at;
    }
  }
  if (claudeOn && claudeReviews({ pr, files, items, localScope })) {
    if (triggerSha) return say(`#${n} @ ${head.slice(0, 8)}: reviewed by Claude; this ci run starts it`);
    if (!ciGreen) return say(`#${n} @ ${head.slice(0, 8)}: reviewed by Claude; ci has not passed at this head`);
    const next = claudeNext({ pr, repo, items, ciSucceededAt, now, runs: await claudeRuns(Date.parse(ciFirstAt)) });
    if (next.action === "none") return say(`#${n} @ ${head.slice(0, 8)}: Claude: ${next.reason}`);
    const current = await gh.get(`/pulls/${n}`);
    if (current?.head?.sha !== head || !claudeReviews({ pr: current, files, items, localScope })) return say(`#${n}: review target changed; nothing started`);
    await dispatchReviewer(n, { claude_head: head });
    return say(`#${n} @ ${head.slice(0, 8)}: started the Claude review again (attempt ${next.attempt})`);
  }
  // Verdict watch (every tier and class): a review at this head without a machine-readable verdict.
  if (watchOn && !connectorOnly) {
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
  if (!codexOn && !localOnly) return;
  // AUD-06: a verdict suppresses the request only when the gate would count it at this tier and class (an advisory Terra merge on tier 2 does not).
  const settled = (entries) => {
    if (connectorFallback) entries = withoutPreFallbackVerdicts(entries, head);
    else if (codexDecided && cls === "normal") entries = withoutStaleGlm(entries, head);
    return (!highRisk || connectorScope) && !localOnly && !connectorOnly &&
      reviewSettled(verdicts(entries, head, []), tier, cls, parseGlmTiers(env.REVIEW_GLM_TIERS));
  };
  const routine = highRisk || (cls === "normal" || !!codexDecided) && (tier === 1 || tier === 2);
  // A timed-out head can have findings even without a completed summary.
  const codex = routine && ciGreen
    ? await readCodexForLoop({ gh, repo, number: n, comments, head, loopMode: env.CODEX_LOOP_MODE, log: (x) => console.log(JSON.stringify(x)) })
    : null;
  const decide = (pr, comments) => codexNext({ pr, comments, routine, ciGreen, ciSucceededAt, ciStartedAt, admittedDataSync, reviewed: settled(feed(comments, reviews)), codex, localOnly, askAtOnce: claudeOn, now });
  const next = decide(pr, comments);
  if (next.action === "none") return say(`#${n} @ ${head.slice(0, 8)}: ${next.reason}`);
  let fallbackRun;
  if (next.action === "check-fallback") {
    if (highRisk && !connectorScope) return;
    fallbackRun = `/actions/runs/${next.runId}`;
    const run = await gh.get(fallbackRun);
    if (!firstCompletedAttempt(run) || run.path?.split("@")[0] !== reviewerWorkflow || run.event !== "workflow_dispatch")
      return say(`#${n}: fallback run ${next.runId} is active, exhausted, or unrecognized`);
    // The attempt may have posted a verdict after the first comment read, before it finished.
    const latest = await Promise.all([gh.all(`/issues/${n}/comments`), gh.all(`/pulls/${n}/reviews`)]);
    if (settled(feed(...latest))) return say(`#${n}: fallback run ${next.runId} posted a verdict`);
    if (!firstCompletedAttempt(await gh.get(fallbackRun))) return;
  }
  // Re-read right before writing: a newer head makes this action stale.
  const current = await gh.get(`/pulls/${n}`);
  if (current?.head?.sha !== head || admittedDataSync && !connectorScope && !highRiskLabel(current.labels)) return say(`#${n}: review target changed; nothing posted`);
  if (fallbackRun) {
    await gh.post(fallbackRun + "/rerun", {});
    return say(`#${n}: reran fallback run ${next.runId} once`);
  }
  if (next.action === "request") {
    // A changed summary needs a fresh findings read on the next sweep.
    const latest = await gh.all(`/issues/${n}/comments`);
    if (!isDeepStrictEqual(codexState(comments), codexState(latest))) return say(`#${n}: Codex summary changed; nothing posted`);
    if (decide(current, latest).action !== "request") return say(`#${n}: review state changed; nothing posted`);
    await gh.post(`/issues/${n}/comments`, { body: requestBody(head) });
    return say(`#${n} @ ${head.slice(0, 8)}: asked Codex to review`);
  }
  // AUD-07: record the fallback only after GitHub accepts the dispatch. The returned run id also lets later sweeps check its attempt.
  if (highRisk && !connectorScope) return say(`#${n} @ ${head.slice(0, 8)}: Codex ${next.reason}, high-risk review still required`);
  const run = await dispatchReviewer(n, localOnly ? undefined : { fallback_head: head, fallback_reason: next.reason });
  await gh.post(`/issues/${n}/comments`, { body: fallbackBody(next.reason, head, runUrl, run?.workflow_run_id) });
  say(`#${n} @ ${head.slice(0, 8)}: Codex fallback (${next.reason}); dispatched the workflow reviewer`);
}

const input = String(env.PR_INPUT ?? "").trim();
if (input) {
  if (!/^[1-9][0-9]*$/.test(input)) fail("PR_INPUT is not a PR number");
  await one(Number(input), String(env.TRIGGER_SHA ?? "").toLowerCase());
} else {
  const open = await gh.all("/pulls?state=open&base=main", null, 300);
  for (const p of open.filter((x) => !x.draft && (isTrusted(x.user) && x.user?.id === TRUSTED.id || (["off", "minimal"].includes(localScope) || autoReview && highRiskLabel(x.labels)) && dataSyncRunId(x)))) {
    try { await one(p.number); } catch (e) { console.error(`codex-request: #${p.number}: ${String(e?.message || e).slice(0, 200)}`); }
  }
}
