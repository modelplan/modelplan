// SPDX-License-Identifier: MIT
// WP5 (process review 2026-12-03, final spec 2.2): an approved, green PR is submitted to GitHub's merge queue as the
// author account, so the queue takes it without the coordinator. Pure decisions only; async.mjs does the reads, the
// asynchronous merge requests and the withdrawal of earlier auto-merge requests.
//
// This file never re-decides eligibility (spec 8.5). "Approved and green" is what GitHub already reports at the PR head:
// every context the main ruleset requires (today the modelplan-gates status, which carries the exact-head VERDICT rule)
// passes at the current head, and the review decision is not REVIEW_REQUIRED or CHANGES_REQUESTED (native approvals,
// once the ruleset asks for them). The queue then tests the combined commit; nothing here can make main red.
//
// Invariant: a PR is submitted only while its CURRENT head is approved and green, it is a trusted same-repository PR
// into main (trustedPr: the author account's own, or a data mirror that the merge gate's data-sync admission holds for;
// the merge_group actor becomes the submitting account, and trusted-mac.yml admits owner-Mac jobs for that actor only),
// and it is not held. When the head moves (a push) or the PR is held, an earlier auto-merge request is withdrawn.
import { TRUSTED } from "../merge-gates/rules.mjs";
import resultNames from "../ci-ok/results.json" with { type: "json" };

// #2565: candidates for the GitHub auto-merge trial, subject to live classification in trial.mjs.
export const TRIAL_EXCLUDED_PRS = Object.freeze([2224, 2308, 2548, 2228, 1908]);
export const SWITCH = "AUTO_MERGE_ON_APPROVAL";
// Native stacks have their own switch with the same grammar; off (or unset) leaves every stacked PR alone.
export const STACK_SWITCH = "AUTO_MERGE_STACKS";
export const HOLD_LABEL = "hold";
export const OVERLAP_LABEL = "overlap";
// Every label whose presence alone keeps a PR from landing (hold here, overlap in shadow.mjs's admission). Removing one
// can clear the last blocker, so it wakes the lander; merge-gates-probe.yml's job condition names the same labels.
export const LANDING_BLOCKERS = Object.freeze([HOLD_LABEL, OVERLAP_LABEL]);
// Failed checks and manual removals hold a head until a new head or a dispatch with force. The one exception (#2724) is a
// failed-checks removal whose every failed job was a confirmed missing hosted Mac (onlyMacMissing, set by mac-retry.mjs): that
// head is submitted again after RETRY_AFTER_MS, within MAC_SUBMISSIONS submissions of the PR per MAC_WINDOW_MS.
// Other removal reasons retain the existing retry limit and delay.
export const RETRY_AFTER_MS = 20 * 60 * 1000;
export const MAX_QUEUE_FAILURES = 1;
export const MAC_SUBMISSIONS = 4;
export const MAC_WINDOW_MS = 24 * 60 * 60 * 1000;
const SHA = /^[0-9a-f]{40}$/;

// "off" (also unset or malformed), "on", or "canary:<pr>[,<pr>...]". Malformed fails closed to off.
export function parseSwitch(raw) {
  const v = String(raw ?? "").trim();
  if (v === "on") return { mode: "on", prs: new Set() };
  const m = /^canary:(\d+(?:,\d+)*)$/.exec(v);
  if (m) return { mode: "canary", prs: new Set(m[1].split(",").map(Number)) };
  return { mode: "off", prs: new Set(), ...(v && v !== "off" ? { malformed: v } : {}) };
}

export function inScope(sw, number) {
  return sw.mode === "on" || (sw.mode === "canary" && sw.prs.has(Number(number)));
}

const prLabels = pr => (pr.labels?.nodes ?? []).map(l => l?.name);
// GET /repos/{repo}/rules/branches/main -> the contexts the active rulesets require. Empty means unknown: never arm.
export function requiredContexts(rules) {
  return [...new Set(requiredChecks(rules).map((c) => c.context))].sort();
}

// The same rules as {context, integrationId} (integrationId null = any source). A requirement bound to an integration
// is met only by a report of that app: its check run or, for the gate App, its commit status (statusMeets).
export function requiredChecks(rules) {
  const out = new Map();
  for (const r of Array.isArray(rules) ? rules : []) {
    if (r?.type !== "required_status_checks") continue;
    for (const c of r.parameters?.required_status_checks ?? []) {
      if (!c?.context) continue;
      const integrationId = c.integration_id == null ? null : Number(c.integration_id);
      out.set(`${c.context}|${integrationId}`, { context: String(c.context), integrationId });
    }
  }
  return [...out.values()].sort((a, b) => a.context.localeCompare(b.context) || String(a.integrationId).localeCompare(String(b.integrationId)));
}

// GitHub also lets an app meet its bound requirement with a commit status. The rollup names a status's creator, the app's
// bot user, not the app, so only a known pair can be matched: the gate App, which publishes modelplan-gates as a status.
export const GATE_APP = Object.freeze({ integrationId: 6060975, botId: 364911924 });
// Whether a rollup node is a commit status that counts for the requirement. A bound requirement takes the gate App's own
// status only; any other or unreadable creator, and any other app, does not count.
export function statusMeets(node, { context, integrationId }) {
  if (node?.__typename !== "StatusContext" || node.context !== context) return false;
  return integrationId === null || (integrationId === GATE_APP.integrationId && node.creator?.databaseId === GATE_APP.botId);
}

const CHECK_OK = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
// contexts: statusCheckRollup.contexts.nodes of the head commit (StatusContext {context, state, creator} and CheckRun {name,
// status, conclusion, startedAt}). Every required context must be present and passing; the newest check run of a name
// decides, like GitHub. Returns null when green, else the first reason.
// required: names, or {context, integrationId} from requiredChecks.
export function requiredNotGreen(contexts, required) {
  if (!required.length) return "the main ruleset names no required check (unreadable?)";
  for (const req of required) {
    const name = typeof req === "string" ? req : req.context;
    const appId = typeof req === "string" ? null : req.integrationId ?? null;
    const statuses = (contexts ?? []).filter((c) => statusMeets(c, { context: name, integrationId: appId }));
    const runs = (contexts ?? []).filter((c) => c?.__typename === "CheckRun" && c.name === name && (appId === null || Number(c.checkSuite?.app?.databaseId) === appId))
      .sort((a, b) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? "")));
    if (!statuses.length && !runs.length) return `${name} has not reported at the head`;
    if (statuses.some((s) => s.state !== "SUCCESS")) return `${name} is ${statuses.find((s) => s.state !== "SUCCESS").state.toLowerCase()}`;
    if (runs.length && !(runs[0].status === "COMPLETED" && CHECK_OK.has(runs[0].conclusion))) return `${name} is ${String(runs[0].conclusion ?? runs[0].status).toLowerCase()}`;
  }
  return null;
}

// The app that GitHub Actions reports its check runs as.
const ACTIONS_APP = 15368;
// #2705: the required checks that a workflow run reports. The gate App publishes modelplan-gates as a commit status.
export const actionsChecks = (required) => required.map((r) => (typeof r === "string" ? { context: r, integrationId: null } : r))
  .filter(({ context, integrationId }) => context !== "modelplan-gates" && (integrationId ?? ACTIONS_APP) === ACTIONS_APP)
  .map(({ context }) => context);
// #2705: a queued run has no check run of its result job yet, so an older success of the same check still looks green
// (requiredNotGreen), while GitHub already expects the new one and refuses the submission. runs: every pull_request workflow
// run at the head. Returns null when every run that reports a required check has completed, else the reason to wait. A list
// that is not readable in full is a reason to wait, and so is one without any run of the workflow behind a check. The
// workflow of a required check that results.json does not name is unknown: any unfinished run may report it.
export const RUNS_UNREADABLE = "workflow runs at the head are unreadable";
export function unfinishedRun(runs, required, head) {
  const checks = actionsChecks(required);
  if (!checks.length) return null;
  if (!SHA.test(head) || !Array.isArray(runs) || runs.some((r) => r?.head_sha !== head || r.event !== "pull_request"
    || typeof r.path !== "string" || !r.path || typeof r.status !== "string" || !r.status)) return RUNS_UNREADABLE;
  for (const name of checks) {
    const path = Object.keys(resultNames).find((p) => resultNames[p] === name);
    const mine = path ? runs.filter((r) => r.path === path) : runs;
    if (!mine.length) return `no workflow run of ${name} is listed at the head`;
    const open = mine.find((r) => r.status !== "completed");
    if (open) return `a workflow run of ${name} is ${open.status} at the head`;
  }
  return null;
}

// Merge-queue removals since the head commit was made (a removal before it belonged to an older head). committedDate
// can only be earlier than the push, so a removal of the previous head may be counted: that holds, never arms.
// A removal that names the head it removed (beforeCommit) counts only for that exact head; one that does not name it
// falls back to the date rule.
// #2598: merge-gates-probe.yml (job invalidate) dequeues a PR that gets a landing blocker, becomes a draft or is closed. GitHub
// records every dequeue request as "manual"; only the actor tells that job, which uses the workflow token, from a person. Such
// a removal says nothing about the head: the blocker itself holds the PR while it is there. Any other or unreadable actor
// counts as a person.
export const WORKFLOW_BOT_ID = 41898282;
export const withdrawnByGate = (r) => r?.reason === "manual" && r.actor?.__typename === "Bot" && r.actor.databaseId === WORKFLOW_BOT_ID;
const byTime = (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt);
export function removalsAt(removals, headCommittedAt, head) {
  const since = Date.parse(headCommittedAt ?? "");
  const belongs = (r) => (r.beforeCommit?.oid ? !!head && r.beforeCommit.oid === head : !(Date.parse(r.createdAt) < since));
  return (removals ?? []).filter((r) => r && r.reason !== "merged" && !withdrawnByGate(r) && belongs(r)).sort(byTime);
}

// When a PR used up its automatic submissions of a day: the time of the next one, else null. Every submission that did not
// merge ended in a removal, whatever its head, so the removals count the submissions.
export function macLimitUntil(removals, now) {
  const recent = (removals ?? []).filter((r) => r && r.reason !== "merged" && Date.parse(r.createdAt) + MAC_WINDOW_MS > now).sort(byTime);
  return recent.length < MAC_SUBMISSIONS ? null
    : Math.max(Date.parse(recent.at(-MAC_SUBMISSIONS).createdAt) + MAC_WINDOW_MS, Date.parse(recent.at(-1).createdAt) + RETRY_AFTER_MS);
}

export function queueHold(removals, headCommittedAt, now, force = false, head = null) {
  if (force) return null;
  const safe = (v) => (/^[a-z_]+$/.test(String(v)) ? String(v) : "unknown");
  const mine = removalsAt(removals, headCommittedAt, head);
  if (!mine.length) return null;
  if (mine.some((r) => r.reason === "manual")) return "removed from the merge queue by hand at this head (new head or dispatch with force)";
  const missed = (r) => r.reason === "failed_checks" && r.onlyMacMissing === true;
  const others = mine.filter((r) => !missed(r));
  if (others.some(r => r.reason === "failed_checks")) return "merge queue checks failed at this head (new head or dispatch with force)";
  if (others.length > MAX_QUEUE_FAILURES) return `removed from the merge queue ${others.length} times at this head (new head or dispatch with force)`;
  const wait = Date.parse(mine.at(-1).createdAt) + RETRY_AFTER_MS - now;
  if (others.length < mine.length) {
    const until = macLimitUntil(removals, now);
    if (until !== null) return `no hosted Mac, ${MAC_SUBMISSIONS} submissions in 24 hours, next try after ${new Date(until).toISOString()}`;
    if (!(wait <= 0)) return `no hosted Mac in the merge queue, next try in ${Math.ceil(wait / 60000)} min`;
    return null;
  }
  if (wait > 0) return `removed from the merge queue (${safe(mine.at(-1).reason)}); one retry in ${Math.ceil(wait / 60000)} min`;
  return null;
}

// Queue-unblock and pipeline precede P0/P1; P2/P3 may fill otherwise free places.
export function priority(pr) {
  const labels = (pr.labels?.nodes ?? []).map(l => l?.name);
  if (labels.includes("queue-unblock")) return -2;
  if (labels.includes("pipeline") || labels.includes("fix-main")) return -1;
  return Math.min(4, ...labels.map(l => /^priority:P[0-3]$/.test(l) ? Number(l.at(-1)) : 4));
}

export function releaseFrozen(raw) {
  return !['', 'off', 'false'].includes(String(raw ?? ''));
}

// Whose PR may be submitted as the owner. mirrorHead (#3183, shadow.mjs admittedMirrorHead): the exact head at which the merge
// gate's own data-sync admission holds, read live; it says nothing about any other head.
export const ownPr = (pr) => pr.author?.login === TRUSTED.login && Number(pr.author?.databaseId) === TRUSTED.id;
export const trustedPr = (pr, { repo, mirrorHead }) => !pr.isCrossRepository && pr.headRepository?.nameWithOwner === repo
  && (ownPr(pr) || (SHA.test(mirrorHead ?? "") && mirrorHead === pr.headRefOid));

// pr: one GraphQL pullRequest node (see arm.mjs fields). Returns {action: "arm" | "disarm" | "none", why}.
export function decide(pr, { sw, required, now = Date.now(), force = false, repo, releaseFreeze, higherWaiting, mirrorHead = null }) {
  const none = (why) => ({ action: "none", why });
  if (!inScope(sw, pr.number)) return none(`outside ${SWITCH}=${sw.mode}`);
  if (pr.state !== "OPEN") return none(`PR is ${String(pr.state).toLowerCase()}`);
  if (pr.isInMergeQueue) return none("in the merge queue");
  const armed = !!pr.autoMergeRequest;
  const head = String(pr.headRefOid ?? "");
  if (pr.baseRefName !== "main") return none(`base is ${pr.baseRefName}`);
  // Never arm a stranger's or a fork's PR as the owner: its merge_group would then pass the trusted-mac actor rule.
  if (!trustedPr(pr, { repo, mirrorHead })) return none("not a trusted same-repository PR");
  if (releaseFreeze !== false) return armed ? { action: "disarm", why: "armed but freeze" } : none("freeze");
  const labels = prLabels(pr);
  const commit = pr.commits?.nodes?.[0]?.commit;
  // Reasons that withdraw an existing arm: the PR is held, a draft, or its current head is not approved and green
  // (after a push the new head has no passing gate yet, so this is "disarm on push").
  let notReady = null;
  if (pr.isDraft) notReady = "draft";
  else if (labels.includes(HOLD_LABEL)) notReady = `label ${HOLD_LABEL}`;
  else if (!SHA.test(head) || commit?.oid !== head) notReady = "head unreadable";
  else if (pr.reviewDecision === "CHANGES_REQUESTED" || pr.reviewDecision === "REVIEW_REQUIRED") notReady = `review decision ${pr.reviewDecision.toLowerCase()}`;
  else if (pr.statusRollupIncomplete) return none("incomplete status rollup evidence");
  else notReady = requiredNotGreen(commit?.statusCheckRollup?.contexts?.nodes, required);
  const rank = priority(pr);
  if (!notReady && rank > 3) notReady = "priority-unset";
  if (!notReady && rank >= 2 && rank <= 3) {
    if (pr.mergeStateStatus !== "CLEAN") notReady = "not clean";
    else if (higherWaiting !== false) notReady = "waits-for-higher-priority";
  }
  if (notReady) return armed ? { action: "disarm", why: `armed but ${notReady}` } : none(notReady);
  if (pr.queueRemovalIncomplete && !force) return none("incomplete queue removal evidence");
  const held = queueHold(pr.timelineItems?.nodes, commit?.committedDate, now, force, head);
  // macRetry (mac-retry.mjs): this head waits for a hosted Mac. Its hold ends with time or with the queue, which no readiness
  // mark shows, so it is marked like a missing gate evaluation: async.mjs keeps no evidence of such a refusal.
  const retry = force ? null : pr.macRetry;
  const why = held ?? retry?.waits;
  if (why) return { action: armed ? "disarm" : "none", why, ...(retry ? { awaitsGate: true } : {}) };
  if (armed) return none(`already armed by ${pr.autoMergeRequest.enabledBy?.login ?? "someone"}`);
  if (pr.mergeable === "CONFLICTING") return none("merge conflict with main");
  return { action: "arm", why: `approved and green at ${head.slice(0, 12)}` };
}
