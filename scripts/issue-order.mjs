// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { designMaterial, hasDoneWhen } from "./approved-target.mjs";

const label = "needs-order";

const repo = process.env.GITHUB_REPOSITORY ?? "modelplan/modelplan";
const main = process.env.WORKFLOW_SHA ?? "origin/main";
const read = process.env.WORKFLOW_SHA ? (revision, path) => execFileSync("curl", [
  "--fail", "--silent", "--show-error", "--retry", "2",
  `https://raw.githubusercontent.com/${repo}/${revision}/${path}`,
], { maxBuffer: 64 * 1024 * 1024 }) : undefined;

export function needsOrder(issue, mode = process.env.DESIGN_SOURCE_CHECK) {
  const { milestone, state, body } = issue;
  const names = issue.labels.map(item => item.name);
  if (issue.pull_request || state !== "open" || milestone?.state !== "open" ||
      milestone.title.trim().toLowerCase() === "later" ||
      !names.some(name => /^priority:P[0-2]$/.test(name))) return false;

  const lines = (body ?? "").split(/\r?\n/);
  if (lines.some(line => /^No order:\s*\S/.test(line))) return false;
  const engines = names.filter(name => name === "cloud:auto" || name === "cloud:codex");
  if (engines.length !== 1) return true;

  if (!hasDoneWhen(body)) return true;
  if (mode === "off") return false;
  const { problem } = designMaterial(issue.number, body, main, repo, undefined, read);
  if (problem && mode !== "on") console.log(`Design report: would refuse. ${problem}`);
  return mode === "on" && Boolean(problem);
}

export function action(issue) {
  const present = issue.labels.some(item => item.name === label);
  const needed = needsOrder(issue);
  if (present === needed) return "keep";
  return needed ? "add" : "remove";
}

function api(path, ...args) {
  const output = execFileSync("gh", ["api", `repos/${repo}/${path}`, ...args], {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024
  });
  if (args.includes("--paginate")) return output.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  return output && JSON.parse(output);
}

function ensureLabel() {
  try {
    api(`labels/${label}`);
  } catch {
    try {
      api("labels", "--method", "POST", "-f", `name=${label}`, "-f", "color=fbca04",
        "-f", "description=Missing a complete Done when, engine or design order, or a reason for no order");
    } catch {
      // A simultaneous run for another issue may have created it first.
      api(`labels/${label}`);
    }
  }
}

function run([number, mode, milestone]) {
  if (number === "--milestone" && /^[1-9]\d*$/.test(mode) && !milestone) {
    const issues = api(`issues?state=open&milestone=${mode}&per_page=100`, "--paginate",
      "--jq", ".[] | select(.pull_request == null)");
    const missing = issues.filter(needsOrder).map(issue => issue.number).sort((a, b) => a - b);
    console.log(`${missing.length} of ${issues.length} open issues need the label: ${missing.join(", ")}`);
    return;
  }
  if (!/^[1-9]\d*$/.test(number) || (mode && mode !== "--apply") || milestone) {
    throw new Error("Expected an issue number or --milestone NUMBER");
  }
  const issue = api(`issues/${number}`);
  if (issue.pull_request) throw new Error("Expected an issue");
  const change = action(issue);
  console.log(`#${number}: ${change} ${label}`);
  if (mode !== "--apply") return;
  if (change === "add") {
    ensureLabel();
    api(`issues/${number}/labels`, "--method", "POST", "-f", `labels[]=${label}`);
  } else if (change === "remove") {
    api(`issues/${number}/labels/${label}`, "--method", "DELETE");
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) run(process.argv.slice(2));
