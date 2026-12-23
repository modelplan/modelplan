// SPDX-License-Identifier: MIT
import { withdrawnByGate } from "./decide.mjs";
import { queuePrOf } from "../merge-gates/rules.mjs";

export const REMOVAL_FIELDS = "nodes { ... on RemovedFromMergeQueueEvent { createdAt reason actor { __typename ... on Bot { databaseId } } beforeCommit { oid } } } pageInfo { hasPreviousPage startCursor }";
const PREVIOUS_REMOVALS = `query($owner: String!, $name: String!, $number: Int!, $before: String!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { headRefOid
    timelineItems(last: 20, before: $before, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) { ${REMOVAL_FIELDS} }
  } }
}`;

// GitHub's timeline is the durable removal record. A hold for a manual removal or
// failed checks must survive newer queue events pushing it out of the initial page.
export async function removalHistory(gh, pr, repo) {
  let page = pr.timelineItems;
  const nodes = [...(page?.nodes ?? [])];
  const [owner, name] = repo.split("/");
  const seen = new Set();
  while (page?.pageInfo?.hasPreviousPage) {
    const before = page.pageInfo.startCursor;
    if (!before || seen.has(before)) throw new Error("incomplete queue removal history");
    seen.add(before);
    const data = await gh.graphql(PREVIOUS_REMOVALS, { owner, name, number: pr.number, before });
    const current = data?.repository?.pullRequest;
    page = current?.timelineItems;
    if (current?.headRefOid !== pr.headRefOid || !Array.isArray(page?.nodes) ||
        typeof page.pageInfo?.hasPreviousPage !== "boolean") throw new Error("incomplete queue removal history");
    nodes.push(...page.nodes.filter(event => event.reason === "manual" || event.reason === "failed_checks"));
  }
  return nodes;
}

export async function all(gh, path, key) {
  const page = await gh.pages(path, key, 3000);
  if (!page.complete) throw new Error("incomplete evidence");
  return page.items;
}

// GitHub may name the combined queue commit in beforeCommit. Bind it to the
// current PR head only when its second parent and queue branch both match.
export async function bindQueueRemoval(gh, pr, event, repo) {
  // It never counts against the head, and it can come before the group has any run.
  if (withdrawnByGate(event)) return { event, runs: [] };
  const group = event.beforeCommit?.oid;
  if (event.reason === "merged" || !/^[0-9a-f]{40}$/.test(group) || group === pr.headRefOid)
    return { event, runs: [] };
  const commit = await gh.get(`/commits/${group}`);
  if (commit.parents?.length !== 2 || commit.parents[1].sha !== pr.headRefOid)
    return { event, runs: [] };
  const runs = (await all(gh, `/actions/runs?head_sha=${group}`, "workflow_runs")).filter(run =>
    run.head_sha === group && run.event === "merge_group" && run.head_repository?.full_name === repo && queuePrOf(run.head_branch) === pr.number);
  if (event.reason === "manual" && !runs.length) throw new Error("manual queue removal has no matching merge-group evidence");
  // Preserve the conservative date fallback if GitHub does not confirm the queue branch.
  return { event: { ...event, beforeCommit: runs.length ? { oid: pr.headRefOid } : null }, runs };
}
