// SPDX-License-Identifier: MIT
// WP3.1 (merge-pipeline-v2): the always-run final job of a Linux-producing workflow. It is the workflow's own fail-closed
// result, and the only job of that workflow linux-ok believes (scripts/ci-ok/judge.mjs judgeProducerRun).
//
//   env NEEDS   ${{ toJSON(needs) }}: every job the final job needs, with its result
//   env EXPECT  JSON {job: "success" | "skipped"}: what each of those jobs must have ended as, computed in the workflow from
//               the event and the scope job's outputs (path selection happens inside the workflow, never by paths:)
//
// Red when a needed job failed, was cancelled, was skipped although the scope says it had to run, ran although the scope
// says it had to skip, when a job is needed but not expected or expected but not needed (an omitted job), and when an
// expectation is anything but "success" or "skipped" (an unreadable scope output never reads as "skip"). No I/O but the
// environment and stdout; it never waits.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const EXPECTED = new Set(["success", "skipped"]);

// needs: {job: {result, outputs}}; expect: {job: "success" | "skipped" | anything else = unreadable}.
// -> {ok, problems: [string], lines: [string]}
export function finalVerdict(needs, expect) {
  const problems = [], lines = [];
  if (!needs || typeof needs !== "object" || Array.isArray(needs)) return { ok: false, problems: ["NEEDS is not a job map"], lines };
  if (!expect || typeof expect !== "object" || Array.isArray(expect)) return { ok: false, problems: ["EXPECT is not a job map"], lines };
  const names = [...new Set([...Object.keys(needs), ...Object.keys(expect)])].sort();
  if (!Object.keys(expect).length) problems.push("no job is expected: the final job judges nothing");
  for (const name of names) {
    const result = needs[name]?.result ?? null, want = expect[name] ?? null;
    if (!(name in needs)) { problems.push(name + ": expected but not needed by the final job (omitted)"); continue; }
    if (!(name in expect)) { problems.push(name + ": needed but has no expectation (omitted)"); continue; }
    if (!EXPECTED.has(want)) { problems.push(name + ": expectation unreadable (" + JSON.stringify(want) + "); the scope output is missing"); continue; }
    lines.push(name + ": " + result + " (expected " + want + ")");
    if (result === want) continue;
    if (result === "skipped") problems.push(name + ": skipped although it had to run (unexpected skip)");
    else if (want === "skipped" && result === "success") problems.push(name + ": ran although the scope says skip (scope and job conditions disagree)");
    else problems.push(name + ": " + result);
  }
  return { ok: problems.length === 0, problems, lines };
}

function main() {
  let needs, expect;
  try { needs = JSON.parse(process.env.NEEDS ?? ""); } catch { needs = null; }
  try { expect = JSON.parse(process.env.EXPECT ?? ""); } catch { expect = null; }
  const v = finalVerdict(needs, expect);
  for (const l of v.lines) console.log(l);
  for (const p of v.problems) console.log("::error title=workflow result::" + p.replace(/[\r\n]+/g, " "));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, "**result** " + (v.ok ? "success" : "failure") + "\n\n" + [...v.lines, ...v.problems].map((l) => "- " + l).join("\n") + "\n");
  if (!v.ok) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
