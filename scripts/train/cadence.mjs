// SPDX-License-Identifier: MIT
import { client } from "../merge-gates/github.mjs";
import { trainRuns, WORKFLOW_API } from "./requeue.mjs";
import { matchesRequestedSha } from "./train.mjs";

export const MISSED_MS = 4 * 60 * 60 * 1000;

export async function cadence({ gh, dispatch = false, now = Date.now() }) {
  const sha = (await gh.get("/git/ref/heads/main"))?.object?.sha;
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error("main SHA unavailable");
  const runs = trainRuns(await gh.all(WORKFLOW_API + "/runs?branch=main", "workflow_runs", 100))
    .filter(matchesRequestedSha);
  // GitHub sets run_started_at even on a queued run cancelled before producing
  // any jobs. Read the exact cancelled attempt's job count before treating it
  // as a request to retain or as start evidence for either watchdog.
  const requested = [];
  for (const run of runs) {
    if (run.status === "completed" && run.conclusion === "cancelled") {
      const page = await gh.get(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=1`);
      if (!Number.isSafeInteger(page?.total_count) || page.total_count < 0 || !Array.isArray(page.jobs)
        || (page.total_count > 0 && !page.jobs.length)) throw new Error("cannot establish whether cancelled train started: " + run.id);
      if (!page.total_count) continue;
    }
    requested.push(run);
  }
  const latest = requested[0];
  const changed = latest?.head_sha !== sha;
  const startedRuns = requested.filter((run) => run.run_started_at && !["queued", "pending", "waiting", "requested"].includes(run.status));
  const started = startedRuns[0];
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
    const lastStart = Math.max(0, ...startedRuns.map((run) => Date.parse(run.run_started_at) || 0));
    missed = now - Math.max(first, lastStart) >= MISSED_MS;
  }
  if (dispatch && changed) {
    if ((await gh.get("/git/ref/heads/main"))?.object?.sha !== sha) throw new Error("main changed during cadence selection");
    await gh.post(WORKFLOW_API + "/dispatches", { ref: "main" }, { retry: false });
  }
  return { sha, changed, missed, dispatched: dispatch && changed };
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
