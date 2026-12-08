// SPDX-License-Identifier: MIT
// WP3 shadow evidence: does the pair linux-ok + mac-ok agree with modelplan-gates on the same commit?
//
//   node scripts/ci-ok/compare.mjs --sha <sha> [--sha <sha> ...]     given commits (PR heads or merge-group commits)
//   node scripts/ci-ok/compare.mjs --groups [n]                      the newest n (at least 10) queue commits (ci.yml merge_group runs)
// Env GITHUB_TOKEN (or GH_TOKEN), GITHUB_REPOSITORY (default modelplan/modelplan). One JSON line per commit, then a
// summary line (with consecutiveAgree: agreeing commits counted from the newest until the first that is not); exit 1 when
// any decided commit disagrees. Rollout (owner D558): enforcement needs consecutiveAgree >= ENFORCE_AFTER_GROUPS over queue
// groups plus the canary drills run once on a test branch. The verdicts are read from the "ci-ok verdict" annotation of each
// check run (shadow mode keeps the check itself green), the gate from the commit's latest modelplan-gates status.
//
// modelplan-gates also judges reviews and paperwork, so a gate failure is not always a CI failure. Its description names
// the cause: CI_CAUSE ("group ..." for a group's own CI, "failed: ..." / "timed out ..." for a PR head's CI); anything else
// ("#<pr>: ..." in a group, a VERDICT, tier or Reference line on a PR head) is a review or paperwork reason. compareVerdicts
// keeps that apart: the dangerous direction is "lax" (ci-ok green while the gate failed on CI).
import { pathToFileURL } from "node:url";
import { parseVerdict, VERDICT_TITLE } from "./judge.mjs";

const CHECK_NAMES = ["linux-ok", "mac-ok"];
// Owner D558 (minimal shadow): consecutive agreeing queue groups needed before enforcement (was 50).
export const ENFORCE_AFTER_GROUPS = 10;
const GATE = "modelplan-gates";

// gate: {state, description} or null; verdicts: {"linux-ok": {state, why} | null, "mac-ok": ...}.
// -> {ciOk, gate, agree, direction} where direction is one of: same, review-only (gate failed for a PR-level reason and
// ci-ok is green: agreement for this comparison), lax (ci-ok green, gate failed on CI), strict (ci-ok failed, gate green),
// undecided (either verdict or the gate is missing or pending: one side alone is never agreement).
// macrevb-1476-4: in a group the gate prefixes a constituent PR's own result with "#<pr>: ", and that result is CI when it is
// a ciState reason ("failed: ...", "running: ...", "waiting for ...") or a timeout; only the rest is review or paperwork.
export const CI_CAUSE = /^(#\d+: )?(group |failed: |timed out|running: |waiting for )/;
export function compareVerdicts(gate, verdicts) {
  const states = CHECK_NAMES.map((n) => verdicts[n]?.state ?? null);
  // Both verdicts must be present and decided before the pair has a state.
  const ciOk = states.some((s) => s !== "success" && s !== "failure") ? "pending" : states.includes("failure") ? "failure" : "success";
  const g = gate?.state ?? null;
  const out = (direction, agree) => ({ ciOk, gate: g, gateWhy: gate?.description ?? null, agree, direction });
  if (!g || g === "pending" || ciOk === "pending") return out("undecided", null);
  if ((g === "success") === (ciOk === "success")) return out("same", true);
  if (ciOk === "success") return CI_CAUSE.test(gate?.description ?? "") ? out("lax", false) : out("review-only", true);
  return out("strict", false);
}

// D558 readiness over queue commits ordered newest first (every commit the queue built, not only those ci-ok judged): the
// count of "same" observations before the first that is anything else. A review-only, undecided (missing verdict, no ci-ok
// run), lax or strict observation ends the streak, so ready means ten real, complete, consecutive agreements.
export function readiness(observations) {
  let consecutiveAgree = 0;
  for (const o of observations) { if (o?.direction !== "same") break; consecutiveAgree++; }
  return { consecutiveAgree, enforceAfter: ENFORCE_AFTER_GROUPS, ready: consecutiveAgree >= ENFORCE_AFTER_GROUPS };
}

// The newest check run per name made by GitHub Actions, and its verdict annotation.
async function verdictsAt(api, sha) {
  const runs = await api.all("/commits/" + sha + "/check-runs", "check_runs");
  const out = {};
  for (const name of CHECK_NAMES) {
    const c = runs.filter((r) => r.name === name && r.app?.slug === "github-actions").sort((a, b) => b.id - a.id)[0];
    if (!c) { out[name] = null; continue; }
    if (c.status !== "completed") { out[name] = { state: "pending", why: "check " + c.status }; continue; }
    // WP3.1: linux-ok is one check run updated in place, its verdict in the output summary (annotations accumulate across
    // updates); the annotation is read only when the summary carries no verdict (mac-ok, older records).
    let v = parseVerdict(c.output?.summary);
    if (!v) {
      const notes = (await api.all("/check-runs/" + c.id + "/annotations")).filter((a) => a.title === VERDICT_TITLE);
      v = notes.length === 1 ? parseVerdict(notes[0].message) : null;
    }
    // Enforce mode: the conclusion is the verdict. Shadow mode: only the annotation is (the check stays green).
    out[name] = v && v.sha === sha ? { state: v.state, why: v.why, mode: v.mode, conclusion: c.conclusion }
      : { state: c.conclusion === "success" ? "pending" : "failure", why: "no verdict annotation (conclusion " + c.conclusion + ")" };
  }
  return out;
}

async function gateAt(api, sha) {
  const s = (await api.get("/commits/" + sha + "/status")).statuses?.find((x) => x.context === GATE);
  return s ? { state: s.state === "error" ? "failure" : s.state, description: s.description } : null;
}

function client(token, repo) {
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "modelplan-ci-ok-compare" };
  if (token) headers.authorization = "Bearer " + token;
  async function req(url) {
    const r = await fetch(url.startsWith("http") ? url : "https://api.github.com/repos/" + repo + url, { headers });
    if (!r.ok) throw new Error("GET " + url + ": HTTP " + r.status);
    return { json: await r.json(), link: r.headers.get("link") ?? "" };
  }
  return {
    get: async (p) => (await req(p)).json,
    async all(p, key, max = 1000) {
      const out = [];
      let next = p + (p.includes("?") ? "&" : "?") + "per_page=100";
      while (next && out.length < max) {
        const { json, link } = await req(next);
        out.push(...(key ? json[key] : json));
        next = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null;
      }
      return out;
    },
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const repo = process.env.GITHUB_REPOSITORY || "modelplan/modelplan";
  const api = client(process.env.GITHUB_TOKEN || process.env.GH_TOKEN, repo);
  let shas = argv.flatMap((a, i) => (a === "--sha" ? [argv[i + 1]] : []));
  const gi = argv.indexOf("--groups");
  if (gi >= 0) {
    const n = Math.max(Number(argv[gi + 1]) || ENFORCE_AFTER_GROUPS, ENFORCE_AFTER_GROUPS);
    // The sample is every queue commit whose anchor (ci.yml, which runs on every merge_group) finished, newest first, so a
    // group that ci-ok never judged shows up as undecided and breaks the streak instead of being left out.
    const runs = await api.all("/actions/workflows/ci.yml/runs?event=merge_group&status=completed", "workflow_runs", 20 * n);
    shas = [...new Set(runs.sort((a, b) => b.id - a.id).map((r) => r.head_sha))].slice(0, n);
  }
  if (!shas.length || shas.some((s) => !/^[0-9a-f]{40}$/.test(s ?? ""))) { console.error("usage: compare.mjs --sha <40-hex sha> ... | --groups <n>"); process.exit(2); }
  const tally = {}, observations = [];
  for (const sha of shas) {
    const [gate, verdicts] = await Promise.all([gateAt(api, sha), verdictsAt(api, sha)]);
    const c = compareVerdicts(gate, verdicts);
    tally[c.direction] = (tally[c.direction] ?? 0) + 1;
    observations.push(c);
    console.log(JSON.stringify({ sha, ...c, linux: verdicts["linux-ok"], mac: verdicts["mac-ok"] }));
  }
  console.log(JSON.stringify({ commits: shas.length, ...readiness(observations), ...tally }));
  if (tally.lax || tally.strict) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
