// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { CONTEXT, description } from "./rules.mjs";
import { REVIEW_THREADS_QUERY } from "./codex.mjs";

const MAX_READS = 80;
const MAX_MANIFEST = 600;
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const pullPath = (pr) => `/pulls/${pr.number}`;
const statusPath = (pr) => `/commits/${pr.head.sha}/status`;
const requiredPaths = (pr) => [
  pullPath(pr), statusPath(pr), `/stacks?pull_request=${pr.number}&per_page=100`, "/pulls?state=open&per_page=100",
  `/issues/${pr.number}/comments?per_page=100`, `/pulls/${pr.number}/reviews?per_page=100`,
  `/actions/runs?head_sha=${pr.head.sha}&per_page=100`, `/commits/${pr.head.sha}/check-runs?per_page=100`,
];

function localPath(path, { api = "https://api.github.com", repo }) {
  if (typeof path !== "string") return null;
  const base = new URL(`${api}/repos/${repo}/`);
  const url = new URL(path.startsWith("/") ? base.href + path.slice(1) : path);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || url.hash || url.username || url.password) return null;
  return "/" + url.pathname.slice(base.pathname.length) + url.search;
}

function fingerprint(pr, path, { json, link }) {
  // The gate status itself changes when we publish a verdict; other contexts remain evidence.
  if (path === statusPath(pr)) {
    if (!Array.isArray(json?.statuses) || link || json.total_count > json.statuses.length) return null;
    return digest(json.statuses.filter((status) => status.context !== CONTEXT));
  }
  if (json == null || link || /[?&]per_page=100(?:&|$)/.test(path) &&
      [json, json?.jobs, json?.workflow_runs, json?.check_runs, json?.statuses].some((items) => Array.isArray(items) && items.length >= 100)) return null;
  // Stack admission uses the membership/ancestry fields of other PRs. An
  // unrelated comment or body edit should not invalidate every head in the batch.
  if (path === "/pulls?state=open&per_page=100") {
    if (!Array.isArray(json)) return null;
    return digest(json.map((p) => [p.number, p.state, p.draft, p.labels?.some((label) => label.name === "hold"),
      p.head?.sha, p.head?.ref, p.head?.repo?.full_name, p.base?.sha, p.base?.ref, p.base?.repo?.full_name]));
  }
  return digest(json);
}

// The comparison and the GUI map are fixed by the full base/head SHAs in the PR read.
// They still must be readable during a full evaluation, but cannot change on that pair of commits.
function fixedRead(pr, path) {
  return path === `/compare/${pr.base.sha}...${pr.head.sha}?per_page=1` ||
    /^\/contents\/[^?]+\?ref=[0-9a-f]{40}$/.test(path) && path.endsWith(`=${pr.head.sha}`);
}

const aggregate = (policy, pr, state, text, reads) => digest([policy, pr.number, pr.head.sha, state, text, [...reads].sort(([a], [b]) => a.localeCompare(b))]);

export function evidenceMarker(url) {
  return typeof url === "string" ? /#gate-evidence-v1=([a-f0-9]{64}\.[A-Za-z0-9_-]+)$/.exec(url)?.[1] : undefined;
}

// Record the actual reads of the full evaluation. Only the digest and a bounded list of
// additional read paths are published in the gate status's existing run URL. GitHub owns
// the status timestamp; no separate persistent state is needed. Unreadable, inconsistent,
// paginated or oversized evidence cannot produce a reusable marker.
export function batchEvidence(options, pr, policy) {
  const observed = new Map();
  let complete = true;
  function observe({ method, path, body, response }) {
    if (!response) { complete = false; return; }
    let key, hash;
    if (method === "GET") {
      key = localPath(path, options);
      if (!key) { complete = false; return; }
      hash = fingerprint(pr, key, response);
      if (fixedRead(pr, key) && hash) return;
    } else if (body?.query === REVIEW_THREADS_QUERY && body.variables?.n === pr.number && response.json?.data && !response.json?.errors?.length) {
      key = `threads:${body.variables.cursor ?? ""}`;
      hash = digest(response.json.data);
    }
    if (!key || !hash || observed.has(key) && observed.get(key) !== hash) complete = false;
    else observed.set(key, hash);
  }
  function marker(verdict) {
    const required = requiredPaths(pr);
    if (!complete || observed.size > MAX_READS || !required.every((path) => observed.has(path))) return undefined;
    const extras = [...observed.keys()].filter((path) => !required.includes(path)).sort();
    const manifest = deflateRawSync(JSON.stringify(extras)).toString("base64url");
    if (manifest.length > MAX_MANIFEST) return undefined;
    return `${aggregate(policy, pr, verdict.state, description(verdict.why), observed)}.${manifest}`;
  }
  return { observe, invalidate: () => { complete = false; }, marker };
}

export async function canSkipPr(gh, options, pr, policy, status, combined) {
  const marker = evidenceMarker(status?.target_url);
  if (!marker) return false;
  try {
    const [expected, manifest] = marker.split(".");
    if (manifest.length > MAX_MANIFEST) return false;
    const extras = JSON.parse(inflateRawSync(Buffer.from(manifest, "base64url"), { maxOutputLength: 16_384 }));
    if (!Array.isArray(extras)) return false;
    const paths = [...requiredPaths(pr), ...extras];
    if (paths.length > MAX_READS || new Set(paths).size !== paths.length) return false;
    const reads = new Map();
    // Read the PR last so a moved head cannot inherit the skip. The combined status
    // is already available from the timestamp read, so don't request it twice.
    for (const path of [...paths.filter((p) => p !== pullPath(pr)), pullPath(pr)]) {
      let hash;
      if (typeof path !== "string") return false;
      if (path.startsWith("threads:")) {
        const cursor = path.slice("threads:".length);
        if (cursor.length > 512) return false;
        const [o, r] = options.repo.split("/");
        const live = await gh.graphql(REVIEW_THREADS_QUERY, { o, r, n: pr.number, ...(cursor && { cursor }) });
        if (!live) return false;
        hash = digest(live);
      } else {
        if (localPath(path, options) !== path) return false;
        const live = path === statusPath(pr) ? combined : await gh.revalidate(path);
        hash = fingerprint(pr, path, live);
      }
      if (!hash) return false;
      reads.set(path, hash);
    }
    return aggregate(policy, pr, status.state, status.description, reads) === expected;
  } catch {
    return false;
  }
}
