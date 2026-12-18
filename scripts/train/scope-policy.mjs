// SPDX-License-Identifier: MIT
// The initial affected route is one mapped family and the existing desktop smoke workloads.
export const AFFECTED_FAMILIES = Object.freeze(["ci:claude-code-macos", "desktop:app-smoke", "desktop:cockpit-spi-tests", "native-headless"]);

export function selectedScope(plan, sha) {
  const selected = (plan?.steps ?? []).filter((step) => ["Scope selection: inert", "Scope selection: affected"].includes(step.name) && step.conclusion === "success");
  if (!selected.length) return null;
  if (selected.length !== 1 || plan.head_sha !== sha || plan.conclusion !== "success") return "uncertain";
  return selected[0].name.split(": ")[1];
}
