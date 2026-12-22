// SPDX-License-Identifier: MIT
// #2720: the plan job of a batch dispatch of mac-compile.yml. One hosted Mac compiles two to five exact PR heads one after
// the other (batch.sh). This runs main's code on a hosted Linux runner before a Mac is asked for, and refuses the whole
// batch when any member is not what the dispatch says. PR files are read as data only.
// Outputs: already_done (every head is proven), run (at least one package to compile) and batch: a JSON list of the
// members still to compile, [{ pr, sha, plan }], where plan is the head's own `plan.mjs --hosted` rows.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { client } from "../merge-gates/github.mjs";
import { isTrusted } from "../merge-gates/rules.mjs";
import { compileRunIdentityProblem, parseCompileBatch } from "../pr-review/sol.mjs";
import { testClasses } from "./plan.mjs";
import { activeCompileRuns, compileResult } from "./result.mjs";

// The rules of the single dispatch: an open PR of the owner account into main, from this repository, at exactly this head.
export function memberProblem(pull, repo, sha) {
  if (pull?.state !== "open") return "is not open";
  if (pull.base?.ref !== "main") return "does not target main";
  if (pull.head?.repo?.full_name !== repo) return "is not from this repository";
  if (!isTrusted(pull.user)) return "is not by the owner account";
  if (pull.head.sha !== sha) return `moved: its current head is ${pull.head.sha}`;
  return null;
}

// text: the batch input. planFor(sha): the hosted plan rows of a head. Throws with every problem found.
export async function planBatch(gh, { repo, text, runId, planFor }) {
  const members = parseCompileBatch(text);
  if (!members) throw new Error("batch must be two to five different '<PR number>@<full head SHA>' entries, separated by one space");
  // The proofs are read from this run's title, so it must name exactly these members before anything is compiled.
  const own = await gh.get(`/actions/runs/${runId}`);
  const active = (await activeCompileRuns(gh)).filter((run) => run.id < own.id);
  const problems = [], todo = [];
  for (const { pr, sha } of members) {
    const problem = compileRunIdentityProblem(own, repo, sha, pr) ?? memberProblem(await gh.get(`/pulls/${pr}`), repo, sha);
    if (problem) { problems.push(`PR #${pr}: ${problem}`); continue; }
    // A rerun or a second dispatch never compiles a proven head again; an old failure is retried, as in a single dispatch.
    if (await compileResult(gh, repo, sha, pr, { retryFailure: true, ignoreActive: true })) continue;
    const other = active.find((run) => !compileRunIdentityProblem(run, repo, sha, pr));
    if (other) { problems.push(`PR #${pr}: run ${other.id} already compiles this head; cancel it or leave the PR out`); continue; }
    todo.push({ pr, sha });
  }
  if (problems.length) throw new Error(problems.join("\n"));
  return todo.map((member) => ({ ...member, plan: planFor(member.sha) }));
}

// Test classes of the planned rows whose files use window-server APIs. The isolated accounts of a batch have no graphical
// login session, so these may fail there although a single run passes them.
export function windowClasses(plan, files, read, markers) {
  const uses = markers.map((marker) => new RegExp(marker));
  const found = new Set();
  for (const [dir, , mode, filter] of plan.split("\n").filter(Boolean).map((row) => row.split("\t"))) {
    if (!["filter", "skip"].includes(mode)) continue;
    const wanted = new Set(filter.split("|"));
    for (const file of files) {
      if (!file.startsWith(`${dir}/`) || !file.endsWith(".swift")) continue;
      const source = read(file);
      const classes = testClasses(source).filter((name) => mode === "skip" || wanted.has(name));
      if (classes.length && uses.some((re) => re.test(source))) classes.forEach((name) => found.add(name));
    }
  }
  return [...found].sort();
}

async function main(env) {
  const { GITHUB_REPOSITORY: repo, GH_TOKEN: token, GITHUB_API_URL: api, GITHUB_RUN_ID: runId, BATCH: text } = env;
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 << 20 });
  const planFor = (sha) => {
    git("fetch", "-q", "--no-tags", "--filter=blob:none", "origin", sha);
    const base = git("merge-base", "origin/main", sha).trim();
    return execFileSync(process.execPath, [fileURLToPath(new URL("plan.mjs", import.meta.url)), "--hosted", base, sha],
      { encoding: "utf8", maxBuffer: 64 << 20 }).trimEnd();
  };
  const batch = await planBatch(client({ repo, token, api }), { repo, text, runId, planFor });
  const run = batch.some(({ plan }) => plan);
  appendFileSync(env.GITHUB_OUTPUT, `already_done=${batch.length ? "" : "true"}\nrun=${run}\nbatch=${JSON.stringify(batch)}\n`);
  const lines = parseCompileBatch(text).map(({ pr, sha }) => {
    const member = batch.find((entry) => entry.pr === pr);
    const what = !member ? "already proven, left out" : member.plan ? `${member.plan.split("\n").length} package builds` : "nothing to compile";
    return `- PR #${pr} @ ${sha}: ${what}`;
  });
  appendFileSync(env.GITHUB_STEP_SUMMARY ?? "/dev/null", `Mac compile batch:\n\n${lines.join("\n")}\n`);
  const { windowServerMarkers } = JSON.parse(readFileSync("desktop/native/tools/ci/native-test-partition.json", "utf8"));
  for (const { pr, sha, plan } of batch) {
    if (!plan) continue;
    const files = git("ls-tree", "-r", "-z", "--name-only", sha, "--", "desktop/native").split("\0");
    const names = windowClasses(plan, files, (file) => git("show", `${sha}:${file}`), windowServerMarkers);
    if (names.length) console.log(`::warning::PR #${pr} runs ${names.length} test classes that use the window server (${names.slice(0, 5).join(", ")}). ` +
      "A batch has no graphical login session; if they fail here, the whole batch proves nothing.");
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  await main(process.env).catch((error) => {
    for (const line of error.message.split("\n")) console.log(`::error::${line}`);
    process.exit(1);
  });
}
