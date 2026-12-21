// SPDX-License-Identifier: MIT
// Negative readiness evidence: "this PR was not ready to land, and nothing that could make it ready has changed since".
// It lets a sweep pass over a higher-priority PR without spending an evaluation on it again (#2480). It never makes a PR
// ready and never authorizes a write: missing, expired or malformed evidence only means that the PR is evaluated.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { priority } from "./decide.mjs";

const SHA = /^[0-9a-f]{40}$/;
const MARK = /^[0-9a-f]{64}$/;
// Raise the version when a decision rule changes, so evidence from older rules is not reused.
const VERSION = 1;
// Bounds what the mark cannot see. An expired entry is evaluated again.
export const EVIDENCE_TTL = 60 * 60 * 1000;

// The live inputs that can turn a refused head into a ready one, read in one small query.
export const MARK_FIELDS = `mark: commits(last: 1) { nodes { commit { oid
    status { context(name: "modelplan-gates") { state creator { login } } }
    statusCheckRollup { contexts(first: 1) { checkRunCountsByState { state count } statusContextCountsByState { state count } } } } } }`;
export const READINESS = `query Readiness($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    number state baseRefName headRefOid isDraft mergeable mergeStateStatus reviewDecision
    labels(first: 50) { nodes { name } } stack { id } stackEntry { id } ${MARK_FIELDS} } }
}`;

const counts = list => list.filter(c => c.count > 0).map(c => `${c.state}:${c.count}`).sort();
// null when an input is missing: such a PR has no evidence and is always evaluated.
export function readinessMark(pr, rules) {
  const commit = pr?.mark?.nodes?.[0]?.commit;
  if (!SHA.test(pr?.headRefOid ?? "") || commit?.oid !== pr.headRefOid || !Array.isArray(pr.labels?.nodes)) return null;
  const rollup = commit.statusCheckRollup;
  const states = rollup === null ? [[], []] : [rollup?.contexts?.checkRunCountsByState, rollup?.contexts?.statusContextCountsByState];
  if (!states.every(Array.isArray)) return null;
  const gate = commit.status?.context;
  return createHash("sha256").update(JSON.stringify([VERSION, rules, pr.headRefOid, pr.state, pr.baseRefName, !!pr.isDraft,
    pr.labels.nodes.map(l => l?.name).sort(), pr.reviewDecision ?? null, pr.mergeable === "CONFLICTING",
    // Only P2 and P3 need a CLEAN merge state.
    priority(pr) >= 2 && pr.mergeStateStatus === "CLEAN", pr.stack?.id ?? null,
    gate?.state ?? null, gate?.creator?.login ?? null, states.map(counts)])).digest("hex");
}

export function parseEvidence(raw, now) {
  const entries = new Map();
  let doc;
  try { doc = JSON.parse(raw); } catch { return entries; }
  if (doc?.version !== VERSION || !Array.isArray(doc.entries)) return entries;
  for (const e of doc.entries) {
    if (!Number.isSafeInteger(e?.number) || e.number < 1 || !MARK.test(e.mark) || typeof e.why !== "string"
      || !Number.isFinite(e.at) || !Number.isFinite(e.until) || e.at > now || e.until <= now || e.until > e.at + EVIDENCE_TTL) continue;
    entries.set(e.number, { mark: e.mark, at: e.at, until: e.until, why: e.why.slice(0, 200) });
  }
  return entries;
}

export const formatEvidence = entries =>
  JSON.stringify({ version: VERSION, entries: [...entries].map(([number, e]) => ({ number, ...e })) });

// The workflow restores the file before the run and saves it afterwards. Reading consumes it, so only a run that writes
// new evidence leaves a file to save.
export function evidenceFile(path) {
  if (!path) return null;
  return {
    load(now) {
      if (!existsSync(path)) return new Map();
      const raw = readFileSync(path, "utf8");
      rmSync(path);
      return parseEvidence(raw, now);
    },
    save: entries => writeFileSync(path, formatEvidence(entries)),
  };
}
