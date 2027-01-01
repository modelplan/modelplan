// SPDX-License-Identifier: MIT
// #4460. The deployment review belongs to the job whose name spells out the exact proof.
// A run's review history spans attempts. Never borrow a review from a different job.
import { appendFileSync } from "node:fs";
import { client } from "../merge-gates/github.mjs";
import { buildCheck, gitTools } from "./train.mjs";
import { checkReleaseStop, releaseStopOn } from "./release-stop.mjs";
import { APPROVER_ID, stopsSince } from "./release-stop-approval.mjs";

const requireEvidence = (ok, message) => {
  if (!ok) throw new Error(message);
};

async function review(gh, run, attempt, question) {
  const path = "/actions/runs/" + run;
  const current = await gh.get(path);
  requireEvidence(current.id === Number(run) && current.run_attempt === Number(attempt)
    && current.path === ".github/workflows/macos-update-publish.yml" && current.head_branch === "main"
    && current.event === "workflow_dispatch", "wrong publisher run or attempt");
  // Re-run failed jobs leaves a successful prerelease in its original attempt.
  const { items: jobs, complete: allJobs } = await gh.pages(path + "/jobs?filter=all", "jobs", 1000);
  const matches = jobs.filter((j) => j.name === question && j.run_id === current.id);
  const [job] = matches;
  requireEvidence(allJobs && matches.length === 1 && Number.isSafeInteger(job.run_attempt)
    && job.run_attempt > 0 && job.run_attempt <= current.run_attempt
    && (job.conclusion === "success" || (job.run_attempt === current.run_attempt && job.status === "in_progress"))
    && Number.isFinite(Date.parse(job.created_at)),
    "the deployment did not ask this exact question");
  const { items, complete } = await gh.pages(path + "/approvals", null, 100);
  const reviews = items.filter((r) => r.environments?.some((e) => e.name === "macos-publish"));
  requireEvidence(complete && reviews.length === 1 && reviews[0].state === "approved"
    && reviews[0].environments.length === 1 && reviews[0].user?.id === APPROVER_ID,
    "missing, rejected or ambiguous maintainer review");
  // GitHub's approval history has no timestamp. Start at the job's creation, before the review.
  return job.created_at;
}

async function releaseIssue(gh, issue, version, run, allowClosed) {
  const path = "/issues/" + issue;
  const item = await gh.get(path);
  requireEvidence(item.number === Number(issue) && !item.pull_request && item.title === "Release ModelPlan " + version
    && item.milestone?.title === version.split("-")[1], "wrong release issue or version");
  const { items, complete } = await gh.pages(path + "/comments", null, 3000);
  requireEvidence(complete && items.length === item.comments && items.every((c) => c.user?.id && typeof c.body === "string"),
    "incomplete release issue comments");
  const note = "Published ModelPlan " + version + " in https://github.com/modelplan/modelplan/actions/runs/" + run;
  const named = items.some((c) => c.user.id === 41898282 && c.body === note);
  requireEvidence(item.state === "open" || (allowClosed && item.state === "closed" && named && item.state_reason === "completed"),
    "release issue is already closed by another run");
  return { path, note, named, closed: item.state === "closed", comments: items };
}

export async function authorize({ gh, git, candidate, issue, walkthrough, run, attempt, stage, value, walk = buildCheck }) {
  requireEvidence(releaseStopOn(value) && ["request", "prerelease", "upload", "close"].includes(stage), "one-approval publication is off");
  requireEvidence([issue, walkthrough, run, attempt].every((n) => /^[1-9]\d*$/.test(n)), "missing issue, walkthrough or run");
  const { version, archive, digest, sha, release } = candidate;
  requireEvidence(/^[0-9a-f]{40}$/.test(sha) && /^[0-9a-f]{64}$/.test(digest)
    && /^[1-9]\d*$/.test(release) && /^\d+\.\d+\.\d+-beta\.\d+$/.test(version)
    && archive.startsWith("ModelPlan-" + version + "-") && /^\d+-arm64\.zip$/.test(archive.slice(("ModelPlan-" + version + "-").length)),
    "missing or invalid candidate");
  const { problems, listed, train } = await checkReleaseStop({ gh, git, sha, version, listReports: true });
  requireEvidence(!problems.length && train, problems.join("; ") || "missing train");
  if (listed.length) console.log("Open milestone issues", listed);
  const result = await walk({ gh, git, sha, walkthroughRun: walkthrough });
  const w = result.walkthrough;
  requireEvidence(result.ok && !result.owed?.length && w?.id === Number(walkthrough) && Number.isSafeInteger(w.attempt) && w.attempt > 0
    && w.conclusion === "success" && train === result.train?.train?.run + "/" + result.train?.train?.attempt,
    "missing or changed walkthrough or train");
  const question = archive + " " + sha + " " + digest + " train " + train + " pass walk " + walkthrough + "/" + w.attempt
    + " pass release " + release + " update pending #" + issue;
  const at = stage === "request" ? null : await review(gh, run, attempt, question);
  if (stage !== "request") {
    const stops = await stopsSince(gh, at);
    requireEvidence(!stops.length, "release-stop since the request " + stops.join(", "));
  }
  const item = await releaseIssue(gh, issue, version, run, stage === "close");
  requireEvidence(!item.comments.some((c) => c.user.id === APPROVER_ID && /^\W*release-approval\W+withdrawn\b/im.test(c.body)
    && (at !== null && !(Date.parse(c.updated_at) < Date.parse(at)))), "approval withdrawn");
  return { question, item };
}

export async function closeRelease(gh, item, issue, version, run) {
  if (!item.named) await gh.post(item.path + "/comments", { body: item.note }, { retry: false });
  const current = await releaseIssue(gh, issue, version, run, true);
  requireEvidence(current.named, "missing publication run on the release issue");
  if (!current.closed) await gh.patch(item.path, { state: "closed", state_reason: "completed" });
  const final = await releaseIssue(gh, issue, version, run, true);
  requireEvidence(final.closed && final.named, "release issue closure could not be read back");
}

if (import.meta.url === "file://" + process.argv[1]) {
  const env = process.env;
  const gh = client({ token: env.GH_TOKEN, repo: "modelplan/modelplan" });
  const args = { gh, git: gitTools(), candidate: JSON.parse(process.argv[2]), issue: env.RELEASE_ISSUE,
    walkthrough: env.WALKTHROUGH, run: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT,
    stage: process.argv[3], value: env.RELEASE_STOP };
  const { question, item } = await authorize(args);
  if (args.stage === "request") appendFileSync(env.GITHUB_OUTPUT, "question=" + question + "\ndigest=" + args.candidate.digest + "\n");
  if (args.stage === "close") await closeRelease(gh, item, args.issue, args.candidate.version, args.run);
}
