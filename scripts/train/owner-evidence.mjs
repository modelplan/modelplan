// SPDX-License-Identifier: MIT
// #2507: the open obligation of a train whose GUI legs ran on hosted Macs. The Mac sweep runs this every ten minutes:
//   - outstanding: a judged train with deferred owner evidence that neither green nor a newer full train with passing owner
//     GUI legs covers;
//   - one issue (label train-owner-deferred, title TRAIN-OWNER-DEFERRED) once that lasts two hours, or at once for a
//     reserved release candidate. It is updated in place, never per commit or per train, and closed by the covering train;
//   - recovery: with a GUI Mac online in the live inventory and no train waiting or running, one full train on the newest main commit,
//     ahead of the three-hour cadence.
// It never publishes a check, never moves green and authorizes nothing.
//   node scripts/train/owner-evidence.mjs [--dry-run]   GITHUB_TOKEN (actions, issues: write), GITHUB_REPOSITORY,
//   RUNNER_INVENTORY
import { parseInventory, poolUnavailable } from "../ci-pool/select.mjs";
import { client } from "../merge-gates/github.mjs";
import { DEFERRED_CONTEXT, evaluateSha, gitTools, latestPerSha, POLICY, readGreen } from "./train.mjs";

const GUI_LABEL = "modelplan-mac-gui";
export const LABEL = "train-owner-deferred";
export const HOLD_MS = 2 * 3600_000;
export const CANDIDATE_MS = 24 * 3600_000;
export const MAX_JUDGED = 20;
const BOT_ID = 41898282; // github-actions[bot]
const OWNER_KEYS = POLICY.legs.filter((l) => l.hostedFallback).map((l) => l.key);
const CANDIDATE_RE = /^train-ok candidate ([0-9a-f]{40})$/;
const TRAINS = "/actions/workflows/" + POLICY.workflow.split("/").pop();
const deferred = (e) => (e?.train.deferred ?? []).length > 0;

// A full train whose GUI legs passed on owner hardware covers every older commit.
export const covers = (e) => OWNER_KEYS.every((key) => e.train.legs.some((l) => l.key === key && l.conclusion === "success" && !l.deferred)
  && !e.train.failed.some((f) => f.key === key));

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
    if (!deferred(e)) continue;
    found.push({ sha, run: run.id, keys: e.train.deferred, at: Date.parse(run.updated_at) });
    if (now - found.at(-1).at >= HOLD_MS) return { found, known: true };
  }
  return { found, known: false };
}

export function candidateShas(runs, now) {
  return [...new Set(runs.filter((r) => r.event === "workflow_dispatch" && r.head_branch === "main" && r.conclusion === "success"
    && now - Date.parse(r.created_at) < CANDIDATE_MS).map((r) => CANDIDATE_RE.exec(r.display_title ?? "")?.[1]).filter(Boolean))];
}

export function render({ latest, since, candidates }, repo) {
  const link = (sha) => `[${sha.slice(0, 12)}](https://github.com/${repo}/commit/${sha})`;
  return [
    "The GUI Mac pool was unavailable, so the main train ran its GUI legs on GitHub-hosted Macs. The checks that need owner hardware are still open. Merging continues; `green` stays where it is and test builds stay withheld for these commits.",
    "",
    "Route: Mac maintenance. Bring a GUI Mac back online. The next sweep then starts one full train on the newest main commit.",
    "",
    "- outstanding since: " + new Date(since).toISOString(),
    "- newest deferred commit: " + link(latest.sha) + ", train run " + latest.run + ", legs " + latest.keys.join(", "),
    ...candidates.map((sha) => "- release candidate without owner evidence: " + link(sha) + ". Reserve it again after recovery; a train on another commit does not verify it."),
    "",
    "The `" + DEFERRED_CONTEXT + "` check on each commit lists the deferred evidence. This issue closes when a full train passes the GUI legs on owner hardware.",
    `<!-- train-owner-deferred since=${since} -->`,
  ].join("\n");
}

// Whether to start the recovery train now. head: main's newest commit; e: its judged train or null; run: that train run.
export function recovery({ found, unavailable, trains, head, run, e, now }) {
  const no = (why) => ({ dispatch: false, why });
  if (!found.length) return no("no deferred owner evidence on main");
  if (unavailable) return no(unavailable);
  if (trains.some((r) => r.status !== "completed")) return no("a train is waiting or running");
  if (run && e && !deferred(e)) {
    if (e.state === "fail") return no("the train at " + head.slice(0, 12) + " failed: the red path owns it");
    if (run.event === "workflow_dispatch") return no("a full train already ran at " + head.slice(0, 12));
  }
  // The recovery train itself fell back again (the pool went away or stayed busy): try once more only after the hold.
  if (run?.event === "workflow_dispatch" && now - Date.parse(run.updated_at) < HOLD_MS) return no("the last recovery train at this commit is under two hours old");
  return { dispatch: true, why: "the GUI pool is back" };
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
    if (deferred(e)) candidates.push({ sha, run: run.id, keys: e.train.deferred, at: Date.parse(run.updated_at) });
  }

  const open = (await gh.all("/issues?state=open&labels=" + LABEL, null, 100)).filter((i) => !i.pull_request && i.user?.id === BOT_ID);
  const issue = open.sort((a, b) => a.number - b.number)[0];
  const all = [...found, ...candidates];
  const due = candidates.length > 0 || found.some((f) => at - f.at >= HOLD_MS);
  if (all.length && (due || issue)) {
    const noted = Number(/<!-- train-owner-deferred since=(\d+) -->/.exec(issue?.body ?? "")?.[1]);
    const since = Math.min(...all.map((f) => f.at), ...(noted > 0 ? [noted] : []));
    const body = render({ latest: all[0], since, candidates: candidates.map((c) => c.sha) }, repo);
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
      await gh.post("/issues/" + issue.number + "/comments", { body: "A full train passed the GUI legs on owner hardware at or after every deferred commit. Closing." });
      await gh.patch("/issues/" + issue.number, { state: "closed", state_reason: "completed" });
    }
  }

  const head = order[0], run = runs.get(head);
  const e = run?.status === "completed" ? await judge(head, run) : null;
  const plan = (list) => recovery({ found, unavailable: poolUnavailable({ label: GUI_LABEL, inventory, now: now() }), trains: list, head, run, e, now: now() });
  let next = plan(trains);
  // The last reads before the write: still no other train, and main has not moved.
  if (next.dispatch) next = plan(await listed());
  if (next.dispatch && (await gh.get("/git/ref/heads/main"))?.object?.sha !== head) next = { dispatch: false, why: "main moved: the next sweep reads the new head" };
  say({ recovery: next });
  if (next.dispatch && !dryRun) await gh.post(TRAINS + "/dispatches", { ref: "main" }, { retry: false });
  return { found, candidates, dispatched: next.dispatch && !dryRun };
}

if (import.meta.url === "file://" + process.argv[1]) {
  const env = process.env, repo = env.GITHUB_REPOSITORY;
  if (env.GITHUB_REF !== "refs/heads/main") throw new Error("main only");
  await runOwnerEvidence({ gh: client({ token: env.GITHUB_TOKEN, repo }), git: gitTools(), inventory: parseInventory(env.RUNNER_INVENTORY), repo,
    dryRun: process.argv.includes("--dry-run"), say: (o) => console.log(JSON.stringify(o)) });
}
