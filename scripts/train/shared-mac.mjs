// SPDX-License-Identifier: MIT
import { HOSTED_MAC_LEGS, TRAIN_OWN_LEGS, HOSTED_RUNNER_GROUP, onHostedMac } from "../merge-gates/hosted.mjs";

export const SHARED_MAC_CHECKS = "hosted-mac-cockpit";
export const SHARED_MAC_DOCK = "hosted-mac-dock";
export const SHARED_MAC_EVIDENCE = "hosted-mac-evidence-v3";
export const SHARED_MAC_CURRENT = Object.freeze([SHARED_MAC_CHECKS, SHARED_MAC_DOCK, SHARED_MAC_EVIDENCE]);
export const MAX_ATTEMPTS = 3;
export const stem = (path) => path.split("/").pop().replace(/\.ya?ml$/, "");

const legacyGroups = {
  "hosted-mac-checks": {
    sequences: "sequences",
    transport: "transport",
    "verification-pointer-helper:pointer-helper": "pointer-helper",
    "u14-engine-drive:engine-drive": "engine-drive",
    "u7-credential-agent:fake-contract": "fake-contract",
    "u4-swift-wire:swift-decoder": "swift-decoder",
    "u7-helper-producer:universal-helper": "universal-helper",
    "dock-host-port:contracts": "dock-contracts",
    "ci:claude-code-macos": "claude-code-macos",
    "repo-checks:notices-macos": "notices-macos",
  },
  "hosted-mac-evidence": {
    "u10-candidate:candidate": "u10-candidate",
    "u14-macos:macos-skeleton": "u14-macos-skeleton",
  },
};

const groups = {
  ...legacyGroups,
  // Historical job records only. The current workflow runs the two groups below.
  "hosted-mac-checks-v2": {
    "desktop:cockpit-spi-tests": "cockpit-spi-tests",
    "official-dock:geometry": "geometry",
    ...legacyGroups["hosted-mac-checks"],
  },
  [SHARED_MAC_CHECKS]: {
    "desktop:cockpit-spi-tests": "cockpit-spi-tests",
    sequences: "sequences",
    "verification-pointer-helper:pointer-helper": "pointer-helper",
    "u14-engine-drive:engine-drive": "engine-drive",
    "u7-credential-agent:fake-contract": "fake-contract",
    "u4-swift-wire:swift-decoder": "swift-decoder",
    "u7-helper-producer:universal-helper": "universal-helper",
    "ci:claude-code-macos": "claude-code-macos",
    "repo-checks:notices-macos": "notices-macos",
  },
  [SHARED_MAC_DOCK]: {
    "official-dock:geometry": "geometry",
    transport: "transport",
    "dock-host-port:contracts": "dock-contracts",
  },
  "hosted-mac-evidence-v2": {
    "desktop:app-smoke": "app-smoke",
    ...legacyGroups["hosted-mac-evidence"],
  },
  [SHARED_MAC_EVIDENCE]: {
    "desktop:app-smoke": "app-smoke",
    "macos-distribution:neutral-build": "neutral-build",
    ...legacyGroups["hosted-mac-evidence"],
  },
};
export const SHARED_MAC_GROUP_NAMES = Object.freeze(Object.keys(groups));

const originalNames = new Map([
  ...TRAIN_OWN_LEGS.map(({ key, job }) => [key, job]),
  ...HOSTED_MAC_LEGS.map(({ workflow, key, name }) => {
    const caller = "hosted-" + stem(workflow);
    return [stem(workflow) + ":" + key, caller + " / " + name.source.slice(1, -1).replace(/\\(.)/g, "$1")];
  }),
]);

export function sharedMacMembers(job) {
  return Object.entries(groups[job] ?? {}).map(([key, step]) =>
    [key, { job, step, original: originalNames.get(key) }]);
}

export const SHARED_MAC_LEGS = Object.freeze(Object.fromEntries(
  SHARED_MAC_CURRENT.flatMap(sharedMacMembers)));

// Readers keep the logical names used by earlier trains. A new shared job is
// authoritative for its named steps. Ignore the old called jobs it supersedes
// in that attempt (some callers still run their Linux jobs).
export function sharedMacJobs(jobs = []) {
  const shared = jobs.filter((j) => Object.hasOwn(groups, j.name));
  if (!shared.length) return jobs;
  const projections = shared.flatMap((j) => {
    const steps = Array.isArray(j.steps) ? j.steps : [];
    const members = sharedMacMembers(j.name).map(([, leg]) => leg);
    const results = members.map(({ step }) => {
      const matches = steps.filter((s) => s.name === step);
      return matches.length === 1 && matches[0].status === "completed" ? matches[0] : null;
    });
    // Keep a physical job failure distinct from otherwise green checks.
    const skipped = j.conclusion === "skipped";
    const outsideChecks = !skipped && j.conclusion !== "success" && results.every((s) => s?.conclusion === "success");
    return members.map(({ original }, i) => {
      const step = results[i];
      return {
        ...j, name: original, conclusion: j.runner_name && !skipped ? step?.conclusion ?? "skipped" : j.conclusion,
        shared: j.name, outsideChecks,
        steps: !j.runner_name ? steps : step ? [step] : [],
        step: step?.conclusion === "failure" ? step.name : null,
        // A claimed success must come from a started GitHub-hosted Mac at the exact train commit.
        invalid: !onHostedMac(j) || !j.head_sha || !Number.isSafeInteger(j.run_attempt) || (j.runner_name
          ? j.runner_group_name !== HOSTED_RUNNER_GROUP : j.conclusion === "success"),
      };
    });
  });
  const replaced = new Set(projections.map((j) => JSON.stringify([j.run_id, j.run_attempt, j.name])));
  return [...jobs.filter((j) => !Object.hasOwn(groups, j.name)
    && !replaced.has(JSON.stringify([j.run_id, j.run_attempt, j.name]))), ...projections];
}
