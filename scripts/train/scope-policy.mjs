// SPDX-License-Identifier: MIT
import { HOSTED_MAC_LEGS, TRAIN_OWN_LEGS } from "../merge-gates/hosted.mjs";
import { stem } from "./shared-mac.mjs";

export const NATIVE_SMOKE = Object.freeze(["desktop:app-smoke", "desktop:cockpit-spi-tests", "native-headless"]);
export const TRAIN_FAMILIES = Object.freeze([
  "native", "perf", ...TRAIN_OWN_LEGS.map(({ key }) => key),
  ...HOSTED_MAC_LEGS.map(({ workflow, key }) => stem(workflow) + ":" + key),
].sort());

export function familyTokens(families) {
  return "," + families.join(",") + ",";
}

export function affectedFamilies(tokens = "") {
  const families = tokens.split(",").slice(1, -1);
  if (tokens !== familyTokens(families) || !NATIVE_SMOKE.every((key) => families.includes(key))
      || families.length !== new Set(families).size || families.some((key) => !TRAIN_FAMILIES.includes(key))) return null;
  return families;
}

export function selectedScope(plan, sha) {
  const steps = plan?.steps ?? [];
  const selected = steps.filter((step) => ["Scope selection: inert", "Scope selection: affected"].includes(step.name) && step.conclusion === "success");
  if (!selected.length) return null;
  const uncertain = { scope: "uncertain", families: [] };
  if (selected.length !== 1 || plan.head_sha !== sha || plan.conclusion !== "success") return uncertain;
  const scope = selected[0].name.split(": ")[1];
  const markers = steps.filter((step) => step.name.startsWith("Scope families: ") && step.conclusion === "success");
  if (scope === "inert") return markers.length ? uncertain : { scope, families: [] };
  if (markers.length !== 1) return uncertain;
  const families = affectedFamilies(markers[0].name.slice("Scope families: ".length));
  return families ? { scope, families } : uncertain;
}
