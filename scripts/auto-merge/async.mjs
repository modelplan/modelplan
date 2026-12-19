// SPDX-License-Identifier: MIT
import { LIST, ONE, DISARM, errorCode } from "./arm.mjs";
import { asyncDecision, fix, inScope, priority } from "./decide.mjs";
import { all, mainPushRed, queueEvidence } from "./shadow.mjs";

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

export async function runAsync({ env, gh, now, out, repo, sw, required, only, force, owner, name, readWorkflow }) {
  const readOne = async number => (await gh.graphql(ASYNC_ONE, { owner, name, number })).repository.pullRequest;
  const acted = [];
  let failed = 0;
  const record = pr => {
    const status = outcome(pr);
    if (status) out(`#${pr.number}: observed ${status}`);
    return status;
  };

  async function* pages(query) {
    for (let after = null; ;) {
      const page = (await gh.graphql(query, { owner, name, after })).repository.pullRequests;
      yield page.nodes;
      if (!page.pageInfo.hasNextPage) return;
      after = page.pageInfo.endCursor;
    }
  }

  if (only !== null) {
    const selected = await readOne(only);
    if (!selected || !inScope(sw, only)) return { acted, failed };
    if (selected.state !== "OPEN" || selected.baseRefName !== "main") {
      record(selected);
      if (selected.state === "OPEN") out(`#${only}: none (${selected.stack ? "stacked PR waits for #2304" : "base is outside main"})`);
      return { acted, failed };
    }
  } else {
    // The schedule runs every 15 minutes; overlap successive sweeps to recover missed runs.
    const since = now - 24 * 60 * 60 * 1000;
    for await (const page of pages(RECENT_CLOSED)) {
      for (const pr of page) {
        if (Date.parse(pr.updatedAt) >= since && inScope(sw, pr.number)) record(pr);
      }
      if (page.some(pr => Date.parse(pr.updatedAt) < since)) break;
    }
  }

  async function mainState() {
    const branch = await gh.get("/branches/main");
    const sha = branch?.commit?.sha;
    return { sha, mainRed: !/^[0-9a-f]{40}$/.test(sha) || await mainPushRed(gh, repo, sha, readWorkflow) };
  }
  const main = await mainState();
  const ctx = {
    repo, required, now, mainRed: main.mainRed,
    releaseFreeze: !["", "off", "false"].includes(String(env.RELEASE_FREEZE ?? "")),
    higherPriority: false, fixFirst: false,
  };
  async function evaluate(pr, extra = {}) {
    const scoped = { ...ctx, ...extra, force: force && pr.number === only };
    // No expensive evidence reads for unknown stack state, closed or queued entries.
    if (pr.state !== "OPEN" || pr.isInMergeQueue || pr.stack !== null || pr.stackEntry !== null
        || !/^[0-9a-f]{40}$/.test(pr.headRefOid)) return asyncDecision(pr, scoped);
    const { pr: current, failures } = await queueEvidence(gh, pr, repo);
    const statuses = await all(gh, `/commits/${pr.headRefOid}/statuses`);
    return asyncDecision(current, { ...scoped, failures, statuses });
  }

  const candidates = [];
  for await (const page of pages(ASYNC_LIST)) {
    for (const pr of page) candidates.push({ pr, decision: await evaluate(pr) });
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
    try {
      const fresh = await readOne(pr.number);
      if (!fresh) continue;
      if (fresh.headRefOid !== pr.headRefOid || fresh.state !== "OPEN") {
        out(`#${pr.number}: action dropped on changed head or closed PR`);
        record(fresh);
        // A pushed head supersedes the old submission. The API's sha prevents delayed admission,
        // and a stale queue entry already visible on this read can still be withdrawn.
        if (fresh.state !== "OPEN" || asyncDecision(fresh, ctx).action !== "dequeue") continue;
      }
      const higherPriority = eligible.some(c => priority(c.pr) < priority(fresh));
      const next = await evaluate(fresh, { higherPriority, fixFirst });
      if (next.action === "none") {
        out(`#${pr.number}: action dropped on fresh read (${next.why.replace(/[^\w .,:/@#=()-]/g, "?").slice(0, 120)})`);
        continue;
      }
      if (next.action === "arm") {
        if (decision.action !== "arm" || (await gh.get("/branches/main")).commit.sha !== main.sha) continue;
        // The evidence reads can take time. Reconfirm the exact GitHub snapshot, including stack membership,
        // and let the API reject any head change after the final read.
        const confirmed = await readOne(pr.number);
        if (JSON.stringify(confirmed) !== JSON.stringify(fresh)) {
          const reason = confirmed?.stack || confirmed?.stackEntry ? "stacked PR waits for #2304" : "GitHub snapshot changed";
          out(`#${pr.number}: submission dropped on final read (${reason})`);
          if (confirmed) record(confirmed);
          continue;
        }
        const response = await gh.put(`/pulls/${pr.number}/merge-async`, {
          sha: fresh.headRefOid, merge_action: "merge_queue", bypass_rules: false,
        }, { retry: false });
        if (response?.status === "failed") throw new Error("submit rejected");
        acted.push({ number: pr.number, action: "submitted", head: fresh.headRefOid, why: next.why });
        out(`#${pr.number}: merge request submitted at ${fresh.headRefOid}`);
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
      failed++;
      out(`::error::#${pr.number}: async landing request failed (${errorCode(e)})`);
    }
  }
  return { acted, failed };
}
