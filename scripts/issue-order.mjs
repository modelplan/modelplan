// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const label = "needs-order";

export function needsOrder(issue) {
  const { milestone, state, body } = issue;
  const names = issue.labels.map(item => item.name);
  if (issue.pull_request || state !== "open" || milestone?.state !== "open" ||
      milestone.title.trim().toLowerCase() === "later" ||
      !names.some(name => /^priority:P[0-2]$/.test(name))) return false;

  const lines = (body ?? "").split(/\r?\n/);
  if (lines.some(line => /^No order:\s*\S/.test(line))) return false;
  const engines = names.filter(name => name === "cloud:auto" || name === "cloud:codex");
  if (engines.length !== 1) return true;

  let inSection = false;
  for (const line of lines) {
    if (/^ {0,3}#{1,2}(?:\s|$)/.test(line)) {
      inSection = /^ {0,3}##\s+Done when\s*$/.test(line);
    } else if (inSection && /[\p{L}\p{N}]/u.test(line.replace(/^\s*[-*+]?\s*\[[ xX]?\]/, ""))) {
      return false;
    }
  }
  return true;
}

export function action(issue) {
  const present = issue.labels.some(item => item.name === label);
  const needed = needsOrder(issue);
  if (present === needed) return "keep";
  return needed ? "add" : "remove";
}

function api(path, ...args) {
  const repo = process.env.GITHUB_REPOSITORY ?? "modelplan/modelplan";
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
        "-f", "description=Missing a complete Done when and engine order or a reason for no order");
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
  console.log(`#${number}: ${change} ${label} (${needsOrder(issue) ? "needed" : "unneeded"})`);
  if (mode !== "--apply") return;
  if (change === "add") {
    ensureLabel();
    api(`issues/${number}/labels`, "--method", "POST", "-f", `labels[]=${label}`);
  } else if (change === "remove") {
    api(`issues/${number}/labels/${label}`, "--method", "DELETE");
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) run(process.argv.slice(2));
