// SPDX-License-Identifier: MIT
// pr-review-sol.yml step "Submit the native review as modelplan-reviewer". The only code that sees the App installation
// token (GH_TOKEN, minted by the step before it from the pr-review environment's App key, scoped to this repository and
// pull_requests: write, revoked when the job ends). It runs main's code only, after the model call, and reads nothing
// but the job file sol-post.mjs wrote and the PR's REST state. It never prints the token or a request header; errors
// carry the API's status and message only.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { client } from "../merge-gates/github.mjs";
import { appReviewVerdict, isReviewerApp, REVIEWER_APP } from "../merge-gates/rules.mjs";
import { translate } from "./translator.mjs";
import { appJobProblem, appReviewRequest, appReviewSelected, countingJob, decides, submitDecision } from "./app.mjs";

const env = process.env;
const dir = join(env.RUNNER_TEMP ?? "", "pr-review-sol");
const fail = (why) => { console.error(`app-review: not submitted: ${why}`); process.exit(1); };
const say = (s) => { console.log(`app-review: ${s}`); if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, s + "\n"); };

if (env.TRANSLATE_CONNECTOR === "true") {
  if (!env.GH_TOKEN) fail("translator credentials missing");
  const repo = env.GITHUB_REPOSITORY;
  const api = env.GITHUB_API_URL || "https://api.github.com";
  const gh = client({ token: env.GH_TOKEN, repo, api });
  const open = await gh.all("/pulls?state=open", null, 3000);
  for (const pr of open.filter((p) => !p.draft && appReviewSelected(env.CODEX_TRANSLATOR_PRS, p.number))) {
    if (!decides(env)) say(`#${pr.number}: ${await translate({ gh, repo, number: pr.number })}`);
    // #3036: one pull request that cannot be read does not keep the others from their decision.
    else try { say(`#${pr.number}: ${await submitDecision({ gh, repo, number: pr.number })}`); }
    catch (e) { say(`#${pr.number}: not decided: ${String(e?.message || e).slice(0, 200)}`); process.exitCode = 1; }
  }
  process.exit();
}

const jobFile = join(dir, "app-review.json");
if (!existsSync(jobFile)) fail("no job file (sol-post.mjs posted no verdict for an App-selected PR)");
let job;
try { job = JSON.parse(readFileSync(jobFile, "utf8")); } catch { fail("unreadable job file"); }
const problem = appJobProblem(job);
if (problem) fail(problem);
if (job.head !== env.HEAD_SHA) fail("the job's head is not the reviewed head");
if (!env.GH_TOKEN) fail("no App token (the mint step did not run or failed)");

const gh = client({ token: env.GH_TOKEN, repo: env.GITHUB_REPOSITORY, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
if (decides(env) && countingJob(job)) {
  say(`#${job.pr}: ${await submitDecision({ gh, repo: env.GITHUB_REPOSITORY, number: job.pr, job, runUrl: env.RUN_URL ?? "" })}`);
  process.exit();
}
const req = appReviewRequest(job, env.RUN_URL ?? "");
async function checkHead() {
  const pr = await gh.get(`/pulls/${job.pr}`);
  if (pr?.head?.sha !== job.head) { say(`#${job.pr}: head moved from ${job.head} to ${pr?.head?.sha}; no native review`); process.exit(0); }
  if (pr?.state !== "open") { say(`#${job.pr}: not open; no native review`); process.exit(0); }
}
await checkHead();
// A second delivery of the same run step (or a re-run) never stacks a duplicate review for the same commit and verdict.
const first = req.body.split("\n")[0];
const reviews = await gh.all(`/pulls/${job.pr}/reviews`);
if (reviews.some((r) => isReviewerApp(r.user) && r.commit_id === job.head && r.state !== "DISMISSED" && String(r.body ?? "").split("\n")[0] === first)) {
  say(`#${job.pr}: modelplan-reviewer already reviewed ${job.head} as "${first}"`);
  process.exit(0);
}
await checkHead();   // again, directly before the write
const r = await gh.post(`/pulls/${job.pr}/reviews`, req);
// The acceptance facts, checked on the API's answer: the author is the App's bot user and the review is bound to the head.
if (!isReviewerApp(r?.user)) fail(`the review was submitted as ${r?.user?.login ?? "?"} (id ${r?.user?.id ?? "?"}), not ${REVIEWER_APP.login}`);
if (r.commit_id !== job.head) fail(`the review is bound to ${r.commit_id}, not ${job.head}`);
const counted = appReviewVerdict(r);
if (req.event !== "COMMENT" && (!counted || counted.verdict !== job.verdict || counted.lane !== `(${job.lane})`)) fail("the gate would not read this review as the lane's verdict");
say(`#${job.pr}: submitted ${req.event} as ${r.user.login} at ${r.commit_id} (${counted ? `counts as ${counted.lane} ${counted.verdict}` : "counts for nothing"}): ${r.html_url ?? ""}`);
