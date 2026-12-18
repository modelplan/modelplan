// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { latestCheck, POLICY } from "./train.mjs";
import { fullProof, passedToday, planFromGit } from "./scope.mjs";
import { comparisonSummary, replay, report } from "./scope-report.mjs";

const SHA = /^[a-f0-9]{40}$/;
const DAY = 24 * 60 * 60 * 1000;
const isTrain = (run) => run.head_branch === "main" && SHA.test(run.head_sha)
  && run.path?.split("@")[0] === POLICY.workflow && ["push", "workflow_dispatch"].includes(run.event);
const time = (value) => value ? Date.parse(value) : NaN;

export function cachedApi(repo, directory, asOf, run = execFileSync) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return (path, field, paginate = true) => {
    const endpoint = "repos/" + repo + "/" + path;
    const key = JSON.stringify([endpoint, asOf]);
    const file = join(directory, createHash("sha256").update(key).digest("hex") + ".json");
    let json;
    let fresh = false;
    try {
      json = readFileSync(file, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      json = run("gh", ["api", ...(paginate ? ["--paginate", "--slurp"] : []), endpoint], {
        encoding: "utf8", maxBuffer: 64 << 20,
      });
      fresh = true;
    }
    const pages = paginate ? JSON.parse(json) : [JSON.parse(json)];
    const items = pages.flatMap((page) => {
      if (!Array.isArray(page[field])) throw new Error("Missing " + field + " at " + endpoint);
      return page[field];
    });
    if (paginate && items.length < pages[0]?.total_count) throw new Error("Incomplete " + field + " at " + endpoint);
    if (fresh) writeFileSync(file, json, { mode: 0o600 });
    return items;
  };
}

export function gitHistory(cwd = process.cwd()) {
  return (head) => execFileSync("git", ["rev-list", "--first-parent", head], {
    cwd, encoding: "utf8", maxBuffer: 64 << 20,
  }).trim().split("\n");
}

export function collectReplay({ api, asOf, cwd, ancestors = gitHistory(cwd), plan = planFromGit }) {
  const end = new Date(asOf).toISOString();
  const since = new Date(time(end) - 3 * DAY).toISOString();
  const runsPath = "actions/workflows/train.yml/runs?branch=main&per_page=100";
  const runs = api(runsPath + "&created=" + encodeURIComponent(since + ".." + end), "workflow_runs")
    .filter((run) => isTrain(run) && time(run.created_at) >= time(since) && time(run.created_at) <= time(end))
    .sort((a, b) => time(a.created_at) - time(b.created_at) || a.id - b.id);
  const checks = new Map();
  let olderRuns;
  const checksAt = (sha) => {
    if (!checks.has(sha)) checks.set(sha, api("commits/" + sha + "/check-runs?check_name=train-ok&filter=all&per_page=100", "check_runs"));
    return checks.get(sha);
  };

  function findBase(run, lineage, started) {
    const find = (candidates) => {
      const byHead = Map.groupBy(candidates.filter((item) => time(item.created_at) < started
        && (item.id !== run.id || run.run_attempt > 1)), (item) => item.head_sha);
      for (const sha of lineage) {
        const candidatesAtHead = byHead.get(sha);
        if (!candidatesAtHead) continue;
        const check = latestCheck(checksAt(sha).filter((item) => item.head_sha === sha
          && time(item.completed_at ?? item.started_at) <= started));
        const proof = fullProof(check, sha);
        if (proof
            && candidatesAtHead.some((item) => item.id === proof.run && proof.attempt > 0 && proof.attempt <= item.run_attempt
              && (item.id !== run.id || proof.attempt < run.run_attempt))) return { sha, passedAt: check.completed_at };
      }
      return null;
    };
    if (!Number.isFinite(started)) return null;
    const recent = find(runs);
    if (recent) return recent;
    // One bounded lookback page, consulted only when in-window records lack a proof.
    olderRuns ??= api(runsPath + "&created=" + encodeURIComponent("<" + since), "workflow_runs", false).filter(isTrain);
    return find(olderRuns);
  }

  function dailyPass(lineage, baseline, now) {
    if (passedToday(baseline?.passedAt, now)) return baseline.passedAt;
    const day = time(now.slice(0, 10));
    const ancestors = new Set(lineage);
    for (const run of [...runs, ...(olderRuns ?? [])]) {
      if (!ancestors.has(run.head_sha) || time(run.created_at) >= time(now) || !(time(run.updated_at) >= day)) continue;
      for (const check of checksAt(run.head_sha)) {
        const proof = fullProof(check, run.head_sha);
        if (proof?.run === run.id && proof.attempt <= run.run_attempt && passedToday(check.completed_at, now)) return check.completed_at;
      }
    }
    return null;
  }

  const records = [];
  for (const run of runs) {
    const allJobs = api("actions/runs/" + run.id + "/jobs?filter=all&per_page=100", "jobs");
    if (allJobs.some((job) => job.head_sha !== run.head_sha || !Number.isSafeInteger(job.run_attempt)
        || job.run_attempt < 1 || job.run_attempt > run.run_attempt)) throw new Error("Invalid job evidence for train " + run.id);
    const lineage = ancestors(run.head_sha);
    let previousPlan;
    for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
      const attemptRun = { ...run, run_attempt: attempt };
      const evidence = allJobs.filter((job) => job.run_attempt === attempt && !(time(job.started_at) > time(end)));
      // A rerun of failed jobs carries the earlier plan when it did not rerun the plan job.
      const planJob = evidence.find((job) => job.name === POLICY.planJob && job.runner_name);
      if (!planJob && attempt > 1 && !evidence.length) continue;
      const now = planJob?.started_at ?? (run.run_attempt === 1 ? run.run_started_at : null) ?? run.created_at;
      let planned = previousPlan;
      if (planJob || !planned) {
        const baseline = findBase(attemptRun, lineage, time(now));
        planned = plan({ sha: run.head_sha, green: baseline?.sha ?? null, now,
          fullPassedAt: dailyPass(lineage, baseline, now), event: run.event, attempt, cwd });
      }
      previousPlan = planned;
      const jobs = evidence.map((job) => time(job.completed_at) > time(end)
        ? { ...job, status: "in_progress", conclusion: null, steps: [] } : job);
      const recordedState = attempt < run.run_attempt
        ? (jobs.some((job) => job.conclusion === "failure") ? "failure" : "superseded attempt")
        : (time(run.updated_at) > time(end) ? "pending" : run.conclusion ?? run.status);
      records.push({ run: attemptRun, jobs, plan: planned, attempt, recordedState });
    }
  }
  return { since, asOf: end, records, cwd };
}

function main(args) {
  const usage = "Usage: replay-scope.mjs [--repo OWNER/REPO] [--as-of ISO] [--cache-dir DIR] [--json]";
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return;
  }
  const json = args.includes("--json");
  args = args.filter((arg) => arg !== "--json");
  const options = new Map();
  for (let i = 0; i < args.length; i += 2) {
    if (!["--repo", "--as-of", "--cache-dir"].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith("--")) {
      throw new Error(usage);
    }
    options.set(args[i], args[i + 1]);
  }
  const repo = options.get("--repo") ?? "modelplan/modelplan";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Expected --repo OWNER/REPO");
  const asOf = new Date(options.get("--as-of") ?? Date.now()).toISOString();
  const directory = options.get("--cache-dir") ?? mkdtempSync(join(tmpdir(), "train-scope-replay-"));
  console.error("Replay cache: " + directory);
  const input = collectReplay({ api: cachedApi(repo, directory, asOf), asOf });
  const rows = replay(input);
  console.log(json ? JSON.stringify({ since: input.since, asOf, ...comparisonSummary(rows) }, null, 2) : report(rows));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
