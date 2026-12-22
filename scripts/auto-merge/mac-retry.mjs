// SPDX-License-Identifier: MIT
// #2724: a PR that left the merge queue only because GitHub gave no hosted Mac is submitted again without a person.
// This file reads the evidence; decide.mjs (queueHold) decides on it. Everything that cannot be read, or that is not a
// confirmed missing Mac, leaves the removal as it was: a failed queue check that holds the head.
import { all } from "./queue-removals.mjs";
import { decide, GATE_APP, inScope, MAC_SUBMISSIONS, macLimitUntil, OVERLAP_LABEL, parseSwitch, queueHold, removalsAt } from "./decide.mjs";
import { readQueue } from "../merge-gates/gui-defer.mjs";
import { readCapacityOnly } from "../merge-gates/hosted-retry.mjs";
import { FILE_LIST_LIMIT, prPaths, TRUSTED } from "../merge-gates/rules.mjs";

const OK = new Set(["success", "skipped", "neutral"]);
const GATE = { context: "modelplan-gates", login: "modelplan-gates[bot]", id: GATE_APP.botId };
// How the group gate words a verdict whose reason is the missing Mac (queue-mac.mjs queueSmokeLayout, rules.mjs ciState).
const MAC_VERDICT = /^group (?:native-smoke |failed: )hosted Mac infrastructure: /;

// desktop.yml's MAC_PATHS (a test keeps them equal): a change here needs a hosted Mac in its merge group. The lander's
// checkout holds scripts/ only, so it cannot read the workflow.
export const MAC_PATHS = /^(desktop\/(native|cockpit|official-visuals|third-party)\/|desktop\/package(-lock)?\.json$|clients\/swift\/|codex\/cli-pin\.json$|schema\/app-cli\/|testdata\/contract-v1\/|cli\/go\.(mod|sum)$|cli\/internal\/(snapshot|digest|desktopcontract|contracttest)\/|(^|\/)Package\.(swift|resolved)$|\.github\/workflows\/(desktop|trusted-mac)\.yml$)/;
export const needsMac = (files) => files.length >= FILE_LIST_LIMIT || prPaths(files).some((path) => !path.endsWith(".md") && MAC_PATHS.test(path));

// Whether every failed job of a removed group is a confirmed missing hosted Mac. runs: every merge-group run of that commit.
// Commit statuses are the other way a group fails, so none but the gate's own may have failed, and the gate must have
// named the missing Mac.
async function onlyMacMissing(gh, { group, runs }) {
  try {
    if (!runs.length || runs.some((run) => run.status !== "completed")) return false;
    const failed = runs.filter((run) => !OK.has(run.conclusion));
    if (!failed.length) return false;
    for (const run of failed) if (!await readCapacityOnly(gh, await gh.runJobs(run))) return false;
    const newest = new Map();
    // GitHub lists commit statuses newest first.
    for (const status of await all(gh, `/commits/${group}/statuses`)) if (!newest.has(status.context)) newest.set(status.context, status);
    const gate = newest.get(GATE.context);
    newest.delete(GATE.context);
    return gate?.state === "failure" && gate.creator?.login === GATE.login && gate.creator?.id === GATE.id && MAC_VERDICT.test(gate.description ?? "")
      && [...newest.values()].every((status) => status.state === "success");
  } catch { return false; }
}

// The number of another queued PR that needs a hosted Mac, or null.
async function queuedMac(gh, repo, own) {
  for (const { pullRequest } of await readQueue(gh, repo)) {
    const number = pullRequest?.number;
    if (!Number.isSafeInteger(number)) throw new Error("unreadable merge queue entry");
    if (number !== own && needsMac(await all(gh, `/pulls/${number}/files`))) return number;
  }
  return null;
}

// Per client, so per run. Several PRs usually lose their Mac together, and a submission shows in the queue only some
// seconds later: one run therefore submits at most one of them. turn: the PR that has it. Only the lander is registered
// here, with the PRs its run may touch (sw, only); the read-only shadow report shares the reads and never comments.
const landers = new WeakMap();
const turns = new WeakMap();
export const serveMacRetries = (gh, { out, sw, only }) => {
  landers.set(gh, { out, covers: (number) => inScope(sw, number) && (only === null || only === number) });
};

async function waitsFor(gh, pr, repo, now) {
  // Take no turn for a PR that this run does not submit anyway.
  const ready = decide({ ...pr, autoMergeRequest: null }, { sw: parseSwitch("on"), required: [GATE.context], now, repo, releaseFreeze: false, higherWaiting: false });
  if (ready.action !== "arm" || (pr.labels?.nodes ?? []).some((label) => label?.name === OVERLAP_LABEL)) return null;
  if (landers.get(gh)?.covers(pr.number) === false) return null;
  const queued = await queuedMac(gh, repo, pr.number).catch(() => undefined);
  if (queued === undefined) return "no hosted Mac before, and the merge queue is unreadable now";
  if (queued !== null) return `no hosted Mac before, waits for the Mac PR #${queued} in the merge queue`;
  if (!turns.has(gh)) turns.set(gh, pr.number);
  return turns.get(gh) === pr.number ? null : `no hosted Mac before, #${turns.get(gh)} is submitted first`;
}

// The one line that the PR gets when its submissions of a day are used up. The marker names the head and the next time, so
// later runs do not repeat it, and only the lander's own account counts.
async function tellLimit(gh, pr, until, since) {
  const lander = landers.get(gh);
  if (!lander?.covers(pr.number)) return;
  const next = new Date(until).toISOString();
  const marker = `<!-- lander-mac-retry: ${pr.headRefOid} ${next} -->`;
  try {
    const comments = await all(gh, `/issues/${pr.number}/comments?since=${encodeURIComponent(since)}`);
    if (comments.some((comment) => comment.user?.id === TRUSTED.id && String(comment.body).includes(marker))) return;
    await gh.post(`/issues/${pr.number}/comments`, { body: `The merge queue got no hosted Mac for this head, and this PR had ${MAC_SUBMISSIONS} submissions in 24 hours. The lander may try ${pr.headRefOid.slice(0, 12)} again after ${next}.\n\n${marker}` }, { retry: false });
  } catch { lander.out(`::warning::#${pr.number}: the comment on the missing hosted Mac was not posted; the next run tries again`); }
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
  const until = macLimitUntil(nodes, now);
  if (until !== null) await tellLimit(gh, pr, until, mine.at(-1).createdAt);
  const held = queueHold(nodes, committed, now, false, pr.headRefOid);
  return { ...judged, macRetry: { waits: held ?? await waitsFor(gh, judged, repo, now) } };
}
