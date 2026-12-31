#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #4330: the one place that compares a "mac pr" run's commit with the pull request's head. The plan (pr.mjs) uses it, and
// the Mac job (mac-compile-pr-job.yml) at its start, before its tests and before its design captures. It has no imports:
// the job reads this one file before its checkout.
//
//   node head.mjs start              env HEAD_NOW: the head the job has just read. Anything but SHA refuses.
//   node head.mjs tests | captures   reads the head. Only another full SHA refuses; without an answer the run goes on.
//
//   env PR, SHA, GITHUB_REPOSITORY, GH_TOKEN (for gh)
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const READ_MS = 30_000;

// -> "same" | "replaced" | "unreadable"
export function headState(head, sha) {
  if (head === sha) return "same";
  return /^[0-9a-f]{40}$/.test(head ?? "") ? "replaced" : "unreadable";
}

export const superseded = (number, head, sha, left) => `superseded, ${left}: PR #${number} is at ${head}, this run is for ${sha}`;

const LEFT = { start: "nothing built", tests: "no tests run", captures: "no captures made" };

// A failed or late read gives no head, whatever it printed.
function liveHead(repo, number) {
  try {
    return execFileSync("gh", ["api", `repos/${repo}/pulls/${number}`, "--jq", ".head.sha"],
      { encoding: "utf8", timeout: READ_MS, stdio: ["ignore", "pipe", "inherit"] }).trim();
  } catch { return ""; }
}

function main(point) {
  const { PR, SHA, GITHUB_REPOSITORY, HEAD_NOW } = process.env;
  if (!Object.hasOwn(LEFT, point ?? "")) throw new Error(`unknown head check '${point}'`);
  const head = point === "start" ? HEAD_NOW ?? "" : liveHead(GITHUB_REPOSITORY, PR);
  const state = headState(head, SHA);
  // At the start there is nothing to go on with: an unreadable head builds nothing.
  if (state === "replaced" || (state !== "same" && point === "start")) {
    console.log(`::error::${superseded(PR, head, SHA, LEFT[point])}`);
    process.exitCode = 1;
  } else if (state === "unreadable") console.log(`::warning::cannot read the head of PR #${PR}; the run goes on`);
}

// The real path, as Node names the module: through a linked folder the check would otherwise do nothing and succeed.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main(process.argv[2]);
