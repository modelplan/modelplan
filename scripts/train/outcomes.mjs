// SPDX-License-Identifier: MIT
// Operational reporting only. These classes cannot grant train-ok or authorize a revert.
import { appendFileSync } from "node:fs";
import { client } from "../merge-gates/github.mjs";
import { NOT_ACQUIRED, onlyPublisherJobFailed, unstarted, withoutPublisherJob } from "../merge-gates/hosted-retry.mjs";
import { judgeTrain, earlierAttemptJobs, legRunner, POLICY, runnerOk } from "./train.mjs";
import { DEPENDENCY_INSTALL_STEPS, failingStep, SETUP_STEPS } from "./red.mjs";
import { onHostedMac, HOSTED_RUNNER_GROUP } from "../merge-gates/hosted.mjs";
import { SHARED_MAC_LEGS, sharedMacMembers } from "./shared-mac.mjs";
import { trainRuns } from "./requeue.mjs";
import { readJobAnnotations, testIds } from "./test-evidence.mjs";

export const OUTCOMES = ["success", "acquisition miss", "runner admission failure", "test failure", "incomplete evidence", "superseded"];

export function classifyOutcome({ run, verdict, jobs, notes, newer }) {
  const onlyStartFailed = onlyPublisherJobFailed(jobs);
  jobs = withoutPublisherJob(jobs);
  const failures = [];
  for (const f of verdict.failed) {
    const row = verdict.legs.find((l) => l.key === f.key);
    const job = jobs.find((j) => j.id === row?.id || j.name === f.key);
    const stage = f.shared ? f.step ?? SHARED_MAC_LEGS[f.key]?.step : failingStep(job);
    const tests = testIds(notes.get(job?.id), stage);
    let outcome = "incomplete evidence";
    if (f.cls === "not-acquired") outcome = "acquisition miss";
    else if (f.cls === "infrastructure" && (
      job?.runner_name && POLICY.legs.some((l) => l.key === f.key && !runnerOk(job, legRunner(l, job))) ||
      job?.runner_name && sharedMacMembers(job.name).some(([key]) => key === f.key) && (!onHostedMac(job) || job.runner_group_name !== HOSTED_RUNNER_GROUP) ||
      /^Infrastructure admission\b|owner Macs only/i.test(stage ?? "")
    )) outcome = "runner admission failure";
    else if (f.cls === "product" && stage && !SETUP_STEPS.some((re) => re.test(stage)) && (!(f.shared || DEPENDENCY_INSTALL_STEPS.includes(stage)) || tests.length)) outcome = "test failure";
    failures.push({ key: f.key, stage: stage ?? null, tests, outcome });
  }
  // Include physical failures outside the proof policy (e.g. called workflow Linux jobs).
  for (const job of jobs.filter((j) => !["success", "skipped", "neutral"].includes(j.conclusion))) {
    if (verdict.legs.some((l) => l.report && l.id === job.id)) continue; // a measurement is a report (#3053, #3250)
    if (verdict.legs.some((l) => l.id === job.id && verdict.failed.some((f) => f.key === l.key)) || failures.some((f) => f.key === job.name)) continue;
    const stage = failingStep(job);
    const acquired = unstarted(job) && (notes.get(job.id) ?? []).some((a) => a.message === NOT_ACQUIRED);
    const tests = testIds(notes.get(job.id), stage);
    const outcome = acquired ? "acquisition miss" : tests.length ? "test failure" : "incomplete evidence";
    failures.push({ key: job.name, stage, tests, outcome });
  }
  const outcomes = new Set(failures.map((f) => f.outcome));
  const superseded = run.conclusion === "cancelled" && verdict.state === "void" && newer && !outcomes.has("acquisition miss") && jobs.every((j) => !j.runner_name && !j.runner_id && Array.isArray(j.steps) && !j.steps.length);
  const passed = verdict.state === "pass" || verdict.state === "deferred";
  // #3250: a failed report alone makes GitHub conclude the run failed.
  const reportOnly = passed && verdict.legs.some((l) => l.report && l.conclusion !== "success");
  const outcome = superseded ? "superseded" : outcomes.has("test failure") ? "test failure"
    : outcomes.has("runner admission failure") ? "runner admission failure"
    : outcomes.has("incomplete evidence") || (!passed && !failures.length) ? "incomplete evidence"
    : outcomes.has("acquisition miss") ? "acquisition miss" : run.conclusion === "success" || (onlyStartFailed && passed) || reportOnly ? "success" : "incomplete evidence";
  return { run: run.id, attempt: run.run_attempt, sha: run.head_sha, day: run.created_at.slice(0, 10), outcome, deferred: passed && !!verdict.deferred?.length, failures };
}

function emptyCounts() {
  return { total: 0, deferredSuccesses: 0, withAcquisitionMiss: 0, counts: Object.fromEntries(OUTCOMES.map((o) => [o, 0])) };
}

function count(totals, record) {
  totals.total++;
  totals.counts[record.outcome]++;
  if (record.outcome === "success" && record.deferred) totals.deferredSuccesses++;
  if (record.failures.some((f) => f.outcome === "acquisition miss")) totals.withAcquisitionMiss++;
}

export function dailyRates(records, dates = []) {
  const days = new Map(dates.map((day) => [day, { day, ...emptyCounts() }]));
  for (const record of records) {
    if (!days.has(record.day)) days.set(record.day, { day: record.day, ...emptyCounts() });
    count(days.get(record.day), record);
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}

const utcDay = (time) => new Date(time).toISOString().slice(0, 10);
const DAY = 86400000;

export async function readOutcomes(gh, day, end = utcDay(Date.parse(day) + DAY)) {
  const path = `/actions/workflows/train.yml/runs?branch=main&created=${day}..${end}`;
  const listing = await gh.pages(path, "workflow_runs", 1000);
  if (!listing.complete) throw new Error("incomplete train run listing");
  // Select the latest attempt before filtering by status, even if pages overlap.
  const latest = new Map();
  for (const run of trainRuns(listing.items)) {
    if (!latest.has(run.id) || run.run_attempt > latest.get(run.id).run_attempt) latest.set(run.id, run);
  }
  const runs = [...latest.values()];
  // earlierAttemptJobs uses all(), which normally discards the pagination flag.
  const completeJobs = async (path, key, max) => {
    const page = await gh.pages(path, key, max);
    if (!page.complete) throw new Error("incomplete train job listing");
    return page.items;
  };
  const records = [];
  for (const run of runs) {
    if (run.status !== "completed" || run.created_at < day || run.created_at >= end) continue;
    const jobs = await completeJobs(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`, "jobs", 1000);
    const notes = new Map();
    // A job cancelled after a failed step still holds that step's test annotations (#2282).
    for (const job of jobs.filter((j) => j.conclusion === "failure" || failingStep(j) || unstarted(j))) {
      notes.set(job.id, await readJobAnnotations(gh, job.id));
    }
    const carried = await earlierAttemptJobs({ all: completeJobs }, run);
    // Capacity checks also read annotations, including those of earlier jobs.
    const evidence = {
      pages: gh.pages,
      get: async (path) => {
        const id = Number(path.split("/")[2]);
        return notes.get(id) ?? readJobAnnotations(gh, id);
      },
    };
    const verdict = await judgeTrain(evidence, { run, jobs, sha: run.head_sha, policy: POLICY, carried });
    records.push(classifyOutcome({ run, verdict, jobs, notes, newer: runs.some((r) => r.id > run.id && r.head_sha !== run.head_sha) }));
  }
  return records;
}

export async function weeklyReport(gh, now = new Date()) {
  const dates = Array.from({ length: 7 }, (_, i) => utcDay(now.getTime() - (7 - i) * DAY));
  const records = await readOutcomes(gh, dates[0], utcDay(now));
  return summarizeWeek(records, dates);
}

export function summarizeWeek(records, dates) {
  const week = emptyCounts();
  for (const record of records) count(week, record);
  return { records, days: dailyRates(records, dates), week };
}

export function formatReport({ records, days, week }) {
  const report = days.at(-1);
  const { day } = report;
  const red = week.total - week.counts.success - week.counts.superseded;
  return [
    `## Main train outcomes — ${day} UTC`, "",
    `Completed runs created that day, latest attempt as of this report: ${report.total}.`, "",
    `The success total includes ${report.deferredSuccesses} runs with deferred owner evidence.`, "",
    `Runs with any confirmed acquisition miss (including mixed failures): ${report.withAcquisitionMiss}.`, "",
    `Seven complete UTC days (${days[0].day} through ${day}) had ${red} red runs among ${week.total} completed runs. The weekly success count includes ${week.deferredSuccesses} with deferred owner evidence.`, "",
    "| Outcome | Daily runs | Daily rate | Weekly runs |", "|---|---:|---:|---:|",
    ...OUTCOMES.map((o) => {
      const rate = report.total ? (100 * report.counts[o] / report.total).toFixed(1) + "%" : "—";
      return `| ${o} | ${report.counts[o]} | ${rate} | ${week.counts[o]} |`;
    }),
    "",
    ...records.filter((r) => r.day === day).map((r) => {
      const owed = r.deferred ? " (owner evidence deferred)" : "";
      const failures = r.failures.map((f) => `; ${f.key}: ${f.stage ?? "unknown stage"} (${f.tests.join(", ") || "unknown test"})`).join("");
      return `- ${r.sha.slice(0, 12)} run ${r.run}, attempt ${r.attempt}: ${r.outcome}${owed}${failures}`;
    }),
  ].join("\n");
}

if (import.meta.url === "file://" + process.argv[1]) {
  const gh = client({ token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPOSITORY });
  const summary = formatReport(await weeklyReport(gh));
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
}
