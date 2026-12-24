// SPDX-License-Identifier: MIT
// #3034: puts the one result (checks.mjs) beside the thirteen old results, for a replay of finished runs and for the day both
// stand side by side. Read-only. Each failed or cancelled attempt of the thirteen workflows in the window is one case, judged
// with the newest run of every other workflow that had started by the time that attempt ended. --green adds that many of the
// newest green commits per event, which must stay green. A commit is held to the cockpit shard list of its own workflow, because
// that list grew during the replayed week; the live verdict holds it to main's. For commits from before today's scope rule the
// recorded scope is taken as it is (scopeRecomputed: false).
//   node scripts/ci-ok/checks-compare.mjs --from 2026-12-17T00:00:00Z --to 2026-12-24T00:00:00Z [--green 100] [--reserve 3000] [--out cases.json]
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import resultNames from "./results.json" with { type: "json" };
import { checksVerdict, FAMILIES, newestRuns, readScope } from "./checks.mjs";

const CI = ".github/workflows/ci.yml";
const short = (path) => path.slice(path.lastIndexOf("/") + 1, -".yml".length);
// The merge that published the native result jobs.
const NATIVE_RESULTS = "2026-12-19T19:49:45Z";
const BAD = ["failure", "cancelled", "timed_out", "startup_failure"];

// What the old side said: Map(path -> conclusion, or "absent"). Before the native result jobs (2026-12-19) seven workflows
// ended in a job named "result" and the other six had none; the gate read the run of those, so its conclusion stands in.
export function oldResults(runs) {
  const ci = runs.find((run) => run.path === CI);
  const grouped = ci?.jobs?.some((job) => job.name === "shared-queue-scope" && job.conclusion !== "skipped");
  return new Map(FAMILIES.map((path) => {
    const run = grouped ? ci : runs.find((other) => other.path === path), jobs = run?.jobs ?? [];
    const own = jobs.filter((job) => job.name === resultNames[path]);
    if (own.length || grouped) return [path, own.length === 1 ? own[0].conclusion ?? "unfinished" : "absent"];
    const early = jobs.filter((job) => job.name === "result");
    if (early.length === 1) return [path, early[0].conclusion ?? "unfinished"];
    return [path, run && run.created_at < NATIVE_RESULTS ? run.conclusion ?? "unfinished" : "absent"];
  }));
}

// Before the native result jobs a pull request started only some of the thirteen, so there the comparison is limited to the
// workflows that had a result job. A merge group ran all of them, then as now.
export function comparable({ event, runs }) {
  const has = (path, name) => runs.some((run) => run.path === path && (run.jobs ?? []).some((job) => job.name === name));
  return event === "merge_group" || FAMILIES.some((path) => has(path, resultNames[path])) ? FAMILIES : FAMILIES.filter((path) => has(path, "result"));
}

// Which families each side calls red. Old "absent" and "unfinished" are not green either, so they are named, not dropped.
export function compare(input) {
  const verdict = checksVerdict(input), whole = comparable(input), old = new Map([...oldResults(input.runs)].filter(([path]) => whole.includes(path)));
  const names = new Set(FAMILIES.map(short)), inside = new Set(whole.map(short));
  const deferred = new Set(verdict.pending.filter((text) => text.includes("deferred until")).map((text) => text.split(":")[0]));
  const oldRed = [...old].filter(([path, result]) => result !== "success" && !(result === "skipped" && deferred.has(short(path)))).map(([path]) => short(path)).sort();
  const newRed = [...new Set(verdict.problems.map((text) => text.split(":")[0]).map((name) => (names.has(name) ? name : "whole")).filter((name) => name === "whole" || inside.has(name)))].sort((a, b) => (b === "whole") - (a === "whole") || (a < b ? -1 : 1));
  const oldState = oldRed.length ? "failure" : deferred.size ? "pending" : "success";
  const newState = whole.length === FAMILIES.length ? verdict.state : newRed.length ? "failure" : deferred.size ? "pending" : "success";
  return { oldState, newState, limited: whole.length < FAMILIES.length, same: oldState === newState, sameFamilies: newRed[0] === "whole" ? oldRed.length > 0 : oldRed.join() === newRed.join(),
    old: Object.fromEntries([...old].map(([path, result]) => [short(path), result])), oldRed, newRed, problems: verdict.problems, pending: verdict.pending };
}

async function main() {
  const { client } = await import("../merge-gates/github.mjs");
  const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
  const from = arg("from"), to = arg("to"), green = Number(arg("green", "0")), reserve = Number(arg("reserve", "3000")), out = arg("out"), repo = process.env.GITHUB_REPOSITORY;
  if (![from, to].every((time) => Number.isFinite(Date.parse(time ?? ""))) || !Number.isInteger(green) || !Number.isInteger(reserve) || !repo) throw new Error("usage: --from <time> --to <time> [--green <n>] [--reserve <n>] [--out <file>], with GITHUB_REPOSITORY");
  const budgets = new Map(), gh = client({ token: process.env.GITHUB_TOKEN, repo, budgets });
  // A busy half day costs about 1000 requests of the token's 15000 an hour. The rest belongs to whoever shares the token.
  const enough = () => { if ([...budgets.values()].some((b) => b.reset * 1000 > Date.now() && b.remaining < reserve)) throw new Error(`stopped: fewer than ${reserve} API requests left this hour`); };
  // Few requests at a time; a failed read makes the case unreadable, never green.
  const each = async (items, work, width = 12) => { const queue = [...items.entries()], result = []; await Promise.all(Array.from({ length: width }, async () => { for (let next; (next = queue.shift());) result[next[0]] = await work(next[1]); })); return result; };

  const cases = new Map(), greens = new Map();
  // GitHub lists at most 1000 runs per query, so the window is read in parts of four hours.
  const PART = 4 * 36e5, parts = [];
  for (const event of ["pull_request", "merge_group"]) for (const path of FAMILIES) for (let at = Date.parse(from); at < Date.parse(to); at += PART) parts.push({ event, path, at });
  const time = (value) => `${new Date(value).toISOString().slice(0, 19)}Z`;
  await each(parts, async ({ event, path, at }) => {
    const span = `${time(at)}..${time(Math.min(at + PART, Date.parse(to)) - 1000)}`;
    const { items, complete } = await gh.pages(`/actions/workflows/${short(path)}.yml/runs?event=${event}&created=${span}`, "workflow_runs", 1000);
    if (!complete) throw new Error(`${short(path)} ${span}: more than 1000 runs`);
    for (const run of items) {
      if (run.head_repository?.full_name !== repo) continue;
      if (path === CI && run.conclusion === "success") greens.set(`${event} ${run.head_sha}`, run);
      for (let attempt = 1; attempt <= run.run_attempt; attempt++) if (attempt < run.run_attempt || BAD.includes(run.conclusion))
        cases.set(`${run.id}/${attempt}`, { run, attempt });
    }
  });
  for (const event of ["pull_request", "merge_group"]) {
    const list = [...greens.values()].filter((run) => run.event === event).sort((a, b) => b.id - a.id).slice(0, green);
    for (const run of list) if (!cases.has(`${run.id}/${run.run_attempt}`)) cases.set(`${run.id}/${run.run_attempt}`, { run, attempt: run.run_attempt, green: true });
  }
  console.log(`cases: ${cases.size}`);

  const lists = new Map(), jobs = new Map(), scopes = new Map();
  const once = (map, key, read) => { if (!map.has(key)) map.set(key, read()); return map.get(key); };
  const jobsOf = (run) => once(jobs, `${run.id}/${run.run_attempt}`, () => gh.runJobs(run, 1000, { historical: true }));
  const judged = await each([...cases.values()], async ({ run, attempt, green: isGreen }) => {
    const { event, head_sha: sha } = run, about = { event, sha, workflow: short(run.path), run: run.id, attempt, green: !!isGreen };
    try {
      enough();
      const all = await once(lists, `${event} ${sha}`, () => gh.all(`/actions/runs?head_sha=${sha}&event=${event}`, "workflow_runs", 1000));
      const own = attempt === run.run_attempt ? run : { ...await gh.get(`/actions/runs/${run.id}/attempts/${attempt}`), run_attempt: attempt };
      const ended = isGreen ? Infinity : Date.parse(own.updated_at);
      const chosen = newestRuns(all.filter((other) => Date.parse(other.created_at) <= ended && other.path !== run.path), { event, sha, repo });
      const runs = await Promise.all([own, ...chosen].map(async (other) => ({ ...other, jobs: await jobsOf(other) })));
      const earlierCi = event === "pull_request" ? await Promise.all(all.filter((other) => other.path === CI && other.run_number < runs.find((r) => r.path === CI)?.run_number).map(async (other) => ({ ...other, jobs: await jobsOf(other) }))) : [];
      let scope = null, shards, todaysRule = true, scopeError = null;
      try { ({ scope, shards, todaysRule } = await once(scopes, `${event} ${sha}`, () => readScope(event, sha, runs, repo))); shards ??= undefined; if (!todaysRule) scope = new Map([...scope.keys()].map((key) => [key, false])); } catch (e) { scopeError = String(e.message).split("\n")[0]; }
      return { ...about, conclusion: own.conclusion, scopeError, scopeRecomputed: !!scope && todaysRule, ...compare({ event, sha, runs, scope, shards, earlierCi }) };
    } catch (e) { return { ...about, unreadable: String(e.message).split("\n")[0].slice(0, 200) }; }
  });
  if (out) writeFileSync(out, JSON.stringify(judged, null, 1));
  const count = (test) => judged.filter(test).length;
  for (const event of ["pull_request", "merge_group"]) {
    const of = (test) => count((c) => c.event === event && test(c));
    console.log(`${event}: ${of((c) => !c.green)} failed or cancelled attempts, ${of((c) => c.green)} green commits; limited to the workflows with a result ${of((c) => c.limited)}; same verdict ${of((c) => c.same)}, other verdict ${of((c) => c.same === false)}, same families ${of((c) => c.sameFamilies)}, scope recomputed ${of((c) => c.scopeRecomputed)}, scope unreadable ${of((c) => c.scopeError)}, runs unreadable ${of((c) => c.unreadable)}`);
  }
  if (count((c) => !c.same)) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  main().catch((e) => { console.error(String(e.message)); process.exitCode = 2; });
