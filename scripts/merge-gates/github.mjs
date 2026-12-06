// SPDX-License-Identifier: MIT
// Minimal GitHub REST client for the merge-queue gate (built-in fetch, no dependencies).
import { RateLimitError, isRateLimit, isImmutable, resetSeconds, shouldWait } from "./budget.mjs";
// WP2: when GitHub refuses a read, say which limit it was (primary exhaustion, secondary limit, permission) from the
// whitelisted response headers. Never the token, never a body dump.
const RATE_HEADERS = ["x-ratelimit-remaining", "x-ratelimit-used", "x-ratelimit-limit", "x-ratelimit-resource", "x-ratelimit-reset", "retry-after"];
export function rateLimitNote(headers) {
  const parts = [];
  for (const name of RATE_HEADERS) {
    const value = headers?.get?.(name);
    if (value != null && value !== "") parts.push(`${name}=${String(value).replace(/[^A-Za-z0-9._:/-]/g, "").slice(0, 40)}`);
  }
  return parts.length ? ` [${parts.join(" ")}]` : "";
}

export function client({ token, repo, api = "https://api.github.com" }) {
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "modelplan-merge-gates" };
  if (token) headers.authorization = `Bearer ${token}`;
  const stats = { requests: 0, cached: 0, jobsCached: 0 };
  const memo = new Map();
  const jobMemo = new Map();
  const jobFlight = new Map();
  async function req(method, path, body) {
    const url = path.startsWith("http") ? path : `${api}/repos/${repo}${path}`;
    for (let attempt = 0, waited = false; ; attempt++) {
      stats.requests++;
      const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
      if (r.status >= 500 && attempt < 2) { await new Promise((ok) => setTimeout(ok, 2000 * (attempt + 1))); continue; }
      if (!r.ok) {
        const text = (await r.text()).slice(0, 200);
        if (isRateLimit(r.status, r.headers, text)) {
          const secs = resetSeconds(r.headers);
          if (!waited && shouldWait(secs)) { waited = true; await new Promise((ok) => setTimeout(ok, (secs + 1) * 1000)); continue; }
          const resetAt = secs == null ? null : new Date(Date.now() + secs * 1000).toISOString();
          throw new RateLimitError(`${method} ${path}: HTTP ${r.status} rate limit exceeded${resetAt ? `, budget resets at ${resetAt}` : ""}${rateLimitNote(r.headers)}`, resetAt);
        }
        throw new Error(`${method} ${path}: HTTP ${r.status} ${text}${rateLimitNote(r.headers)}`);
      }
      // An empty body (a 201/202 with no content) is accepted, as 204 is; a non-empty one must be JSON.
      const text = r.status === 204 ? "" : await r.text();
      return { json: text.trim() ? JSON.parse(text) : null, link: r.headers.get("link") ?? "" };
    }
  }
  // Immutable reads (a commit by sha, a file at a sha, annotations) are fetched once per process.
  const get = async (path) => {
    if (!isImmutable(path)) return (await req("GET", path)).json;
    if (memo.has(path)) { stats.cached++; return memo.get(path); }
    const json = (await req("GET", path)).json;
    memo.set(path, json);
    return json;
  };
  // GET /rate_limit does not count against the budget.
  const rateLimit = async () => (await req("GET", `${api}/rate_limit`)).json?.resources?.core;
  // Follows rel="next"; `key` picks the array out of an object page (e.g. workflow_runs). complete: no next page was left
  // unread (a list cut at `max` is not complete).
  async function pages(path, key, max) {
    const out = [];
    let next = path + (path.includes("?") ? "&" : "?") + "per_page=100";
    while (next && out.length < max) {
      const { json, link } = await req("GET", next);
      out.push(...(key ? json[key] : json));
      next = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null;
    }
    return { items: out, complete: next === null };
  }
  const all = async (path, key, max = 3000) => (await pages(path, key, max)).items;
  // D576: the jobs of one workflow run, as GET /actions/runs/<id>/jobs?filter=latest gives them. The jobs of a COMPLETED
  // run attempt never change, so that list is read by its attempt number (/attempts/<n>/jobs, the same answer as
  // filter=latest for the newest attempt) once per process, keyed by repo, run id and attempt, and kept only when every
  // page was read and every job is a completed job of that attempt. A run that is not completed (its current attempt) is
  // read fresh through filter=latest every time. Errors, partial lists and filter=latest answers are never kept. A rerun
  // makes a new attempt number, which is never served from the old one's entry. Each caller gets its own copy.
  // macrev2-1535-1: readers that overlap (a group's members are read in parallel) join the one traversal already under way
  // for the same attempt and max, instead of fetching its pages again. That shared read, whatever its outcome (an error, a
  // cut list), is dropped once it settles, so only a kept complete list serves a later read.
  async function runJobs(run, max = 500) {
    const n = run?.run_attempt;
    if (run?.status !== "completed" || !Number.isSafeInteger(n) || n < 1) return all(`/actions/runs/${run.id}/jobs?filter=latest`, "jobs", max);
    const k = `${repo}#${run.id}#${n}`;
    if (jobMemo.has(k)) { stats.cached++; stats.jobsCached++; return structuredClone(jobMemo.get(k)); }
    const f = `${k}#${max}`;
    let read = jobFlight.get(f);
    if (read) { stats.cached++; stats.jobsCached++; }
    else {
      read = pages(`/actions/runs/${run.id}/attempts/${n}/jobs`, "jobs", max).then(({ items, complete }) => {
        if (complete && items.every((j) => j?.run_attempt === n && j?.status === "completed")) jobMemo.set(k, structuredClone(items));
        return items;
      });
      jobFlight.set(f, read);
      read.then(() => jobFlight.delete(f), () => jobFlight.delete(f));
    }
    return structuredClone(await read);
  }
  const post = async (path, body) => (await req("POST", path, body)).json;
  const patch = async (path, body) => (await req("PATCH", path, body)).json;
  // GraphQL (D488 reads the merge queue); a response with errors throws, like a failed REST call.
  async function graphql(query, variables = {}) {
    const json = (await req("POST", `${api}/graphql`, { query, variables })).json;
    if (json?.errors?.length) throw new Error(`graphql: ${JSON.stringify(json.errors).slice(0, 200)}`);
    return json?.data;
  }
  return { get, all, runJobs, post, patch, graphql, rateLimit, stats };
}
