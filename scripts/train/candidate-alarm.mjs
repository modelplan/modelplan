// SPDX-License-Identifier: MIT
import { client } from "../merge-gates/github.mjs";

const hour = 3600000;
const marker = "<!-- daily-candidate-alarm -->";
const title = "Daily Mac candidate needs attention";
const label = "maintainer";
const pattern = /^readiness-(?:none|([a-f0-9]{40})-(\d{13}))$/;

export function alarm(records, start, now) {
  const latest = records[0];
  const silence = (now - (latest?.at ?? start)) / hour;
  const age = latest?.time ? (now - latest.time) / hour : null;
  const missing = records.find(record => record.time);
  const absent = (now - (missing?.at ?? start)) / hour;
  const stale = age ?? absent;
  const reasons = [];
  if (silence >= 30) reasons.push("No readiness record for " + Math.floor(silence) + " hours.");
  if (stale >= 48) reasons.push(age === null ? "No complete candidate for " + Math.floor(absent) + " hours." :
    "Candidate " + latest.sha + " is " + Math.floor(age) + " hours old.");
  return { reasons, escalate: Math.max(silence, stale) >= 72 };
}

async function runs(gh, name, event = "schedule") {
  const path = "/actions/workflows/" + name + ".yml/runs?branch=main&event=" + event;
  const list = await gh.get(path + "&per_page=100");
  if (!Array.isArray(list.workflow_runs)) throw Error("Unreadable schedule");
  return list.workflow_runs.filter(run => run.head_branch === "main" && run.event === event &&
    run.path?.split("@")[0] === ".github/workflows/" + name + ".yml" && run.run_attempt === 1);
}

// Scheduled runs exist even when the job was switched off. Only the current enabled
// interval starts the clock. The watchdog has its own clock if the alarm never starts.
function enabledRuns(runs, title) {
  const enabled = [];
  for (const run of runs.sort((a, b) => b.id - a.id)) {
    if (run.display_title !== title + " enabled") break;
    enabled.push(run);
  }
  return enabled;
}

// Allow one hour for GitHub to start the 10:17 UTC run. A manual recovery
// can supply readiness evidence but cannot prove the schedule fired.
export function scheduleProblem(daily, since, now) {
  const day = 24 * hour;
  const slot = 10 * hour + 17 * 60000;
  const due = Math.floor((now - slot - hour) / day) * day + slot;
  if (due < since) return null;
  const started = daily.filter(run => run.display_title === "Daily tested candidate enabled" &&
    run.event === "schedule" && run.conclusion !== "skipped")
    .map(run => Date.parse(run.run_started_at)).filter(at => at >= due && at < due + day && at <= now);
  const first = Math.min(...started);
  if (first <= due + hour) return null;
  return "Daily candidate due " + new Date(due).toISOString() +
    (started.length ? " started late at " + new Date(first).toISOString() : " has not started");
}

export async function watchdog(gh, now) {
  const [alarms, checks, daily] = await Promise.all([
    runs(gh, "candidate-alarm"), runs(gh, "candidate-watchdog"), runs(gh, "daily-candidate"),
  ]);
  const active = enabledRuns(checks, "Candidate alarm watchdog");
  const since = Date.parse(active.at(-1)?.created_at);
  if (!Number.isFinite(since)) throw Error("Cannot establish the watchdog start");
  const latest = enabledRuns(alarms, "Candidate alarm").find(run => run.status === "completed");
  if (latest && latest.conclusion !== "success") throw Error("Candidate alarm failed. Check its API reads and issue writes.");
  const last = latest ? Date.parse(latest.created_at) : since;
  if (!Number.isFinite(last) || now - last >= 6 * hour) throw Error("No successful candidate alarm in six hours.");
  const problem = scheduleProblem(daily, since, now);
  if (problem) throw Error(problem);
}

export async function recordsFor(gh, now) {
  const daily = [...await runs(gh, "daily-candidate"), ...await runs(gh, "daily-candidate", "workflow_dispatch")];
  const records = [];
  for (const run of daily) {
    if (Date.parse(run.created_at) < now - 7 * 24 * hour || run.status !== "completed") continue;
    const { artifacts } = await gh.get("/actions/runs/" + run.id + "/artifacts");
    const matches = artifacts.filter(a => !a.expired && a.size_in_bytes > 0 && pattern.test(a.name) &&
      a.workflow_run?.id === run.id && a.workflow_run.head_sha === run.head_sha);
    if (matches.length !== 1) continue;
    const [artifact] = matches;
    const [, sha, stamp] = pattern.exec(artifact.name);
    const at = Date.parse(artifact.created_at);
    if (!at || at > now || Number(stamp) > at) continue;
    records.push({ at, sha, time: Number(stamp) || null, run: run.id });
  }
  return records.sort((a, b) => b.at - a.at);
}

export async function monitor(gh, now, repo) {
  const [records, checks] = await Promise.all([recordsFor(gh, now), runs(gh, "candidate-alarm")]);
  const enabled = enabledRuns(checks, "Candidate alarm");
  const start = Math.min(now, ...enabled.map(run => Date.parse(run.created_at)));
  if (!Number.isFinite(start)) throw Error("Unreadable monitor start");
  const { reasons, escalate } = alarm(records, start, now);
  const issues = await gh.all("/issues?state=all&creator=github-actions%5Bbot%5D", null, 3000);
  const matches = issues.filter(i => !i.pull_request && i.user?.login === "github-actions[bot]" && i.body?.startsWith(marker));
  if (matches.length > 1) throw Error("Duplicate candidate alarms");
  const issue = matches[0];
  if (!reasons.length && issue?.state !== "open") return;
  const labels = (issue?.labels ?? []).map(l => l.name).filter(name => name !== label);
  if (escalate) {
    const existing = await gh.all("/labels", null);
    if (!existing.some(l => l.name === label)) await gh.post("/labels", { name: label, color: "b60205" }, { retry: false });
    labels.push(label);
  }
  const link = "https://github.com/" + repo + "/actions/" + (records.length ? "runs/" + records[0].run : "workflows/daily-candidate.yml");
  const body = [marker, ...reasons, reasons.length ? "Review the latest readiness summary and missing checks." : "Readiness recovered.", link].join("\n\n");
  const state = reasons.length ? "open" : "closed";
  if (issue) await gh.patch("/issues/" + issue.number, { state, body, labels });
  else await gh.post("/issues", { title, body, labels }, { retry: false });
}

if (import.meta.url === "file://" + process.argv[1]) {
  const repo = process.env.GITHUB_REPOSITORY;
  const gh = client({ repo, token: process.env.GITHUB_TOKEN });
  const watching = process.argv[2] === "watchdog";
  const task = watching ? watchdog(gh, Date.now()) : monitor(gh, Date.now(), repo);
  task.catch(error => {
    if (watching && error.message.startsWith("Daily candidate due ")) console.error("::error::" + error.message);
    console.error(watching ? "::error::Candidate alarm unavailable or failed. Review the alarm workflow." :
      "::error::Candidate alarm could not verify or update readiness");
    process.exitCode = 1;
  });
}
