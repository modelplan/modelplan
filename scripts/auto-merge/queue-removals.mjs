// SPDX-License-Identifier: MIT
import { queuePrOf } from "../merge-gates/rules.mjs";

export async function all(gh, path, key) {
  const page = await gh.pages(path, key, 3000);
  if (!page.complete) throw new Error("incomplete evidence");
  return page.items;
}

// GitHub may name the combined queue commit in beforeCommit. Bind it to the
// current PR head only when its second parent and queue branch both match.
export async function bindQueueRemoval(gh, pr, event, repo) {
  const group = event.beforeCommit?.oid;
  if (event.reason === "merged" || !/^[0-9a-f]{40}$/.test(group) || group === pr.headRefOid)
    return { event, runs: [] };
  const commit = await gh.get(`/commits/${group}`);
  if (commit.parents?.length !== 2 || commit.parents[1].sha !== pr.headRefOid)
    return { event, runs: [] };
  const runs = (await all(gh, `/actions/runs?head_sha=${group}`, "workflow_runs")).filter(run =>
    run.head_sha === group && run.event === "merge_group" && run.head_repository?.full_name === repo && queuePrOf(run.head_branch) === pr.number);
  // Preserve the conservative date fallback if GitHub does not confirm the queue branch.
  return { event: { ...event, beforeCommit: runs.length ? { oid: pr.headRefOid } : null }, runs };
}
