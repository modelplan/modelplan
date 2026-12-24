// SPDX-License-Identifier: MIT
// Request-budget helpers for the merge-queue gate (pure, unit-tested in scripts/tests/merge-gates-budget.test.mjs).
// The installation token of a workflow gets about 1,000 REST requests per hour and repository; a gate that fails on
// "API rate limit exceeded" leaves the merge-queue head with a stale pending status, so the evaluator (a) spends
// fewer requests, (b) names a rate limit clearly, and (c) a scheduled sweep re-evaluates live queue heads.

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

// #2425: GitHub keeps more than one hourly budget for a token, each with its own reset, and GET /rate_limit names only one of
// them. Measured 2026-12-23: it still said 2,876 left while Actions, status and queue-ref reads were refused with 0 left. So the
// client notes what the headers of its own answers say, and the lowest budget whose hour still runs is the one that counts.
export function noteBudget(budgets, headers) {
  const [remaining, reset, limit] = ["remaining", "reset", "limit"].map((name) => {
    const value = headers?.get?.(`x-ratelimit-${name}`);
    return value == null || value === "" ? NaN : Number(value);
  });
  if (headers?.get?.("x-ratelimit-resource") !== "core" || !Number.isFinite(remaining) || !Number.isFinite(reset)) return;
  // Answers can arrive out of order; within one hour the lower number is the later one.
  const known = budgets.get(reset);
  if (!known || remaining < known.remaining) budgets.set(reset, { remaining, reset, limit });
}
export function lowestBudget(reported, budgets, nowMs = Date.now()) {
  if (!Number.isFinite(reported?.remaining)) return reported;
  return [...budgets.values()].filter(({ reset }) => reset * 1000 > nowMs).reduce((low, b) => (b.remaining < low.remaining ? b : low), reported);
}

// Only a short wait is worth holding the job for (the job has a 5 minute timeout); a longer one fails clearly.
export const MAX_WAIT_SECONDS = 45;
export const shouldWait = (seconds) => seconds != null && seconds <= MAX_WAIT_SECONDS;

// Paths whose response never changes for the same URL: a commit by full sha, a file at a full sha, a check run's annotations.
export const IMMUTABLE_GET = /^\/(commits\/[0-9a-f]{40}|contents\/[^?]+\?ref=[0-9a-f]{40}|check-runs\/\d+\/annotations)$/;
export const isImmutable = (path) => IMMUTABLE_GET.test(path);

// The previous status may predate a throttled evaluation. Rotate through the
// live SHAs in bounded batches without using that status to decide eligibility.
// The head group (#2652) takes one of the places every time; the others rotate through the rest.
export function sweepTargets(refs, max = 3, tick = 0, head = undefined) {
  const out = [...new Set(refs.map((r) => r?.object?.sha).filter(Boolean))].filter((sha) => sha !== head);
  const places = head ? max - 1 : max;
  const k = out.length ? (tick * places) % out.length : 0;
  return [...(head ? [head] : []), ...[...out.slice(k), ...out.slice(0, k)].slice(0, places)];
}
export const SWEEP_TICK_MS = 600_000;
// Ordinary evaluations stop below this many remaining requests, so a sweep (needs SWEEP_MIN_REMAINING) always has room.
export const EVENT_RESERVE = 200;

// Event runs can reuse a completed evaluation only while its evidence still matches.
// The schedule and explicit dispatches always retry, including budget-deferred heads.
export const EVENT_COALESCE_MS = 5 * 60_000;
export function withinEventWindow(name, at, now = Date.now()) {
  return (name === "workflow_run" || name === "issue_comment") && Number.isFinite(at)
    && now >= at && now - at < EVENT_COALESCE_MS;
}

// Completed evaluations keep their saved order. Rotate equal times once per API budget window
// so that runs missing the cache can make progress past the same few PRs after each reset.
export function orderPrBatch(pulls, last, now = Date.now()) {
  const byNumber = [...pulls].sort((a, b) => a.number - b.number);
  const offset = byNumber.length ? Math.floor(now / 3_600_000) % byNumber.length : 0;
  const time = (pr) => last[pr.head.sha] ?? 0;
  return [...byNumber.slice(offset), ...byNumber.slice(0, offset)].sort((a, b) => time(a) - time(b));
}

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

// #2652: the fixed limits for evaluating the head merge group inside a run queued for something else. Measured 2026-12-21/22:
// a group of one PR on main, the usual head group, took 60-94 requests and 13-34 s with its settling read; a full PR batch
// took up to 502 requests and 242 s of its 12 minutes. Reads stop at 150 requests or 60 s. A publication that began before
// that may finish, up to 180 requests and 75 s in all.
export const SERVE_LIMITS = { requests: 150, ms: 60_000, publishRequests: 30, publishMs: 15_000, writeMs: 3_000, writesMs: 10_000 };
// What the run's own work keeps: the largest measured batch, rounded up, above the reserve of the queue sweep.
export const OWN_WORK_RESERVE = 550;
export const SERVE_MIN_REMAINING = EVENT_RESERVE + OWN_WORK_RESERVE + SERVE_LIMITS.requests + SERVE_LIMITS.publishRequests;
// Serving starts only this early in a step, so that it also ends within the 5 minutes of a targeted group run.
export const SERVE_START_MS = 120_000;

// A client guard (github.mjs) with these limits. A commit status write can be the withdrawal of a green, so it is not refused
// by the read limits; it has its own allowance on top, 3 s for one attempt and 10 s for all of them, so serving ends within
// 85 s whatever GitHub does. Once a limit is reached the evaluation may rest on refused reads, so publish() refuses a success.
// Any other result may still be written then, in the allowance of the status writes (#2723); publish() returns true for it.
export function serveBudget(limits = SERVE_LIMITS, clock = Date.now) {
  const start = clock();
  let used = 0, publishing = false, refused = false, closed = false, written = 0, writing = null;
  const open = new Set(), reads = new Set();
  const left = () => limits.ms + (publishing ? limits.publishMs : 0) - (clock() - start);
  const statusWrite = (method, path) => method === "POST" && path.startsWith("/statuses/");
  const refuse = (why) => { refused = true; throw new Error(`head group limit reached: ${why}`); };
  return {
    before(method, path) {
      if (statusWrite(method, path)) {
        const ms = Math.min(limits.writeMs, limits.writesMs - written);
        if (ms <= 0) refuse(`${limits.writesMs} ms of status writes`);
        used++;
        writing = clock();
        return AbortSignal.timeout(ms);
      }
      if (closed) refuse("closed");
      if (left() <= 0) refuse(`${limits.ms} ms`);
      if (used >= limits.requests + (publishing ? limits.publishRequests : 0)) refuse(`${limits.requests} requests`);
      used++;
      const read = new AbortController();
      reads.add(read);
      setTimeout(() => read.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")), left()).unref();
      return read.signal;
    },
    // A request that has started, with its retries; close() waits for it.
    track(request) {
      open.add(request);
      const ended = () => open.delete(request);
      request.then(ended, ended);
    },
    // The status write that before() admitted has ended, answered or not.
    after(method, path) {
      if (writing === null || !statusWrite(method, path)) return;
      written += clock() - writing;
      writing = null;
    },
    mayWait(method, path, ms) {
      if (!closed && ms < left()) return true;
      refused = true;
      return false;
    },
    gitTimeout: () => (closed ? 1 : Math.max(1, Math.ceil(left()))),
    evaluate() { publishing = false; },
    // A timer can fire a moment before the clock agrees.
    publish(state = "success") {
      const late = refused || left() <= 50;
      if (late && state === "success") refuse("not published");
      if (late) refused = true; // What rests on a late result is not complete, although a moment may be left.
      else publishing = true;
      return late;
    },
    // Cancels the outstanding reads and waits until they, and the code that awaited them, have ended.
    async close() {
      closed = true;
      for (const read of reads) read.abort();
      do {
        await Promise.allSettled(open);
        await new Promise((ok) => setImmediate(ok));
      } while (open.size);
    },
    get used() { return used; },
    get refused() { return refused; },
    // Nothing was cut short: git gives up without a refusal when the time is over.
    get complete() { return !refused && left() > 0; },
  };
}

// The wake note names what to retry after the budget reset: the PR batch or a targeted group evaluation.
const WAKE = /wake-after=(\S+) wake=([^\s\]]*)(?: hop=(\d))?/;
export const RATE_WAKE_NOTICE = "merge-gates: GitHub API rate limit exceeded.";
export const QUEUE_WAKE_NOTICE = "merge-gates: queue recovery interrupted.";
export const PR_HANDOFF_NOTICE = "merge-gates: queue recovery complete; PR batch deferred.";
export const validRecovery = (value) => typeof value === "string" && /^(?:start|[0-9a-f]{40}(?:\.[0-9a-f]{40}){0,999})$/.test(value);
export const recoveryOrder = (shas) => [...shas].slice(0, 1000).join(".") || "start";
// Wake chain depth of a dispatch (its `wake` input); the wake stops after WAKE_MAX_HOPS, so a persistent limit never loops.
export const WAKE_MAX_HOPS = 3;
export const wakeHop = (name, ev) => (name === "workflow_dispatch" && /^[0-9]$/.test(String(ev?.inputs?.wake ?? "")) ? Number(ev.inputs.wake) : 0);
export function wakeNote(resetAt, targets, hop = 0) {
  return `wake-after=${resetAt || "unknown"} wake=${targets.map((t) => (t.recovery ? `recovery:${t.recovery}` : t.batch ? "batch" : t.group_sha ? `group_sha:${t.group_sha}` : t.queue_head ? `queue_head:${t.queue_head}` : t.sha ? `sha:${t.sha}` : `pr:${t.pr}`)).join(",")} hop=${hop}`;
}
// Parse a bounded wake from a gate job annotation, including an interrupted sweep's order.
export function parseWakeNote(text) {
  const m = WAKE.exec(String(text ?? ""));
  if (!m) return null;
  const targets = [];
  for (const part of m[2].split(",")) {
    const [kind, v] = part.split(":");
    if (part === "batch") targets.push({ batch: true });
    else if (kind === "recovery" && validRecovery(v)) targets.push({ recovery: v });
    else if (kind === "group_sha" && /^[0-9a-f]{40}$/.test(v ?? "")) targets.push({ group_sha: v });
    else if (kind === "queue_head" && /^[0-9a-f]{40}$/.test(v ?? "")) targets.push({ queue_head: v });
    else if (kind === "sha" && /^[0-9a-f]{40}$/.test(v ?? "")) targets.push({ sha: v });
    else if (kind === "pr" && /^[1-9][0-9]*$/.test(v ?? "")) targets.push({ pr: v });
  }
  if (!targets.length) return null;
  const t = Date.parse(m[1]);
  return { after: Number.isFinite(t) ? t : null, targets: targets.slice(0, 10), hop: Number(m[3] ?? 0) };
}
