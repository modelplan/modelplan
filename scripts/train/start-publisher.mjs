// SPDX-License-Identifier: MIT
// #2756: the backstop of train.yml's last job, which normally starts train-ok.yml. The owner-evidence job of
// mac-compile-sweep.yml runs this on every sweep: when the main train attempt that finished last, whoever started it, has
// no evaluation, it dispatches train-ok.yml for that attempt.
// The publisher rereads every recent train, so evaluating the last finish evaluates all earlier ones, and a repeat is
// harmless. This judges nothing and publishes nothing.
//   node scripts/train/start-publisher.mjs [--dry-run]   GITHUB_TOKEN (actions: write), GITHUB_REPOSITORY
import { client } from "../merge-gates/github.mjs";
import { trainRuns, WORKFLOW_API } from "./requeue.mjs";
import { TRAIN_OK_WORKFLOW } from "./train.mjs";

const PUBLISHER_API = "/actions/workflows/" + TRAIN_OK_WORKFLOW.split("/").pop();
// A publisher that failed, was cancelled or only requeued a train gets one more start per finished attempt, not one per sweep.
export const MAX_STARTS = 2;

// By finish time, not by run id: a rerun of an older train can finish last.
export function lastFinished(trains) {
  return trainRuns(trains).filter((r) => r.status === "completed" && Number.isFinite(Date.parse(r.updated_at)))
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0] ?? null;
}

// The publisher runs that belong to this finished attempt: those whose title names it (train-ok.yml's run-name), whenever
// they started, because updated_at of a finished run can still move; and any other one that started after the finish.
// A run without the inputs names no attempt. If updated_at moves past it, the attempt gets extra starts, at most MAX_STARTS;
// they are named, so a further move adds none, and a repeated evaluation is harmless.
// A candidate reservation (its title names the SHA) skips the publish job, so it evaluates nothing.
export function publishersOf(train, publishers) {
  const title = "train-ok train " + train.id + " attempt " + train.run_attempt;
  return publishers.filter((r) => r.head_branch === "main" && !/^train-ok candidate /.test(r.display_title ?? "")
    && (r.display_title === title || Date.parse(r.run_started_at ?? r.created_at) >= Date.parse(train.updated_at)));
}

export async function startPublisher({ gh, dryRun = false, say = () => {} }) {
  const done = (plan) => { say({ publisher: plan, dryRun }); return plan; };
  // Trains first: a publisher that starts between the two reads is then seen.
  const train = lastFinished(await gh.all(WORKFLOW_API + "/runs?branch=main", "workflow_runs", 100));
  if (!train) return done({ start: false, why: "no finished main train" });
  const about = { train: train.id, attempt: train.run_attempt };
  const mine = publishersOf(train, await gh.all(PUBLISHER_API + "/runs?branch=main", "workflow_runs", 100));
  for (const r of mine) {
    if (r.status !== "completed") return done({ start: false, ...about, why: "train-ok run " + r.id + " is " + r.status });
    if (r.conclusion !== "success") continue;
    // A run that only requeued a train succeeds too, with its publish job skipped.
    const jobs = await gh.all("/actions/runs/" + r.id + "/attempts/" + r.run_attempt + "/jobs", "jobs", 100);
    if (jobs.some((j) => j.name === "publish" && j.conclusion === "success")) return done({ start: false, ...about, why: "train-ok run " + r.id + " evaluated it" });
  }
  if (mine.length >= MAX_STARTS) return done({ start: false, ...about, why: mine.length + " train-ok runs did not evaluate it" });
  if (!dryRun) await gh.post(PUBLISHER_API + "/dispatches", { ref: "main", inputs: { train_run_id: String(train.id), train_attempt: String(train.run_attempt) } }, { retry: false });
  return done({ start: true, ...about, why: mine.length ? "train-ok run " + mine[0].id + " did not evaluate it" : "no train-ok run for it" });
}

if (import.meta.url === "file://" + process.argv[1]) {
  const env = process.env, dryRun = process.argv.includes("--dry-run");
  if (!dryRun && (env.GITHUB_REPOSITORY !== "modelplan/modelplan" || env.GITHUB_REF !== "refs/heads/main"
      || env.GITHUB_WORKFLOW_REF !== "modelplan/modelplan/.github/workflows/mac-compile-sweep.yml@refs/heads/main")) throw new Error("protected main sweep only");
  await startPublisher({ gh: client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY || "modelplan/modelplan" }), dryRun, say: (o) => console.log(JSON.stringify(o)) });
}
