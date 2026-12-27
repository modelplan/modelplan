#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #3094: an expected failure in a state table names its repair ("#<n>"). The change that makes the repair has to take the
// mark out, or main goes red when both have landed. The `checks` job of repo-checks.yml runs this on the checked-out tree:
//   node scripts/repair-marks.mjs <event file>
// Both events refuse marks naming a pull request or an issue its body closes. A merge group needs the bodies from GitHub.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { groupMembers, readBatch } from "./approved-target.mjs";

// Where marks live, and how each kind of file writes one.
const SOURCES = [
  // Swift state-table tests: `repair: "#1"` and `repair = "#1"`.
  { path: /^desktop\/native\/[^/]+\/Tests\/.+StateTableTests\.swift$/, mark: /\brepair\s*[:=]\s*"((?:[^"\\\n]|\\.)*)"/g },
  // State tables: the `repair` field of a row.
  { path: /^desktop\/tests\/shared\/states\/[^/]+\.json$/, mark: /"repair"\s*:\s*"((?:[^"\\\n]|\\.)*)"/g },
];

// The issues a pull request body closes, by GitHub's closing keywords. Comments and code do not close anything.
export function closedIssues(body, repo) {
  const prose = String(body ?? "").replace(/<!--[\s\S]*?-->/g, " ").replace(/(```|~~~)[\s\S]*?\1/g, " ").replace(/`[^`\n]*`/g, " ");
  const own = String(repo).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const closing = new RegExp(`\\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\\b[ \\t]*:?[ \\t]+(?:(?:${own})?#|https://github\\.com/${own}/issues/)(\\d+)`, "gi");
  return [...prose.matchAll(closing)].map((match) => Number(match[1]));
}

// The numbers a mark must not name in this event.
export function ownNumbers(event) {
  if (event.merge_group) {
    const ref = String(event.merge_group.head_ref);
    const number = /^refs\/heads\/gh-readonly-queue\/.+\/pr-(\d+)-[0-9a-f]+$/.exec(ref)?.[1];
    if (!number) throw new Error(`no pull request number in the merge group ref ${JSON.stringify(ref)}`);
    return [Number(number)];
  }
  const { number, body } = event.pull_request ?? {};
  if (!Number.isInteger(number)) throw new Error("the event names no pull request");
  return [...new Set([number, ...closedIssues(body, event.repository?.full_name)])];
}

// Every mark in the tracked tree that names one of the numbers: [{file, line, value, number}].
export function marksNaming(root, numbers) {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0");
  const found = [];
  for (const file of tracked) {
    const source = SOURCES.find(({ path }) => path.test(file));
    if (!source) continue;
    const text = readFileSync(join(root, file), "utf8");
    for (const match of text.matchAll(source.mark)) {
      const number = numbers.find((n) => new RegExp(`#${n}(?!\\d)`).test(match[1]));
      if (number !== undefined) found.push({ file, line: text.slice(0, match.index).split("\n").length, value: match[1], number });
    }
  }
  return found;
}

async function main() {
  const event = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const numbers = ownNumbers(event);
  if (event.merge_group) {
    const repo = event.repository.full_name;
    const members = groupMembers(event, repo);
    const { pulls } = await readBatch({ pulls: members.map(({ number }) => number) }, process.env);
    for (const { number, body } of pulls.values()) {
      numbers.push(number, ...closedIssues(body, repo));
    }
  }
  const found = marksNaming(process.cwd(), [...new Set(numbers)]);
  if (!found.length) {
    console.log(`Repair marks: none names ${numbers.map((n) => `#${n}`).join(", ")}.`);
    return;
  }
  // %, CR and LF would end or alter a workflow command.
  const data = (value) => value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  const property = (value) => data(value).replaceAll(":", "%3A").replaceAll(",", "%2C");
  for (const { file, line, value, number } of found) {
    console.log(`::error file=${property(file)},line=${line},title=repair mark (#3094)::${data(`${file}:${line} still marks repair: ${JSON.stringify(value)}, which names #${number}.`)}`);
  }
  console.log("This change makes that repair: take the mark out (and its expected failure) against the current main.");
  process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
