// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { REVIEW_THREADS_QUERY } from "./codex.mjs";

const MAX_READS = 80;
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fingerprint = ({ json, link }) => digest([json, link]);
const pullPath = (pr) => `/pulls/${pr.number}`;
const checksPath = (pr) => `/commits/${pr.head.sha}/check-runs?per_page=100`;
const listPaths = (pr) => [
  `/issues/${pr.number}/comments?per_page=100`, `/pulls/${pr.number}/reviews?per_page=100`,
  `/actions/runs?head_sha=${pr.head.sha}&per_page=100`, checksPath(pr),
];
const statusPath = (pr) => `/commits/${pr.head.sha}/status`;

function localPath(path, { api = "https://api.github.com", repo }) {
  if (typeof path !== "string") return null;
  const base = new URL(`${api}/repos/${repo}/`);
  const url = new URL(path.startsWith("/") ? base.href + path.slice(1) : path);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || url.hash || url.username || url.password) return null;
  return "/" + url.pathname.slice(base.pathname.length) + url.search;
}

// Record the actual read set of one evaluation, including checks, reviews, comments and
// policy-specific dependencies. A missing or inconsistent input makes the entry ineligible.
export function batchEvidence(options, pr) {
  const observed = new Map();
  let complete = true;
  function observe({ method, path, body, response }) {
    if (!response) { complete = false; return; }
    let key, read;
    if (method === "GET") {
      path = localPath(path, options);
      if (!path) { complete = false; return; }
      key = path;
      // Skip only single-page reads. Even an unchanged full page can acquire a new next page.
      const json = response.json;
      if (response.link || /[?&]per_page=100(?:&|$)/.test(path) &&
          [json, json?.jobs, json?.workflow_runs, json?.check_runs, json?.statuses].some((items) => Array.isArray(items) && items.length >= 100)) {
        complete = false;
      }
      read = { path, etag: response.etag, hash: fingerprint(response) };
    } else if (body?.query === REVIEW_THREADS_QUERY && body.variables?.n === pr.number && response.json?.data && !response.json?.errors?.length) {
      const cursor = body.variables.cursor ?? "";
      key = `threads:${cursor}`;
      read = { cursor, hash: digest(response.json?.data) };
    } else {
      complete = false;
      return;
    }
    if (observed.has(key) && observed.get(key).hash !== read.hash) complete = false;
    observed.set(key, read);
  }
  return { observe, invalidate: () => { complete = false; }, reads: () => complete && observed.size <= MAX_READS ? [...observed.values()] : undefined };
}

export async function canSkipPr(gh, options, pr, reads) {
  if (!Array.isArray(reads) || reads.length > MAX_READS) return false;
  try {
    const paths = new Set(reads.map((read) => read.path));
    if (![pullPath(pr), ...listPaths(pr), statusPath(pr)].every((path) => paths.has(path))) return false;
    // Recheck the PR last, so a moved head cannot inherit the skip.
    const ordered = [...reads.filter((r) => r.path !== pullPath(pr)), reads.find((r) => r.path === pullPath(pr))];
    for (const read of ordered) {
      if (typeof read.hash !== "string" || !/^[0-9a-f]{64}$/.test(read.hash)) return false;
      if (read.path) {
        if (localPath(read.path, options) !== read.path) return false;
        const cachedTag = typeof read.etag === "string" && /^(?:W\/)?"[^"\r\n]*"$/.test(read.etag) ? read.etag : undefined;
        const live = await gh.revalidate(read.path, cachedTag);
        if (!live.unchanged && fingerprint(live) !== read.hash) return false;
      } else {
        if (typeof read.cursor !== "string" || read.cursor.length > 512) return false;
        const [o, r] = options.repo.split("/");
        const live = await gh.graphql(REVIEW_THREADS_QUERY, { o, r, n: pr.number, ...(read.cursor && { cursor: read.cursor }) });
        if (digest(live) !== read.hash) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}
