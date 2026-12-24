// SPDX-License-Identifier: MIT
// #3034, PREPARATION: the last job of checks.yml. It judges every workflow that checks.yml called on this commit, from the
// `needs` context alone: no API request, no other run, no waiting. Nothing live runs this yet.
//
//   env EVENT  pull_request | merge_group
//   env NEEDS  ${{ toJSON(needs) }}: the scope job's decisions, and per called workflow its result and the results of its jobs
//
// Red when the scope job did not succeed or a decision is unreadable, when a called workflow failed, was cancelled or is
// missing, and when one of its jobs failed, was cancelled, was skipped although it had to run or ran although it had to skip.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { finalVerdict } from "./final.mjs";

// Per called workflow: the jobs it reports as outputs, each with the scope decision behind it. scripts/tests/queue-scope.test.mjs
// holds this table to the merge gate's (TRAIN_REQUIRED) and to the calls in checks.yml. ci.yml reports no job yet: its own "ci
// result" job judges cli, codex and checks, with the reuse of a draft's jobs, and makes the call red.
export const JOBS = Object.freeze({
  ci: {},
  "repo-checks": { checks: "run" },
  desktop: { "native-partition": "run", "cockpit-pins": "run" },
  "official-visuals": { integrity: "run" },
  "transport-fuzz": { linux: "run" },
  "u10-candidate": { contracts: "run" },
  "u11-cockpit": { "webkit-shard": "run", webkit: "run", visual: "visual" },
  "u11a-aggregate": { "synthetic-samples": "run" },
  "u14-engine-drive": { "engine-drive-linux": "run" },
  "u14-harness": { engine: "run" },
  "u4-swift-wire": { "generated-contract": "run" },
  "u4b-engine-client": { "transport-linux": "run" },
  "u6-engine-store-core": { "sequences-linux": "run" },
});
const ALWAYS = ["ci", "repo-checks"];
// Mac families: merge groups only. Their legs run when the queue mode asks for them, so a skip is no fault; a red leg is.
export const MAC = Object.freeze(["dock-host-port", "macos-distribution", "official-dock", "u11-native", "u14-macos",
  "u7-credential-agent", "u7-helper-producer", "verification-pointer-helper"]);

export function needsVerdict({ event, needs }) {
  const problems = [], lines = [];
  if (!["pull_request", "merge_group"].includes(event)) problems.push(`unexpected event ${JSON.stringify(event ?? null)}`);
  if (!needs || typeof needs !== "object" || Array.isArray(needs)) return { ok: false, problems: [...problems, "NEEDS is not a job map"], lines };
  if (needs.scope?.result !== "success") problems.push(`scope: ${needs.scope?.result ?? "missing"}`);
  for (const name of Object.keys(needs)) if (name !== "scope" && !Object.hasOwn(JOBS, name) && !MAC.includes(name)) problems.push(`${name}: called but not judged`);
  const decision = (name, out) => needs.scope?.outputs?.[`${name}-${out}`];
  for (const name of [...Object.keys(JOBS), ...MAC]) {
    const mac = MAC.includes(name), run = mac && event === "pull_request" ? "false" : decision(name, "run"), result = needs[name]?.result;
    lines.push(`${name}: ${result ?? "missing"} (run=${run ?? "unreadable"})`);
    if (!result) { problems.push(`${name}: missing`); continue; }
    if (!["true", "false"].includes(run)) { problems.push(`${name}: scope decision unreadable`); continue; }
    if (ALWAYS.includes(name) && run !== "true") problems.push(`${name}: wrong scope, it always has to run`);
    // GitHub may report a call whose jobs all skipped as either of the two.
    const fine = result === "success" || (result === "skipped" && (run === "false" || mac));
    if (!fine) problems.push(`${name}: ${result}${result === "skipped" ? " although it had to run (unexpected skip)" : ""}`);
    const jobs = Object.entries(JOBS[name] ?? {});
    if (!jobs.length) continue;
    const reported = needs[name].outputs ?? {}, want = (out) => ({ true: "success", false: "skipped" })[decision(name, out)];
    const inner = finalVerdict(Object.fromEntries(jobs.filter(([job]) => reported[job]).map(([job]) => [job, { result: reported[job] }])),
      Object.fromEntries(jobs.map(([job, out]) => [job, want(out)])));
    lines.push(...inner.lines.map((text) => `${name} / ${text}`));
    problems.push(...inner.problems.map((text) => `${name} / ${text}`));
  }
  return { ok: problems.length === 0, problems, lines };
}

function main() {
  let needs = null;
  try { needs = JSON.parse(process.env.NEEDS ?? ""); } catch { /* judged as unreadable */ }
  const { ok, problems, lines } = needsVerdict({ event: process.env.EVENT, needs });
  for (const line of lines) console.log(line);
  for (const text of problems) console.log("::error title=checks result::" + text.replace(/[\r\n]+/g, " "));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**checks result** ${ok ? "success" : "failure"}\n\n${[...problems, ...lines].map((text) => `- ${text}`).join("\n")}\n`);
  if (!ok) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
