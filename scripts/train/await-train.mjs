// SPDX-License-Identifier: MIT
// #2756: train.yml's last job starts train-ok.yml while the train is still in progress. The wait job runs this before the
// requeue: it returns once that attempt is completed, and fails when it is not after LIMIT_MS. It judges nothing.
// #2795: LIMIT_MS bounds the reads too. A read may take only the time that is left, and one that ends late is not accepted.
//   node scripts/train/await-train.mjs   GITHUB_TOKEN (actions: read), GITHUB_REPOSITORY, TRAIN_RUN_ID, TRAIN_ATTEMPT
import { setTimeout as pause } from "node:timers/promises";
import { client } from "../merge-gates/github.mjs";
import { trainRuns } from "./requeue.mjs";

export const LIMIT_MS = 5 * 60_000;
export const POLL_MS = 10_000;

const positive = (name, value) => {
  if (!/^[1-9][0-9]{0,15}$/.test(value ?? "")) throw new Error(name + " must be a positive number");
  return Number(value);
};

// The result of a read that ends within ms, else the error of late(). Exiting on that error ends the abandoned request.
async function within(ms, read, late) {
  const timer = new AbortController();
  try {
    return await Promise.race([read(), pause(ms, undefined, { signal: timer.signal }).then(() => { throw late(); })]);
  } finally { timer.abort(); }
}

export async function awaitTrain({ gh, run, attempt, now = Date.now, sleep = pause, say = () => {} }) {
  const id = positive("train_run_id", run), wanted = positive("train_attempt", attempt);
  const end = now() + LIMIT_MS;
  const late = () => new Error("train " + id + " attempt " + wanted + " is not completed after " + LIMIT_MS / 60_000 + " minutes");
  for (;;) {
    const left = end - now();
    if (left <= 0) throw late();
    const r = await within(left, () => gh.get("/actions/runs/" + id), late);
    if (now() >= end) throw late();
    if (!trainRuns([r]).length) throw new Error("run " + id + " is not a main train");
    say({ train: id, wanted, attempt: r.run_attempt, status: r.status });
    // A newer attempt exists only after this one was completed.
    if (r.run_attempt > wanted || (r.run_attempt === wanted && r.status === "completed")) return r;
    if (now() + POLL_MS >= end) throw late();
    await sleep(POLL_MS);
  }
}

if (import.meta.url === "file://" + process.argv[1]) {
  const env = process.env;
  await awaitTrain({ gh: client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY }), run: env.TRAIN_RUN_ID, attempt: env.TRAIN_ATTEMPT,
    say: (o) => console.log(JSON.stringify(o)) });
}
