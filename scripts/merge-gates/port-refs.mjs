// SPDX-License-Identifier: MIT
// Resolves the "Ported from:" citations of a PR body (D507): each <app>@<sha> <path> must exist in the app's repository at that
// sha. get(url) is any GitHub REST reader that throws an error naming "HTTP <status>" (github.mjs client().get does).
// 200 -> "ok", 404 -> "missing", anything else (network, rate limit, 5xx) -> "error", which the gate treats as pending, never
// a pass. Only ok and missing are cached: they cannot change for a pinned sha, an error must be retried.
// A citation with function names (c.fns, from "Ported from: <app>@<sha> <path>:<function>") must also name them in the file:
// the file text is read at that sha and each name must appear in it as a whole word; otherwise the state is
// "symbol-missing:<name>,<name>". get(url) must then return the parsed JSON (contents API: base64 content; a file too large for
// it is read through its blob sha). Content that cannot be read is "error", never a pass.
// The most distinct citations the gate resolves for one PR. rules.mjs fails a PR above it with a clear message, so nothing is
// silently left unqueried (macrev2-1410-4); resolveCitations resolves everything it is given up to the limit and nothing above it.
export const PORT_CITATION_LIMIT = 40;
const cache = new Map();
export const clearPortCache = () => cache.clear();

// "run()", "Type.method", "a, b", "a/b" -> ["run"], ["method"], ["a", "b"]: the last segment of each name, no call parens.
// Call arguments (nested too) are dropped first, so spaces and commas inside them never split a list.
const stripCalls = (s) => { let t = s, p; do { p = t; t = t.replace(/\([^()]*\)/g, ""); } while (t !== p); return t.replace(/\(.*$/, ""); };
const members = (fn) => stripCalls(String(fn ?? "")).split(/[,/]/).map((s) => s.trim().split(/::|[.#]/).filter(Boolean).pop() ?? "");
export function symbolNames(fn) {
  return [...new Set(members(fn).filter(Boolean))];
}
// true when the declared function part names at least one symbol and no list member normalizes to nothing (macrevb-1454-1)
export const symbolsDeclared = (fn) => { const m = members(fn); return m.length > 0 && m.every(Boolean); };
const hasWord = (text, name) => new RegExp(`(?<![\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`).test(text);
const decode = (j) => (j && j.encoding === "base64" && typeof j.content === "string" ? Buffer.from(j.content, "base64").toString("utf8") : null);

const encodePath = (p) => p.split("/").map(encodeURIComponent).join("/");

export async function resolveCitations(citations, get, { api = "https://api.github.com" } = {}) {
  const out = new Map();
  await Promise.all((citations.length > PORT_CITATION_LIMIT ? [] : citations).map(async (c) => {
    const names = [...new Set((c.fns ?? []).flatMap(symbolNames))];
    const ck = `${c.key}\0${names.join(",")}`;
    if (cache.has(ck)) return out.set(c.key, cache.get(ck));
    let state;
    try {
      const j = await get(`${api}/repos/${c.repo}/contents/${encodePath(c.path)}?ref=${encodeURIComponent(c.sha)}`);
      state = "ok";
      if (names.length) {
        let text = decode(j);
        if (text === null && j?.sha) {
          // The path already resolved, so a failed blob read is a transient error (pending, not cached), never "missing" (macrevb-1454-4).
          try { text = decode(await get(`${api}/repos/${c.repo}/git/blobs/${j.sha}`)); } catch { text = null; }
        }
        if (text === null) state = "error";
        else {
          const absent = names.filter((n) => !hasWord(text, n));
          if (absent.length) state = `symbol-missing:${absent.join(",")}`;
        }
      }
    } catch (e) {
      state = /HTTP 404/.test(String(e)) ? "missing" : "error";
    }
    if (state !== "error") cache.set(ck, state);
    out.set(c.key, state);
  }));
  return out;
}
