// SPDX-License-Identifier: MIT
// node scripts/train/replay-scope.mjs [--repo modelplan/modelplan] [--as-of ISO] [--cache-dir DIR] [--planner FILE]
// The optional adapter exports plan({ base, head, changedFiles }) -> { outcome, families }.
// Families default to train.yml caller names. An adapter may export familyForJob(job)
// to translate Actions job names into the planner's vocabulary (null means unknown).
// Without --planner, collect all attempts and their failed jobs for later scoring.
// Reuse the emitted --as-of timestamp and --cache-dir together to score that snapshot.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { latestCheck, parseExternal, POLICY } from "./train.mjs";

const SHA = /^[a-f0-9]{40}$/;
const DAY = 24 * 60 * 60 * 1000;
const completed = (run) => run.status === "completed";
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
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 << 20 });
  return {
    ancestors: (head) => git("rev-list", "--first-parent", head).trim().split("\n").slice(1),
    // Disable rename detection so a cross-family rename contributes both paths.
    changedFiles: (base, head) => git("diff", "--name-only", "--no-renames", "-z", base, head, "--").split("\0").filter(Boolean),
  };
}

export function familyForJob(job) {
  const caller = job.name.split(" / ", 1)[0];
  if (/^train-fallback \(([a-z0-9-]+)\)$/.test(caller)) return caller;
  if (/^(?:train|hosted)-[a-z0-9-]+$/.test(caller) || caller === "select-fallback" || caller === POLICY.planJob) return caller;
  return null;
}

function normalizePlan(result) {
  if (!["inert", "affected", "full"].includes(result?.outcome) || !Array.isArray(result.families)
      || !result.families.every((family) => typeof family === "string" && family.length)) {
    throw new Error("Invalid replay planner result. Expected { outcome, families }.");
  }
  return { outcome: result.outcome, families: [...new Set(result.families)].sort() };
}

export async function replay({ api, git, asOf, plan, classify = familyForJob }) {
  const end = new Date(asOf).toISOString();
  const since = new Date(time(end) - 3 * DAY).toISOString();
  const runsPath = "actions/workflows/train.yml/runs?branch=main&per_page=100";
  const runs = api(runsPath + "&created=" + encodeURIComponent(since + ".." + end), "workflow_runs")
    .filter((run) => isTrain(run) && time(run.created_at) >= time(since) && time(run.created_at) <= time(end))
    .sort((a, b) => time(a.created_at) - time(b.created_at) || a.id - b.id);
  const checks = new Map();
  const history = new Map();
  let olderRuns;

  function findBase(run, started) {
    if (!Number.isFinite(started)) return null;
    if (!history.has(run.head_sha)) history.set(run.head_sha, git.ancestors(run.head_sha));
    const ancestors = history.get(run.head_sha);
    const find = (candidates) => {
      const byHead = Map.groupBy(candidates.filter((item) => time(item.created_at) < started), (item) => item.head_sha);
      for (const sha of ancestors) {
        if (!byHead.has(sha)) continue;
        if (!checks.has(sha)) checks.set(sha, api("commits/" + sha + "/check-runs?check_name=train-ok&filter=all&per_page=100", "check_runs"));
        const check = latestCheck(checks.get(sha).filter((item) => item.head_sha === sha
          && time(item.completed_at ?? item.started_at) <= started && parseExternal(item.external_id)));
        const proof = parseExternal(check?.external_id);
        if (check?.status === "completed" && check.conclusion === "success"
            && byHead.get(sha).some((item) => item.id === proof.run && proof.attempt <= item.run_attempt)) return sha;
      }
      return null;
    };
    // Before-window runs are only needed until the first in-window proof.
    const recent = find(runs);
    if (recent) return recent;
    olderRuns ??= api(runsPath + "&created=" + encodeURIComponent("<" + since), "workflow_runs", false).filter(isTrain);
    return find(olderRuns);
  }

  const trains = [];
  for (const run of runs) {
    const jobs = api("actions/runs/" + run.id + "/jobs?filter=all&per_page=100", "jobs");
    if (jobs.some((job) => job.head_sha !== run.head_sha)) throw new Error("Job SHA differs from train " + run.id);
    const failedJobs = jobs.filter((job) => job.conclusion === "failure" && time(job.completed_at) <= time(end))
      .map((job) => ({ name: job.name, family: classify(job) ?? null, attempt: job.run_attempt, id: job.id }));
    // The plan job on attempt one records when the train first executed. On a
    // cancelled pending run there is no such job and the dispatch is the cutoff.
    const firstPlan = jobs.find((job) => job.name === POLICY.planJob && job.run_attempt === 1 && job.runner_name);
    const started = time(firstPlan?.started_at ?? (run.run_attempt === 1 ? run.run_started_at : null) ?? run.created_at);
    const row = { run: run.id, head: run.head_sha, createdAt: run.created_at, status: run.status, conclusion: run.conclusion,
      base: null, plan: null, failedJobs, misses: [], assessment: "data-only" };
    if (plan) {
      row.base = findBase(run, started);
      if (row.base) {
        row.plan = normalizePlan(await plan({ base: row.base, head: row.head, changedFiles: git.changedFiles(row.base, row.head) }));
        if (row.plan.outcome !== "full") {
          row.misses = failedJobs.filter((job) => job.family && job.family !== POLICY.planJob && !row.plan.families.includes(job.family));
        }
      }
      if (row.misses.length) row.assessment = "MISS";
      else if (!completed(run)) row.assessment = "unfinished";
      else if (!row.plan) row.assessment = "no verified base";
      else if (row.plan.outcome !== "full" && failedJobs.some((job) => !job.family)) row.assessment = "unmapped failure";
      else if (!jobs.some((job) => job.runner_name && job.name !== POLICY.planJob)) row.assessment = "no job evidence";
      else if (run.conclusion === "cancelled") row.assessment = "cancelled with partial evidence";
      else row.assessment = "no miss";
    }
    trains.push(row);
  }
  return { since, asOf: end, trains };
}

const cell = (value) => String(value).replace(/[&<>`\[\]*|]/g, (char) => "&#" + char.charCodeAt(0) + ";").replace(/[\r\n]+/g, " ");
export function markdown({ since, asOf, trains }) {
  const lines = [
    "Main train replay (" + since + " to " + asOf + ", UTC)",
    "",
    "| Train run | Train head | Status | Verified green base | Plan | Failed jobs by family | Assessment |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of trains) {
    lines.push("| " + [
      row.run, row.head, row.conclusion ?? row.status, row.base ?? "—",
      row.plan ? [row.plan.outcome, ...row.plan.families].join(", ") : "—",
      row.failedJobs.map((job) => (job.family ?? "unmapped") + ": " + job.name + " (attempt " + job.attempt + ")").join("; ") || "—",
      row.assessment,
    ].map(cell).join(" | ") + " |");
  }
  return lines.join("\n");
}

async function main(args) {
  const usage = "Usage: replay-scope.mjs [--repo OWNER/REPO] [--as-of ISO] [--cache-dir DIR] [--planner FILE]";
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return;
  }
  const options = new Map();
  for (let i = 0; i < args.length; i += 2) {
    if (!["--repo", "--as-of", "--cache-dir", "--planner"].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith("--")) {
      throw new Error(usage);
    }
    options.set(args[i], args[i + 1]);
  }
  const repo = options.get("--repo") ?? "modelplan/modelplan";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Expected --repo OWNER/REPO");
  const asOf = new Date(options.get("--as-of") ?? Date.now()).toISOString();
  const directory = options.get("--cache-dir") ?? mkdtempSync(join(tmpdir(), "train-scope-replay-"));
  const adapter = options.has("--planner") ? await import(pathToFileURL(resolve(options.get("--planner")))) : {};
  if (options.has("--planner") && typeof adapter.plan !== "function") throw new Error("Planner adapter must export plan");
  console.error("Replay cache: " + directory);
  const result = await replay({ api: cachedApi(repo, directory, asOf), git: gitHistory(), asOf, plan: adapter.plan, classify: adapter.familyForJob });
  console.log(markdown(result) + "\n\n```json\n" + JSON.stringify(result, null, 2) + "\n```");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
