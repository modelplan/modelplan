// SPDX-License-Identifier: MIT
// #2425: whether a merge-gates run for a merge group can end before it takes the publisher slot (merge-gates-decide.yml): the
// group's queue branch is gone, and nothing else waits for this run. Whatever cannot be read keeps the run.
import { appendFileSync } from "node:fs";
import { client } from "./github.mjs";
import { readQueue } from "./gui-defer.mjs";
import { completeList } from "./native-stacks.mjs";
import { queuePrOf } from "./rules.mjs";
import { waitingRuns, waitingSubjects } from "./waiting.mjs";

const SHA = /^[0-9a-f]{40}$/;

// The merge queue's own entries say that it no longer holds the group commit. A possibly cut list proves nothing, and neither does
// an entry that names no commit although it should have one, or that belongs to the group's own PR (null when it is not known).
export const notQueued = (entries, sha, pr) => entries.length < 100 && !entries.some((e) => e?.headCommit?.oid ? e.headCommit.oid === sha
  : e?.state !== "QUEUED" || (pr != null && e.pullRequest?.number === pr));

// A queue branch can be missing for a moment, so a second sign is needed, as in evaluate.mjs evaluateGroupWake: the commit is on
// main, or the merge queue no longer holds it.
export async function groupGone(gh, repo, sha, pr) {
  const refs = await completeList(gh, "/git/matching-refs/heads/gh-readonly-queue/main/");
  if (refs.some((ref) => ref.object?.sha === sha)) return false;
  if (["ahead", "identical"].includes((await gh.get(`/compare/${sha}...main?per_page=1`).catch(() => null))?.status)) return true;
  return notQueued(await readQueue(gh, repo), sha, pr);
}

// A completed workflow's run also serves the wakes that it replaced (evaluate.mjs drain, #2737). It may end only if none waits.
async function servesOthers(gh, sha, own, log) {
  const { runs, progress } = await waitingRuns(gh, log);
  const { all, subjects } = waitingSubjects(runs, progress, own);
  return all || subjects.some(({ group }) => group !== sha);
}

export async function main(env, log = (o) => console.log(JSON.stringify(o))) {
  const repo = env.GITHUB_REPOSITORY, sha = env.GROUP_SHA, branch = env.GROUP_BRANCH;
  let gone = false;
  try {
    if (!SHA.test(sha ?? "")) return gone;
    const gh = client({ token: env.GITHUB_TOKEN, repo, api: env.GITHUB_API_URL || undefined });
    gone = await groupGone(gh, repo, sha, branch ? queuePrOf(branch) : null);
    const own = { id: Number(env.GITHUB_RUN_ID) || 0, subject: { group: sha, branch } };
    if (gone && branch && await servesOthers(gh, sha, own, log)) {
      log({ group: sha, kept: "no longer in the merge queue, but other wakes wait for this run" });
      gone = false;
    }
    if (gone) log({ group: sha, skipped: "no longer in the merge queue" });
  } catch (e) {
    gone = false;
    log({ group: sha, warning: "not known whether the group left the queue", why: String(e).slice(0, 160) });
  }
  if (gone && env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, "gone=true\n");
  return gone;
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.env);
