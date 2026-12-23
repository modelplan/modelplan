// SPDX-License-Identifier: MIT
// #2737: the ordinary wakes that wait for the publisher. GitHub's own run list is the record: every wake is a merge-gates run
// whose name holds its subject, and a run that a newer wake replaced stays listed as cancelled. A failed run may not have
// reached its own subject, so it counts as well. The evaluation cache only holds which of these runs were served
// (`served`: run id -> tries, SERVE_TRIES when finished); without it they are all evaluated again.
export const WAITING_MS = 2 * 3_600_000;
// Only the first subject may start later than this in one drain. The rest stays recorded, and the run fails so that its own subject does too.
export const DRAIN_MS = 4 * 60_000;
// A subject whose evaluation fails is tried again by later drains, behind the others, and then left to the schedule.
export const SERVE_TRIES = 3;
const LIST_LIMIT = 1000; // GitHub returns no more runs than this for a filtered list.

export async function waitingRuns(gh, now = Date.now()) {
  const since = new Date(now - WAITING_MS).toISOString();
  const lists = await Promise.all(["cancelled", "failure"].map((status) =>
    gh.pages(`/actions/workflows/merge-gates.yml/runs?branch=main&status=${status}&created=>=${since}`, "workflow_runs", LIST_LIMIT)));
  if (lists.some(({ items, complete }) => !complete || items.length >= LIST_LIMIT)) throw new Error("list of waiting runs incomplete");
  // Dispatches and the schedule keep their own path, and so does a lifecycle run (merge-gates-wake.mjs repeats it).
  return lists.flatMap(({ items }) => items).filter((run) => ["workflow_run", "issue_comment"].includes(run.event)
    && !/ lifecycle$/.test(run.display_title ?? ""));
}

// The names that merge-gates.yml gives its ordinary wakes. null: the name says no subject, so anything may be waiting.
export function subjectOf(title) {
  const [, pr] = /^merge-gates (?:desktop PR GUI|PR) #([1-9]\d*)(?: @ [0-9a-f]{40})?$/.exec(title ?? "") ?? [];
  if (pr) return { pr: Number(pr) };
  const [, kind, sha, branch] = /^merge-gates (PR head|group) ([0-9a-f]{40})(?: (gh-readonly-queue\/main\/\S+))?$/.exec(title ?? "") ?? [];
  return kind ? kind === "group" ? { group: sha, branch } : { head: sha } : null;
}

// One entry per subject with the ids of all its runs: fewest failed tries first, then oldest first. `own` ({ id, subject }) is
// the newest wake. all: a run without a readable subject waits, so only an evaluation of everything serves it.
export function waitingSubjects(runs, served, own) {
  const subjects = new Map();
  let all = false;
  const add = (id, subject, at) => {
    const tries = served[id] ?? 0;
    if (tries >= SERVE_TRIES) return;
    if (!subject) all = true;
    const key = subject ? `${subject.pr ?? ""}/${subject.head ?? ""}/${subject.group ?? ""}` : "";
    const entry = subjects.get(key) ?? { ...subject, ids: [], tries, at };
    entry.ids.push(id);
    entry.tries = Math.min(entry.tries, tries);
    entry.at = Math.min(entry.at, at);
    entry.branch ??= subject?.branch;
    subjects.set(key, entry);
  };
  for (const run of runs) if (run.id !== own.id) add(run.id, subjectOf(run.display_title), Date.parse(run.created_at) || 0);
  if (own.subject) add(own.id, own.subject, Infinity);
  return { all, subjects: [...subjects.values()].sort((a, b) => a.tries - b.tries || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)) };
}
