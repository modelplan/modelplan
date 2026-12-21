// SPDX-License-Identifier: MIT
// Keep shared release metadata out of ordinary PRs so parallel changes remain independent.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { missedBumps, pluginVersions } from "./plugin-versions.mjs";

const cliPin = "codex/cli-pin.json";
const nativePin = "desktop/native/consent-cli-pin.json";
const version = (read, file) => JSON.parse(read(file)).version;
const releaseBranch = branch => /^(?:release|release-candidate|candidate)(?:\/|$)/.test(branch);

export function releaseProblems(before, after, release = false) {
  const oldPin = version(before, cliPin);
  const pin = version(after, cliPin);
  const oldVersions = pluginVersions(before);
  const versions = pluginVersions(after);
  const pinChanged = oldPin !== pin || version(before, nativePin) !== version(after, nativePin);
  const problems = missedBumps(oldPin, pin, oldVersions, versions)
    .map(file => `${file}: increase the plugin version when the CLI pin changes`);
  if (!release && !pinChanged) {
    if (before("CHANGELOG.md") !== after("CHANGELOG.md")) {
      problems.push("CHANGELOG.md: ordinary PRs must add a changelog.d fragment; only release or pin changes may edit the collated changelog");
    }
    for (const file of Object.keys(oldVersions)) {
      if (oldVersions[file] !== versions[file]) {
        problems.push(`${file}: coordinated plugin versions may change only in release or pin changes`);
      }
    }
  }
  return problems;
}

// Only repo-checks.yml runs this: it needs the PR merge commit and its first parent, which shallow checkouts do not have.
// check-source-policy.mjs stays independent of git history, so it must not import this comparison.
export function checkReleasePolicy(root, env = process.env) {
  // Release intent is evaluated on the PR before queue admission. Main and group commits can combine
  // multiple PRs and no longer carry that metadata.
  if (env.GITHUB_EVENT_NAME !== "pull_request") return [];
  const pr = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")).pull_request;
  return releaseProblems(
    // CI checks the merge commit, whose first parent is the current base.
    file => execFileSync("git", ["show", `HEAD^1:${file}`], { cwd: root, encoding: "utf8" }),
    file => readFileSync(join(root, file), "utf8"),
    releaseBranch(pr.head.ref) || (pr.labels ?? []).some(label => label.name === "release-candidate"),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = checkReleasePolicy(process.cwd());
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
  }
}
