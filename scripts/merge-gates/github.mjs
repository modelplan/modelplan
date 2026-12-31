// SPDX-License-Identifier: MIT
// Minimal GitHub REST client for the merge-queue gate (built-in fetch, no dependencies).
import { RateLimitError, isRateLimit, isImmutable, lowestBudget, noteBudget, resetSeconds, shouldWait } from "./budget.mjs";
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

export const firstCompletedAttempt = (run) => run?.run_attempt === 1 && run.status === "completed";

// Use fixed labels so IDs, queries and externally supplied URLs never enter the summary.
const ENDPOINT_FAMILIES = [
  ["rate-limit", /^\/rate_limit$/],
  ["graphql", /^\/graphql$/],
  ["actions-jobs", /^\/actions\/runs\/\d+\/(?:attempts\/\d+\/)?jobs$/],
  ["actions", /^\/actions\//],
  ["checks", /^(?:\/check-runs\/|\/commits\/[^/]+\/check-runs$)/],
  ["pr-reviews", /^\/pulls\/\d+\/(?:reviews|comments)$/],
  ["issue-comments", /^\/issues\/\d+\/comments$/],
  ["pulls", /^\/pulls(?:\/|$)/],
  ["issues", /^\/issues(?:\/|$)/],
  ["statuses", /^(?:\/statuses\/|\/commits\/[^/]+\/status(?:es)?$)/],
  ["contents", /^\/(?:contents|git\/blobs)(?:\/|$)/],
  ["git-evidence", /^\/(?:git|commits|compare)(?:\/|$)/],
];

// A wait before a retry; an aborted signal ends it.
const pause = (ms, signal) => new Promise((ok, no) => {
  const timer = setTimeout(ok, ms);
  signal?.addEventListener("abort", () => { clearTimeout(timer); no(signal.reason); }, { once: true });
});

// #4281: a read whose connection dropped is asked again, with the three tries and waits of #4276
// (tools/u14/engine_drive/release.py). fetch and a body reader report a dropped connection as one of these two TypeErrors,
// and the time limit of one try as a TimeoutError. An HTTP answer is no dropped connection, and a write is never asked again.
export const DROP_WAITS = Object.freeze([2000, 6000]);
export const isDropped = (e) => e?.name === "TimeoutError" || (e?.name === "TypeError" && /^(?:fetch failed|terminated)$/.test(e.message));
export async function askAgain(read) {
  for (let drops = 0; ; drops++) {
    try { return await read(); }
    catch (e) {
      if (drops >= DROP_WAITS.length || !isDropped(e)) throw e;
      await pause(DROP_WAITS[drops]);
    }
  }
}

// #2425: an answer that may be asked for again with If-None-Match. A full last page is not kept: a new page after it changes its
// Link header, but perhaps not its ETag.
const LIST_KEYS = ["jobs", "workflow_runs", "check_runs", "statuses"];
const reusable = (json, link) => /rel="next"/.test(link) || ![json, ...LIST_KEYS.map((key) => json?.[key])].some((items) => Array.isArray(items) && items.length >= 100);

// #2425: a run list can still show a run as unfinished after a read by its id has shown its end, also with a 304. The end of an
// attempt is final, so the lists name the confirmed run. A list that knows a newer attempt is the fresher one and stays.
const withFinished = (run, finished) => {
  const known = finished?.get(run?.id);
  return known && known.head_sha === run.head_sha && (run.run_attempt < known.run_attempt || run.run_attempt === known.run_attempt && run.status !== "completed")
    ? structuredClone(known) : run;
};

// etags (optional, one Map per token): every repeated GET is conditional. GitHub does not charge a 304, and it says that the kept
// answer is the current one, so a repeated read stays a fresh read. unchangedCounts counts them per family.
// finishedRuns (optional, run id -> completed run read by its id): see withFinished.
// budgets: what GitHub's own headers said about the hourly budget (budget.mjs lowestBudget), shared by the clients of one token.
// guard (budget.mjs serveBudget): before() may refuse a request or give it an abort signal; after() hears that
// it ended; mayWait() may refuse a retry wait, which the same signal ends; track() gets each request with its retries.
export function client({ token, repo, api = "https://api.github.com", observe, requestCounts, unchangedCounts, etags, finishedRuns, budgets = new Map(), onRetry, guard }) {
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "modelplan-merge-gates" };
  if (token) headers.authorization = `Bearer ${token}`;
  const stats = { requests: 0, unchanged: 0, cached: 0, jobsCached: 0, jobConfirmRequests: 0 };
  const memo = new Map();
  const jobMemo = new Map();
  const jobFlight = new Map();
  const jobUses = new Map();
  async function request(method, path, body, retry, etag, archive = false) {
    const url = path.startsWith("http") ? path : `${api}/repos/${repo}${path}`;
    const endpoint = requestCounts && new URL(url).pathname.replace(/^\/repos\/[^/]+\/[^/]+/, "");
    const family = requestCounts && (ENDPOINT_FAMILIES.find(([, match]) => match.test(endpoint))?.[0] ?? "other");
    // #4281: only a read (a GET, a GraphQL query) is asked again after a dropped connection, and not by a caller that asks
    // for one try. An abort of the guard is its own limit, not a drop.
    const read = retry && (method === "GET" || /^\s*query\b/.test(body?.query ?? ""));
    for (let attempt = 0, drops = 0, waited = false; ; ) {
      const kept = method === "GET" && !etag && !archive ? etags?.get(url) : undefined;
      const tag = etag ?? kept?.etag;
      const requestHeaders = tag ? { ...headers, "if-none-match": tag } : headers;
      const requestBody = body ? JSON.stringify(body) : undefined;
      const signal = guard?.before(method, path);
      const mayWait = (ms) => guard?.mayWait(method, path, ms) ?? true;
      stats.requests++;
      if (family) requestCounts.set(family, (requestCounts.get(family) ?? 0) + 1);
      let r, answer = "";
      try {
        r = await fetch(url, { method, headers: requestHeaders, body: requestBody, signal });
        if (archive && r.ok) {
          // Fetch drops Authorization on the cross-origin redirect to artifact storage.
          const chunks = [];
          let size = 0;
          for await (const chunk of r.body) {
            size += chunk.length;
            if (size > 64 * 1024 * 1024) throw new Error("capture archive too large");
            chunks.push(chunk);
          }
          return Buffer.concat(chunks, size);
        }
        if (r.ok && r.status !== 204) answer = await r.text();
      } catch (e) {
        if (!read || signal?.aborted || drops >= DROP_WAITS.length || !isDropped(e) || !mayWait(DROP_WAITS[drops])) throw e;
        await pause(DROP_WAITS[drops++], signal);
        continue;
      }
      if (retry && r.status >= 500 && attempt < 2 && mayWait(2000 * (attempt + 1))) {
        onRetry?.(r.status);
        await pause(2000 * ++attempt, signal);
        continue;
      }
      noteBudget(budgets, r.headers);
      if (r.status === 304 && tag) {
        stats.unchanged++;
        if (family) unchangedCounts?.set(family, (unchangedCounts.get(family) ?? 0) + 1);
        // Parsed again for each reader, because the evaluator adds fields to what it reads.
        return etag ? { unchanged: true } : { json: JSON.parse(kept.text), status: 200, link: kept.link, etag: kept.etag };
      }
      if (!r.ok) {
        const text = (await r.text()).slice(0, 200);
        if (isRateLimit(r.status, r.headers, text)) {
          const secs = resetSeconds(r.headers);
          if (retry && !waited && shouldWait(secs) && mayWait((secs + 1) * 1000)) {
            waited = true;
            onRetry?.(r.status);
            await pause((secs + 1) * 1000, signal);
            attempt++;
            continue;
          }
          const resetAt = secs == null ? null : new Date(Date.now() + secs * 1000).toISOString();
          throw new RateLimitError(`${method} ${path}: HTTP ${r.status} rate limit exceeded${resetAt ? `, budget resets at ${resetAt}` : ""}${rateLimitNote(r.headers)}`, resetAt);
        }
        throw new Error(`${method} ${path}: HTTP ${r.status} ${text}${rateLimitNote(r.headers)}`);
      }
      // An empty body (a 201/202 with no content) is accepted, as 204 is; a non-empty one must be JSON.
      let json;
      try { json = answer.trim() ? JSON.parse(answer) : null; }
      catch { throw new Error(`${method}: HTTP ${r.status} returned invalid JSON`); }
      const link = r.headers.get("link") ?? "", received = r.headers.get("etag");
      if (method === "GET" && etags) {
        if (received && json && reusable(json, link)) etags.set(url, { etag: received, link, text: answer });
        else etags.delete(url);
      }
      return { json, status: r.status, link, etag: received };
    }
  }
  async function req(method, path, body, retry = true) {
    let response;
    try {
      const work = request(method, path, body, retry);
      guard?.track?.(work);
      response = await work;
    }
    finally {
      guard?.after(method, path);
      observe?.({ method, path, body, response });
    }
    return response;
  }
  // Only the immutable archive bytes are read here. The caller observes the run's
  // artifact list separately and checks its digest before using the bytes.
  async function downloadArtifact(id) {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("invalid artifact id");
    const path = `/actions/artifacts/${id}/zip`;
    try {
      const work = request("GET", path, undefined, false, undefined, true);
      guard?.track?.(work);
      return await work;
    } finally {
      guard?.after("GET", path);
    }
  }
  const revalidate = (path, etag) => request("GET", path, undefined, false, etag);
  // Immutable reads (a commit by sha, a file at a sha, annotations) are fetched once per process.
  const get = async (path) => {
    if (!isImmutable(path)) return (await req("GET", path)).json;
    if (memo.has(path)) { stats.cached++; return memo.get(path); }
    const json = (await req("GET", path)).json;
    memo.set(path, json);
    return json;
  };
  // GET /rate_limit does not count against the budget. It can report another budget than the one that refuses requests.
  const rateLimit = async () => lowestBudget((await req("GET", `${api}/rate_limit`)).json?.resources?.core, budgets);
  // Follows rel="next"; `key` picks the array out of an object page (e.g. workflow_runs). complete: no next page was left
  // unread (a list cut at `max` is not complete).
  async function pages(path, key, max) {
    const out = [];
    let next = path + (path.includes("?") ? "&" : "?") + "per_page=100";
    let readPage = false;
    try {
      while (next && out.length < max) {
        const { json, link } = await req("GET", next);
        const items = key ? json?.[key] : json;
        if (!Array.isArray(items)) throw new Error(`GET ${next}: invalid ${key ?? "list"} response`);
        out.push(...(key === "workflow_runs" ? items.map((run) => withFinished(run, finishedRuns)) : items));
        readPage = true;
        next = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null;
      }
    } catch (e) {
      // Preserve the original error (including rate-limit metadata) and signal a partial read.
      if (readPage && e instanceof Error) e.partialRead = true;
      throw e;
    }
    return { items: out, complete: next === null };
  }
  const all = async (path, key, max = 3000) => (await pages(path, key, max)).items;
  // D576: the jobs of one workflow run, as GET /actions/runs/<id>/jobs?filter=latest gives them. The jobs of a COMPLETED
  // run attempt never change, so that list is read by its attempt number (/attempts/<n>/jobs, the same answer as
  // filter=latest for the newest attempt) once per process, keyed by repo, run id and attempt, and kept only when every
  // page was read and every job is a completed job of that attempt. A run that is not completed (its current attempt) is
  // read fresh through filter=latest by default. Queue scope also binds live reads to an attempt for confirmation.
  // Incomplete lists are rejected and live answers are never cached. A rerun
  // makes a new attempt number, which is never served from the old one's entry. Each caller gets its own copy.
  // macrev2-1535-1: readers that overlap (a group's members are read in parallel) join the one traversal already under way
  // for the same attempt and max, instead of fetching its pages again. That shared read is dropped once it settles, so
  // only a kept complete list serves a later read.
  async function readJobPages(path, max) {
    const { items, complete } = await pages(path, "jobs", max);
    if (!complete) throw new Error(`GET ${path}: incomplete jobs list (limit ${max})`);
    return items;
  }
  async function runJobs(run, max = 500, { historical = false, confirmAttempt = false } = {}) {
    const n = run?.run_attempt;
    const completed = run?.status === "completed";
    if (!Number.isSafeInteger(n) || n < 1 || (!completed && !confirmAttempt)) return readJobPages(`/actions/runs/${run.id}/jobs?filter=latest`, max);
    const k = `${repo}#${run.id}#${n}`;
    if (!historical) jobUses.set(k, { id: run.id, n, sha: typeof run.head_sha === "string" ? run.head_sha : null,
      completed: completed || jobUses.get(k)?.completed });
    if (jobMemo.has(k)) { stats.cached++; stats.jobsCached++; return structuredClone(jobMemo.get(k)); }
    const f = `${k}#${max}`;
    let read = jobFlight.get(f);
    if (read) { stats.cached++; stats.jobsCached++; }
    else {
      read = readJobPages(`/actions/runs/${run.id}/attempts/${n}/jobs`, max).then((items) => {
        if (completed && items.every((j) => j?.run_attempt === n && j?.status === "completed")) jobMemo.set(k, structuredClone(items));
        return items;
      });
      jobFlight.set(f, read);
      read.then(() => jobFlight.delete(f), () => jobFlight.delete(f));
    }
    return structuredClone(await read);
  }
  // Astra 02:24Z: a job list read by attempt number is the evidence of that attempt only. A run object read moments earlier can
  // name attempt n while attempt n+1 is already queued, which filter=latest would have shown. So before a green verdict is
  // posted, every run served by attempt number since the last confirmation is read again: one fresh listing per head commit
  // (GET /actions/runs?head_sha=, every run of that commit at once), and a GET by id for a run that listing lacks. Returns
  // the uses whose run no longer names that completed attempt, and drops their kept lists; the caller then evaluates again
  // on fresh reads (group-pass.mjs greenOnCurrentAttempts). A failed read throws and leaves every use to be confirmed again.
  async function confirmJobAttempts({ byId = false } = {}) {
    const uses = [...jobUses.entries()];
    if (!uses.length) return [];
    const before = stats.requests;
    const now = new Map();
    const shas = byId ? [] : [...new Set(uses.map(([, u]) => u.sha).filter(Boolean))];
    for (const list of await Promise.all(shas.map((sha) => all(`/actions/runs?head_sha=${sha}`, "workflow_runs", 1000)))) for (const r of list) now.set(r.id, r);
    const missing = [...new Set(uses.map(([, u]) => u.id).filter((id) => !now.has(id)))];
    for (const [id, r] of await Promise.all(missing.map(async (id) => [id, await get(`/actions/runs/${id}`)]))) now.set(id, r);
    stats.jobConfirmRequests += stats.requests - before;
    const moved = [];
    for (const [k, u] of uses) {
      jobUses.delete(k);
      const r = now.get(u.id);
      if (r?.run_attempt === u.n && (u.completed ? r.status === "completed"
        : r.status === "in_progress" || (r.status === "completed" && !["cancelled", "skipped", "startup_failure"].includes(r.conclusion)))) continue;
      jobMemo.delete(k);
      moved.push({ run: u.id, attempt: u.n, now: r?.run_attempt ?? null, status: r?.status ?? null });
    }
    return moved;
  }
  const post = async (path, body, { retry = true } = {}) => (await req("POST", path, body, retry)).json;
  const patch = async (path, body) => (await req("PATCH", path, body)).json;
  // GraphQL (D488 reads the merge queue); a response with errors throws, like a failed REST call.
  async function graphql(query, variables = {}, { retry = true } = {}) {
    const { json, status } = await req("POST", `${api}/graphql`, { query, variables }, retry);
    if (json?.errors?.length) throw Object.assign(new Error(`graphql: ${JSON.stringify(json.errors).slice(0, 200)}`), { status });
    if (!json?.data) throw new Error(`GraphQL: HTTP ${status} returned no data`);
    return json?.data;
  }
  return { get, revalidate, pages, all, runJobs, confirmJobAttempts, post, patch, graphql, rateLimit, stats, downloadArtifact };
}
