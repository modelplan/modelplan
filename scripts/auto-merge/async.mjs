// SPDX-License-Identifier: MIT
import { setTimeout as delay } from "node:timers/promises";
import { completeRollup, ONE, DISARM } from "./arm.mjs";
import { decide, inScope, priority, STACK_SWITCH } from "./decide.mjs";
import { admission, fix, queueEvidence } from "./shadow.mjs";
import { all } from "./queue-removals.mjs";
import { readStackMembership, sameStack } from "../merge-gates/native-stacks.mjs";

const OUTCOME_FIELDS = `updatedAt stack { id } stackEntry { id }
  outcomes: timelineItems(last: 1, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT, CLOSED_EVENT, MERGED_EVENT, REOPENED_EVENT]) {
    nodes { __typename ... on AddedToMergeQueueEvent { createdAt }
      ... on RemovedFromMergeQueueEvent { createdAt } ... on ClosedEvent { createdAt }
      ... on MergedEvent { createdAt } }
  }`;
const withOutcomes = query => query.replace("id number state", `${OUTCOME_FIELDS} id number state`);
const ASYNC_ONE = withOutcomes(ONE);
const CANDIDATE = ASYNC_ONE.replace("query(", "query Candidate(");
const SCOPE_FIELDS = "number state baseRefName stack { id }";
const SCOPE_PR = `query ScopedOutcome($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${SCOPE_FIELDS} } }
}`;
// "on" is the canary scope widened to every open pull request: the listing supplies the same scope fields that a
// canary reads per PR, and selection and decisions are the same.
const OPEN_SCOPE = `query OpenScope($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${SCOPE_FIELDS} } }
  }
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

const SHA = /^[0-9a-f]{40}$/;
const clean = why => String(why).replace(/[^\w .,:/@#=()-]/g, "?").slice(0, 120);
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
  // A stack member is judged here only after its GitHub membership was verified (collectStack).
  if (!ctx.stackMember) {
    if (pr.stack || pr.stackEntry) return none(`stacked PR outside ${STACK_SWITCH}`);
    if (pr.stack !== null || pr.stackEntry !== null) return none("GitHub stack membership unavailable");
  }
  // GitHub owns queued entries, whose commits may be synthetic merge-group heads.
  if (pr.isInMergeQueue) return none("in the merge queue");
  const decision = admission(pr, ctx);
  if (decision.action === "arm" && pr.autoMergeRequest) return none("legacy auto-merge already active");
  return decision;
}

export async function runAsync({ gh, submit, now, out, repo, sw, stacks, loadRequired, only, force, owner, name, releaseFreeze, failures }) {
  const readOne = async number => (await gh.graphql(ASYNC_ONE, { owner, name, number })).repository.pullRequest;
  const acted = [];
  const requests = [];
  const submitted = new Set();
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

  // "on" lists every open pull request and then follows the canary path exactly.
  let scope = only === null ? [...sw.prs] : [only];
  let listed = null;
  if (only === null && sw.mode === "on") {
    listed = new Map();
    try {
      for await (const page of pages(OPEN_SCOPE)) {
        for (const pr of page) {
          if (!Number.isSafeInteger(pr?.number) || pr.number < 1 || listed.has(pr.number)) throw new Error("incomplete PR listing");
          listed.set(pr.number, pr);
        }
      }
      scope = [...listed.keys()];
    } catch (e) {
      failures.run("open-PR listing", e);
      return failures.finish(acted);
    }
  }
  // A native stack is judged as one unit only while its own switch covers it and no release freeze applies.
  const stackable = number => !releaseFreeze && inScope(stacks, number);
  const selected = [];
  for (const number of [...new Set(scope)].sort((a, b) => a - b)) {
    if (!inScope(sw, number)) continue;
    try {
      const pr = listed?.get(number)
        ?? await failures.withPr(number, async () => (await gh.graphql(SCOPE_PR, { owner, name, number })).repository.pullRequest);
      if (pr?.number !== number) throw new Error("scoped PR unavailable");
      if (pr.state === "OPEN" && (pr.baseRefName === "main" || (pr.stack && stackable(number)))) selected.push(number);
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
    // No expensive evidence reads for unverified stack state, closed or queued entries.
    const unverifiedStack = !scoped.stackMember && (pr.stack !== null || pr.stackEntry !== null);
    if (releaseFreeze || pr.state !== "OPEN" || pr.isInMergeQueue || unverifiedStack || !SHA.test(pr.headRefOid))
      return asyncDecision(pr, scoped);
    const commit = pr.commits?.nodes?.[0]?.commit;
    if (commit?.oid === pr.headRefOid && commit.statusCheckRollup) {
      const contexts = await completeRollup(gh, { owner, name }, commit.oid, commit.statusCheckRollup.contexts);
      pr = { ...pr, commits: { nodes: [{ commit: { ...commit, statusCheckRollup: { contexts } } }] } };
    }
    const { pr: current, failures } = scoped.force ? { pr, failures: [] } : await queueEvidence(gh, pr, repo);
    const statuses = await all(gh, `/commits/${pr.headRefOid}/statuses`);
    return asyncDecision(current, { ...scoped, failures, statuses });
  }

  // The trusted resolver names the members from GitHub's stack API and the open PR list. Each member is then judged at
  // its own head like a standalone PR into main, its verified parent standing in for main.
  const membership = async number => readStackMembership({ gh, repo, pr: await gh.get(`/pulls/${number}`) });
  const asMember = (pr, stack) => ({ ...pr, baseRefName: stack.trunk });
  const unitOf = number => ({ key: `#${number}`, numbers: [number] });

  const candidates = [];
  const collected = new Set();
  let unreadableRank = Infinity;
  async function collectStack(first) {
    const refuse = why => candidates.push({ pr: first, unit: unitOf(first.number), decision: { action: "none", why } });
    const admission = await membership(first.number);
    if (admission.state !== "success" || !admission.stack) return refuse(admission.why ?? "GitHub stack membership reads disagree");
    const { stack } = admission;
    const unit = { key: `stack:${stack.number}`, stack, numbers: stack.members.map(m => m.number) };
    const entries = [];
    for (const m of stack.members) {
      const pr = m.number === first.number ? first
        : await failures.withPr(m.number, async () => (await gh.graphql(CANDIDATE, { owner, name, number: m.number })).repository.pullRequest);
      // Bind each GraphQL snapshot to the membership read: same head, same immediate base, still stacked.
      if (pr?.number !== m.number || pr.state !== "OPEN" || pr.headRefOid !== m.sha || pr.baseRefName !== m.base || !pr.stack)
        return refuse(`stack member #${m.number} changed during the membership read`);
      entries.push({ pr, unit, decision: await failures.withPr(m.number, () => evaluate(asMember(pr, stack), { stackMember: true })) });
    }
    // Only the consecutive eligible prefix from the bottom can land; members above it hold nobody back.
    let below = true;
    for (const entry of entries) entry.included = below &&= entry.decision.action === "arm";
    for (const number of unit.numbers) collected.add(number);
    candidates.push(...entries);
  }
  async function collect(number, listedRank = -Infinity) {
    if (collected.has(number)) return;
    collected.add(number);
    let pr;
    try {
      await failures.withPr(number, async () => {
        pr = (await gh.graphql(CANDIDATE, { owner, name, number })).repository.pullRequest;
        if (pr?.number !== number) throw new Error("candidate PR unavailable");
        if (pr.state !== "OPEN") { if (inScope(sw, number)) record(pr); return; }
        if (pr.stack && stackable(number)) return collectStack(pr);
        candidates.push({ pr, unit: unitOf(number), decision: await evaluate(pr) });
      });
    } catch (e) {
      // A failed scoped read may have no labels. It could hide any higher rank.
      unreadableRank = Math.min(unreadableRank, pr?.number === number ? priority(pr) : listedRank);
      failures.record(number, "readiness read", e, pr?.headRefOid);
    }
  }
  for (const number of selected) await collect(number);
  const eligibleNow = () => candidates.filter(c => c.decision.action === "arm" && c.included !== false);
  const priorityLimit = Math.max(...eligibleNow().map(c => priority(c.pr) <= 1 ? priority(c.pr) - 1 : 1));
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
  const eligible = eligibleNow();
  // Other units only: a stack member never waits for its own parent or child.
  const pressure = (unit, rank) => {
    const others = eligible.filter(c => c.unit.key !== unit.key);
    return {
      higherPriority: unreadableRank < rank || others.some(c => priority(c.pr) < rank),
      higherWaiting: unreadableRank <= 1 || others.some(c => priority(c.pr) <= 1),
      fixFirst: others.some(c => fix(c.pr)),
    };
  };
  function accept(response, submission) {
    if (response?.status === "pending") {
      const uuid = response.details?.uuid;
      if (typeof uuid !== "string" || !UUID.test(uuid)) throw new Error("GitHub accepted the request without a valid UUID");
      requests.push({ uuid, submission });
      out(`#${submission.number}: merge request accepted for processing at ${submission.head}`);
    } else {
      acted.push(submission);
      out(`#${submission.number}: merge request submitted at ${submission.head}`);
    }
  }

  async function landOne({ pr, unit, decision }) {
    if (!inScope(sw, pr.number) || (only !== null && pr.number !== only)) return;
    record(pr);
    if (decision.action === "none") {
      out(`#${pr.number}: none (${clean(decision.why)})`);
      return;
    }
    let action = decision.action;
    let head = pr.headRefOid;
    try {
      const fresh = await failures.withPr(pr.number, () => readOne(pr.number));
      if (!fresh) return;
      if (fresh.headRefOid !== pr.headRefOid || fresh.state !== "OPEN") {
        out(`#${pr.number}: action dropped on changed head or closed PR`);
        record(fresh);
        // A pushed head supersedes the old submission. The API's sha prevents delayed admission,
        // while the release freeze can still disarm an existing auto-merge request.
        if (fresh.state !== "OPEN" || !releaseFreeze) return;
      }
      head = fresh.headRefOid;
      if (priority(fresh) !== priority(pr) && !releaseFreeze) {
        out(`#${pr.number}: action dropped on changed priority`);
        return;
      }
      const next = await failures.withPr(pr.number, () => evaluate(fresh, pressure(unit, priority(fresh))));
      action = next.action;
      if (next.action === "none") {
        out(`#${pr.number}: action dropped on fresh read (${clean(next.why)})`);
        return;
      }
      if (next.action === "arm") {
        if (decision.action !== "arm" || submitted.has(pr.number)) return;
        action = "submit";
        // The evidence reads can take time. Reconfirm the exact GitHub snapshot, including stack membership,
        // and let the API reject any head change after the final read.
        const confirmed = await failures.withPr(pr.number, () => readOne(pr.number));
        if (JSON.stringify(confirmed) !== JSON.stringify(fresh)) {
          const reason = confirmed?.stack || confirmed?.stackEntry ? "PR joined a stack" : "GitHub snapshot changed";
          out(`#${pr.number}: submission dropped on final read (${reason})`);
          if (confirmed) record(confirmed);
          return;
        }
        submitted.add(pr.number);
        const response = await submit(`/pulls/${pr.number}/merge-async`, {
          sha: fresh.headRefOid, merge_action: "merge_queue", bypass_rules: false,
        }, { retry: false });
        accept(response, { number: pr.number, action: "submitted", head: fresh.headRefOid, why: next.why });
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

  // A member that still carries an earlier auto-merge request is withdrawn on its own.
  async function withdrawMember({ pr, unit }) {
    let action = "fresh PR read";
    try {
      const fresh = await failures.withPr(pr.number, () => readOne(pr.number));
      if (!fresh || fresh.state !== "OPEN" || fresh.headRefOid !== pr.headRefOid || !fresh.stack) {
        out(`#${pr.number}: action dropped on changed head or closed PR`);
        if (fresh) record(fresh);
        return;
      }
      const next = await failures.withPr(pr.number, () => evaluate(asMember(fresh, unit.stack), { stackMember: true }));
      if (next.action !== "disarm") {
        out(`#${pr.number}: action dropped on fresh read (${clean(next.why)})`);
        return;
      }
      action = "disarm";
      await gh.graphql(DISARM, { id: fresh.id }, { retry: false });
      acted.push({ number: pr.number, action: "disarm", head: fresh.headRefOid, why: next.why });
    } catch (e) {
      failures.record(pr.number, action, e, pr.headRefOid);
    }
  }

  // One submission per stack. GitHub's merge endpoint queues the submitted member together with every member below it,
  // so the highest consecutive eligible member is submitted, and every included member is revalidated right before.
  async function landStack(unit, entries) {
    const { stack, numbers } = unit;
    if (only !== null && !numbers.includes(only)) return;
    const visible = entries.filter(({ pr }) => inScope(sw, pr.number));
    if (!visible.length) return;
    for (const { pr, decision } of visible) {
      record(pr);
      if (decision.action === "none") out(`#${pr.number}: none (${clean(decision.why)})`);
    }
    const withdrawals = visible.filter(({ decision }) => decision.action === "disarm");
    for (const entry of withdrawals) await withdrawMember(entry);
    if (entries.some(({ decision }) => decision.action === "disarm")) return;
    let top = -1;
    for (const [i, { pr, decision }] of entries.entries()) {
      if (decision.action !== "arm" || !inScope(sw, pr.number) || !inScope(stacks, pr.number)) break;
      top = i;
    }
    if (top < 0) return;
    const included = entries.slice(0, top + 1).map(({ pr }) => pr);
    const target = included.at(-1);
    const members = included.map(pr => pr.number);
    const drop = why => out(`#${target.number}: stack #${stack.number} submission dropped (${clean(why)})`);
    if (members.some(number => submitted.has(number))) return drop("a member was already submitted in this run");
    // A queue entry or an earlier auto-merge request on any member is a pending request already: never add a second.
    const pending = entries.find(({ pr }) => pr.isInMergeQueue || pr.autoMergeRequest);
    if (pending) return drop(`#${pending.pr.number} already has a merge request`);
    let action = "stack revalidation";
    try {
      const again = await failures.withPr(target.number, () => membership(target.number));
      if (again.state !== "success" || !sameStack(again.stack, stack)) return drop(again.why ?? "stack membership changed");
      const fresh = [];
      for (const pr of included) {
        const current = await failures.withPr(pr.number, () => readOne(pr.number));
        if (!current || current.state !== "OPEN" || current.headRefOid !== pr.headRefOid || current.baseRefName !== pr.baseRefName || !current.stack) {
          if (current) record(current);
          return drop(`#${pr.number} changed head, base, state or membership`);
        }
        const rank = priority(current);
        if (rank !== priority(pr)) return drop(`#${pr.number} changed priority`);
        const next = await failures.withPr(pr.number, () => evaluate(asMember(current, stack), { stackMember: true, ...pressure(unit, rank) }));
        if (next.action !== "arm") return drop(`#${pr.number}: ${next.why}`);
        fresh.push(current);
      }
      // The evidence reads take time: reconfirm the exact membership and every included snapshot right before the write.
      const last = await failures.withPr(target.number, () => membership(target.number));
      if (last.state !== "success" || !sameStack(last.stack, stack)) return drop(last.why ?? "stack membership changed");
      for (const current of fresh) {
        const confirmed = await failures.withPr(current.number, () => readOne(current.number));
        if (JSON.stringify(confirmed) !== JSON.stringify(current)) return drop(`#${current.number} GitHub snapshot changed`);
      }
      action = "submit";
      for (const number of members) submitted.add(number);
      out(`#${target.number}: stack #${stack.number} submits ${members.map(n => `#${n}`).join(", ")}`);
      const response = await submit(`/pulls/${target.number}/merge-async`, {
        sha: target.headRefOid, merge_action: "merge_queue", bypass_rules: false,
      }, { retry: false });
      accept(response, { number: target.number, action: "submitted", head: target.headRefOid, why: `stack #${stack.number}`, members });
    } catch (e) {
      failures.record(target.number, action, e, target.headRefOid);
    }
  }

  const units = new Map();
  for (const candidate of candidates) {
    if (!units.has(candidate.unit.key)) units.set(candidate.unit.key, []);
    units.get(candidate.unit.key).push(candidate);
  }
  for (const entries of units.values()) {
    if (entries[0].unit.stack) await landStack(entries[0].unit, entries);
    else await landOne(entries[0]);
  }
  await reconcileRequests(gh, requests, acted, failures, out);
  // One request queued the whole included prefix: confirm each member from GitHub's own state.
  for (const { number, members } of acted.filter(a => a.members)) {
    for (const member of members) {
      try {
        const after = await failures.withPr(member, () => readOne(member));
        const status = after ? record(after) : null;
        if (status !== "enqueued" && status !== "merged") out(`::warning::#${member}: stack member of #${number} is not yet observed in the merge queue`);
      } catch (e) {
        failures.record(member, "stack member reconciliation", e);
      }
    }
  }
  return failures.finish(acted);
}
