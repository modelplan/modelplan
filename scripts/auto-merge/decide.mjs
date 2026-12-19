// SPDX-License-Identifier: MIT
// WP5 (process review 2026-12-03, final spec 2.2): an approved, green PR is armed for GitHub's native auto-merge as the
// author account, so the merge queue takes it without the coordinator. Pure decisions only; arm.mjs does the reads and
// the GraphQL mutations.
//
// This file never re-decides eligibility (spec 8.5). "Approved and green" is what GitHub already reports at the PR head:
// every context the main ruleset requires (today the modelplan-gates status, which carries the exact-head VERDICT rule)
// passes at the current head, and the review decision is not REVIEW_REQUIRED or CHANGES_REQUESTED (native approvals,
// once the ruleset asks for them). The queue then tests the combined commit; nothing here can make main red.
//
// Invariant: a PR is armed only while its CURRENT head is approved and green, it is a trusted same-repository PR into
// main (the merge_group actor becomes the arming account, and trusted-mac.yml admits owner-Mac jobs for that actor
// only), and it is not held. When the head moves (a push) or the PR is held, an arm is withdrawn.
import { TRUSTED } from "../merge-gates/rules.mjs";

export const SWITCH = "AUTO_MERGE_ON_APPROVAL";
export const HOLD_LABEL = "hold";
// A head the queue removed for failing checks is re-armed once, after this wait (one retry, like a rerun of a failed
// job); a second removal at the same head, or a manual removal, holds it until a new head or a dispatch with force.
export const RETRY_AFTER_MS = 20 * 60 * 1000;
export const MAX_QUEUE_FAILURES = 1;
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

// GET /repos/{repo}/rules/branches/main -> the contexts the active rulesets require. Empty means unknown: never arm.
export function requiredContexts(rules) {
  return [...new Set(requiredChecks(rules).map((c) => c.context))].sort();
}

// The same rules as {context, integrationId} (integrationId null = any source). A requirement bound to an integration
// is met only by a check run of that app: a commit status or another app's run of the same name does not count.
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

const CHECK_OK = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
// contexts: statusCheckRollup.contexts.nodes of the head commit (StatusContext {context, state} and CheckRun {name,
// status, conclusion, startedAt}). Every required context must be present and passing; the newest check run of a name
// decides, like GitHub. Returns null when green, else the first reason.
// required: names, or {context, integrationId} from requiredChecks.
export function requiredNotGreen(contexts, required) {
  if (!required.length) return "the main ruleset names no required check (unreadable?)";
  for (const req of required) {
    const name = typeof req === "string" ? req : req.context;
    const appId = typeof req === "string" ? null : req.integrationId ?? null;
    const statuses = appId === null ? (contexts ?? []).filter((c) => c?.__typename === "StatusContext" && c.context === name) : [];
    const runs = (contexts ?? []).filter((c) => c?.__typename === "CheckRun" && c.name === name && (appId === null || Number(c.checkSuite?.app?.databaseId) === appId))
      .sort((a, b) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? "")));
    if (!statuses.length && !runs.length) return `${name} has not reported at the head`;
    if (statuses.some((s) => s.state !== "SUCCESS")) return `${name} is ${statuses.find((s) => s.state !== "SUCCESS").state.toLowerCase()}`;
    if (runs.length && !(runs[0].status === "COMPLETED" && CHECK_OK.has(runs[0].conclusion))) return `${name} is ${String(runs[0].conclusion ?? runs[0].status).toLowerCase()}`;
  }
  return null;
}

// Merge-queue removals since the head commit was made (a removal before it belonged to an older head). committedDate
// can only be earlier than the push, so a removal of the previous head may be counted: that holds, never arms.
// A removal that names the head it removed (beforeCommit) counts only for that exact head; one that does not name it
// falls back to the date rule.
export function queueHold(removals, headCommittedAt, now, force = false, head = null) {
  if (force) return null;
  const since = Date.parse(headCommittedAt ?? "");
  const safe = (v) => (/^[a-z_]+$/.test(String(v)) ? String(v) : "unknown");
  const belongs = (r) => (r.beforeCommit?.oid ? !!head && r.beforeCommit.oid === head : !(Date.parse(r.createdAt) < since));
  const mine = (removals ?? []).filter((r) => r && r.reason !== "merged" && belongs(r))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  if (!mine.length) return null;
  if (mine.some((r) => r.reason === "manual")) return "removed from the merge queue by hand at this head (new head or dispatch with force)";
  if (mine.length > MAX_QUEUE_FAILURES) return `removed from the merge queue ${mine.length} times at this head (new head or dispatch with force)`;
  const wait = Date.parse(mine.at(-1).createdAt) + RETRY_AFTER_MS - now;
  if (wait > 0) return `removed from the merge queue (${safe(mine.at(-1).reason)}); one retry in ${Math.ceil(wait / 60000)} min`;
  return null;
}

// pr: one GraphQL pullRequest node (see arm.mjs QUERY). Returns {action: "arm" | "disarm" | "none", why}.
export function decide(pr, { sw, required, now = Date.now(), force = false, repo }) {
  const none = (why) => ({ action: "none", why });
  if (!inScope(sw, pr.number)) return none(`outside ${SWITCH}=${sw.mode}`);
  if (pr.state !== "OPEN") return none(`PR is ${String(pr.state).toLowerCase()}`);
  if (pr.isInMergeQueue) return none("in the merge queue");
  const armed = !!pr.autoMergeRequest;
  const head = String(pr.headRefOid ?? "");
  const author = pr.author ?? {};
  // Never arm a stranger's or a fork's PR as the owner: its merge_group would then pass the trusted-mac actor rule.
  const trusted = author.login === TRUSTED.login && Number(author.databaseId) === TRUSTED.id
    && !pr.isCrossRepository && pr.headRepository?.nameWithOwner === repo;
  if (pr.baseRefName !== "main") return none(`base is ${pr.baseRefName}`);
  if (!trusted) return none("not a trusted same-repository PR");
  const labels = (pr.labels?.nodes ?? []).map((l) => l?.name);
  const commit = pr.commits?.nodes?.[0]?.commit;
  // Reasons that withdraw an existing arm: the PR is held, a draft, or its current head is not approved and green
  // (after a push the new head has no passing gate yet, so this is "disarm on push").
  let notReady = null;
  if (pr.isDraft) notReady = "draft";
  else if (labels.includes(HOLD_LABEL)) notReady = `label ${HOLD_LABEL}`;
  else if (!SHA.test(head) || commit?.oid !== head) notReady = "head unreadable";
  else if (pr.reviewDecision === "CHANGES_REQUESTED" || pr.reviewDecision === "REVIEW_REQUIRED") notReady = `review decision ${pr.reviewDecision.toLowerCase()}`;
  else notReady = requiredNotGreen(commit?.statusCheckRollup?.contexts?.nodes, required);
  if (notReady) return armed ? { action: "disarm", why: `armed but ${notReady}` } : none(notReady);
  if (armed) return none(`already armed by ${pr.autoMergeRequest.enabledBy?.login ?? "someone"}`);
  if (pr.mergeable === "CONFLICTING") return none("merge conflict with main");
  const held = queueHold(pr.timelineItems?.nodes, commit?.committedDate, now, force, head);
  if (held) return none(held);
  return { action: "arm", why: `approved and green at ${head.slice(0, 12)}` };
}

const labels = pr => (pr.labels?.nodes ?? []).map(l => l.name);
export const fix = pr => labels(pr).includes('queue-unblock');
export const priority = pr => fix(pr) ? -1 : Math.min(4, ...labels(pr).map(l => /^priority:P[0-3]$/.test(l) ? Number(l.at(-1)) : 4));
const safe = v => String(v ?? '').replace(/[^\w .,:/@#=()\[\]-]/g, '?').slice(0, 200);
const gateGreen = statuses => {
  // REST status history is newest first. Never fall back to an older success or to another publisher.
  const gate = statuses?.find(s => s.context === 'modelplan-gates');
  return gate?.state === 'success' && gate.creator?.login === 'modelplan-gates[bot]' && gate.creator?.id === 364911924;
};

export function repeatedFailure(failures, head) {
  const seen = new Map();
  for (const f of failures ?? []) {
    if (f.head !== head || !SHA.test(f.group) || !f.workflow || !f.job || !f.step) continue;
    const key = JSON.stringify([f.workflow, f.job, f.step]);
    const groups = seen.get(key) ?? new Set();
    groups.add(f.group);
    if (groups.size >= 2) return { workflow: safe(f.workflow), job: safe(f.job), step: safe(f.step), groups: [...groups] };
    seen.set(key, groups);
  }
  return null;
}

export function admission(pr, ctx) {
  // Reuse the legacy readiness and trust decision with the scope enabled for observation only.
  const base = decide({ ...pr, isInMergeQueue: false, autoMergeRequest: null }, { ...ctx, sw: parseSwitch('on') });
  const trusted = pr.state === 'OPEN' && pr.baseRefName === 'main' && !pr.isCrossRepository && pr.headRepository?.nameWithOwner === ctx.repo
    && pr.author?.login === TRUSTED.login && Number(pr.author?.databaseId) === TRUSTED.id;
  const block = (why, extra = {}) => ({ action: trusted && pr.autoMergeRequest && !pr.isInMergeQueue ? 'disarm' : 'none', why, ...extra });
  // The legacy function also checks identity, head, review, conflict, hold and required rules.
  // Never propose withdrawal for an untrusted PR or an already queued entry.
  const existing = decide(pr, { ...ctx, sw: parseSwitch('on') });
  const failure = repeatedFailure(ctx.failures, pr.headRefOid);
  if (failure && trusted) return block('repeated queue failure; changed head required', { failure });
  if (base.action !== 'arm') return existing.action === 'disarm' ? existing : block(base.why);
  if (!gateGreen(ctx.statuses)) return block('modelplan-gates missing trusted success');
  if (ctx.releaseFreeze !== false) return block('release freeze or unknown freeze state');
  if (labels(pr).includes('overlap')) return block('overlap label');
  if (ctx.mainRed !== false && !fix(pr)) return block('main red or unknown main state');
  if (ctx.fixFirst !== false && !fix(pr)) return block('queue-unblock first');
  if (ctx.higherPriority !== false) return block('higher priority eligible head first');
  return base;
}

export function asyncDecision(pr, ctx) {
  const none = why => ({ action: "none", why });
  if (pr.state !== "OPEN") return none("PR is closed");
  if (pr.stack || pr.stackEntry) return none("stacked PR waits for #2304");
  if (pr.stack !== null || pr.stackEntry !== null) return none("GitHub stack membership unavailable");
  const trusted = pr.baseRefName === "main" && pr.author?.login === TRUSTED.login
    && Number(pr.author?.databaseId) === TRUSTED.id && !pr.isCrossRepository && pr.headRepository?.nameWithOwner === ctx.repo;
  if (trusted && pr.isInMergeQueue && pr.mergeQueueEntry?.enqueuer?.login === TRUSTED.login
      && Number(pr.mergeQueueEntry.enqueuer.databaseId) === TRUSTED.id
      && SHA.test(pr.headRefOid) && SHA.test(pr.mergeQueueEntry.headCommit?.oid)
      && pr.mergeQueueEntry.headCommit.oid !== pr.headRefOid) {
    return { action: "dequeue", why: "queued head changed" };
  }
  if (pr.isInMergeQueue) return none("in the merge queue");
  const decision = admission(pr, ctx);
  // A legacy arm must be drained before async takes ownership of this PR.
  if (decision.action === "arm" && pr.autoMergeRequest) return none("legacy auto-merge already active");
  return decision;
}
