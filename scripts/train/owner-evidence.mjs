// SPDX-License-Identifier: MIT
// #2507: the open obligation of a train whose GUI legs ran on hosted Macs. The Mac sweep runs this every ten minutes:
//   - outstanding: a judged train whose hosted GUI leg did not prove that it ran its whole share, which neither green nor a
//     newer passing train covers, and a reserved release candidate with any owner evidence owed. What a proven hosted leg
//     leaves out is owed per candidate, never per train (#3053);
//   - one issue (label train-owner-deferred, title TRAIN-OWNER-DEFERRED) once that lasts two hours, or at once for a
//     reserved release candidate. It is updated in place, never per commit or per train, and closed by the covering train;
//   - recovery: with an idle GUI Mac in the live inventory and no train waiting or running, a further full train on the newest
//     main commit whose own train was deferred. The three-hour admission rule applies, with at most MAX_RECOVERIES per
//     commit and no recovery after a failure. Cadence starts a commit without a train and never repeats a commit.
// It also keeps one issue for a failed performance measurement (#3250), which fails no train.
// It never publishes a check, never moves green and authorizes nothing.
//   node scripts/train/owner-evidence.mjs [--dry-run]   GITHUB_TOKEN (actions, issues: write), GITHUB_REPOSITORY,
//   RUNNER_INVENTORY
import { parseInventory, poolState, poolUnavailable } from "../ci-pool/select.mjs";
import { client } from "../merge-gates/github.mjs";
import { recentTrain } from "./cadence.mjs";
import { trainRuns } from "./requeue.mjs";
import { DEFERRED_CONTEXT, evaluateSha, gitTools, latestPerSha, matchesRequestedSha, owedKeys, POLICY, readGreen } from "./train.mjs";

const GUI_LABEL = "modelplan-mac-gui";
export const LABEL = "train-owner-deferred";
export const HOLD_MS = 2 * 3600_000;
export const CANDIDATE_MS = 24 * 3600_000;
export const MAX_JUDGED = 20;
export const MAX_RECOVERIES = 2;
const BOT_ID = 41898282; // github-actions[bot]
const OWNER_KEYS = POLICY.legs.filter((l) => l.hostedFallback).map((l) => l.key);
const CANDIDATE_RE = /^train-ok candidate ([0-9a-f]{40})$/;
const TRAINS = "/actions/workflows/" + POLICY.workflow.split("/").pop();
const unproven = (e) => (e?.train.unproven ?? []).length > 0;
const owed = (e) => owedKeys(e?.train).length > 0;

// A full train whose GUI legs passed, on owner hardware or on a hosted Mac that proved its whole share, covers every older
// commit. The hosted measurement is a report and covers its leg whatever it says.
export const covers = (e) => OWNER_KEYS.every((key) => e.train.legs.some((l) => l.key === key && (l.report || l.conclusion === "success") && !(e.train.unproven ?? []).includes(key))
  && !e.train.failed.some((f) => f.key === key));

export const REPORT_LABEL = "train-perf-failed";
export const REPORT_RUNS = 3;
const TOLD_RE = /<!-- train-report-failed run=(\d+) attempt=(\d+) -->/;

// #3250: the newest failed measurement among the last finished trains is told in one issue, opened or updated in place. A
// failure is told once: a closed issue stays closed until a newer one.
export async function tellReports({ gh, order, trains, judge, repo, dryRun = false, say = () => {} }) {
  let judged = 0, found = null;
  const window = new Set(order);
  for (const run of trainRuns(trains)) {
    const sha = run.head_sha;
    if (run.status !== "completed" || !window.has(sha) || !matchesRequestedSha(run)) continue;
    const reports = (await judge(sha, run)).train.reports ?? [];
    if (reports.length) { found = { sha, run: run.id, attempt: Math.max(...reports.map((r) => r.attempt)), reports }; break; }
    if (++judged >= REPORT_RUNS) break;
  }
  if (!found) return null;
  const issues = (await gh.all("/issues?state=all&labels=" + REPORT_LABEL, null, 100)).filter((i) => !i.pull_request && i.user?.id === BOT_ID).sort((a, b) => a.number - b.number);
  const told = issues.some((i) => {
    const m = TOLD_RE.exec(i.body ?? "");
    return !!m && (Number(m[1]) > found.run || (Number(m[1]) === found.run && Number(m[2]) >= found.attempt));
  });
  if (told) return null;
  const body = [
    "The performance measurement of a main train failed. It is a report: it fails no train and holds `green` back from no commit. A public release still needs a passing measurement on owner hardware at its commit.",
    "",
    "- commit: [" + found.sha.slice(0, 12) + "](https://github.com/" + repo + "/commit/" + found.sha + "), train run " + found.run,
    ...found.reports.map((r) => "- " + r.key + ": " + r.conclusion + " on " + r.runner + ", attempt " + r.attempt + (r.url ? ", [job](" + r.url + ")" : "")),
    "",
    "A later failure updates this issue.",
    "",
    "## Done when",
    "The cause of the measurement failure is understood.",
    "<!-- train-report-failed run=" + found.run + " attempt=" + found.attempt + " -->",
  ].join("\n");
  const open = issues.find((i) => i.state === "open");
  say({ report: open?.number ?? "new", run: found.run, attempt: found.attempt });
  if (dryRun) return found;
  if (open) await gh.patch("/issues/" + open.number, { body });
  else {
    try { await gh.post("/labels", { name: REPORT_LABEL, color: "fbca04", description: "A main train's performance measurement failed; it fails no train" }); } catch { /* exists */ }
    await gh.post("/issues", { title: "TRAIN-PERF-FAILED: the performance measurement failed on main", body, labels: [REPORT_LABEL] });
  }
  return found;
}

// Newest first, from main's head to green. Stops at the first deferral past the hold: nothing older changes the decision.
// known: false when the walk hit its bound first, so "nothing outstanding" is not proved.
export async function outstanding({ order, green, runs, judge, now }) {
  const found = [];
  let judged = 0;
  for (const sha of order) {
    if (sha === green) return { found, known: true };
    const run = runs.get(sha);
    if (run?.status !== "completed") continue;
    if (++judged > MAX_JUDGED) return { found, known: false };
    const e = await judge(sha, run);
    if (covers(e)) return { found, known: true };
    if (!unproven(e)) continue;
    found.push({ sha, run: run.id, keys: e.train.unproven, at: Date.parse(run.updated_at) });
    if (now - found.at(-1).at >= HOLD_MS) return { found, known: true };
  }
  return { found, known: false };
}

export function candidateShas(runs, now) {
  return [...new Set(runs.filter((r) => r.event === "workflow_dispatch" && r.head_branch === "main" && r.conclusion === "success"
    && now - Date.parse(r.created_at) < CANDIDATE_MS).map((r) => CANDIDATE_RE.exec(r.display_title ?? "")?.[1]).filter(Boolean))];
}

// What Mac maintenance has to do. A busy Mac is not an outage (#2751). Three stable texts, so a sweep edits the issue only when
// the pool comes or goes, not whenever a Mac starts a job.
const ROUTES = {
  offline: "No GUI Mac is online. Bring one back online.",
  online: "A GUI Mac is online, so this is no outage: it was busy, or it refused the job at admission. A busy Mac needs no repair; a refusal needs a look at its admission rule.",
  unknown: "The runner inventory does not show whether a GUI Mac is online. Check that first.",
};

export function render({ latest, since, candidates, state = "unknown" }, repo) {
  const link = (sha) => `[${sha.slice(0, 12)}](https://github.com/${repo}/commit/${sha})`;
  return [
    "No GUI Mac ran the GUI legs listed below, so the main train ran them on GitHub-hosted Macs, and checks that need owner hardware are still open. Merging continues. A commit whose hosted GUI leg holds no proof that it ran every class does not move `green` and gets no test build; a release candidate cannot be released publicly until its owner evidence exists.",
    "",
    "Route: Mac maintenance. " + ROUTES[state] + " The next train on main then measures the legs. If main does not move, a sweep repeats the train at its newest commit, at most " + MAX_RECOVERIES + " times and subject to the three-hour train window; after that a new commit is needed.",
    "",
    "- outstanding since: " + new Date(since).toISOString(),
    "- newest deferred commit: " + link(latest.sha) + ", train run " + latest.run + ", legs " + latest.keys.join(", "),
    ...candidates.map((sha) => "- release candidate without owner evidence: " + link(sha)
      + ". While this commit is the head of main, reserve it with `gh workflow run train-ok.yml --ref main -f candidate_sha=" + sha
      + "`. The reservation requests owner hardware for a new train subject to the three-hour window."),
    "",
    "The `" + DEFERRED_CONTEXT + "` check on each commit lists the deferred evidence.",
    "",
    "## Done when",
    "A later full train passes and no release candidate owes owner evidence.",
    `<!-- train-owner-deferred since=${since} -->`,
  ].join("\n");
}

// Whether to start the recovery train now. head: main's newest commit; run, e: its newest train run and that run's verdict, or null.
export function recovery({ found, unavailable, idle, trains, head, run, e, now }) {
  const no = (why) => ({ dispatch: false, why });
  if (!found.length) return no("no deferred owner evidence on main");
  if (unavailable) return no(unavailable);
  if (!(idle > 0)) return no("every online GUI Mac is busy");
  if (trains.some((r) => r.status !== "completed")) return no("a train is waiting or running");
  const at = head.slice(0, 12);
  if (!run || !e) return no("no train ran at " + at + " yet: the cadence starts it");
  // First: a failed train stays the newest one at its commit, also when some of its legs are deferred. A later hosted pass
  // would otherwise replace it without reproducing the failure.
  if (e.state === "fail") return no("the train at " + at + " failed: the red path owns it");
  if (!unproven(e)) return no("a full train already ran at " + at);
  if (trains.filter((r) => r.head_sha === head).length > MAX_RECOVERIES) return no("the recovery trains at " + at + " are used up: the next commit gets its own train");
  if (!(now - Date.parse(run.updated_at) >= HOLD_MS)) return no("the last train at " + at + " is under two hours old");
  return { dispatch: true, why: "a GUI Mac is idle" };
}

export async function runOwnerEvidence({ gh, git, inventory, repo, now = Date.now, dryRun = false, say = () => {} }) {
  const at = now();
  const cache = new Map();
  const listed = async () => gh.all(TRAINS + "/runs?branch=main", "workflow_runs", 100);
  const trains = await listed();
  const runs = latestPerSha(trains);
  const order = git.firstParent("HEAD", POLICY.window);
  const judge = (sha, run) => evaluateSha({ gh, git, sha, run, cache });
  const { found, known } = await outstanding({ order, green: await readGreen(gh), runs, judge, now: at });

  const candidates = [];
  for (const sha of candidateShas(await gh.all("/actions/workflows/train-ok.yml/runs?event=workflow_dispatch", "workflow_runs", 100), at).slice(0, 3)) {
    const run = latestPerSha(await gh.all(TRAINS + "/runs?branch=main&head_sha=" + sha, "workflow_runs", 100)).get(sha);
    if (run?.status !== "completed") continue;
    const e = await judge(sha, run);
    if (owed(e)) candidates.push({ sha, run: run.id, keys: owedKeys(e.train), at: Date.parse(run.updated_at) });
  }

  const open = (await gh.all("/issues?state=open&labels=" + LABEL, null, 100)).filter((i) => !i.pull_request && i.user?.id === BOT_ID);
  const issue = open.sort((a, b) => a.number - b.number)[0];
  const all = [...found, ...candidates];
  const due = candidates.length > 0 || found.some((f) => at - f.at >= HOLD_MS);
  if (all.length && (due || issue)) {
    const noted = Number(/<!-- train-owner-deferred since=(\d+) -->/.exec(issue?.body ?? "")?.[1]);
    const since = Math.min(...all.map((f) => f.at), ...(noted > 0 ? [noted] : []));
    const body = render({ latest: all[0], since, candidates: candidates.map((c) => c.sha), state: poolState({ label: GUI_LABEL, inventory, now: at }) }, repo);
    say({ incident: issue?.number ?? "new", since, changed: issue?.body !== body });
    if (dryRun) { /* report only */ }
    else if (issue) { if (issue.body !== body) await gh.patch("/issues/" + issue.number, { body }); }
    else {
      try { await gh.post("/labels", { name: LABEL, color: "d93f0b", description: "Main train owner GUI evidence is outstanding; route to Mac maintenance" }); } catch { /* exists */ }
      await gh.post("/issues", { title: "TRAIN-OWNER-DEFERRED: owner GUI evidence is outstanding on main", body, labels: [LABEL] });
    }
  } else if (!all.length && known && issue) {
    say({ close: issue.number });
    if (!dryRun) {
      await gh.post("/issues/" + issue.number + "/comments", { body: "A full train passed at or after every deferred commit, and no release candidate owes owner evidence. Closing." });
      await gh.patch("/issues/" + issue.number, { state: "closed", state_reason: "completed" });
    }
  }

  const head = order[0], run = runs.get(head);
  const e = run?.status === "completed" ? await judge(head, run) : null;
  const plan = (list) => recovery({ found, unavailable: poolUnavailable({ label: GUI_LABEL, inventory, now: now() }), idle: inventory?.pools?.[GUI_LABEL]?.idle, trains: list, head, run, e, now: now() });
  let next = plan(trains);
  // Cadence skips an unchanged head. Recovery still shares its admission rule.
  if (next.dispatch) {
    const fresh = await listed();
    next = plan(fresh);
    const latest = latestPerSha(fresh).get(head);
    if (next.dispatch && (latest?.id !== run.id || latest.run_attempt !== run.run_attempt))
      next = { dispatch: false, why: "the train at main's head changed" };
  }
  if (next.dispatch) {
    const last = await recentTrain(gh, now());
    if (last) next = { dispatch: false, why: "train " + last.id + " was requested within the last three hours" };
  }
  if (next.dispatch && (await gh.get("/git/ref/heads/main"))?.object?.sha !== head) next = { dispatch: false, why: "main moved: the next sweep reads the new head" };
  say({ recovery: next });
  if (next.dispatch && !dryRun) {
    await gh.post(TRAINS + "/dispatches", { ref: "main", inputs: { expected_sha: head, owner_gui: "true" } }, { retry: false });
  }
  // Last: a failure to write this issue hides none of the duties above.
  const report = await tellReports({ gh, order, trains, judge, repo, dryRun, say });
  return { found, candidates, dispatched: next.dispatch && !dryRun, report };
}

if (import.meta.url === "file://" + process.argv[1]) {
  const env = process.env, repo = env.GITHUB_REPOSITORY;
  if (env.GITHUB_REF !== "refs/heads/main") throw new Error("main only");
  await runOwnerEvidence({ gh: client({ token: env.GITHUB_TOKEN, repo }), git: gitTools(), inventory: parseInventory(env.RUNNER_INVENTORY), repo,
    dryRun: process.argv.includes("--dry-run"), say: (o) => console.log(JSON.stringify(o)) });
}
