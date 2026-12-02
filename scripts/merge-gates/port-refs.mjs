// SPDX-License-Identifier: MIT
// Resolves the "Ported from:" citations of a PR body (D507): each <app>@<sha> <path> must exist in the app's repository at that
// sha. get(url) is any GitHub REST reader that throws an error naming "HTTP <status>" (github.mjs client().get does).
// 200 -> "ok", 404 -> "missing", anything else (network, rate limit, 5xx) -> "error", which the gate treats as pending, never
// a pass. Only ok and missing are cached: they cannot change for a pinned sha, an error must be retried.
// The most distinct citations the gate resolves for one PR. rules.mjs fails a PR above it with a clear message, so nothing is
// silently left unqueried (macrev2-1410-4); resolveCitations resolves everything it is given up to the limit and nothing above it.
export const PORT_CITATION_LIMIT = 40;
const cache = new Map();
export const clearPortCache = () => cache.clear();

const encodePath = (p) => p.split("/").map(encodeURIComponent).join("/");

export async function resolveCitations(citations, get, { api = "https://api.github.com" } = {}) {
  const out = new Map();
  await Promise.all((citations.length > PORT_CITATION_LIMIT ? [] : citations).map(async (c) => {
    if (cache.has(c.key)) return out.set(c.key, cache.get(c.key));
    let state;
    try {
      await get(`${api}/repos/${c.repo}/contents/${encodePath(c.path)}?ref=${encodeURIComponent(c.sha)}`);
      state = "ok";
    } catch (e) {
      state = /HTTP 404/.test(String(e)) ? "missing" : "error";
    }
    if (state !== "error") cache.set(c.key, state);
    out.set(c.key, state);
  }));
  return out;
}
