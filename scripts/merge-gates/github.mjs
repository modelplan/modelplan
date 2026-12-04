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
  const stats = { requests: 0, cached: 0 };
  const memo = new Map();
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
  // Follows rel="next"; `key` picks the array out of an object page (e.g. workflow_runs).
  async function all(path, key, max = 3000) {
    const out = [];
    let next = path + (path.includes("?") ? "&" : "?") + "per_page=100";
    while (next && out.length < max) {
      const { json, link } = await req("GET", next);
      out.push(...(key ? json[key] : json));
      next = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null;
    }
    return out;
  }
  const post = async (path, body) => (await req("POST", path, body)).json;
  const patch = async (path, body) => (await req("PATCH", path, body)).json;
  // GraphQL (D488 reads the merge queue); a response with errors throws, like a failed REST call.
  async function graphql(query, variables = {}) {
    const json = (await req("POST", `${api}/graphql`, { query, variables })).json;
    if (json?.errors?.length) throw new Error(`graphql: ${JSON.stringify(json.errors).slice(0, 200)}`);
    return json?.data;
  }
  return { get, all, post, patch, graphql, rateLimit, stats };
}
