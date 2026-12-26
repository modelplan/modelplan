// SPDX-License-Identifier: MIT
// #2737: the ordinary wakes that wait for the publisher. #3666: a group completion can replace a waiting completion of the
// same group, so the drain still reads group subjects alongside PR subjects. GitHub's run list is the record: every wake is a merge-gates run
// whose name holds its subject, and a run that a newer wake replaced stays listed as cancelled. A failed or timed-out run may
// not have reached its own subject, so it counts as well. Which of them were served stands in a notice annotation of the drain that
// served them (#2823): event runs cannot write the Actions cache. Without that notice they are all evaluated again.
import { CONTEXT, PR_GUI_TITLE } from "./rules.mjs";

export const WAITING_MS = 2 * 3_600_000;
// Only the first subject may start later than this in one drain. The rest stays recorded, and the run fails so that its own subject does too.
export const DRAIN_MS = 4 * 60_000;
// A subject whose evaluation fails is tried again by later drains, behind the others, and then left to the schedule. One
// that needed no evaluation takes no place in the notice.
export const SERVE_TRIES = 3, NOTHING_TO_DO = SERVE_TRIES + 1;
// GitHub's lists and GraphQL answers may miss what happened less than this ago (measured: a few seconds). The notice names every
// wake served in this time: about 50 at 520 wakes an hour.
export const LAG_MS = 5 * 60_000;
const LIST_LIMIT = 1000; // GitHub returns no more runs than this for a filtered list.

export const PROGRESS_TITLE = "merge-gates drain";
const PROGRESS = /^served through (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z), tries:((?: \d+\.\d+=[1-3])*)$/;
const NOTICE_RUNS = 200; // The runner cuts a notice at 4096 characters.
// #2889: a lost runner leaves no notice, and many listed runs were no drain, so the search for the last one goes this many job
// reads back. On 2026-12-23 it lay up to 33 back.
const NOTICE_JOB_READS = 50;
const PULL_PAGES = 5;
// #3267: a second notice says when a drain last picked a pending head (picksNotice). It has a title of its own, so a reader that
// does not know it loses nothing. The same head is picked again only after PICK_AGAIN_MS.
export const PICKS_TITLE = "merge-gates pending picks", PICK_AGAIN_MS = 15 * 60_000;
const PICKS = /^picked:((?: [0-9a-f]{40}=\d{10})*)$/;
const NOTICE_PICKS = 60;

const runKey = (run) => `${run.id}.${run.run_attempt ?? 1}`;
// When a run was replaced or ended. A run still waiting when a drain lists gets a later time than that drain's.
const endedAt = (run) => Date.parse(run.updated_at);
// progress: { through, tries }. Runs that ended up to `through` are finished, except as `tries` (run key -> tries) says.
export const triesOf = ({ through, tries }, run) => tries.get(runKey(run)) ?? (endedAt(run) <= through ? SERVE_TRIES : 0);
export const setTries = ({ tries }, run, n) => tries.set(runKey(run), n);

// The notice's text. runs: all listed ones and the drain's own; left: those of them that this drain did not reach.
export function progressNotice(progress, runs, left, listedAt) {
  const before = (list) => list.map((run) => endedAt(run) - 1000).filter(Number.isFinite); // The drain's own run has not ended.
  let through = Math.min(listedAt - LAG_MS, ...before(left.filter((run) => !triesOf(progress, run))));
  const entries = runs.map((run) => ({ run, tries: triesOf(progress, run) }))
    .filter(({ run, tries }) => tries > 0 && (endedAt(run) <= through ? tries < SERVE_TRIES : tries <= SERVE_TRIES)).sort((a, b) => a.tries - b.tries);
  // What has no place is served again, so it must not lie before `through`.
  through = Math.min(through, ...before(entries.slice(NOTICE_RUNS).map(({ run }) => run)));
  return `served through ${new Date(Math.max(0, through)).toISOString()}, tries:${entries.slice(0, NOTICE_RUNS).map(({ run, tries }) => ` ${runKey(run)}=${tries}`).join("")}`;
}

// picks: head -> time of its last pick. Those of heads that no open PR has any more are dropped, then the oldest.
export const picksNotice = (picks, pulls) => `picked:${[...picks].filter(([head]) => !pulls?.complete || pulls.open.some((pull) => pull.headRefOid === head))
  .sort(([, a], [, b]) => b - a).slice(0, NOTICE_PICKS).map(([head, at]) => ` ${head}=${Math.floor(at / 1000)}`).join("")}`;
// A notice that is missing or cannot be read means that nothing was picked: that costs an evaluation and skips none.
const readPicks = (notices) => new Map((PICKS.exec(notices.find(({ title }) => title === PICKS_TITLE)?.message ?? "")?.[1] ?? "").trim().split(" ")
  .filter(Boolean).map((x) => x.split("=")).map(([head, at]) => [head, at * 1000]));

// The notice of the last drain that left one; an older one only says less. One that cannot be read throws. search counts the
// job reads.
async function readProgress(gh, runs, search) {
  for (const run of runs.sort((a, b) => endedAt(b) - endedAt(a)).slice(0, NOTICE_JOB_READS)) {
    search.jobReads++;
    const jobs = (await gh.runJobs(run, 100, { historical: true })).filter(({ name }) => /^gates\b/.test(name));
    // A skipped gate job ran no step, so it left no notice: a run for a group that left the queue (group-gone.mjs).
    for (const job of jobs.filter(({ conclusion }) => conclusion !== "skipped")) {
      const annotations = await gh.all(`/check-runs/${job.id}/annotations`, null, 100);
      const notices = annotations.filter(({ title }) => title === PROGRESS_TITLE);
      if (!notices.length) continue;
      const [, through, list] = PROGRESS.exec(notices[0].message) ?? [];
      if (notices.length > 1 || !through) throw new Error(`run ${run.id}: invalid drain notice`);
      if (!(Date.parse(through) <= endedAt(run))) throw new Error(`run ${run.id}: drain notice from after its end`);
      return { through: Date.parse(through), picks: readPicks(annotations), tries: new Map(list.trim().split(" ").filter(Boolean).map((x) => x.split("=")).map(([k, n]) => [k, Number(n)])) };
    }
  }
  throw new Error("no earlier drain left a notice");
}

// { runs, progress }. An unreadable or incomplete run list throws; unreadable progress means that nothing was served.
export async function waitingRuns(gh, log, now = Date.now()) {
  const iso = (ago) => new Date(now - ago).toISOString();
  const list = (status, created, max) => gh.pages(`/actions/workflows/merge-gates.yml/runs?branch=main&status=${status}${created}`, "workflow_runs", max);
  // Only the replaced runs are many enough to need a list per hour; each list costs at least one request in every drain.
  const both = [`&created=>=${iso(WAITING_MS)}`], hours = [`&created=>=${iso(WAITING_MS / 2)}`, `&created=${iso(WAITING_MS)}..${iso(WAITING_MS / 2)}`];
  const [succeeded, ...lists] = await Promise.all([list("success", "", 100),
    ...[["cancelled", hours], ["failure", both], ["timed_out", both]].flatMap(([status, times]) => times.map((created) => list(status, created, LIST_LIMIT)))]);
  if (lists.some(({ items, complete }) => !complete || items.length >= LIST_LIMIT)) throw new Error("list of waiting runs incomplete");
  const wakes = (items) => items.filter((run) => ["workflow_run", "issue_comment"].includes(run.event)); // The others keep their own path.
  const runs = [...new Map(wakes(lists.flatMap(({ items }) => items)).map((run) => [run.id, run])).values()];
  const earlier = [...wakes(succeeded.items), ...runs.filter((run) => run.conclusion === "failure")];
  const search = { jobReads: 0, listed: earlier.length };
  const found = await readProgress(gh, earlier, search).catch((e) => {
    log({ warning: "served wakes unknown", why: String(e).slice(0, 160), ...search });
    return null;
  });
  if (found) log({ drainNotice: "found", ...search });
  return { runs, progress: found ?? { through: 0, tries: new Map(), picks: new Map() } };
}

// A run of desktop.yml with the exact title of a PR GUI run is about that PR; every other run is about its own head. The run
// that serves itself (evaluate.mjs) and the one that reads its name later both decide here.
export const headOrPr = (head, title) => {
  const pr = PR_GUI_TITLE.exec(title || "")?.[1];
  return pr ? { pr: Number(pr) } : { head };
};

// The names that merge-gates.yml gives its ordinary wakes. null: the name says no subject, so anything may be waiting.
// Only the desktop form carries a title, always at the end, so no title can pass for another form.
export function subjectOf(title) {
  const [, pr, group, branch, head, lifecycle, desktop, text] = new RegExp("^merge-gates (?:PR #([1-9]\\d*)|group ([0-9a-f]{40}) (gh-readonly-queue/main/\\S+)"
    + "|PR head ([0-9a-f]{40})( lifecycle)?|desktop ([0-9a-f]{40})(?: (.*))?)$").exec(title ?? "") ?? [];
  return pr ? { pr: Number(pr) } : group ? { group, branch } : head ? { head, ...(lifecycle && { lifecycle: true }) } : desktop ? headOrPr(desktop, text) : null;
}

// One entry per subject with all its runs: fewest failed tries first, then oldest first. own: the drain's run, the newest
// wake ({ id, run_attempt, subject, created_at }). all: a run without a readable subject waits, so only an evaluation of everything serves it.
export function waitingSubjects(runs, progress, own) {
  const subjects = new Map();
  let all = false;
  const add = (run, subject, at) => {
    const tries = triesOf(progress, run);
    if (tries >= SERVE_TRIES) return;
    all ||= !subject;
    const key = subject ? `${subject.pr ?? ""}/${subject.head ?? ""}/${subject.group ?? ""}` : "";
    const entry = subjects.get(key) ?? { ...subject, runs: [], tries, at, newest: -Infinity };
    entry.runs.push(run);
    entry.tries = Math.min(entry.tries, tries);
    entry.at = Math.min(entry.at, at);
    entry.newest = Math.max(entry.newest, Date.parse(run.created_at));
    entry.branch ??= subject?.branch;
    entry.lifecycle ||= subject?.lifecycle;
    entry.retried ||= tries > 0;
    subjects.set(key, entry);
  };
  for (const run of runs) if (run.id !== own.id) add(run, subjectOf(run.display_title), Date.parse(run.created_at) || 0);
  if (own.subject) add(own, own.subject, Infinity);
  return { all, subjects: [...subjects.values()].sort((a, b) => a.tries - b.tries || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)) };
}

// All open PRs, the PRs that a subject names, and the gate of every head among them, in one request per 100 open PRs. What changes
// between two pages is newer than `at`; a count that no longer fits makes the answer incomplete.
export async function readPulls(gh, repo, subjects) {
  const [owner, name] = repo.split("/"), at = Date.now();
  const heads = subjects.flatMap(({ head }) => head ?? []), numbers = subjects.flatMap(({ pr }) => pr ?? []);
  const read = async (cursor, subjectFields = "") => (await gh.graphql(`query Pulls($owner: String!, $name: String!, $cursor: String) { repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 100, after: $cursor) { totalCount pageInfo { hasNextPage endCursor } nodes { ...pull } }
    ${subjectFields} } }
    fragment gate on Commit { oid status { context(name: "${CONTEXT}") { state } } }
    fragment pull on PullRequest { number state isDraft headRefOid updatedAt isInMergeQueue autoMergeRequest { enabledAt }
      labels(first: 100) { nodes { name } } commits(last: 1) { nodes { commit { ...gate } } } }`, { owner, name, cursor })).repository;
  const repository = await read(null, [...heads.map((sha, i) => `h${i}: object(oid: "${sha}") { ...gate }`),
    ...numbers.map((n, i) => `p${i}: pullRequest(number: ${n}) { ...pull }`)].join("\n"));
  let page = repository.pullRequests;
  const open = [...page.nodes];
  for (let n = 1; page.pageInfo.hasNextPage && n < PULL_PAGES; n++) {
    page = (await read(page.pageInfo.endCursor)).pullRequests;
    open.push(...page.nodes);
  }
  const named = numbers.map((_, i) => repository[`p${i}`]);
  const commits = [...heads.map((_, i) => repository[`h${i}`]), ...[...open, ...named].flatMap((pull) => pull?.commits.nodes.map(({ commit }) => commit))];
  return { at, open, named, complete: !page.pageInfo.hasNextPage && page.totalCount === open.length,
    gates: new Map(commits.filter((commit) => commit?.oid).map(({ oid, status }) => [oid, status?.context?.state ?? "NONE"])) };
}

const readyPull = (pull) => pull.state === "OPEN" && !pull.isDraft && !pull.labels?.nodes.some((label) => ["hold", "overlap"].includes(label.name));

// "idle": the head has no success and belongs only to draft, closed or replaced PRs, none queued or with auto-merge, on an
// answer that has seen the wake's event. "withdraw": a success may stand on a head that is not eligible. null: evaluate it.
export function judge(pulls, { pr, head, group, lifecycle, newest, retried }) {
  if (group || !(pr || head)) return null;
  if (!pulls) return lifecycle ? "withdraw" : null;
  const named = pulls.named.find((pull) => pull && pull.number === pr);
  if (pr && !named) return null;
  const sha = head ?? named.headRefOid, gate = pulls.gates.get(sha);
  const own = [...(named ? [named] : []), ...pulls.open.filter((pull) => pull.headRefOid === sha && pull.number !== pr)];
  const seen = pulls.at - newest > LAG_MS || own.length > 0 && own.every((pull) => Date.parse(pull.updatedAt) > newest);
  // A withdrawal that failed before may still owe its groups.
  if (["NONE", "PENDING", "FAILURE", "ERROR"].includes(gate)) return seen && !retried && pulls.complete && own.every((pull) => (pull.state !== "OPEN" || pull.isDraft === true)
    && pull.isInMergeQueue === false && pull.autoMergeRequest === null) ? "idle" : null;
  const ready = own.some(readyPull);
  return !ready || lifecycle && !seen ? "withdraw" : null;
}

// #3267: a wake that GitHub's lists never showed is served by nobody. These open PRs may have lost one: ready, not queued, with a
// pending gate, not a subject of this drain and not picked a short time ago. hold and overlap count as not ready, as in an
// evaluation, which could only write "pending" there.
export const pendingPulls = (pulls, subjects, picks, now = Date.now()) => (pulls?.open ?? []).filter((pull) => readyPull(pull) && pull.isInMergeQueue === false
  && pulls.gates.get(pull.headRefOid) === "PENDING" && !(now - picks.get(pull.headRefOid) < PICK_AGAIN_MS)
  && !subjects.some(({ pr, head }) => pr === pull.number || head === pull.headRefOid));

const FINISHED = new Set(["ACTION_REQUIRED", "CANCELLED", "COMPLETED", "FAILURE", "NEUTRAL", "SKIPPED", "STALE", "STARTUP_FAILURE", "SUCCESS", "TIMED_OUT"]);
// The one of them to evaluate, or undefined: every check run and every other commit status has ended, and the gate is still
// pending. First those never picked, longest pending first, then the one whose pick is longest ago, so a PR that waits for a
// real reason gives way to the others. Check suites are not asked: an app that adds no check run leaves its suite queued for ever.
export async function lostPending(gh, repo, candidates, picks) {
  const [owner, name] = repo.split("/");
  const { repository } = await gh.graphql(`query PendingChecks($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
    ${candidates.map(({ headRefOid }, i) => `c${i}: object(oid: "${headRefOid}") { ...checks }`).join("\n")} } }
    fragment checks on Commit { status { context(name: "${CONTEXT}") { state createdAt } }
      statusCheckRollup { contexts { checkRunCountsByState { state count } statusContextCountsByState { state count } } } }`, { owner, name });
  const pickedAt = ({ head }) => picks.get(head) ?? 0;
  return candidates.flatMap(({ number, headRefOid: head }, i) => {
    const gate = repository[`c${i}`]?.status?.context, { checkRunCountsByState: checks, statusContextCountsByState: statuses } = repository[`c${i}`]?.statusCheckRollup?.contexts ?? {};
    const waiting = statuses?.reduce((n, { state, count }) => n + (["PENDING", "EXPECTED"].includes(state) ? count : 0), 0);
    // The one pending status is the gate itself.
    return gate?.state === "PENDING" && waiting === 1 && checks?.some(({ count }) => count) && checks.every(({ state, count }) => !count || FINISHED.has(state))
      ? [{ number, head, since: Date.parse(gate.createdAt) }] : [];
  }).sort((a, b) => pickedAt(a) - pickedAt(b) || a.since - b.since || a.number - b.number)[0];
}
