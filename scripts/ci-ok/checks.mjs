// SPDX-License-Identifier: MIT
// #3034: one result for the thirteen required ones. PREPARATION: nothing requires or triggers this verdict yet.
//
// It compares the jobs a change needs with the jobs that ran on one commit, read from GitHub's own job records, and names every
// job that failed, was cancelled, is missing or was skipped although it had to run. Three sources must agree:
//   1. the job table: TRAIN_REQUIRED and WEBKIT_SHARDS (scripts/merge-gates/queue-mac.mjs) for the workflows in results.json;
//   2. the scope each run recorded in its step names;
//   3. the scope this file computes again from the change and the path lists of the tested commit.
// It reads no "<family> result" job, so it can stand beside the thirteen old results as an independent second answer.
// The desktop native smoke stays with modelplan-gates: that gate waits for a retry when no hosted Mac was free, and a red
// required check would drop the group from the queue instead. It is reported here and not judged.
//
// It never waits: an unfinished job is "pending", and the command exits 1 for anything but success.
//   node scripts/ci-ok/checks.mjs --event pull_request --sha <head> | --event merge_group --sha <group commit>
//   env GITHUB_TOKEN, GITHUB_REPOSITORY; it changes nothing in the local clone.
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import resultNames from "./results.json" with { type: "json" };
import { touchesProducerScope } from "./producer-scope.mjs";
import { matches, pathList } from "./queue-scope.mjs";
import { queueFamilyRuns, requiredJobNames, scopeDecision, sharedQueueScope, TRAIN_REQUIRED, WEBKIT_SHARDS } from "../merge-gates/queue-mac.mjs";

const CI = ".github/workflows/ci.yml", REPO_CHECKS = ".github/workflows/repo-checks.yml", DESKTOP = ".github/workflows/desktop.yml";
const COCKPIT = ".github/workflows/u11-cockpit.yml";
export const FAMILIES = Object.freeze(Object.keys(resultNames));
export const DRAFT_TITLE = "Ready-only CI deferred: draft PR (no ready proof)";
const SHA = /^[0-9a-f]{40}$/;
const SCOPE_JOBS = new Set(["queue-scope", "queue-reuse"]);
const CI_JOBS = ["cli", "codex", "checks"];
const short = (path) => path.slice(path.lastIndexOf("/") + 1, -".yml".length);
const entriesOf = (path) => TRAIN_REQUIRED.filter((e) => e.workflow === path && e.key !== "native-smoke");
const done = (job, conclusion) => job.status === "completed" && job.conclusion === conclusion;

// Families whose pull-request scope job leaves Markdown files out. checks.test keeps this equal to the workflows.
export const NO_MARKDOWN = Object.freeze(["desktop", "u10-candidate", "u14-engine-drive", "u4-swift-wire", "u4b-engine-client", "u6-engine-store-core"]);

// The scope of a change: Map("<workflow>:<output>" -> must run). workflowText(path): the workflow file of the tested commit.
export function changeScope({ event, paths, workflowText }) {
  if (!Array.isArray(paths) || !paths.length) throw new Error("the changed paths are not known");
  const input = (list) => list.map((path) => `${path}\0`).join("");
  const all = input(paths), code = input(paths.filter((path) => !path.endsWith(".md")));
  const full = event === "merge_group" && touchesProducerScope(paths);
  const scope = new Map([[`${CI}:run`, true], [`${REPO_CHECKS}:run`, true]]);
  for (const path of FAMILIES) {
    if (scope.has(`${path}:run`)) continue;
    const text = workflowText(path);
    const changed = event === "pull_request" && NO_MARKDOWN.includes(short(path)) ? code : all;
    scope.set(`${path}:run`, full || matches(pathList(text, "QUEUE_PATHS", path), changed));
    if (path === COCKPIT) scope.set(`${path}:visual`, full || matches(pathList(text, "VISUAL_PATHS", path), all));
  }
  return scope;
}

// An earlier CI run of this head that really ran the three jobs as a draft: what a skipped ready run may refer to.
export function draftEvidence(run, sha) {
  if (run?.path !== CI || run.event !== "pull_request" || run.head_sha !== sha || run.status !== "completed" || run.conclusion !== "success") return false;
  const one = (name) => { const jobs = (run.jobs ?? []).filter((j) => j.name === name); return jobs.length === 1 && done(jobs[0], "success") ? jobs[0] : null; };
  return CI_JOBS.every(one) && (one("ci result")?.steps ?? []).some((s) => s.name === "Draft CI evidence" && s.conclusion === "success");
}

// runs: the newest run of each workflow on the commit, with jobs. scope: changeScope's map; anything else is a problem.
// shards: main's cockpit shard list; a commit that starts fewer is red.
// earlierCi: older ci.yml runs of the same head, with jobs (only read when the newest one reused a draft's jobs).
// -> {state: "success" | "failure" | "pending", problems, pending, lines, unjudged}
export function checksVerdict({ event, sha, runs, scope, earlierCi = [], shards = WEBKIT_SHARDS }) {
  const problems = [], pending = [], lines = [], unjudged = [];
  const end = () => ({ state: problems.length ? "failure" : pending.length ? "pending" : "success", problems, pending, lines, unjudged });
  if (!["pull_request", "merge_group"].includes(event)) { problems.push(`unexpected event ${JSON.stringify(event ?? null)}`); return end(); }
  if (!SHA.test(sha ?? "")) { problems.push("no exact commit"); return end(); }
  if (!(scope instanceof Map)) problems.push("the scope of the change could not be computed");
  const usable = (runs ?? []).filter((run) => {
    if (run.head_sha === sha && run.event === event) return true;
    problems.push(`${run.path}: run ${run.id} belongs to another commit or event`);
    return false;
  });
  const layout = event === "merge_group" ? queueFamilyRuns(usable) : { runs: usable };
  if (layout.problem) { problems.push(layout.problem); return end(); }
  const shared = event === "merge_group" ? sharedQueueScope(layout.runs, sha) : null;
  if (shared && shared.state !== "success") {
    (shared.state === "pending" && usable.some((run) => run.status !== "completed") ? pending : problems).push(shared.why);
    return end();
  }

  const namesOf = (entry) => entry.key === "webkit-shard" ? shards.map((n) => `${entry.label} / ${n}`) : requiredJobNames(entry);
  for (const path of FAMILIES) {
    const name = short(path), say = (text) => `${name}: ${text}`;
    const found = layout.runs.filter((run) => run.path === path);
    if (!found.length) { problems.push(say("missing, no run on this commit")); continue; }
    if (found.length > 1) { problems.push(say("more than one run given")); continue; }
    const [run] = found;
    if (event === "pull_request" && run.display_title === DRAFT_TITLE) { pending.push(say("deferred until the pull request is ready")); continue; }
    if (!Array.isArray(run.jobs)) { problems.push(say("the job list could not be read")); continue; }
    if (run.jobs.some((job) => typeof job?.name !== "string" || job.run_id !== run.id || job.head_sha !== sha)) {
      problems.push(say("a job record belongs to another run or commit")); continue;
    }
    const entries = entriesOf(path), judged = new Set();
    const take = (list) => { for (const job of list) judged.add(job); return list; };
    const listed = (entry) => take(run.jobs.filter((job) => entry.name.test(job.name)));
    const mustRun = (jobName) => {
      const jobs = take(run.jobs.filter((job) => job.name === jobName));
      if (!jobs.length) (run.status === "completed" ? problems : pending).push(say(`${jobName} missing${run.status === "completed" ? "" : " so far"}`));
      else if (jobs.length > 1) problems.push(say(`${jobName} listed ${jobs.length} times`));
      else if (jobs[0].status !== "completed") pending.push(say(`${jobName} unfinished`));
      else if (jobs[0].conclusion === "skipped") problems.push(say(`${jobName} skipped although it had to run`));
      else if (jobs[0].conclusion !== "success") problems.push(say(`${jobName} ${jobs[0].conclusion}`));
      else { lines.push(say(`${jobName} success`)); return true; }
      return false;
    };
    const mustSkip = (label, jobs, why) => {
      if (!jobs.length) (run.status === "completed" ? problems : pending).push(say(`${label} missing${run.status === "completed" ? "" : " so far"} (expected skipped)`));
      for (const job of jobs) {
        if (job.status !== "completed") pending.push(say(`${job.name} unfinished`));
        else if (job.conclusion !== "skipped") problems.push(say(`${job.name} ${job.conclusion === "success" ? "ran" : job.conclusion} although ${why}`));
        else lines.push(say(`${job.name} skipped, ${why}`));
      }
    };

    if (path === CI && event === "pull_request") {
      // The draft-proof job runs only when a draft becomes ready; "queue-reuse" was its name before #2312.
      const proof = take(run.jobs.filter((job) => job.name === "draft-proof" || job.name === "queue-reuse"));
      const reused = CI_JOBS.every((jobName) => { const jobs = run.jobs.filter((job) => job.name === jobName); return jobs.length === 1 && done(jobs[0], "skipped"); });
      if (proof.some((job) => job.status !== "completed")) pending.push(say("draft-proof unfinished"));
      else if (proof.length !== 1 || !["success", "skipped"].includes(proof[0].conclusion)) problems.push(say(`draft-proof ${proof.length === 1 ? proof[0].conclusion : "not listed once"}`));
      if (reused && proof.length === 1 && done(proof[0], "success")) {
        const source = earlierCi.find((old) => old.id !== run.id && draftEvidence(old, sha));
        for (const jobName of CI_JOBS) take(run.jobs.filter((job) => job.name === jobName));
        if (source) lines.push(say(`${CI_JOBS.join(", ")} reused from draft run ${source.id}`));
        else problems.push(say(`${CI_JOBS.join(", ")} skipped although no draft run of this head passed them`));
      } else for (const jobName of CI_JOBS) mustRun(jobName);
    } else {
      const scopeEntry = entries.find((e) => SCOPE_JOBS.has(e.key));
      const scoped = !shared && scopeEntry ? mustRun(scopeEntry.label) : true;
      for (const entry of entries) {
        if (SCOPE_JOBS.has(entry.key)) continue;
        const { out } = entry.gate, label = entry.label;
        const recorded = shared || out === undefined ? (out === undefined ? true : shared.decisions.get(`${path}:${out}`))
          : scoped ? scopeDecision(run.jobs.filter((job) => job.name === scopeEntry.label), out) : null;
        const computed = scope instanceof Map ? scope.get(`${path}:${out ?? "run"}`) : undefined;
        if (typeof recorded !== "boolean") {
          listed(entry);
          if (scoped) problems.push(say(`${label}: the scope job recorded no clear ${out} decision`));
          continue;
        }
        // Recorded true and computed false is safe: a group whose window changes a producer runs every family.
        if (scope instanceof Map && typeof computed !== "boolean") problems.push(say(`${label}: no computed ${out} scope`));
        else if (computed === true && !recorded) problems.push(say(`${label}: wrong scope, ${out}=false was recorded but the change needs it`));
        if (recorded) { listed(entry); for (const jobName of namesOf(entry)) mustRun(jobName); }
        else mustSkip(label, listed(entry), `${out}=false was recorded`);
      }
    }
    for (const job of run.jobs) {
      if (judged.has(job) || Object.values(resultNames).includes(job.name) || job.conclusion === "skipped" || job.conclusion === "success") continue;
      unjudged.push(say(`${job.name} ${job.conclusion ?? job.status}`));
    }
  }
  return end();
}

// ---- Reading one commit ----
// The commit whose files the runs tested: the group commit, or the merge commit GitHub made for the pull request, which
// ci.yml's run names in its reusable-workflow references.
export function testedCommit(event, sha, runs) {
  if (event === "merge_group") return sha;
  const refs = (runs.find((run) => run.path === CI)?.referenced_workflows ?? []).filter((ref) => /^refs\/pull\/\d+\/merge$/.test(ref.ref ?? "") && SHA.test(ref.sha ?? ""));
  const shas = [...new Set(refs.map((ref) => ref.sha))];
  if (shas.length !== 1) throw new Error("the CI run names no single tested merge commit");
  return shas[0];
}

// The shard list a commit's own cockpit workflow starts. The verdict requires main's list; only the replay of older commits
// (checks-compare.mjs) passes this one.
export function shardsOf(text) {
  const found = [...text.matchAll(/^ +shard: \[([\d, ]+)\]$/gm)];
  return found.length === 1 ? found[0][1].split(",").map(Number) : null;
}

// todaysRule: the commit decides its scope as main does now. Before producer-scope.mjs (2026-12-20) run=false could also mean
// "already tested on the pull request"; only the replay reads this flag.
// Reads in a repository of its own: a shallow, filtered fetch would change the caller's clone.
export async function readScope(event, sha, runs, repo) {
  const commit = testedCommit(event, sha, runs);
  const dir = mkdtempSync(join(tmpdir(), "checks-scope-"));
  const git = async (...args) => (await promisify(execFile)("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })).stdout;
  try {
    await git("init", "--quiet");
    await git("remote", "add", "origin", `https://github.com/${repo}`);
    await git("fetch", "--quiet", "--no-tags", "--filter=blob:none", "--depth=2", "origin", commit);
    const [, ...parents] = (await git("rev-list", "--parents", "-n", "1", commit)).trim().split(" ");
    if (parents.length !== 2 || (event === "pull_request" && parents[1] !== sha)) throw new Error("the tested commit is not a merge of this head");
    const paths = (await git("diff", "--no-renames", "--name-only", "-z", parents[0], commit)).split("\0").filter(Boolean);
    // One checkout reads every workflow file at once; the filter would fetch them one by one.
    await git("sparse-checkout", "set", "--no-cone", "/.github/workflows/", "/scripts/ci-ok/");
    await git("checkout", "--quiet", "--detach", commit);
    const workflowText = (path) => readFileSync(join(dir, path), "utf8");
    return { scope: changeScope({ event, paths, workflowText }), shards: shardsOf(workflowText(COCKPIT)), todaysRule: existsSync(join(dir, "scripts/ci-ok/producer-scope.mjs")) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// The newest run of each family wins, even a cancelled one: an older green run never stands in for it.
export function newestRuns(all, { event, sha, repo }) {
  const newest = new Map();
  for (const run of all) {
    if (run.event !== event || run.head_sha !== sha || run.head_repository?.full_name !== repo || !FAMILIES.includes(run.path)) continue;
    if (event === "merge_group" && !String(run.head_branch).startsWith("gh-readonly-queue/main/")) continue;
    if (!newest.has(run.path) || run.run_number > newest.get(run.path).run_number) newest.set(run.path, run);
  }
  return [...newest.values()];
}

export async function readCommit(gh, { event, sha, repo, readJobs, scopeOf = readScope }) {
  const all = await gh.all(`/actions/runs?head_sha=${sha}&event=${event}`, "workflow_runs", 1000);
  const runs = newestRuns(all, { event, sha, repo });
  const withJobs = async (run) => { try { return { ...run, jobs: await readJobs(gh, run) }; } catch { return { ...run, jobs: null }; } };
  const read = await Promise.all(runs.map(withJobs));
  const newestCi = read.find((run) => run.path === CI);
  let earlierCi = [];
  if (event === "pull_request" && newestCi?.jobs?.some((job) => job.name === "cli" && job.conclusion === "skipped"))
    earlierCi = await Promise.all(all.filter((run) => run.path === CI && run.run_number < newestCi.run_number && run.head_repository?.full_name === repo).map(withJobs));
  let scope = null, scopeError = null;
  try { ({ scope } = await scopeOf(event, sha, runs, repo)); } catch (e) { scopeError = String(e.message).split("\n")[0]; }
  return { event, sha, runs: read, earlierCi, scope, scopeError };
}

async function main() {
  const { client } = await import("../merge-gates/github.mjs");
  const { readLatestJobs } = await import("../merge-gates/hosted-retry.mjs");
  const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1]; };
  const event = arg("event"), sha = arg("sha"), repo = process.env.GITHUB_REPOSITORY;
  if (!["pull_request", "merge_group"].includes(event) || !SHA.test(sha ?? "") || !repo) throw new Error("usage: --event pull_request|merge_group --sha <full commit>, with GITHUB_REPOSITORY");
  const gh = client({ token: process.env.GITHUB_TOKEN, repo });
  // A finished run is read across its attempts; an unfinished one only in its current attempt.
  const readJobs = (api, run) => run.status === "completed" ? readLatestJobs(api, run) : api.runJobs(run);
  const commit = await readCommit(gh, { event, sha, repo, readJobs });
  const verdict = checksVerdict(commit);
  if (commit.scopeError) verdict.problems.push(`scope: ${commit.scopeError}`);
  const clean = (text) => text.replace(/[\r\n]+/g, " ");
  for (const line of verdict.lines) console.log(clean(line));
  for (const line of verdict.unjudged) console.log(`not judged here: ${clean(line)}`);
  for (const line of verdict.pending) console.log(`::warning title=checks::${clean(line)}`);
  for (const line of verdict.problems) console.log(`::error title=checks::${clean(line)}`);
  console.log(`checks: ${verdict.state}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**checks** ${verdict.state}\n\n${[...verdict.problems, ...verdict.pending, ...verdict.lines].map((line) => `- ${clean(line)}`).join("\n")}\n`);
  if (verdict.state !== "success") process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  main().catch((e) => { console.log(`::error title=checks::${String(e.message).replace(/[\r\n]+/g, " ")}`); process.exitCode = 1; });
