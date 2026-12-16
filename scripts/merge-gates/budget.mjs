// SPDX-License-Identifier: MIT
// Request-budget helpers for the merge-queue gate (pure, unit-tested in scripts/tests/merge-gates-budget.test.mjs).
// The installation token of a workflow gets about 1,000 REST requests per hour and repository; a gate that fails on
// "API rate limit exceeded" leaves the merge-queue head with a stale pending status, so the evaluator (a) spends
// fewer requests, (b) names a rate limit clearly, and (c) a scheduled sweep re-evaluates queue heads still pending.

export class RateLimitError extends Error {
  constructor(message, resetAt) { super(message); this.name = "RateLimitError"; this.resetAt = resetAt; }
}

// A GitHub primary or secondary rate-limit answer: HTTP 429, or 403 with no budget left / Retry-After / a rate-limit body.
export function isRateLimit(status, headers, text = "") {
  if (status === 429) return true;
  if (status !== 403) return false;
  return headers.get?.("x-ratelimit-remaining") === "0" || headers.get?.("retry-after") != null || /rate limit/i.test(text);
}

// Seconds (>= 0) until the budget is back, from Retry-After or x-ratelimit-reset (epoch seconds); null when unknown.
export function resetSeconds(headers, nowMs = Date.now()) {
  const after = Number(headers.get?.("retry-after"));
  if (Number.isFinite(after) && headers.get("retry-after") != null) return Math.max(0, after);
  if (headers.get?.("x-ratelimit-remaining") !== "0") return null; // a secondary throttle without Retry-After: the primary reset says nothing
  const reset = Number(headers.get?.("x-ratelimit-reset"));
  if (Number.isFinite(reset) && headers.get("x-ratelimit-reset") != null) return Math.max(0, reset - nowMs / 1000);
  return null;
}

// Only a short wait is worth holding the job for (the job has a 5 minute timeout); a longer one fails clearly.
export const MAX_WAIT_SECONDS = 45;
export const shouldWait = (seconds) => seconds != null && seconds <= MAX_WAIT_SECONDS;

// Paths whose response never changes for the same URL: a commit by full sha, a file at a full sha, a check run's annotations.
export const IMMUTABLE_GET = /^\/(commits\/[0-9a-f]{40}|contents\/[^?]+\?ref=[0-9a-f]{40}|check-runs\/\d+\/annotations)$/;
export const isImmutable = (path) => IMMUTABLE_GET.test(path);

// Which merge-queue heads the scheduled sweep re-evaluates: those whose modelplan-gates status is missing or pending.
// refs: [{object:{sha}}]; statusOf(sha): the head's context state or undefined. At most `max` per sweep, oldest listed first.
export function sweepTargets(refs, statusOf, max = 3, tick = 0) {
  const seen = new Set();
  const out = [];
  for (const r of refs) {
    const sha = r?.object?.sha;
    if (!sha || seen.has(sha)) continue;
    seen.add(sha);
    const state = statusOf(sha);
    if (state === undefined || state === "pending") out.push(sha);
  }
  // Rotate the start by the tick so heads past the cap are visited within ceil(n / max) sweeps, not starved by a pending prefix.
  const k = out.length ? tick % out.length : 0;
  return [...out.slice(k), ...out.slice(0, k)].slice(0, max);
}
export const SWEEP_TICK_MS = 600_000;
// Ordinary evaluations stop below this many remaining requests, so a sweep (needs SWEEP_MIN_REMAINING) always has room.
export const EVENT_RESERVE = 200;

// A sweep with less than this many requests left would only add to the starvation; it skips and the next one retries.
export const SWEEP_MIN_REMAINING = 150;

// A repeated read of one PR inside one evaluator process is reused for this long (a group and the groups stacked on it
// read the same PRs). Evidence that changes later has its own event.
export const PR_REUSE_MS = 60_000;
// A settling (fresh) read bypasses the cache and drops the entry, so it never seeds a reading a later group could reuse.
export function readPr(cache, key, now, fresh, load, ttl = PR_REUSE_MS) {
  if (fresh) { cache.delete(key); return load(); }
  return reuse(cache, key, now, load, ttl);
}
export function reuse(cache, key, now, load, ttl = PR_REUSE_MS) {
  const hit = cache.get(key);
  if (hit && now - hit.at <= ttl) return hit.value;
  const value = load();
  cache.set(key, { at: now, value });
  return value;
}

// A rate-limited event evaluation loses its event: nothing else re-evaluates a group whose last required workflow already finished, and the
// scheduled sweep depends on GitHub firing a cron (it never did for this workflow). So the evaluator names what it was asked to evaluate and when
// the budget is back, in its failure annotation, and merge-gates-wake.yml re-dispatches exactly that after the reset.
// Targets of one event: [{ group_sha } | { queue_head } | { sha } | { pr }]. Only evaluations that post a status have one; a probe, a sweep and a skipped event have none.
export function wakeTargets(name, ev) {
  const out = [];
  const add = (t) => { if (!out.some((o) => o.pr === t.pr && o.group_sha === t.group_sha && o.queue_head === t.queue_head && o.sha === t.sha)) out.push(t); };
  const pr = (n) => { if (Number.isInteger(Number(n)) && Number(n) > 0) add({ pr: String(Number(n)) }); };
  if (name === "issue_comment") { if (ev?.issue?.pull_request) pr(ev.issue.number); }
  else if (name === "workflow_dispatch") {
    if (String(ev?.inputs?.runner_probe) === "true") return out;
    if (/^[0-9a-f]{40}$/.test(ev?.inputs?.group_sha ?? "")) add({ group_sha: ev.inputs.group_sha });
    else if (/^[0-9a-f]{40}$/.test(ev?.inputs?.queue_head ?? "")) add({ queue_head: ev.inputs.queue_head });
    else if (/^[0-9a-f]{40}$/.test(ev?.inputs?.sha ?? "")) add({ sha: ev.inputs.sha });
    else if (ev?.inputs?.pr) pr(ev.inputs.pr);
  } else if (name === "workflow_run") {
    const wr = ev?.workflow_run ?? {};
    if (wr.event === "merge_group") { if (String(wr.head_branch).startsWith("gh-readonly-queue/main/") && /^[0-9a-f]{40}$/.test(wr.head_sha ?? "")) add({ group_sha: wr.head_sha }); }
    else if (wr.event === "pull_request" || wr.event === "pull_request_review") {
      for (const p of wr.pull_requests ?? []) pr(p.number);
      // An empty list is resolved from the commit (evaluate.mjs fromRun); a limit before that lookup retries by commit.
      if (!out.length && /^[0-9a-f]{40}$/.test(wr.head_sha ?? "")) add({ sha: wr.head_sha });
    }
    else if (wr.event === "workflow_dispatch") { const m = /^desktop PR GUI #(\d+) @ /.exec(wr.display_title ?? ""); if (m) pr(m[1]); }
  }
  return out;
}
const WAKE = /wake-after=(\S+) wake=([^\s\]]*)(?: hop=(\d))?/;
// Wake chain depth of a dispatch (its `wake` input); the wake stops after WAKE_MAX_HOPS, so a persistent limit never loops.
export const WAKE_MAX_HOPS = 3;
export const wakeHop = (name, ev) => (name === "workflow_dispatch" && /^[0-9]$/.test(String(ev?.inputs?.wake ?? "")) ? Number(ev.inputs.wake) : 0);
export function wakeNote(resetAt, targets, hop = 0) {
  return `wake-after=${resetAt || "unknown"} wake=${targets.map((t) => (t.group_sha ? `group_sha:${t.group_sha}` : t.queue_head ? `queue_head:${t.queue_head}` : t.sha ? `sha:${t.sha}` : `pr:${t.pr}`)).join(",")} hop=${hop}`;
}
// The note back out of annotation text: { after: ms epoch or null, targets: [{ group_sha } | { queue_head } | { sha } | { pr }] }, or null when there is none.
export function parseWakeNote(text) {
  const m = WAKE.exec(String(text ?? ""));
  if (!m) return null;
  const targets = [];
  for (const part of m[2].split(",")) {
    const [kind, v] = part.split(":");
    if (kind === "group_sha" && /^[0-9a-f]{40}$/.test(v ?? "")) targets.push({ group_sha: v });
    else if (kind === "queue_head" && /^[0-9a-f]{40}$/.test(v ?? "")) targets.push({ queue_head: v });
    else if (kind === "sha" && /^[0-9a-f]{40}$/.test(v ?? "")) targets.push({ sha: v });
    else if (kind === "pr" && /^[1-9][0-9]*$/.test(v ?? "")) targets.push({ pr: v });
  }
  if (!targets.length) return null;
  const t = Date.parse(m[1]);
  return { after: Number.isFinite(t) ? t : null, targets: targets.slice(0, 10), hop: Number(m[3] ?? 0) };
}
