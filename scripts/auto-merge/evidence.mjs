// SPDX-License-Identifier: MIT
// Negative readiness evidence: "this PR was not ready to land, and nothing that could make it ready has changed since".
// It lets a sweep pass over a higher-priority PR without spending an evaluation on it again (#2480). It never makes a PR
// ready and never authorizes a write: missing, expired or malformed evidence only means that the PR is evaluated.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { priority, statusMeets } from "./decide.mjs";

const SHA = /^[0-9a-f]{40}$/;
const MARK = /^[0-9a-f]{64}$/;
// Raise the version when a decision rule changes, so evidence from older rules is not reused.
const VERSION = 3;
// Bounds what the mark cannot see. An expired entry is evaluated again.
export const EVIDENCE_TTL = 60 * 60 * 1000;

// An entry: mark, the readiness mark of the PR that causes the refusal; by, its number (the PR itself, or a stack member
// below it, because a member lands only with every member below it); stack, the verified membership (stackMark) or null;
// gate, the REST gate status (gateMark) when a trusted success there could lift the refusal, otherwise null.

// The complete evidence for every required check, one entry per report: publisher, status, conclusion and start. The lander
// needs the modelplan-gates status whether or not the ruleset names it. nodes: every rollup page.
export function requiredEvidence(nodes, required) {
  const wanted = [{ context: "modelplan-gates", integrationId: null }, ...required];
  const of = ({ context, integrationId }) => nodes.flatMap(c => {
    if (statusMeets(c, { context, integrationId })) return [["status", c.state, c.creator?.login ?? null, c.creator?.databaseId ?? null]];
    const app = c?.checkSuite?.app?.databaseId ?? null;
    if (c?.__typename !== "CheckRun" || c.name !== context || (integrationId !== null && Number(app) !== integrationId)) return [];
    return [["run", app, c.status, c.conclusion ?? null, c.startedAt ?? null]];
  }).map(entry => JSON.stringify(entry)).sort();
  return JSON.stringify(wanted.map(req => [req.context, req.integrationId, of(req)]));
}

// A hold that no check result can lift: it needs no evidence reads. covered: whether the stack switch covers the PR.
export function fixedHold(pr, covered) {
  if (pr.stack && !covered) return "outside the stack switch";
  if (pr.isInMergeQueue) return "in the merge queue";
  return pr.isDraft ? "draft" : null;
}

// A hash of the live inputs that can turn a refused head into a ready one. null when an input is missing or the check pages
// are incomplete: such a PR has no evidence and is always evaluated.
export function readinessMark(pr, required, covered) {
  if (!SHA.test(pr?.headRefOid ?? "") || !Array.isArray(pr.labels?.nodes)) return null;
  const hash = input => createHash("sha256").update(JSON.stringify([VERSION, pr.number, pr.headRefOid, input])).digest("hex");
  const fixed = fixedHold(pr, covered);
  if (fixed) return hash(fixed);
  const commit = pr.commits?.nodes?.[0]?.commit;
  const rollup = commit?.statusCheckRollup;
  if (commit?.oid !== pr.headRefOid || rollup === undefined) return null;
  const contexts = rollup === null ? { nodes: [] } : rollup.contexts;
  if (!Array.isArray(contexts?.nodes) || contexts.pageInfo?.hasNextPage) return null;
  return hash([pr.state, pr.baseRefName, pr.labels.nodes.map(l => l?.name).sort(), pr.reviewDecision ?? null, pr.mergeable === "CONFLICTING",
    // Only P2 and P3 need a CLEAN merge state.
    priority(pr) >= 2 && pr.mergeStateStatus === "CLEAN", pr.stack?.id ?? null, requiredEvidence(contexts.nodes, required)]);
}

// The newest modelplan-gates commit status as REST reports it: state and publisher, the fields the admission decision reads.
// The check rollup in the readiness mark is a separate read and can already show another state.
export function gateMark(statuses) {
  const gate = statuses.find(s => s?.context === "modelplan-gates");
  const input = gate ? [gate.state, gate.creator?.login ?? null, gate.creator?.id ?? null] : null;
  return createHash("sha256").update(JSON.stringify([VERSION, input])).digest("hex");
}

// The exact verified membership of a stack: every member with its head and base.
export const stackMark = stack => createHash("sha256").update(JSON.stringify(stack)).digest("hex");

export function parseEvidence(raw, now) {
  const entries = new Map();
  let doc;
  try { doc = JSON.parse(raw); } catch { return entries; }
  if (doc?.version !== VERSION || !Array.isArray(doc.entries)) return entries;
  for (const e of doc.entries) {
    if (!Number.isSafeInteger(e?.number) || e.number < 1 || !MARK.test(e.mark) || !Number.isSafeInteger(e.by) || e.by < 1
      || !(e.stack === null || MARK.test(e.stack)) || (e.by !== e.number && e.stack === null)
      || !(e.gate === null || MARK.test(e.gate)) || typeof e.why !== "string"
      || !Number.isFinite(e.at) || !Number.isFinite(e.until) || e.at > now || e.until <= now || e.until > e.at + EVIDENCE_TTL) continue;
    entries.set(e.number, { mark: e.mark, by: e.by, stack: e.stack, gate: e.gate, at: e.at, until: e.until, why: e.why.slice(0, 200) });
  }
  return entries;
}

export const formatEvidence = entries =>
  JSON.stringify({ version: VERSION, entries: [...entries].map(([number, e]) => ({ number, ...e })) });

const readDoc = path => {
  try { return JSON.parse(readFileSync(path, "utf8")) ?? {}; } catch { return {}; }
};
// #2648: the submissions whose outcome no run has seen yet, kept in the same file, so that a sweep that dies after its
// request does not take the knowledge of it along. A submission is recorded before it is sent and removed once GitHub's
// answer is known; no time limit removes it. begin() is the run's first read: it drops an empty list from the file, so that
// later in the run a list is there only when it has entries or this run emptied it, and must be saved over the older cache.
export function submissionRecord(path) {
  if (!path) return null;
  const read = doc => new Map((Array.isArray(doc.submissions) ? doc.submissions : [])
    .filter(s => Number.isSafeInteger(s?.number) && s.number > 0).map(({ number, ...rest }) => [number, rest]));
  const write = (doc, map) => writeFileSync(path, JSON.stringify({ ...doc, submissions: map && [...map].map(([number, s]) => ({ number, ...s })) }));
  return {
    all: () => read(readDoc(path)),
    begin() {
      const doc = readDoc(path), map = read(doc);
      if (!map.size && doc.submissions) write(doc, undefined);
      return map;
    },
    // value: { head, uuid, state }, or null once the outcome is known.
    set(number, value) {
      const doc = readDoc(path), map = read(doc);
      if (value) map.set(number, value); else map.delete(number);
      write(doc, map);
    },
  };
}

// The workflow restores the file before the run and saves it afterwards. Reading consumes the evidence, so only a run that
// writes new evidence, or holds submissions, leaves a file to save.
export function evidenceFile(path) {
  if (!path) return null;
  return {
    load(now) {
      if (!existsSync(path)) return new Map();
      const raw = readFileSync(path, "utf8");
      const { submissions } = readDoc(path);
      if (submissions) writeFileSync(path, JSON.stringify({ submissions })); else rmSync(path);
      return parseEvidence(raw, now);
    },
    save: entries => writeFileSync(path, JSON.stringify({ ...JSON.parse(formatEvidence(entries)), submissions: readDoc(path).submissions })),
  };
}
