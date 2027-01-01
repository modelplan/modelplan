#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #4330: compares a "mac pr" run's commit with the pull request's head, for the plan (pr.mjs) and for the Mac job
// (mac-compile-pr-job.yml) before its tests and for the pictures job (mac-compile-pr.yml) before captures. Each start step holds a token and runs no
// file, so it has a comparison of its own.
//
//   node head.mjs tests | captures   reads the head. Only another full SHA refuses; without an answer the run goes on.
//   env PR, SHA, GITHUB_REPOSITORY
//
// The job runs this after the head's code, which can rewrite this file and PATH: it takes no credential and must not be
// given one. It reads the public repository with git, not the REST API, whose anonymous limit hosted runners share.
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const READ_MS = 30_000;

// -> "same" | "replaced" | "unreadable"
export function headState(head, sha) {
  if (head === sha) return "same";
  return /^[0-9a-f]{40}$/.test(head ?? "") ? "replaced" : "unreadable";
}

export const superseded = (number, head, sha, left) => `superseded, ${left}: PR #${number} is at ${head}, this run is for ${sha}`;

const LEFT = { tests: "no tests run", captures: "no captures made" };

// A failed or late read gives no head, whatever it printed. So does an answer without this pull request's ref.
function liveHead(repo, number) {
  const ref = `refs/pull/${number}/head`;
  try {
    const out = execFileSync("git", ["-c", "credential.helper=", "ls-remote", `https://github.com/${repo}.git`, ref],
      { encoding: "utf8", timeout: READ_MS, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    return out.split("\n").map((line) => line.split("\t")).find((fields) => fields[1] === ref)?.[0] ?? "";
  } catch { return ""; }
}

function main(point) {
  const { PR, SHA, GITHUB_REPOSITORY } = process.env;
  if (!Object.hasOwn(LEFT, point ?? "")) throw new Error(`unknown head check '${point}'`);
  const head = liveHead(GITHUB_REPOSITORY, PR);
  const state = headState(head, SHA);
  if (state === "replaced") {
    const left = point === "tests" && process.argv[3] === "later" ? "no further tests run" : LEFT[point];
    console.log(`::error::${superseded(PR, head, SHA, left)}`);
    process.exitCode = 1;
  } else if (state === "unreadable") console.log(`::warning::cannot read the head of PR #${PR}; the run goes on`);
}

// The real path, as Node names the module: through a linked folder the check would otherwise do nothing and succeed.
// argv[1] need not be a file: run.sh imports pr.mjs, and so this file, from a script on stdin, where it is "-".
const program = process.argv[1];
if (program && existsSync(program) && import.meta.url === pathToFileURL(realpathSync(program)).href) main(process.argv[2]);
