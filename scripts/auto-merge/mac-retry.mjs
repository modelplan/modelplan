// SPDX-License-Identifier: MIT
// #2724: a PR that left the merge queue only because GitHub gave no hosted Mac is submitted again without a person.
// This file reads the evidence; decide.mjs (queueHold) decides on it. Everything that cannot be read, or that is not a
// confirmed missing Mac, leaves the removal as it was: a failed queue check that holds the head.
import { all } from "./queue-removals.mjs";
import { GATE_APP, queueHold, removalsAt } from "./decide.mjs";
import { readQueue } from "../merge-gates/gui-defer.mjs";
import { readCapacityOnly, readLatestJobs } from "../merge-gates/hosted-retry.mjs";
import { FILE_LIST_LIMIT, prPaths } from "../merge-gates/rules.mjs";

const OK = new Set(["success", "skipped", "neutral"]);
const GATE = { context: "modelplan-gates", login: "modelplan-gates[bot]", id: GATE_APP.botId };
// How the group gate words a verdict whose reason is the missing Mac (queue-mac.mjs queueSmokeLayout, rules.mjs ciState).
const MAC_VERDICT = /^group (?:native-smoke |failed: )hosted Mac infrastructure: /;

// desktop.yml's MAC_PATHS (a test keeps them equal): a change here needs a hosted Mac in its merge group. The lander's
// checkout holds scripts/ only, so it cannot read the workflow.
export const MAC_PATHS = /^(desktop\/(native|cockpit|official-visuals|third-party)\/|desktop\/package(-lock)?\.json$|clients\/swift\/|codex\/cli-pin\.json$|schema\/app-cli\/|testdata\/contract-v1\/|cli\/go\.(mod|sum)$|cli\/internal\/(snapshot|digest|desktopcontract|contracttest)\/|(^|\/)Package\.(swift|resolved)$|\.github\/workflows\/(desktop|trusted-mac)\.yml$)/;
export const needsMac = (files) => files.length >= FILE_LIST_LIMIT || prPaths(files).some((path) => !path.endsWith(".md") && MAC_PATHS.test(path));

// Whether every failed job of a removed group is a confirmed missing hosted Mac. runs: every merge-group run of that commit.
// Each job counts with its latest result across all attempts of its run (#2790).
// Commit statuses are the other way a group fails, so none but the gate's own may have failed, and the gate must have
// named the missing Mac.
async function onlyMacMissing(gh, { group, runs }) {
  try {
    if (!runs.length || runs.some((run) => run.status !== "completed")) return false;
    const failed = runs.filter((run) => !OK.has(run.conclusion));
    if (!failed.length) return false;
    for (const run of failed) if (!await readCapacityOnly(gh, await readLatestJobs(gh, run))) return false;
    const newest = new Map();
    // GitHub lists commit statuses newest first.
    for (const status of await all(gh, `/commits/${group}/statuses`)) if (!newest.has(status.context)) newest.set(status.context, status);
    const gate = newest.get(GATE.context);
    newest.delete(GATE.context);
    return gate?.state === "failure" && gate.creator?.login === GATE.login && gate.creator?.id === GATE.id && MAC_VERDICT.test(gate.description ?? "")
      && [...newest.values()].every((status) => status.state === "success");
  } catch { return false; }
}

// The numbers that this run submitted, per client. GitHub shows a submission in the queue only some seconds later, and several
// PRs usually lose their Mac together, so a retry sees them as queued. Only a submission counts here: a PR that the full
// admission refuses, for whatever reason, never stops the next one. Neither does one whose submission GitHub refused.
const submitted = new WeakMap();
export function recordSubmissions(gh, send) {
  const numbers = new Set();
  submitted.set(gh, numbers);
  return async (path, ...rest) => {
    const number = Number(/^\/pulls\/(\d+)\//.exec(path)?.[1]);
    try {
      const response = await send(path, ...rest);
      numbers.add(number);
      return response;
    } catch (e) {
      // Without an answer the submission may have arrived.
      if (!/^HTTP [24]\d\d\b/.test(e?.message)) numbers.add(number);
      throw e;
    }
  };
}

// The number of another PR in the queue that needs a hosted Mac, or null.
async function queuedMac(gh, repo, own) {
  const queued = (await readQueue(gh, repo)).map((entry) => entry.pullRequest?.number);
  for (const number of new Set([...queued, ...submitted.get(gh) ?? []])) {
    if (!Number.isSafeInteger(number)) throw new Error("unreadable merge queue entry");
    if (number !== own && needsMac(await all(gh, `/pulls/${number}/files`))) return number;
  }
  return null;
}

async function waitsFor(gh, repo, own) {
  const queued = await queuedMac(gh, repo, own).catch(() => undefined);
  if (queued === undefined) return "no hosted Mac before, and the merge queue is unreadable now";
  return queued === null ? null : `no hosted Mac before, waits for the Mac PR #${queued} in the merge queue`;
}

// groups: the merge group of each failed-checks removal event, {group, runs}. Returns the PR with onlyMacMissing on each such
// event, and with macRetry when the queue's missing Mac is the only thing that failed at this head: {waits}, the reason to
// wait with a retry that is due, or null.
export async function readMacRetry(gh, pr, repo, groups, now) {
  const committed = pr.commits?.nodes?.[0]?.commit?.committedDate;
  const mine = removalsAt(pr.timelineItems.nodes, committed, pr.headRefOid);
  const failed = mine.filter((event) => event.reason === "failed_checks");
  if (!failed.length || mine.some((event) => event.reason === "manual")) return pr;
  for (const event of failed) if (!Number.isFinite(Date.parse(event.createdAt)) || !await onlyMacMissing(gh, groups.get(event))) return pr;
  const nodes = pr.timelineItems.nodes.map((event) => failed.includes(event) ? { ...event, onlyMacMissing: true } : event);
  const judged = { ...pr, timelineItems: { ...pr.timelineItems, nodes } };
  const held = queueHold(nodes, committed, now, false, pr.headRefOid);
  return { ...judged, macRetry: { waits: held ?? await waitsFor(gh, repo, pr.number) } };
}
