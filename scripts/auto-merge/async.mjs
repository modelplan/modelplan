// SPDX-License-Identifier: MIT
import { setTimeout as delay } from "node:timers/promises";
import { completeRollup, HEAD_ROLLUP, ONE, withdrawAutoMerge } from "./arm.mjs";
import { actionsChecks, decide, inScope, priority, RUNS_UNREADABLE, STACK_SWITCH, TRIAL_EXCLUDED_PRS, unfinishedRun } from "./decide.mjs";
import { trialDecision, trialEligibility } from "./trial.mjs";
import { admission, admittedMirrorHead, GATE_CREATOR, queueEvidence } from "./admission.mjs";
import { all } from "./queue-removals.mjs";
import { EVIDENCE_TTL, fixedHold, gateMark, readinessMark, requiredEvidence, stackMark } from "./evidence.mjs";
import { lastRelease, releaseUrl } from "../merge-gates/release.mjs";
import { openPulls, readStackMembership, sameStack } from "../merge-gates/native-stacks.mjs";

const OUTCOME_FIELDS = `updatedAt stack { id } stackEntry { id }
  outcomes: timelineItems(last: 1, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT, CLOSED_EVENT, MERGED_EVENT, REOPENED_EVENT]) {
    nodes { __typename ... on AddedToMergeQueueEvent { createdAt }
      ... on RemovedFromMergeQueueEvent { createdAt } ... on ClosedEvent { createdAt }
      ... on MergedEvent { createdAt } }
  }`;
const withOutcomes = query => query.replace("id number state", `${OUTCOME_FIELDS} id number state`);
const ASYNC_ONE = withOutcomes(ONE);
const CANDIDATE = ASYNC_ONE.replace("query(", "query Candidate(");
// The live inputs of a readiness mark (evidence.mjs), without the queue-removal history and commit statuses.
const READINESS = `query Readiness($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    number state baseRefName headRefOid isDraft isInMergeQueue mergeable reviewDecision
    labels(first: 50) { nodes { name } } stack { id } stackEntry { id } ${HEAD_ROLLUP} } }
}`;
// The cheap listing also carries what lets an entry be skipped or ordered before any evidence read: draft, queue and
// existing auto-merge state, and the priority labels.
const SCOPE_FIELDS = "number state baseRefName headRefOid isDraft isInMergeQueue autoMergeRequest { enabledAt } labels(first: 50) { nodes { name } } stack { id }";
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
      pageInfo { hasNextPage endCursor } nodes { ${SCOPE_FIELDS} }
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
export function submitMerge(env, requestCounts = null) {
  return async (path, body) => {
    const api = env.GITHUB_API_URL || "https://api.github.com";
    requestCounts?.set("pulls", (requestCounts.get("pulls") ?? 0) + 1);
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
      throw Object.assign(new Error(`HTTP ${response.status} ${payload?.details?.message ?? "unexpected async merge response"}`),
        { refused: payload?.status === "failed" });
    return payload;
  };
}

const SHA = /^[0-9a-f]{40}$/;
const clean = why => String(why).replace(/[^\w .,:/@#=()-]/g, "?").slice(0, 120);
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ACCEPTED_RESULTS = new Set(["enqueued", "merged", "succeeded"]);
const settledResult = result => result?.status === "failed" || ACCEPTED_RESULTS.has(result?.status);

async function reconcileRequests(gh, requests, acted, failures, out, submissions) {
  // Give GitHub time to settle after all candidates have had a chance to submit.
  // Poll each pending UUID once per round so one request cannot starve another.
  for (const wait of [0, 1000, 4000, 10000]) {
    if (!requests.length) return;
    if (wait) await delay(wait);
    const pending = await Promise.all(requests.map(async ({ uuid, submission, entry }) => {
      const { number } = submission;
      try {
        const result = await failures.withPr(number, () => gh.get(`/pulls/${number}/merge-async/${uuid}`));
        if (result?.status === "pending") return { uuid, submission, entry };
        if (settledResult(result)) submissions?.drop(entry);
        if (result?.status === "failed") {
          const { type, message } = result.details ?? {};
          failures.record(number, "async merge", {
            type: typeof type === "string" ? type : "FAILED",
            message: typeof message === "string" ? message : "GitHub reported an asynchronous merge failure",
          }, submission.head);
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

// #2705: why the head waits for a workflow run, or null. A failed or incomplete read waits. One listing of 100 runs per page,
// at most RUN_LIMIT runs; none when no workflow reports a required check. A candidate that is otherwise ready costs one
// listing when it is collected, and a submission two more: on the fresh read and right before the write.
const RUN_LIMIT = 1000;
async function awaitedRun(gh, head, required) {
  if (!actionsChecks(required).length) return null;
  try {
    const { items, complete } = await gh.pages(`/actions/runs?head_sha=${head}&event=pull_request`, "workflow_runs", RUN_LIMIT);
    return complete ? unfinishedRun(items, required, head) : RUNS_UNREADABLE;
  } catch { return RUNS_UNREADABLE; }
}
const NO_PRESSURE = Object.freeze({ higherPriority: false, higherWaiting: false, fixFirst: false });

// ctx.waits: awaitedRun's answer. It withdraws no earlier request and, as awaitsGate, leaves no evidence.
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
  if (decision.action === "arm" && ctx.waits !== null) return { ...none(ctx.waits ?? RUNS_UNREADABLE), awaitsGate: true };
  if (decision.action === "arm" && pr.autoMergeRequest) return none("legacy auto-merge already active");
  return decision;
}

// Expensive candidate evaluations (rollup pages, queue-removal history, commit statuses) per run. Withdrawals are never
// deferred; everything else is taken priority-first, and a priority tier that does not fit starts one position further
// with every five-minute reconciliation, so a candidate in a tier of n waits at most n sweeps. A PR that an earlier sweep
// found not ready, with an unchanged readiness mark (evidence.mjs), gives way to PRs without such evidence, so n
// persistent higher-priority PRs give way as their evidence accumulates.
export const EVALUATION_BUDGET = 20;
// Higher priorities that changed since they were evaluated are evaluated again right before a submission. That has its
// own bound per run, so a sweep that spent its evaluation budget can still confirm a submission.
export const REFRESH_BUDGET = EVALUATION_BUDGET;
// evaluate.mjs walks at most ten first-parent merges back to main, including earlier queue entries.
const QUEUE_DEPTH = 10;
const RECONCILE_MS = 5 * 60 * 1000;
// An entry that can never be submitted needs no evidence: a queued entry (GitHub owns it) or a draft without an earlier
// auto-merge request to withdraw.
function cheapNone(pr) {
  if (pr.isInMergeQueue) return "in the merge queue";
  if (pr.isDraft && !pr.autoMergeRequest) return "draft";
  return null;
}
// A trusted success evaluated after the last release of this PR.
const greenGate = pr => [{ context: "modelplan-gates", state: "success", creator: GATE_CREATOR, target_url: releaseUrl("run", lastRelease(pr.releases)) }];
const trustedGate = s => s?.context === "modelplan-gates" && s.creator?.login === GATE_CREATOR.login && s.creator?.id === GATE_CREATOR.id;
// A child lands with its parent only when its head has a trusted gate success and GitHub's compare API shows that the
// child head contains the parent's exact current head. Timestamps cannot establish this: a parent may return to an
// earlier head after the child was approved on another one. Ancestry between two commit SHAs never changes, so each
// verified pair is cached per client (one run); a failed compare read throws and fails closed.
export const UNVERIFIED_ANCESTRY = "head is not verified to contain the current head of parent";
const ancestryCache = new WeakMap();
export async function verifiedAncestry(gh, statuses, parentHead, childHead) {
  const success = statuses?.find(s => s?.context === "modelplan-gates");
  if (!trustedGate(success) || success.state !== "success" || !SHA.test(parentHead ?? "") || !SHA.test(childHead ?? "")) return false;
  if (!ancestryCache.has(gh)) ancestryCache.set(gh, new Map());
  const cache = ancestryCache.get(gh);
  const pair = `${parentHead}...${childHead}`;
  if (!cache.has(pair)) {
    const c = await gh.get(`/compare/${pair}?per_page=1`);
    cache.set(pair, c?.status === "ahead" && c?.behind_by === 0 && c?.ahead_by > 0);
  }
  return cache.get(pair);
}

export async function runAsync({ gh, submit, now, out, repo, sw, stacks, loadRequired, only, force, owner, name, releaseFreeze, failures, store = null, submissions = null }) {
  const readOne = async number => (await gh.graphql(ASYNC_ONE, { owner, name, number })).repository.pullRequest;
  const acted = [];
  const requests = [];
  const submitted = new Set();
  let queueSlots = QUEUE_DEPTH;
  const revoked = new Set();
  const record = pr => {
    const status = outcome(pr);
    if (status) out(`#${pr.number}: observed ${status}`);
    return status;
  };

  // #2648: settle what earlier runs submitted without seeing the outcome: by the result of the request, or by a PR that is
  // merged, closed or on another head (the endpoint admits only the recorded sha).
  for (const entry of submissions?.begin() ?? []) {
    const { number, head, uuid } = entry;
    try {
      const result = uuid ? await gh.get(`/pulls/${number}/merge-async/${uuid}`).catch(() => null) : null;
      const pr = settledResult(result) ? { number } : await readOne(number);
      if (pr?.number === number && (pr.state !== "OPEN" || pr.headRefOid !== head)) { submissions.drop(entry); continue; }
    } catch { /* unread: still open */ }
    out(`::warning::#${number}: an earlier submission at ${head} has no known outcome (${entry.state})`);
  }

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
  const cheap = new Map();
  for (const number of [...new Set(scope)].sort((a, b) => a - b)) {
    if (!inScope(sw, number)) continue;
    try {
      let pr = listed?.get(number)
        ?? await failures.withPr(number, async () => (await gh.graphql(SCOPE_PR, { owner, name, number })).repository.pullRequest);
      if (pr?.number !== number) throw new Error("scoped PR unavailable");
      // Check trial requests before readiness and stack membership reads: an unreadable file list must still withdraw
      // the outstanding native request, even when ordinary readiness cannot be established.
      if (pr.state === "OPEN" && TRIAL_EXCLUDED_PRS.includes(number)) {
        pr = await failures.withPr(number, () => readOne(number));
        if (pr?.number !== number) throw new Error("trial PR unavailable");
        if (pr.state !== "OPEN") continue;
        const trialEligible = await trialEligibility(gh, pr);
        const decision = trialDecision(pr, { repo, trialEligible, releaseFreeze });
        if (decision?.action === "none") {
          out(`#${number}: none (${decision.why})`);
          continue;
        }
        if (decision?.action === "disarm") {
          // Refresh the request and trust evidence after the file reads, and reclassify a moved head.
          const fresh = await failures.withPr(number, () => readOne(number));
          if (fresh?.number !== number) throw new Error("trial PR unavailable");
          const next = trialDecision(fresh, { repo, releaseFreeze, trialEligible: fresh.headRefOid === pr.headRefOid ? false : await trialEligibility(gh, fresh) });
          if (next?.action === "disarm") {
            revoked.add(number);
            try {
              await withdrawAutoMerge(gh, fresh);
              acted.push({ number, action: "disarm", head: fresh.headRefOid, why: next.why });
            } catch (e) {
              failures.record(number, "disarm", e, fresh.headRefOid);
            }
          }
          continue;
        }
      }
      if (pr.state === "OPEN" && (pr.baseRefName === "main" || (pr.stack && stackable(number)))) {
        selected.push(number);
        cheap.set(number, pr);
      } else if (!record(pr)) out(`#${number}: none (base is outside main)`);
    } catch (e) {
      failures.record(number, "scoped outcome read", e);
    }
  }
  if (!selected.length) return failures.finish(acted);

  let required;
  try { required = await loadRequired(); }
  catch (e) { failures.run("required-check read", e); return failures.finish(acted); }
  const ctx = { sw, repo, required, now, releaseFreeze, higherPriority: false, higherWaiting: false, fixFirst: false };
  let evaluations = 0;
  // The same PR with every page of its checks; an incomplete rollup throws.
  async function complete(pr) {
    const commit = pr.commits?.nodes?.[0]?.commit;
    if (commit?.oid !== pr.headRefOid || !commit.statusCheckRollup) return pr;
    const contexts = await completeRollup(gh, { owner, name }, commit.oid, commit.statusCheckRollup.contexts);
    return { ...pr, commits: { nodes: [{ commit: { ...commit, statusCheckRollup: { contexts } } }] } };
  }
  const proofOf = pr => requiredEvidence(pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [], required);
  // The last read before a write: the exact snapshot that was judged, and the required checks on every page of it.
  // #2648: a hold that appears after this read is not seen, and nothing here can close that window: the merge endpoint
  // accepts only the head (sha) as a precondition. A person who adds a hold this late has to dequeue the PR.
  // The workflow runs are read first: a run that has completed by then has its result in the checks read after it.
  async function confirm({ snapshot, proof }) {
    const waits = await failures.withPr(snapshot.number, () => awaitedRun(gh, snapshot.headRefOid, required));
    if (waits) return { pr: snapshot, why: waits };
    const pr = await failures.withPr(snapshot.number, () => readOne(snapshot.number));
    if (JSON.stringify(pr) !== JSON.stringify(snapshot)) return { pr, why: "GitHub snapshot changed" };
    if (await trialEligibility(gh, pr) === true) return { pr, why: "GitHub auto-merge trial (#2565)" };
    const live = await failures.withPr(snapshot.number, () => complete(pr));
    return { pr, why: proofOf(live) === proof ? null : "required checks changed" };
  }
  // decision: the verdict on this read, for writes; ready: whether the PR presses lower priorities. An earlier auto-merge
  // request stops a second submission but does not make a ready PR less ready, so judge ignores it and judges the same
  // evidence again under priority pressure; statuses: the commit statuses at the head (null when no evidence was read);
  // full: the PR as judged, with every check page when evidence was read.
  async function assess(pr, extra = {}, reserved = false) {
    const scoped = { ...ctx, ...extra, force: force && pr.number === only, trialEligible: await trialEligibility(gh, pr) };
    const trial = revoked.has(pr.number) ? { action: "none", why: "trial withdrawal already attempted" } : trialDecision(pr, scoped);
    if (trial) return { decision: trial, ready: false, judge: null, statuses: null, full: pr };
    // A freeze withdraws an armed mirror like an own PR, so its admission is read before the early return (#3183).
    if (releaseFreeze && pr.autoMergeRequest) scoped.mirrorHead = await admittedMirrorHead(gh, pr);
    // No expensive readiness reads for unverified stack state, closed or queued entries, or unarmed drafts.
    const unverifiedStack = !scoped.stackMember && (pr.stack !== null || pr.stackEntry !== null);
    if (releaseFreeze || pr.state !== "OPEN" || cheapNone(pr) || unverifiedStack || !SHA.test(pr.headRefOid))
      return { decision: asyncDecision(pr, scoped), ready: false, judge: null, statuses: null, full: pr };
    if (!reserved) evaluations++;
    scoped.mirrorHead = await admittedMirrorHead(gh, pr);
    pr = await complete(pr);
    const { pr: current, failures } = scoped.force ? { pr, failures: [] } : await queueEvidence(gh, pr, repo);
    const statuses = await all(gh, `/commits/${pr.headRefOid}/statuses`);
    const judged = { ...scoped, failures, statuses, waits: null };
    const judge = more => asyncDecision({ ...current, autoMergeRequest: null }, { ...judged, ...more });
    // Only a PR that nothing else holds back needs the read; priority pressure can end within this run.
    if (judge(NO_PRESSURE).action === "arm") judged.waits = await awaitedRun(gh, pr.headRefOid, required);
    return { decision: asyncDecision(current, judged), ready: judge().action === "arm", judge, statuses, full: pr };
  }

  // The trusted resolver names the members from GitHub's stack API and the open PR list. Each member is then judged at
  // its own head like a standalone PR into main, its verified parent standing in for main.
  const membership = async (number, pulls) => readStackMembership({ gh, repo, pr: await gh.get(`/pulls/${number}`), pulls });
  const asMember = (pr, stack) => ({ ...pr, baseRefName: stack.trunk });
  const unitOf = number => ({ key: `#${number}`, numbers: [number] });
  const stale = parent => ({ action: "none", why: `${UNVERIFIED_ANCESTRY} #${parent.number}` });

  // rank: the priority at which a candidate presses other units. A stack member lands only with every member below it,
  // so it presses at the lowest priority of that prefix.
  const candidates = [];
  const collected = new Set();
  let unreadableRank = Infinity;
  // Not-ready verdicts, from earlier sweeps and from this run. A stack member lands only with every member below it, so
  // each member is refused by the first member from the bottom that cannot land, and shares that member's evidence.
  const evidence = store?.load(now) ?? new Map();
  const markOf = pr => readinessMark(pr, required, stackable(pr.number));
  // The evidence that this member cannot land by itself, or null.
  function refusal({ pr, full, ready, judge, statuses }) {
    // Without full the membership was not verified; nothing about the stack is known.
    if (!full) return null;
    // The mark describes the PR as GitHub reports it, with its own base.
    const live = { ...full, baseRefName: pr.baseRefName };
    const fixed = fixedHold(live, stackable(pr.number));
    // Neither mark names the release a status was evaluated after, so a refusal that a newer green lifts is never kept (#2545).
    if (!fixed && (ready || !judge || judge().awaitsGate)) return null;
    const mark = markOf(live);
    // A hold that ends by itself (the delayed queue retry) is not carried past its end.
    const lifetime = fixed ? EVIDENCE_TTL : [EVIDENCE_TTL, RECONCILE_MS].find(ms => judge({ now: now + ms }).action !== "arm");
    if (mark === null || !lifetime) return null;
    // The mark covers the check rollup, not the REST gate status. When a trusted success there would lift the refusal, now or
    // by the end of its lifetime, the refusal is bound to the status it was judged on. Any other refusal needs no such read.
    const gated = !fixed && [0, lifetime].some(ms => judge({ now: now + ms, statuses: greenGate(pr) }).action === "arm");
    return { mark, gate: gated ? gateMark(statuses) : null, by: pr.number, at: now, until: now + lifetime, why: clean(fixed ?? judge().why) };
  }
  // members: one standalone PR, or the verified members of one stack from the bottom up.
  function remember(members) {
    let blocker = null;
    for (const member of members) {
      const { number } = member.pr;
      evidence.delete(number);
      blocker ??= refusal(member);
      if (!blocker) continue;
      const why = blocker.by === number ? blocker.why : clean(`#${blocker.by} below it: ${blocker.why}`);
      evidence.set(number, { ...blocker, why, stack: member.unit.stack ? stackMark(member.unit.stack) : null });
    }
  }
  // Whether the evidence of each PR still holds: the refusing PR has the same live mark and, where its refusal
  // depends on it, the same REST gate status; when that is another member, the stack has the same verified membership.
  // A failed or incomplete read settles nothing. One batch shares its reads.
  async function settled(prs) {
    const marks = new Map();
    let open = null;
    const readMark = number => {
      if (!marks.has(number)) marks.set(number, failures.withPr(number, async () => {
        const pr = (await gh.graphql(READINESS, { owner, name, number })).repository.pullRequest;
        if (pr?.number !== number || pr.state !== "OPEN") return null;
        return { head: pr.headRefOid, mark: markOf(fixedHold(pr, stackable(number)) ? pr : await complete(pr)) };
      }));
      return marks.get(number);
    };
    const gates = new Map();
    const readGate = (number, head) => {
      if (!gates.has(head)) gates.set(head, failures.withPr(number, async () => gateMark(await all(gh, `/commits/${head}/statuses`))));
      return gates.get(head);
    };
    return Promise.all(prs.map(async ({ number }) => {
      const known = evidence.get(number);
      if (!known || known.until <= now) return false;
      try {
        if (known.by !== number) {
          const { state, stack } = await failures.withPr(number, () => membership(number, () => open ??= openPulls(gh)));
          if (state !== "success" || !stack || stackMark(stack) !== known.stack) return false;
        }
        const live = await readMark(known.by);
        if (live?.mark !== known.mark) return false;
        return known.gate === null || await readGate(known.by, live.head) === known.gate;
      } catch { return false; }
    }));
  }
  async function collectStack(first, remaining) {
    // unread: the reads failed, are incomplete or contradict each other, so the stack may be ready and still presses at the
    // priority of its bottom member. Only an established policy violation presses nobody.
    const refuse = (why, unread) => {
      candidates.push({ pr: first, unit: unitOf(first.number), rank: priority(first), decision: { action: "none", why } });
      if (!unread || first.baseRefName !== "main") return;
      unreadableRank = Math.min(unreadableRank, priority(first));
      out(`::warning::#${first.number}: stack membership is unresolved; lower priorities wait`);
    };
    const admission = await membership(first.number);
    if (admission.state !== "success") return refuse(admission.why, admission.state !== "failure");
    if (!admission.stack) return refuse("GitHub stack membership reads disagree", true);
    const { stack } = admission;
    // Reserve only a prefix that could fit. The whole stack still binds membership
    // and outstanding requests, even when the remainder must wait for another sweep.
    const available = remaining === Infinity ? Math.max(0, EVALUATION_BUDGET - evaluations) : remaining;
    const slots = Math.min(available, QUEUE_DEPTH, stack.members.length);
    if (!slots && remaining !== Infinity) return false;
    const unit = { key: `stack:${stack.number}`, stack, numbers: stack.members.map(m => m.number) };
    const entries = [];
    let rank = -Infinity;
    for (const [i, m] of stack.members.entries()) {
      const scoped = listed?.get(m.number) ?? cheap.get(m.number);
      const read = query => failures.withPr(m.number, async () =>
        (await gh.graphql(query, { owner, name, number: m.number })).repository.pullRequest);
      let pr = m.number === first.number ? first : i < slots ? await read(CANDIDATE) : scoped ?? await read(SCOPE_PR);
      if (i >= slots && pr?.autoMergeRequest && m.number !== first.number) pr = await read(CANDIDATE);
      // Bind each GraphQL snapshot to the membership read: same head, same immediate base, still stacked.
      if (pr?.number !== m.number || pr.state !== "OPEN" || pr.headRefOid !== m.sha || pr.baseRefName !== m.base || !pr.stack)
        return refuse(`stack member #${m.number} changed during the membership read`, true);
      if (pr.isInMergeQueue || pr.autoMergeRequest) unit.pending = pr.number;
      if (i >= slots && !pr.autoMergeRequest) continue;
      rank = Math.max(rank, priority(pr));
      evaluations++;
      entries.push({ pr, unit, rank, ...await failures.withPr(m.number, () => assess(asMember(pr, stack), { stackMember: true }, true)) });
    }
    for (const [i, entry] of entries.entries()) {
      const up = entries[i - 1]?.pr;
      if (i && i < slots && entry.ready && !await verifiedAncestry(gh, entry.statuses, up.headRefOid, entry.pr.headRefOid)) {
        entry.ready = false;
        if (entry.decision.action === "arm") entry.decision = stale(up);
      }
    }
    // Only the consecutive ready prefix from the bottom that the stack switch covers can land; other members hold nobody
    // back, already in the first pressure snapshot.
    let below = true;
    for (const [i, entry] of entries.entries()) entry.included = below &&= i < slots && entry.ready && inScope(stacks, entry.pr.number);
    for (const number of unit.numbers) collected.add(number);
    candidates.push(...entries);
  }
  async function collect(number, listedRank = -Infinity, remaining = EVALUATION_BUDGET - evaluations) {
    if (collected.has(number)) return;
    collected.add(number);
    const from = candidates.length;
    let pr;
    try {
      const result = await failures.withPr(number, async () => {
        pr = (await gh.graphql(CANDIDATE, { owner, name, number })).repository.pullRequest;
        if (pr?.number !== number) throw new Error("candidate PR unavailable");
        if (pr.state !== "OPEN") { if (inScope(sw, number)) record(pr); return; }
        if (pr.stack && stackable(number)) return collectStack(pr, remaining);
        if (remaining < 1) return false;
        candidates.push({ pr, unit: unitOf(number), rank: priority(pr), ...await assess(pr) });
      });
      if (result === false) return false;
      remember(candidates.slice(from));
    } catch (e) {
      evidence.delete(number);
      // A failed scoped read may have no labels. It could hide any higher rank.
      unreadableRank = Math.min(unreadableRank, pr?.number === number ? priority(pr) : listedRank);
      failures.record(number, "readiness read", e, pr?.headRefOid);
    }
  }

  // A partial scope can omit members. Only the live membership read can size a stack.
  const mayOverflow = (prs, reserved = 0) => evaluations + reserved + prs.length > EVALUATION_BUDGET
    || prs.some(pr => pr.stack && stackable(pr.number));
  const skipped = [];
  const deferred = [];
  let overBudget = false;
  // When not everything fits, PRs with evidence that still holds step aside and only use what the others leave.
  const carried = [];
  async function setAside(prs, reserved = 0) {
    if (!mayOverflow(prs, reserved)) return prs;
    const known = await settled(prs);
    carried.push(...prs.filter((_, i) => known[i]).map(pr => ({ pr, ...evidence.get(pr.number) })));
    return prs.filter((_, i) => !known[i]);
  }
  const tiers = new Map();
  const wanted = [];
  for (const number of selected) {
    const pr = cheap.get(number);
    const why = cheapNone(pr);
    if (why) skipped.push({ pr, why });
    else wanted.push(pr);
  }
  // A dispatch always evaluates the PR it names, and a pending request is always examined for withdrawal.
  const sweep = only === null;
  const examined = wanted.filter(pr => !sweep || pr.autoMergeRequest);
  const rest = await setAside(wanted.filter(pr => !examined.includes(pr)), examined.length);
  // A child cannot land ahead of its bottom. Order the reservation by the bottom's
  // priority too, so a high-priority child cannot spend the budget ahead of work
  // that must land before its parent. Membership is still checked live at collection.
  const bottoms = new Map([...(listed ?? cheap).values()]
    .filter(pr => pr.stack?.id && pr.baseRefName === "main").map(pr => [pr.stack.id, pr]));
  for (const pr of wanted.filter(pr => examined.includes(pr) || rest.includes(pr))) {
    const bottom = stackable(pr.number) && bottoms.get(pr.stack?.id);
    const rank = priority(bottom || pr);
    tiers.set(rank, [...tiers.get(rank) ?? [], pr]);
  }
  const turn = Math.floor(now / RECONCILE_MS);
  for (const rank of [...tiers.keys()].sort((a, b) => a - b)) {
    const tier = tiers.get(rank);
    const start = deferred.length || mayOverflow(tier)
      ? turn % tier.length : 0;
    for (const pr of [...tier.slice(start), ...tier.slice(0, start)]) {
      if (collected.has(pr.number)) continue;
      const bottom = bottoms.get(pr.stack?.id);
      const number = !pr.autoMergeRequest && bottom && cheap.has(bottom.number) && stackable(bottom.number)
        ? bottom.number : pr.number;
      // Withdrawing an earlier auto-merge request is never deferred. A deferred entry counts as an unreadable rank.
      const remaining = pr.autoMergeRequest ? Infinity : EVALUATION_BUDGET - evaluations;
      if ((!pr.autoMergeRequest && (deferred.length || remaining < 1)) || await collect(number, rank, remaining) === false) {
        deferred.push(pr.number);
        unreadableRank = Math.min(unreadableRank, rank);
        out(`#${pr.number}: deferred to a later run (evaluation budget ${EVALUATION_BUDGET})`);
        continue;
      }
    }
  }
  const pressing = () => candidates.filter(c => c.ready && c.included !== false);
  // An earlier auto-merge request on a P2/P3 needs the global priorities too: it is withdrawn while a higher one waits.
  const armedLow = c => c.ready && !!c.pr.autoMergeRequest && priority(c.pr) >= 2;
  // The lowest priority that can hold a PR of this rank back.
  const limitOf = rank => rank <= 1 ? rank - 1 : 1;
  const priorityLimit = Math.max(...candidates.filter(c => armedLow(c) || (c.decision.action === "arm" && c.included !== false)).map(c => limitOf(priority(c.pr))));
  // A stack that its switch does not cover presses nobody and needs no read.
  const canPress = pr => !cheapNone(pr) && !(pr.stack && !stackable(pr.number));
  async function higherAmong(open, limit) {
    const higher = open.filter(pr => priority(pr) <= limit && canPress(pr) && !revoked.has(pr.number));
    const eligible = await Promise.all(higher.map(pr => trialEligibility(gh, pr)));
    return higher.filter((_, i) => eligible[i] !== true).sort((a, b) => priority(a) - priority(b) || a.number - b.number);
  }
  if (priorityLimit >= -2) {
    try {
      // "on" already listed every open PR with its labels; a canary or a dispatch reads the global priority list.
      const open = [];
      if (listed) open.push(...[...listed.values()].filter(pr => pr.baseRefName === "main"));
      else for await (const page of pages(OPEN_PRIORITIES)) open.push(...page);
      const higher = (await higherAmong(open, priorityLimit)).filter(pr => !selected.includes(pr.number) && !collected.has(pr.number));
      for (const pr of await setAside(higher)) {
        if (collected.has(pr.number)) continue;
        // Out of budget, a higher rank that cannot be read holds lower candidates like an unreadable one.
        if (evaluations >= EVALUATION_BUDGET || await collect(pr.number, priority(pr)) === false) {
          overBudget = true;
          unreadableRank = Math.min(unreadableRank, priority(pr));
        }
      }
    } catch (e) {
      // An unreadable global priority list cannot establish that any arm is safe.
      failures.run("open-PR priority read", e);
      return failures.finish(acted);
    }
  }
  // A sweep renews the oldest evidence with the evaluations that are left.
  for (const { pr, why } of carried.sort((a, b) => a.at - b.at)) {
    if (collected.has(pr.number)) continue;
    if (sweep && evaluations < EVALUATION_BUDGET && await collect(pr.number, priority(pr)) !== false) continue;
    overBudget = true;
    out(`#${pr.number}: none (${clean(why)}; unchanged since an earlier run)`);
  }
  // Evidence is only needed by the next run when this one could not evaluate everything.
  if (overBudget || deferred.length) store?.save(evidence);
  // Other units only: a stack member never waits for its own parent or child.
  const pressureFrom = pool => (unit, rank) => {
    const others = pool.filter(c => c.unit.key !== unit.key);
    return {
      higherPriority: unreadableRank < rank || others.some(c => c.rank < rank),
      higherWaiting: unreadableRank <= 1 || others.some(c => c.rank <= 1),
      fixFirst: others.some(c => c.rank === -2),
    };
  };
  const units = new Map();
  for (const candidate of candidates) {
    if (!units.has(candidate.unit.key)) units.set(candidate.unit.key, []);
    units.get(candidate.unit.key).push(candidate);
  }
  // The prefix of each stack is chosen under priority pressure from every other unit, so a higher-priority parent lands
  // alone while its lower-priority child waits. The ready prefix presses the other units and is computed for every stack
  // the stack switch covers, also outside the lander canary or a manual dispatch, like any standalone PR. unit.top ends
  // the part of it that may be submitted: consecutive members in the lander scope without an earlier merge request. A
  // dispatch restricts the mutation target further (landStack), to the prefix ending at the requested member.
  const early = pressureFrom(pressing());
  for (const entries of units.values()) {
    const { unit } = entries[0];
    if (!unit.stack) continue;
    unit.top = -1;
    let last = -1;
    let submittable = true;
    for (const [i, entry] of entries.entries()) {
      const { pr, decision } = entry;
      if (!entry.included) break;
      const pressed = entry.judge(early(unit, priority(pr)));
      if (pressed.action !== "arm") { entry.held = pressed.why; break; }
      last = i;
      submittable &&= decision.action === "arm" && inScope(sw, pr.number);
      if (submittable) unit.top = i;
    }
    for (const [i, entry] of entries.entries()) entry.included = i <= last;
  }
  let pressure = pressureFrom(pressing());
  // As before the single path, a ready P2/P3 loses its earlier auto-merge request while a higher priority waits. This
  // changes only the requests that this run may touch; landOne and withdrawMember confirm it on a fresh read.
  for (const c of candidates) {
    if (!armedLow(c) || !inScope(sw, c.pr.number) || (only !== null && c.pr.number !== only)) continue;
    const pressed = c.judge(pressure(c.unit, priority(c.pr)));
    if (pressed.action !== "arm") c.decision = { action: "disarm", why: `armed but ${pressed.why}` };
  }
  // Higher priorities are read again right before every submission: one may have been opened, relabelled or become ready
  // since this run collected its candidates. A PR whose evidence still holds is not evaluated again. Returns the reason
  // to hold, or null; a failed listing throws and so stops the submission.
  let refreshLeft = REFRESH_BUDGET;
  async function heldByRefresh(unit, rank) {
    const limit = limitOf(rank);
    if (limit < -2) return null;
    const open = [];
    for await (const page of pages(OPEN_PRIORITIES)) open.push(...page);
    const higher = (await higherAmong(open, limit)).filter(pr => !unit.numbers.includes(pr.number));
    const known = await settled(higher);
    for (const pr of higher.filter((_, i) => !known[i])) {
      if (refreshLeft < 1) { unreadableRank = Math.min(unreadableRank, priority(pr)); break; }
      const before = evaluations;
      collected.delete(pr.number);
      if (await collect(pr.number, priority(pr), refreshLeft) === false) {
        unreadableRank = Math.min(unreadableRank, priority(pr));
        break;
      }
      refreshLeft -= evaluations - before;
    }
    pressure = pressureFrom(pressing());
    const { higherPriority, higherWaiting } = pressure(unit, rank);
    if (rank <= 1) return higherPriority ? "higher priority eligible head first" : null;
    return higherWaiting ? "waits-for-higher-priority" : null;
  }

  // A withdrawal that only priority pressure causes stands on a higher priority that is ready on a read made right before
  // it: each pressing unit is collected again, a stack with every member, and replaces its earlier entries. An
  // unreadable or unaffordable read withdraws nothing.
  async function pressedNow(unit, rank) {
    const limit = limitOf(rank);
    const pressers = () => pressing().filter(c => c.unit.key !== unit.key && c.rank <= limit);
    for (const c of new Map(pressers().map(c => [c.unit.key, c])).values()) {
      if (refreshLeft < 1) return false;
      const stale = candidates.filter(x => x.unit.key === c.unit.key);
      for (const x of stale) collected.delete(x.pr.number);
      const before = evaluations;
      const from = candidates.length;
      if (await collect(c.pr.number, c.rank, refreshLeft) === false) return false;
      refreshLeft -= evaluations - before;
      // Only what this read returned counts: another presser may still be an entry from the collection.
      const fresh = new Set(candidates.slice(from));
      candidates.splice(0, candidates.length, ...candidates.filter(x => !stale.includes(x)));
      if (pressers().some(x => fresh.has(x))) return true;
    }
    return false;
  }
  // Whether a withdrawal decided under pressure still has a ready higher priority behind it; any other withdrawal stands.
  async function withdrawalStands(pr, unit, judge) {
    if (!judge || judge({ ...NO_PRESSURE, waits: null }).action !== "arm") return true;
    if (await pressedNow(unit, priority(pr))) return true;
    out(`#${pr.number}: withdrawal dropped (no higher priority is ready on a fresh read)`);
    return false;
  }

  // The only way to GitHub's merge endpoint. The submission is on record before it is sent (#2648).
  async function send(submission) {
    const { number, head } = submission;
    const entry = { number, head, uuid: null, state: "response lost" };
    submissions?.add(entry);
    let response;
    try { response = await submit(`/pulls/${number}/merge-async`, { sha: head, merge_action: "merge_queue", bypass_rules: false }, { retry: false }); }
    catch (e) {
      // A definite refusal settles it; a lost answer does not.
      if (e?.refused || /^HTTP 4(?!08)\d\d\b/.test(e?.message)) submissions?.drop(entry);
      throw e;
    }
    if (response?.status === "pending") {
      const uuid = response.details?.uuid;
      if (typeof uuid !== "string" || !UUID.test(uuid)) throw new Error("GitHub accepted the request without a valid UUID");
      Object.assign(entry, { uuid, state: "pending" });
      submissions?.save();
      requests.push({ uuid, submission, entry });
      out(`#${number}: merge request accepted for processing at ${head}`);
    } else {
      submissions?.drop(entry);
      acted.push(submission);
      out(`#${number}: merge request submitted at ${head}`);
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
      const { decision: next, full, judge } = await failures.withPr(pr.number, () => assess(fresh, pressure(unit, priority(fresh))));
      action = next.action;
      if (next.action === "none") {
        out(`#${pr.number}: action dropped on fresh read (${clean(next.why)})`);
        return;
      }
      if (next.action === "arm") {
        if (decision.action !== "arm" || submitted.has(pr.number)) return;
        action = "priority refresh";
        const held = await heldByRefresh(unit, priority(fresh));
        if (held) {
          out(`#${pr.number}: submission dropped on final read (${held})`);
          return;
        }
        action = "submission revalidation";
        // The evidence reads can take time. Reconfirm the exact GitHub snapshot, including stack membership,
        // and let the API reject any head change after the final read.
        const { pr: confirmed, why } = await confirm({ snapshot: fresh, proof: proofOf(full) });
        if (why) {
          const reason = confirmed?.stack || confirmed?.stackEntry ? "PR joined a stack" : why;
          out(`#${pr.number}: submission dropped on final read (${reason})`);
          if (confirmed) record(confirmed);
          return;
        }
        if (!queueSlots) {
          out(`#${pr.number}: submission dropped (queue walk is full)`);
          return;
        }
        action = "submit";
        queueSlots--;
        submitted.add(pr.number);
        await send({ number: pr.number, action: "submitted", head: fresh.headRefOid, why: next.why });
        action = "observe submission";
        const after = await failures.withPr(pr.number, () => readOne(pr.number));
        if (after) record(after);
      } else if (next.action === "disarm") {
        action = "priority revalidation";
        if (!await withdrawalStands(fresh, unit, judge)) return;
        action = "disarm";
        await withdrawAutoMerge(gh, fresh);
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
      const { decision: next, judge } = await failures.withPr(pr.number, () => assess(asMember(fresh, unit.stack),
        { stackMember: true, ...pressure(unit, priority(fresh)) }));
      if (next.action !== "disarm") {
        out(`#${pr.number}: action dropped on fresh read (${clean(next.why)})`);
        return;
      }
      action = "priority revalidation";
      if (!await withdrawalStands(fresh, unit, judge)) return;
      action = "disarm";
      await withdrawAutoMerge(gh, fresh);
      acted.push({ number: pr.number, action: "disarm", head: fresh.headRefOid, why: next.why });
    } catch (e) {
      failures.record(pr.number, action, e, pr.headRefOid);
    }
  }

  // GitHub may already show our earlier writes, or still be processing them. Count each
  // number once, including queued layers outside the dispatch or canary scope.
  async function queueRoom(unit) {
    const ahead = new Set(submitted);
    for await (const page of pages(OPEN_SCOPE)) {
      for (const pr of page) {
        if (typeof pr.isInMergeQueue !== "boolean") throw new Error("queue membership unavailable");
        if (pr.isInMergeQueue) ahead.add(pr.number);
        if (unit.numbers.includes(pr.number) && (pr.isInMergeQueue || pr.autoMergeRequest)) return 0;
      }
    }
    queueSlots = Math.max(0, QUEUE_DEPTH - ahead.size);
    return queueSlots;
  }

  // One submission per stack. GitHub's merge endpoint queues the submitted member together with every member below it,
  // so the top of the prefix chosen above is submitted, and every included member is revalidated right before.
  async function landStack(unit, entries) {
    const { stack, numbers } = unit;
    if (only !== null && !numbers.includes(only)) return;
    const visible = entries.filter(({ pr }) => inScope(sw, pr.number));
    if (!visible.length) return;
    for (const { pr, decision, held } of visible) {
      record(pr);
      if (decision.action === "none") out(`#${pr.number}: none (${clean(decision.why)})`);
      else if (held) out(`#${pr.number}: none (${clean(held)})`);
    }
    // A withdrawal touches only members that both switches cover and, in a dispatch, only the requested member.
    const withdrawals = visible.filter(({ pr, decision }) => decision.action === "disarm" && inScope(stacks, pr.number)
      && (only === null || pr.number === only));
    for (const entry of withdrawals) await withdrawMember(entry);
    if (entries.some(({ decision }) => decision.action === "disarm")) return;
    // A dispatch submits exactly the prefix that ends at the requested member: never a member above it, and never a
    // shorter prefix in its place.
    if (unit.top < 0 || unit.pending) return;
    let room;
    try {
      room = await queueRoom(unit);
    } catch (e) {
      failures.record(entries[0].pr.number, "queue capacity read", e);
      return;
    }
    const limit = Math.min(unit.top, room - 1);
    const top = only === null ? limit : entries.findIndex(({ pr }) => pr.number === only);
    if (top > limit || (only !== null && top < 0)) {
      if (unit.top >= 0) out(`#${only}: stack #${stack.number} submission dropped (a dispatch submits only the prefix ending at #${only})`);
      return;
    }
    if (top < 0) return;
    const included = entries.slice(0, top + 1).map(({ pr }) => pr);
    const target = included.at(-1);
    const members = included.map(pr => pr.number);
    const drop = why => out(`#${target.number}: stack #${stack.number} submission dropped (${clean(why)})`);
    if (members.some(number => submitted.has(number))) return drop("a member was already submitted in this run");
    let action = "stack revalidation";
    try {
      const again = await failures.withPr(target.number, () => membership(target.number));
      if (again.state !== "success" || !sameStack(again.stack, stack)) return drop(again.why ?? "stack membership changed");
      const fresh = [];
      const judged = [];
      for (const [i, pr] of included.entries()) {
        const current = await failures.withPr(pr.number, () => readOne(pr.number));
        if (!current || current.state !== "OPEN" || current.headRefOid !== pr.headRefOid || current.baseRefName !== pr.baseRefName || !current.stack) {
          if (current) record(current);
          return drop(`#${pr.number} changed head, base, state or membership`);
        }
        const rank = priority(current);
        if (rank !== priority(pr)) return drop(`#${pr.number} changed priority`);
        const { decision: next, statuses, full } = await failures.withPr(pr.number,
          () => assess(asMember(current, stack), { stackMember: true, ...pressure(unit, rank) }));
        if (next.action !== "arm") return drop(`#${pr.number}: ${next.why}`);
        if (i && !await verifiedAncestry(gh, statuses, fresh[i - 1].headRefOid, current.headRefOid)) return drop(`#${pr.number}: ${stale(included[i - 1]).why}`);
        fresh.push(current);
        judged.push({ snapshot: current, proof: proofOf(full) });
      }
      action = "priority refresh";
      const held = await heldByRefresh(unit, Math.max(...fresh.map(priority)));
      if (held) return drop(held);
      action = "stack revalidation";
      // The evidence reads take time: reconfirm the exact membership, then every included snapshot with its complete
      // required checks, all members at once right before the write.
      const last = await failures.withPr(target.number, () => membership(target.number));
      if (last.state !== "success" || !sameStack(last.stack, stack)) return drop(last.why ?? "stack membership changed");
      if (await queueRoom(unit) < members.length) return drop("queue capacity changed");
      const confirmed = await Promise.all(judged.map(confirm));
      const changed = confirmed.findIndex(({ why }) => why);
      if (changed >= 0) return drop(`#${fresh[changed].number} ${confirmed[changed].why}`);
      action = "submit";
      queueSlots -= members.length;
      for (const number of members) submitted.add(number);
      out(`#${target.number}: stack #${stack.number} submits ${members.map(n => `#${n}`).join(", ")}`);
      await send({ number: target.number, action: "submitted", head: target.headRefOid, why: `stack #${stack.number}`, members });
    } catch (e) {
      failures.record(target.number, action, e, target.headRefOid);
    }
  }

  for (const { pr, why } of skipped) {
    if (collected.has(pr.number)) continue;
    record(pr);
    out(`#${pr.number}: none (${why})`);
  }
  for (const entries of units.values()) {
    if (entries[0].unit.stack) await landStack(entries[0].unit, entries);
    else await landOne(entries[0]);
  }
  await reconcileRequests(gh, requests, acted, failures, out, submissions);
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
