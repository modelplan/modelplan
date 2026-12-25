// SPDX-License-Identifier: MIT
// #3336: a merge group tests exactly the commit that lands, so the push to main starts no second test run. A commit that
// reaches main without such a group was not tested by it and is reported as an issue. Run by lander-main-push.yml on every
// push to main. It is an alarm: it starts no test, posts no status and stops no merge.
//
//   node scripts/merge-gates/main-arrivals.mjs   needs GITHUB_TOKEN (actions: read, contents: read, issues: write),
//                                                GITHUB_REPOSITORY, BEFORE and AFTER (the push's old and new head)
import { client } from "./github.mjs";

export const LABEL = "main-without-group";
export const QUEUE_BRANCH = "gh-readonly-queue/main/";
// The queue merges a few entries at once (max_entries_to_merge). A push that needs more steps than this is no queue landing.
export const MAX_COMMITS = 40;
// A group can end, or appear in the run list, shortly after its commit landed. Nine pauses of a minute stay inside the
// fifteen minutes the report has.
export const ATTEMPTS = 10, PAUSE_MS = 60_000;

// The commits this push put on main's first-parent line, newest first. A branch's own commits arrive through their merge
// commit. complete is false when the old head is not on that line (a rewind, a rewrite) or is too far back.
export async function arrivals(gh, before, after) {
  const commits = [];
  let sha = after;
  while (sha && sha !== before) {
    if (commits.length === MAX_COMMITS) return { commits, complete: false };
    commits.push(sha);
    sha = (await gh.get(`/git/commits/${sha}`)).parents[0]?.sha;
  }
  return { commits, complete: sha === before };
}

// "passed", "unfinished" or "missing": what the merge groups whose head is this commit say. ci.yml is the only workflow a
// group starts (it calls every other one), so its merge_group run is the group.
export async function groupOf(gh, sha) {
  const page = await gh.get(`/actions/workflows/ci.yml/runs?head_sha=${sha}&event=merge_group&per_page=100`);
  const runs = page.workflow_runs.filter((r) => r.head_sha === sha && r.event === "merge_group" && r.head_branch?.startsWith(QUEUE_BRANCH));
  if (runs.some((r) => r.status === "completed" && r.conclusion === "success")) return "passed";
  return runs.some((r) => r.status !== "completed") ? "unfinished" : "missing";
}

const WHY = {
  missing: "no successful merge group has this commit as its head",
  unfinished: "its merge group had not finished",
  unread: "its merge group could not be read",
};

// [{sha, why}] for the commits of one push that no successful group covers. A read that fails is a finding, never a pass.
export async function uncovered(gh, before, after, { sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)) } = {}) {
  let line;
  try { line = await arrivals(gh, before, after); }
  catch { return [{ sha: after, why: "the commits of this push could not be read" }]; }
  let open = line.commits.map((sha) => ({ sha, state: "missing" }));
  for (let attempt = 1; open.length && attempt <= ATTEMPTS; attempt++) {
    if (attempt > 1) await sleep(PAUSE_MS);
    for (const c of open) c.state = await groupOf(gh, c.sha).catch(() => "unread");
    open = open.filter((c) => c.state !== "passed");
  }
  const found = open.map((c) => ({ sha: c.sha, why: WHY[c.state] }));
  if (!line.complete) found.push({ sha: after, why: `main was not followed back to its old head ${before.slice(0, 12)}` });
  return found;
}

// One issue per push; a second run of the same push (a re-run) adds nothing.
export async function report(gh, repo, before, after, found) {
  const marker = `<!-- ${LABEL} ${after} -->`;
  const known = await gh.all(`/issues?state=all&labels=${LABEL}&sort=created&direction=desc`, null, 100);
  const same = known.find((i) => i.body?.includes(marker));
  if (same) return same.number;
  try { await gh.post("/labels", { name: LABEL, color: "b60205", description: "A commit reached main without a successful merge group (#3336)" }); } catch { /* exists */ }
  const link = (sha) => `[\`${sha.slice(0, 12)}\`](https://github.com/${repo}/commit/${sha})`;
  const body = [
    "A push to main carried a commit that no successful merge group tested. Only the merge queue should land on main,",
    "and the push starts no second test run (#3336), so these commits may be untested.",
    "",
    `Push: \`${before.slice(0, 12)}\` to \`${after.slice(0, 12)}\``,
    "",
    ...found.map((f) => `- ${link(f.sha)}: ${f.why}`),
    "",
    "Find out who pushed, run the checks the commit needs, and close this issue.",
    "",
    marker,
  ].join("\n");
  return (await gh.post("/issues", { title: `main: ${after.slice(0, 12)} arrived without a successful merge group`, body, labels: [LABEL] })).number;
}

export async function run(env, { gh = client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY }), sleep, out = console.log } = {}) {
  const { BEFORE: before, AFTER: after, GITHUB_REPOSITORY: repo } = env;
  if (![before, after].every((sha) => /^[0-9a-f]{40}$/.test(sha ?? ""))) throw new Error("BEFORE and AFTER must be commit ids");
  const found = await uncovered(gh, before, after, { sleep });
  if (!found.length) { out(`every commit of this push has its merge group (${after})`); return { found, issue: null }; }
  const issue = await report(gh, repo, before, after, found);
  out(`::error::${found.length} finding(s) without a merge group, reported in #${issue}`);
  return { found, issue };
}

if (import.meta.url === `file://${process.argv[1]}`) await run(process.env);
