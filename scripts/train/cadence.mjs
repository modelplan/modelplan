// SPDX-License-Identifier: MIT
import { client } from "../merge-gates/github.mjs";
import { cancelledWithoutJobs } from "../merge-gates/hosted-retry.mjs";
import { trainRuns, WORKFLOW_API } from "./requeue.mjs";
import { matchesRequestedSha, POLICY } from "./train.mjs";

export const MISSED_MS = 4 * 60 * 60 * 1000;
export const WINDOW_MS = 3 * 60 * 60 * 1000;
export const MAX_RESELECTS = 3;
// Not a constant: requeue.mjs and this module import each other, so nothing of the other is read while loading.
const runsApi = () => WORKFLOW_API + "/runs?branch=main";

async function mainSha(gh) {
  const sha = (await gh.get("/git/ref/heads/main"))?.object?.sha;
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error("main SHA unavailable");
  return sha;
}

// A train cancelled before it produced any job is neither a request to retain nor start evidence for the missed tick.
async function isRequest(gh, run) {
  if (await cancelledWithoutJobs(gh, run)) return false;
  if (run.status !== "completed") return true;
  // A skipped plan means MAIN_TRAIN was off, even when the run reports success.
  const jobs = await gh.all(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`, "jobs", 1000);
  return !jobs.some((job) => job.name === POLICY.planJob && job.conclusion === "skipped");
}

const hasStarted = (run) => run.run_started_at && !["queued", "pending", "waiting", "requested"].includes(run.status);

// A rerun gives an older train a later start. Only a start within the four hours can clear the finding, so no
// other old job list is read, and an unreadable one keeps the finding without stopping the dispatch.
async function restarted(gh, older, now) {
  for (const run of older) {
    if (!hasStarted(run) || !(now - Date.parse(run.run_started_at) < MISSED_MS)) continue;
    try {
      if (await isRequest(gh, run)) return true;
    } catch (error) {
      console.warn(`::warning::cannot read train ${run.id}: ${error.message}`);
    }
  }
  return false;
}

// #2804: the one admission rule, for every trigger and for a candidate reservation: no new train within three hours of the
// last one. A waiting request counts, from when it was made, and a rerun from its own start. What is no request (isRequest,
// or a dispatch that main had left) does not count. Whatever cannot be read throws, so that no train starts.
export async function recentTrain(gh, now) {
  const { items } = await gh.pages(runsApi(), "workflow_runs", 100);
  for (const run of trainRuns(items).filter(matchesRequestedSha)) {
    const times = [run.created_at, run.run_started_at].map((time) => Date.parse(time)).filter(Number.isFinite);
    if (!times.length) throw new Error("cannot establish when train " + run.id + " was requested");
    if (now - Math.max(...times) < WINDOW_MS && await isRequest(gh, run)) return run;
  }
  return null;
}

// What the trains on main say about one head.
async function select({ gh, sha, now }) {
  const runs = trainRuns(await gh.all(runsApi(), "workflow_runs", 100)).filter(matchesRequestedSha);
  // Newest first. Stop once the newest request and the newest started train are known, so that a failed read
  // of an old run cannot skip a tick.
  let latest, started;
  for (const run of runs) {
    if (latest && !hasStarted(run)) continue;
    if (!(await isRequest(gh, run))) continue;
    latest ??= run;
    if (hasStarted(run)) {
      started = run;
      break;
    }
  }
  const changed = latest?.head_sha !== sha;
  let missed = false;
  if (started?.head_sha !== sha) {
    // Walk main's first-parent history. Side-branch commits may predate their
    // merge into main and must not start the four-hour clock.
    let cursor = sha;
    let first;
    for (let count = 0; cursor !== started?.head_sha && count < 300; count++) {
      const commit = await gh.get("/commits/" + cursor);
      first = Date.parse(commit?.commit?.committer?.date ?? "");
      if (!Number.isFinite(first)) throw new Error("cannot establish when main changed");
      if (now - first >= MISSED_MS) break;
      cursor = commit.parents?.[0]?.sha;
      if (!cursor && !started) break;
      if (!cursor) throw new Error("last started train is outside main history");
    }
    if (!Number.isFinite(first)) throw new Error("cannot establish when main changed");
    missed = now - Math.max(first, Date.parse(started?.run_started_at) || 0) >= MISSED_MS;
    if (missed && started) missed = !(await restarted(gh, runs.slice(runs.indexOf(started) + 1), now));
  }
  return { changed, missed, listed: new Map(runs.map((run) => [run.id, run.run_attempt])) };
}

// A candidate reservation may request this head after the selection listed the runs: by a new run, or by a rerun
// of a listed one, which keeps its id and raises its attempt.
async function requestedSince(gh, sha, listed) {
  const runs = trainRuns(await gh.all(runsApi() + "&head_sha=" + sha, "workflow_runs", 100));
  for (const run of runs) {
    if (run.head_sha === sha && matchesRequestedSha(run) && listed.get(run.id) !== run.run_attempt && await isRequest(gh, run)) return true;
  }
  return false;
}

export async function cadence({ gh, dispatch = false, now = Date.now() }) {
  let sha = await mainSha(gh);
  const heads = [sha];
  for (;;) {
    const { changed, missed, listed } = await select({ gh, sha, now });
    if (!dispatch) return { sha, changed, missed, dispatched: false };
    const taken = changed && await requestedSince(gh, sha, listed);
    // The admission rule reads the trains again, right before the dispatch.
    const held = changed && !taken ? await recentTrain(gh, now) : null;
    // The last read before the dispatch: a head that main has left is selected again.
    const head = await mainSha(gh);
    if (head !== sha) {
      if (heads.length > MAX_RESELECTS)
        throw new Error(`main changed during cadence selection ${heads.length} times, no train dispatched; heads seen: ${[...heads, head].join(", ")}`);
      sha = head;
      heads.push(sha);
      continue;
    }
    if (!changed || taken) return { sha, changed: false, missed, dispatched: false };
    if (held) return { sha, changed, missed, dispatched: false, held: held.id };
    // main can still move before GitHub creates the run; the train's plan then refuses any other commit.
    await gh.post(WORKFLOW_API + "/dispatches", { ref: "main", inputs: { expected_sha: sha } }, { retry: false });
    return { sha, changed, missed, dispatched: true };
  }
}

if (import.meta.url === "file://" + process.argv[1]) {
  const env = process.env;
  const dispatch = process.argv[2] === "dispatch";
  if (dispatch && (env.GITHUB_REPOSITORY !== "modelplan/modelplan" || env.GITHUB_REF !== "refs/heads/main"
      || env.GITHUB_WORKFLOW_REF !== "modelplan/modelplan/.github/workflows/train-cadence.yml@refs/heads/main")) throw new Error("protected main cadence only");
  const result = await cadence({ gh: client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY || "modelplan/modelplan" }), dispatch });
  console.log(JSON.stringify(result));
  if (result.missed) {
    console.error("::error::main changed and no train started for four hours");
    process.exitCode = 1;
  }
}
