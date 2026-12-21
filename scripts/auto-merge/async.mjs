// SPDX-License-Identifier: MIT
import { setTimeout as delay } from "node:timers/promises";
import { completeRollup, ONE, DISARM } from "./arm.mjs";
import { decide, inScope, priority } from "./decide.mjs";
import { admission, fix, queueEvidence } from "./shadow.mjs";
import { all } from "./queue-removals.mjs";

const OUTCOME_FIELDS = `updatedAt stack { id } stackEntry { id }
  outcomes: timelineItems(last: 1, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT, CLOSED_EVENT, MERGED_EVENT, REOPENED_EVENT]) {
    nodes { __typename ... on AddedToMergeQueueEvent { createdAt }
      ... on RemovedFromMergeQueueEvent { createdAt } ... on ClosedEvent { createdAt }
      ... on MergedEvent { createdAt } }
  }`;
const withOutcomes = query => query.replace("id number state", `${OUTCOME_FIELDS} id number state`);
const ASYNC_ONE = withOutcomes(ONE);
const CANDIDATE = ASYNC_ONE.replace("query(", "query Candidate(");
const SCOPE_PR = `query ScopedOutcome($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { number state baseRefName } }
}`;
const OPEN_PRIORITIES = `query OpenPriorities($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, baseRefName: "main", first: 100, after: $after) {
      pageInfo { hasNextPage endCursor } nodes { number labels(first: 50) { nodes { name } } }
    }
  }
}`;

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

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ACCEPTED_RESULTS = new Set(["enqueued", "merged", "succeeded"]);

async function reconcileRequests(gh, requests, acted, failures, out) {
  // Give GitHub time to settle after all candidates have had a chance to submit.
  // Poll each pending UUID once per round so one request cannot starve another.
  for (const wait of [0, 1000, 4000, 10000]) {
    if (!requests.length) return;
    if (wait) await delay(wait);
    const pending = await Promise.all(requests.map(async ({ uuid, submission }) => {
      const { number } = submission;
      try {
        const result = await failures.withPr(number, () => gh.get(`/pulls/${number}/merge-async/${uuid}`));
        if (result?.status === "pending") return { uuid, submission };
        if (result?.status === "failed") {
          const { type, message } = result.details ?? {};
          failures.record(number, "async merge", {
            type: typeof type === "string" ? type : "FAILED",
            message: typeof message === "string" ? message : "GitHub reported an asynchronous merge failure",
          });
        } else if (ACCEPTED_RESULTS.has(result?.status)) {
          acted.push(submission);
          out(`#${number}: merge request reconciled (${result.status})`);
        } else {
          failures.record(number, "async merge result", new Error("unexpected asynchronous merge status"));
        }
      } catch (e) {
        failures.record(number, "async merge result", e, submission.head);
      }
      return null;
    }));
    requests = pending.filter(Boolean);
  }
  for (const { submission } of requests) {
    failures.record(submission.number, "async merge result", {
      type: "PENDING",
      message: "GitHub still reports the request as pending after reconciliation",
    });
  }
}

function asyncDecision(pr, ctx) {
  const none = why => ({ action: "none", why });
  if (pr.state !== "OPEN") return none("PR is closed");
  if (ctx.releaseFreeze) return decide(pr, ctx);
  if (pr.stack || pr.stackEntry) return none("stacked PR waits for #2304");
  if (pr.stack !== null || pr.stackEntry !== null) return none("GitHub stack membership unavailable");
  // GitHub owns queued entries, whose commits may be synthetic merge-group heads.
  if (pr.isInMergeQueue) return none("in the merge queue");
  const decision = admission(pr, ctx);
  if (decision.action === "arm" && pr.autoMergeRequest) return none("legacy auto-merge already active");
  return decision;
}

export async function runAsync({ gh, submit, now, out, repo, sw, loadRequired, only, force, owner, name, releaseFreeze, failures }) {
  const readOne = async number => (await gh.graphql(ASYNC_ONE, { owner, name, number })).repository.pullRequest;
  const acted = [];
  const requests = [];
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

  const selected = [];
  for (const number of only === null ? sw.prs : [only]) {
    if (!inScope(sw, number)) continue;
    try {
      const pr = await failures.withPr(number, async () => (await gh.graphql(SCOPE_PR, { owner, name, number })).repository.pullRequest);
      if (pr?.number !== number) throw new Error("scoped PR unavailable");
      if (pr.state === "OPEN" && pr.baseRefName === "main") selected.push(number);
      else if (!record(pr)) out(`#${number}: none (base is outside main)`);
    } catch (e) {
      failures.record(number, "scoped outcome read", e);
    }
  }
  if (!selected.length) return failures.finish(acted);

  let required;
  try { required = await loadRequired(); }
  catch (e) { failures.run("required-check read", e); return failures.finish(acted); }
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
    const { pr: current, failures } = scoped.force ? { pr, failures: [] } : await queueEvidence(gh, pr, repo);
    const statuses = await all(gh, `/commits/${pr.headRefOid}/statuses`);
    return asyncDecision(current, { ...scoped, failures, statuses });
  }

  const candidates = [];
  let unreadableRank = Infinity;
  async function collect(number, listedRank = -Infinity) {
    let pr;
    try {
      await failures.withPr(number, async () => {
        pr = (await gh.graphql(CANDIDATE, { owner, name, number })).repository.pullRequest;
        if (pr?.number !== number) throw new Error("candidate PR unavailable");
        if (pr.state !== "OPEN") { if (inScope(sw, number)) record(pr); return; }
        candidates.push({ pr, decision: await evaluate(pr) });
      });
    } catch (e) {
      // A failed scoped read may have no labels. It could hide any higher rank.
      unreadableRank = Math.min(unreadableRank, pr?.number === number ? priority(pr) : listedRank);
      failures.record(number, "readiness read", e, pr?.headRefOid);
    }
  }
  for (const number of selected) await collect(number);
  const priorityLimit = Math.max(...candidates.filter(c => c.decision.action === "arm")
    .map(c => priority(c.pr) <= 1 ? priority(c.pr) - 1 : 1));
  if (priorityLimit >= -2) {
    try {
      for await (const page of pages(OPEN_PRIORITIES)) {
        for (const pr of page) {
          const rank = priority(pr);
          if (!selected.includes(pr.number) && rank <= priorityLimit) await collect(pr.number, rank);
        }
      }
    } catch (e) {
      // An unreadable global priority list cannot establish that any arm is safe.
      failures.run("open-PR priority read", e);
      return failures.finish(acted);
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
    let head = pr.headRefOid;
    try {
      const fresh = await failures.withPr(pr.number, () => readOne(pr.number));
      if (!fresh) continue;
      if (fresh.headRefOid !== pr.headRefOid || fresh.state !== "OPEN") {
        out(`#${pr.number}: action dropped on changed head or closed PR`);
        record(fresh);
        // A pushed head supersedes the old submission. The API's sha prevents delayed admission,
        // while the release freeze can still disarm an existing auto-merge request.
        if (fresh.state !== "OPEN" || !releaseFreeze) continue;
      }
      head = fresh.headRefOid;
      if (priority(fresh) !== priority(pr) && !releaseFreeze) {
        out(`#${pr.number}: action dropped on changed priority`);
        continue;
      }
      const rank = priority(fresh);
      const higherPriority = unreadableRank < rank || eligible.some(c => priority(c.pr) < rank);
      const higherWaiting = unreadableRank <= 1 || eligible.some(c => c.pr.number !== fresh.number && priority(c.pr) <= 1);
      const next = await failures.withPr(pr.number, () => evaluate(fresh, { higherPriority, higherWaiting, fixFirst }));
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
        const confirmed = await failures.withPr(pr.number, () => readOne(pr.number));
        if (JSON.stringify(confirmed) !== JSON.stringify(fresh)) {
          const reason = confirmed?.stack || confirmed?.stackEntry ? "stacked PR waits for #2304" : "GitHub snapshot changed";
          out(`#${pr.number}: submission dropped on final read (${reason})`);
          if (confirmed) record(confirmed);
          continue;
        }
        const response = await submit(`/pulls/${pr.number}/merge-async`, {
          sha: fresh.headRefOid, merge_action: "merge_queue", bypass_rules: false,
        }, { retry: false });
        const submission = { number: pr.number, action: "submitted", head: fresh.headRefOid, why: next.why };
        if (response?.status === "pending") {
          const uuid = response.details?.uuid;
          if (typeof uuid !== "string" || !UUID.test(uuid)) throw new Error("GitHub accepted the request without a valid UUID");
          requests.push({ uuid, submission });
          out(`#${pr.number}: merge request accepted for processing at ${fresh.headRefOid}`);
        } else {
          acted.push(submission);
          out(`#${pr.number}: merge request submitted at ${fresh.headRefOid}`);
        }
        action = "observe submission";
        const after = await failures.withPr(pr.number, () => readOne(pr.number));
        if (after) record(after);
      } else if (next.action === "disarm") {
        await gh.graphql(DISARM, { id: fresh.id }, { retry: false });
        acted.push({ number: pr.number, action: "disarm", head: fresh.headRefOid, why: next.why });
      }
    } catch (e) {
      failures.record(pr.number, action, e, head);
    }
  }
  await reconcileRequests(gh, requests, acted, failures, out);
  return failures.finish(acted);
}
