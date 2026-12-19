// SPDX-License-Identifier: MIT
import { completeRollup, LIST, ONE, DISARM } from "./arm.mjs";
import { decide, inScope, priority } from "./decide.mjs";
import { admission, all, fix, queueEvidence } from "./shadow.mjs";
import { TRUSTED } from "../merge-gates/rules.mjs";

const OUTCOME_FIELDS = `updatedAt stack { id } stackEntry { id }
  mergeQueueEntry { id enqueuer { login ... on User { databaseId } } headCommit { oid } }
  outcomes: timelineItems(last: 1, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT, CLOSED_EVENT, MERGED_EVENT, REOPENED_EVENT]) {
    nodes { __typename ... on AddedToMergeQueueEvent { createdAt }
      ... on RemovedFromMergeQueueEvent { createdAt } ... on ClosedEvent { createdAt }
      ... on MergedEvent { createdAt } }
  }`;
const withOutcomes = query => query.replace("id number state", `${OUTCOME_FIELDS} id number state`);
const ASYNC_ONE = withOutcomes(ONE);
const ASYNC_LIST = withOutcomes(LIST);
const RECENT_CLOSED = ASYNC_LIST.replace('states: OPEN, baseRefName: "main"', 'states: [CLOSED, MERGED], baseRefName: "main", orderBy: {field: UPDATED_AT, direction: DESC}');
export const DEQUEUE = `mutation($id: ID!) { dequeuePullRequest(input: { id: $id }) { clientMutationId } }`;

// GitHub's timeline supplies the queue/close events even when no workflow ran at delivery time.
function outcome(pr) {
  if (pr.state === "MERGED") return "merged";
  if (pr.state === "CLOSED") return "closed";
  if (pr.isInMergeQueue) return "enqueued";
  if (pr.outcomes?.nodes?.[0]?.__typename === "RemovedFromMergeQueueEvent") return "dequeued";
  return null;
}

// The shared GitHub client has no PUT method. Keep this single non-retrying write on
// the configured API origin and refuse redirects with the author credential.
export function submitMerge(env) {
  return async (path, body) => {
    const api = env.GITHUB_API_URL || "https://api.github.com";
    const response = await fetch(`${api}/repos/${env.GITHUB_REPOSITORY}${path}`, {
      method: "PUT",
      redirect: "error",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${env.GH_TOKEN}`,
        "content-type": "application/json",
        "x-github-api-version": "2026-03-10",
      },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`HTTP ${response.status} ${payload?.message ?? payload?.details?.message ?? response.statusText}`);
    if (!["pending", "enqueued", "merged"].includes(payload?.status))
      throw new Error(`HTTP ${response.status} ${payload?.details?.message ?? "unexpected async merge response"}`);
    return payload;
  };
}

function asyncDecision(pr, ctx) {
  const none = why => ({ action: "none", why });
  if (pr.state !== "OPEN") return none("PR is closed");
  if (pr.stack || pr.stackEntry) return none("stacked PR waits for #2304");
  if (pr.stack !== null || pr.stackEntry !== null) return none("GitHub stack membership unavailable");
  if (ctx.releaseFreeze) return decide(pr, ctx);
  const { repo } = ctx;
  const owner = pr.author;
  const enqueuer = pr.mergeQueueEntry?.enqueuer;
  const queuedHead = pr.mergeQueueEntry?.headCommit?.oid;
  if (pr.baseRefName === "main" && pr.isInMergeQueue && !pr.isCrossRepository && pr.headRepository?.nameWithOwner === repo
      && owner?.login === TRUSTED.login && Number(owner.databaseId) === TRUSTED.id
      && enqueuer?.login === TRUSTED.login && Number(enqueuer.databaseId) === TRUSTED.id
      && /^[0-9a-f]{40}$/.test(pr.headRefOid) && /^[0-9a-f]{40}$/.test(queuedHead) && queuedHead !== pr.headRefOid)
    return { action: "dequeue", why: "queued head changed" };
  if (pr.isInMergeQueue) return none("in the merge queue");
  const decision = admission(pr, ctx);
  if (decision.action === "arm" && pr.autoMergeRequest) return none("legacy auto-merge already active");
  return decision;
}

export async function runAsync({ gh, submit, now, out, repo, sw, required, only, force, owner, name, releaseFreeze, failures }) {
  const readOne = async number => (await gh.graphql(ASYNC_ONE, { owner, name, number })).repository.pullRequest;
  const acted = [];
  const record = pr => {
    const status = outcome(pr);
    if (status) out(`#${pr.number}: observed ${status}`);
    return status;
  };

  async function* pages(query) {
    const seen = new Set();
    for (let after = null; ;) {
      const page = (await gh.graphql(query, { owner, name, after })).repository.pullRequests;
      if (!Array.isArray(page?.nodes) || typeof page.pageInfo?.hasNextPage !== "boolean") throw new Error("incomplete PR listing");
      yield page.nodes;
      if (!page.pageInfo.hasNextPage) return;
      after = page.pageInfo.endCursor;
      if (!after || seen.has(after)) throw new Error("incomplete PR listing");
      seen.add(after);
    }
  }

  if (only !== null) {
    if (!inScope(sw, only)) return failures.finish(acted);
    let selected;
    try {
      selected = await readOne(only);
    } catch (e) {
      failures.record(only, "PR read", e);
    }
    if (!selected) return failures.finish(acted);
    if (selected.state !== "OPEN" || selected.baseRefName !== "main") {
      record(selected);
      if (selected.state === "OPEN") out(`#${only}: none (${selected.stack ? "stacked PR waits for #2304" : "base is outside main"})`);
      return failures.finish(acted);
    }
  } else if (!releaseFreeze) {
    // The schedule runs every 15 minutes; overlap successive sweeps to recover missed runs.
    const since = now - 24 * 60 * 60 * 1000;
    for await (const page of pages(RECENT_CLOSED)) {
      for (const pr of page) {
        if (Date.parse(pr.updatedAt) >= since && inScope(sw, pr.number)) record(pr);
      }
      if (page.some(pr => Date.parse(pr.updatedAt) < since)) break;
    }
  }

  const ctx = { sw, repo, required, now, releaseFreeze, higherPriority: false, higherWaiting: false, fixFirst: false };
  async function evaluate(pr, extra = {}) {
    const scoped = { ...ctx, ...extra, force: force && pr.number === only };
    // No expensive evidence reads for unknown stack state, closed or queued entries.
    if (releaseFreeze || pr.state !== "OPEN" || pr.isInMergeQueue || pr.stack !== null || pr.stackEntry !== null
        || !/^[0-9a-f]{40}$/.test(pr.headRefOid)) return asyncDecision(pr, scoped);
    const commit = pr.commits?.nodes?.[0]?.commit;
    if (commit?.oid === pr.headRefOid && commit.statusCheckRollup) {
      const contexts = await completeRollup(gh, { owner, name }, commit.oid, commit.statusCheckRollup.contexts);
      pr = { ...pr, commits: { nodes: [{ commit: { ...commit, statusCheckRollup: { contexts } } }] } };
    }
    const { pr: current, failures } = await queueEvidence(gh, pr, repo);
    const statuses = await all(gh, `/commits/${pr.headRefOid}/statuses`);
    return asyncDecision(current, { ...scoped, failures, statuses });
  }

  const candidates = [];
  let unreadableHigher = false;
  for await (const page of pages(ASYNC_LIST)) {
    for (const pr of page) {
      if (releaseFreeze && !inScope(sw, pr.number)) continue;
      try {
        candidates.push({ pr, decision: await evaluate(pr) });
      } catch (e) {
        if (priority(pr) <= 1) unreadableHigher = true;
        failures.record(pr.number, "readiness read", e);
      }
    }
  }
  const eligible = candidates.filter(c => c.decision.action === "arm");
  const fixFirst = eligible.some(c => fix(c.pr));
  for (const { pr, decision } of candidates) {
    if (!inScope(sw, pr.number) || (only !== null && pr.number !== only)) continue;
    record(pr);
    if (decision.action === "none") {
      out(`#${pr.number}: none (${decision.why.replace(/[^\w .,:/@#=()-]/g, "?").slice(0, 120)})`);
      continue;
    }
    let action = decision.action;
    try {
      const fresh = await readOne(pr.number);
      if (!fresh) continue;
      if (fresh.headRefOid !== pr.headRefOid || fresh.state !== "OPEN") {
        out(`#${pr.number}: action dropped on changed head or closed PR`);
        record(fresh);
        // A pushed head supersedes the old submission. The API's sha prevents delayed admission,
        // and a stale queue entry already visible on this read can still be withdrawn.
        if (fresh.state !== "OPEN" || (!releaseFreeze && asyncDecision(fresh, ctx).action !== "dequeue")) continue;
      }
      const higherPriority = eligible.some(c => priority(c.pr) < priority(fresh));
      const higherWaiting = unreadableHigher || eligible.some(c => c.pr.number !== fresh.number && priority(c.pr) <= 1);
      const next = await evaluate(fresh, { higherPriority, higherWaiting, fixFirst });
      action = next.action;
      if (next.action === "none") {
        out(`#${pr.number}: action dropped on fresh read (${next.why.replace(/[^\w .,:/@#=()-]/g, "?").slice(0, 120)})`);
        continue;
      }
      if (next.action === "arm") {
        if (decision.action !== "arm") continue;
        action = "submit";
        // The evidence reads can take time. Reconfirm the exact GitHub snapshot, including stack membership,
        // and let the API reject any head change after the final read.
        const confirmed = await readOne(pr.number);
        if (JSON.stringify(confirmed) !== JSON.stringify(fresh)) {
          const reason = confirmed?.stack || confirmed?.stackEntry ? "stacked PR waits for #2304" : "GitHub snapshot changed";
          out(`#${pr.number}: submission dropped on final read (${reason})`);
          if (confirmed) record(confirmed);
          continue;
        }
        await submit(`/pulls/${pr.number}/merge-async`, {
          sha: fresh.headRefOid, merge_action: "merge_queue", bypass_rules: false,
        }, { retry: false });
        acted.push({ number: pr.number, action: "submitted", head: fresh.headRefOid, why: next.why });
        out(`#${pr.number}: merge request submitted at ${fresh.headRefOid}`);
        action = "observe submission";
        const after = await readOne(pr.number);
        if (after) record(after);
      } else if (next.action === "dequeue") {
        await gh.graphql(DEQUEUE, { id: fresh.id });
        acted.push({ number: pr.number, action: "withdrawal requested", head: fresh.headRefOid, why: next.why });
      } else if (next.action === "disarm") {
        await gh.graphql(DISARM, { id: fresh.id });
        acted.push({ number: pr.number, action: "disarm", head: fresh.headRefOid, why: next.why });
      }
    } catch (e) {
      failures.record(pr.number, action, e);
    }
  }
  return failures.finish(acted);
}
