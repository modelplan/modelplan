// SPDX-License-Identifier: MIT
// #2756: GitHub raises no workflow_run for a train that the cadence dispatched with the workflow token, so train-ok.yml
// never woke up after it. The owner-evidence job of mac-compile-sweep.yml runs this on every sweep: when no train-ok run
// started after the newest main train finish, whoever started that train, it dispatches train-ok.yml once.
// The publisher rereads every recent train, so one run after the newest finish evaluates all earlier ones, and a repeat
// is harmless. This judges nothing and publishes nothing.
//   node scripts/train/start-publisher.mjs [--dry-run]   GITHUB_TOKEN (actions: write), GITHUB_REPOSITORY
import { client } from "../merge-gates/github.mjs";
import { trainRuns, WORKFLOW_API } from "./requeue.mjs";
import { TRAIN_OK_WORKFLOW } from "./train.mjs";

const PUBLISHER_API = "/actions/workflows/" + TRAIN_OK_WORKFLOW.split("/").pop();
// A publisher that failed or was cancelled gets one more start per finished attempt, not one per sweep.
export const MAX_STARTS = 2;

// trains: the train runs on main; publishers: the train-ok runs on main. -> {start, train?, attempt?, why}
export function publisherPlan({ trains, publishers }) {
  // By finish time, not by run id: a rerun of an older train can finish last.
  const train = trainRuns(trains).filter((r) => r.status === "completed" && Number.isFinite(Date.parse(r.updated_at)))
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0];
  if (!train) return { start: false, why: "no finished main train" };
  const about = { train: train.id, attempt: train.run_attempt };
  // A candidate reservation (its run title names the SHA) skips the publish job, so it evaluates nothing.
  const since = publishers.filter((r) => r.head_branch === "main" && !/^train-ok candidate /.test(r.display_title ?? "")
    && Date.parse(r.run_started_at ?? r.created_at) >= Date.parse(train.updated_at));
  const evaluation = since.find((r) => r.status !== "completed" || r.conclusion === "success");
  if (evaluation) return { start: false, ...about, why: "train-ok run " + evaluation.id + " started after it finished" };
  if (since.length >= MAX_STARTS) return { start: false, ...about, why: since.length + " train-ok runs after it finished did not succeed" };
  return { start: true, ...about, why: since.length ? "the train-ok run after it finished did not succeed" : "no train-ok run started after it finished" };
}

export async function startPublisher({ gh, dryRun = false, say = () => {} }) {
  // Trains first: a publisher that starts between the two reads is then seen.
  const trains = await gh.all(WORKFLOW_API + "/runs?branch=main", "workflow_runs", 100);
  const publishers = await gh.all(PUBLISHER_API + "/runs?branch=main", "workflow_runs", 100);
  const plan = publisherPlan({ trains, publishers });
  say({ publisher: plan, dryRun });
  if (plan.start && !dryRun) await gh.post(PUBLISHER_API + "/dispatches", { ref: "main" }, { retry: false });
  return plan;
}

if (import.meta.url === "file://" + process.argv[1]) {
  const env = process.env, dryRun = process.argv.includes("--dry-run");
  if (!dryRun && (env.GITHUB_REPOSITORY !== "modelplan/modelplan" || env.GITHUB_REF !== "refs/heads/main"
      || env.GITHUB_WORKFLOW_REF !== "modelplan/modelplan/.github/workflows/mac-compile-sweep.yml@refs/heads/main")) throw new Error("protected main sweep only");
  await startPublisher({ gh: client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY || "modelplan/modelplan" }), dryRun, say: (o) => console.log(JSON.stringify(o)) });
}
