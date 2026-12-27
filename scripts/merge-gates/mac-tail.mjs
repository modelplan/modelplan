// SPDX-License-Identifier: MIT
// D547 (owner 2026-12-03): in the merge queue the macOS legs of a workflow run once for the last entry that needs them.
//
// The queue builds up to four groups at once and every group commit contains the groups before it, so each entry's
// own macOS legs only repeat what the last one tests (one group of four queued ~30 macOS jobs on the 5 hosted slots).
// The reusable mac-tail.yml runs this script in a merge_group run before the caller's macOS jobs:
// - neither the entry's own diff (merge_group.base_sha..HEAD) nor the group window (merge-base with main..HEAD, every
//   unmerged entry up to it) touches a watched path -> mac=false, nothing to run (as before);
// - own diff touches none but the window does: the tail (no later ACTIVE entry, after the settle) runs the legs for the
//   entries it contains; any other entry runs nothing, its later group's window contains it;
// - own diff touches one: with no later ACTIVE entry (after the settle) it runs the legs; otherwise it polls every
//   MAC_TAIL_INTERVAL_SECONDS until a later merge_group run of the same workflow whose commit contains this group commit
//   finished green with its macOS legs run (rules.mjs macRan) -> mac=false, covered; or until every later entry has
//   finished its run without covering (failed, removed) -> mac=true;
// - main's gate cannot verify a cover yet (its rules.mjs lacks MAC_COVER_MARKER, or it is unreadable), the queue is
//   unreadable 3 times, or the ref is no queue branch -> own legs without waiting (as before D547);
// - no cover and still waiting after MAC_TAIL_DEADLINE_MINUTES, or the entry left the queue without a cover -> exit 1.
// Nothing here can make a group pass: the gate re-verifies the covering run (rules.mjs macCoverState).
//
//   node scripts/merge-gates/mac-tail.mjs   (env: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_REF, GITHUB_RUN_ID,
//   WORKFLOW_FILE, QUEUE_PATHS ("*" = every path), BASE)
import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { distributionTest } from "../ci-ok/mac-inputs.mjs";
import { client } from "./github.mjs";
import { ACTIVE, readQueue } from "./gui-defer.mjs";
import { queueFamilyRun, queueRunSources } from "./queue-mac.mjs";
import { MAC_COVER_MARKER, MAC_COVERED_STEP, MAC_RAN_STEP, macCoverCandidate, macCoverRunState, queuePrOf, SUCCESS } from "./rules.mjs";

export const COVER_MARKER_LINE = `export const MAC_COVER_MARKER = "${MAC_COVER_MARKER}";`;
export const RULES_PATH = "scripts/merge-gates/rules.mjs";
export async function mainSupportsMacCover(gh) {
  const blob = await gh.get(`/contents/${RULES_PATH}?ref=main`);
  const text = Buffer.from(String(blob?.content ?? ""), "base64").toString("utf8");
  return text.split("\n").includes(COVER_MARKER_LINE);
}

export const ALL_PATHS = "*";
export const watchedBy = (paths, workflow) => {
  if (paths === ALL_PATHS) return () => true;
  const re = new RegExp(paths);
  // Both the candidate and the window must include the tests that neutral-build runs.
  if (workflow === ".github/workflows/macos-distribution.yml") return (list) => list.some((p) => re.test(p));
  return (list) => list.some((p) => !distributionTest(p) && re.test(p));
};

// The queue entries after this one that are built or being merged. Found by PR number or group commit.
export function laterEntries(entries, { pr, sha }) {
  const mine = entries.find((e) => e?.pullRequest?.number === pr || (sha && e?.headCommit?.oid === sha));
  if (!mine) return null;
  return entries.filter((e) => e !== mine && ACTIVE.has(e?.state) && Number(e?.position) > Number(mine.position));
}

// A later merge_group run that holds the jobs of `workflow` (its own run, or the ci.yml run that calls it) and whose commit contains `sha` and whose macOS legs ran green.
// `contained` caches the (immutable) compare answers per commit; read errors skip a candidate for this round.
export async function findCover({ gh, repo, sha, runId, workflow, sinceMs, contained = new Map(), log = () => {} }) {
  const runs = [];
  for (const source of queueRunSources(workflow))
    runs.push(...await gh.all(`/actions/workflows/${source.split("/").pop()}/runs?event=merge_group`, "workflow_runs", 100));
  for (const r of runs) {
    if (!macCoverCandidate({ ...r, path: workflow }, { workflow, repo, runId, groupSha: sha })) continue;
    if (!(Date.parse(r.created_at) >= sinceMs)) continue;
    if (!contained.has(r.head_sha)) {
      try {
        const c = await gh.get(`/compare/${sha}...${r.head_sha}`);
        contained.set(r.head_sha, c?.status === "ahead" && c?.behind_by === 0 && c?.ahead_by > 0);
      } catch (e) { log(`compare ${r.head_sha.slice(0, 8)}: ${String(e).slice(0, 120)}`); continue; }
    }
    if (!contained.get(r.head_sha)) continue;
    if (r.status !== "completed") continue;
    let jobs;
    try { jobs = await gh.all(`/actions/runs/${r.id}/jobs?filter=latest`, "jobs", 500); }
    catch (e) { log(`jobs of ${r.id}: ${String(e).slice(0, 120)}`); continue; }
    const view = queueFamilyRun(r, jobs, workflow);
    if (!view) { log(`run ${r.id} holds no proven jobs of ${workflow}`); continue; }
    const s = macCoverRunState(view, view.jobs, workflow);
    if (s.state === SUCCESS) return { run: r, runs };
    log(`run ${r.id} (#${queuePrOf(r.head_branch)}) contains this group: ${s.why}`);
  }
  return { run: null, runs };
}

// -> { mac, covered?, why } or { fail: true, why }.
//   readOwn(): does this entry's own diff touch a watched path (throws when unreadable: fail closed to "yes").
//   readWindow(): does the whole group window (every unmerged entry up to this commit) touch one (throws: "yes").
// The tail runs the legs whenever the window touches a watched path, even when its own diff does not (a docs-only tail
// above a desktop-changing entry): every earlier entry's cover is then the tail's run, so none waits for the deadline.
export async function defer({ gh, repo, sha, runId, ref, workflow, readOwn, readWindow = async () => true, supportsCover = () => mainSupportsMacCover(gh), now = Date.now, sleep, deadlineMs = 70 * 60000, intervalMs = 90000, settleMs = 60000, log = () => {} }) {
  let own = true, window = true;
  try { own = await readOwn(); } catch (e) { log(`own diff unreadable, running: ${String(e).slice(0, 120)}`); }
  try { window = await readWindow(); } catch (e) { log(`window diff unreadable, running: ${String(e).slice(0, 120)}`); }
  if (!own && !window) return { mac: false, why: "this group window changes no watched path: no macOS legs" };
  const pr = queuePrOf(ref);
  if (pr == null) return { mac: own, why: `not a queue branch (${ref}): own macOS legs` };
  const notYet = { mac: own, why: "main's merge gate cannot verify a macOS cover yet (no D547 marker in its rules.mjs): own macOS legs" };
  const gate = async () => { try { return (await supportsCover()) === true; } catch { return false; } };
  if (!(await gate())) return notYet;
  const start = now();
  const contained = new Map();
  let queueFails = 0, missing = 0;
  for (;;) {
    let cover = null, runs = [];
    if (own) {
      try { ({ run: cover, runs } = await findCover({ gh, repo, sha, runId, workflow, sinceMs: start - 15 * 60000, contained, log })); }
      catch (e) { log(`runs list: ${String(e).slice(0, 120)}`); }
      if (cover && !(await gate())) return notYet;
      if (cover) return { mac: false, covered: true, cover, why: `covered by #${queuePrOf(cover.head_branch)} merge_group run ${cover.id}` };
    }
    let later = null;
    try { later = laterEntries(await readQueue(gh, repo), { pr, sha }); queueFails = 0; }
    catch (e) {
      log(`merge queue: ${String(e).slice(0, 120)}`);
      if (++queueFails >= 3) return { mac: true, why: "merge queue unreadable 3 times: own macOS legs" };
    }
    if (later === null && queueFails === 0) {
      if (++missing >= 3) return own ? { fail: true, why: `#${pr} left the merge queue without a verified covering run of ${workflow}` } : { mac: false, why: `#${pr} left the merge queue` };
    } else if (later) {
      missing = 0;
      if (!own) {
        // Nothing of its own to test. A later entry's window contains this one, so the last entry runs the legs for it.
        if (later.length) return { mac: false, why: `#${pr} changes no watched path; the later group covers the window` };
        if (now() - start >= settleMs) return { mac: true, why: `#${pr} is the tail of a window that touches watched paths (its own diff does not)` };
      } else {
        // Later entries that have not finished their run of this workflow: each one's window contains this group, so it runs
        // the legs (or defers to one that does).
        const pending = later.filter((e) => runs.find((r) => r.head_sha === e.headCommit?.oid)?.status !== "completed").map((e) => e.pullRequest?.number);
        if (pending.length === 0 && now() - start >= settleMs) return { mac: true, why: `#${pr} is the last entry that can run the macOS legs (${later.length} later entries finished without covering it)` };
        if (pending.length) log(`#${pr} waits for #${pending.join(", #")}`);
      }
    }
    if (now() - start >= deadlineMs) return { fail: true, why: `no verified covering run of ${workflow} within ${Math.round(deadlineMs / 60000)} min` };
    await sleep(intervalMs);
  }
}

async function main() {
  const env = process.env;
  const num = (v, d) => (Number(v) > 0 ? Number(v) : d);
  const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan";
  const watched = watchedBy(env.QUEUE_PATHS || ALL_PATHS, env.WORKFLOW_FILE);
  const gh = client({ token: env.GITHUB_TOKEN, repo });
  const out = (line) => env.GITHUB_OUTPUT && appendFileSync(env.GITHUB_OUTPUT, `${line}\n`);
  const say = (line) => { console.log(line); if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`); };
  const r = await defer({
    gh, repo, sha: env.GITHUB_SHA, runId: Number(env.GITHUB_RUN_ID), ref: env.GITHUB_REF, workflow: env.WORKFLOW_FILE,
    readOwn: async () => {
      const z = execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", env.BASE, "HEAD"], { encoding: "utf8", maxBuffer: 1 << 28 });
      return env.QUEUE_PATHS === ALL_PATHS || watched(z.split("\0").filter(Boolean));
    },
    readWindow: async () => {
      if (env.QUEUE_PATHS === ALL_PATHS) return true;
      const base = execFileSync("git", ["merge-base", "HEAD", "origin/main"], { encoding: "utf8" }).trim();
      const z = execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", base, "HEAD"], { encoding: "utf8", maxBuffer: 1 << 28 });
      return watched(z.split("\0").filter(Boolean));
    },
    sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)),
    deadlineMs: num(env.MAC_TAIL_DEADLINE_MINUTES, 70) * 60000, intervalMs: num(env.MAC_TAIL_INTERVAL_SECONDS, 90) * 1000,
    settleMs: num(env.MAC_TAIL_SETTLE_SECONDS, 60) * 1000, log: (l) => console.log(l),
  });
  say(`D547 macOS tail: ${r.why}`);
  if (r.fail) { console.log(`::error::${r.why}`); process.exitCode = 1; return; }
  out(`mac=${r.mac ? "true" : "false"}`);
  out(`covered=${r.covered ? "true" : "false"}`);
}

export { MAC_COVERED_STEP, MAC_RAN_STEP };
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); } catch (e) { console.error(String(e?.stack || e)); process.exitCode = 1; }
}
