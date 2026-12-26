// SPDX-License-Identifier: MIT
// #3422: a reader journey proves its figure on the Deck, on the native Glance and on the widget. D726ReaderRouteJourneys
// writes one line for each journey and surface after the last step of that journey. The step that runs the journeys calls
// this with its log, so a green step has the line of every surface that the registry names for a journey:
//   node scripts/train/journey-surfaces.mjs <log>     exit 0 only when no line is missing
import { readFileSync } from "node:fs";

export const REGISTRY = "cli/internal/quota/routes.registry.json";
export const SURFACES = ["deck", "glance", "widget"];
export const provenLine = (fixture, surface) => `D726 journey ${fixture} proved its figures on: ${surface}`;

// A journey that names no known surface has nothing to prove here; the candidate check refuses its route.
export function missingProof(registry, log) {
  const lines = new Set(log.split(/\r?\n/));
  const journeys = [...registry.routes.flatMap((r) => (r.journey?.cases ?? []).map((c) => [r.id, c])), ...(registry.supplementaryJourneys ?? []).map((c) => ["supplementary", c])];
  if (!journeys.length) return ["the registry has no journey"];
  return journeys.flatMap(([id, { fixture, surfaces }]) =>
    SURFACES.filter((s) => surfaces?.includes(s) && !lines.has(provenLine(fixture, s))).map((s) => `${id}: the journey ${fixture} did not prove its figure on the ${s}`));
}

if (import.meta.url === "file://" + process.argv[1]) {
  const missing = missingProof(JSON.parse(readFileSync(new URL("../../" + REGISTRY, import.meta.url), "utf8")), readFileSync(process.argv[2], "utf8"));
  for (const m of missing) console.log("::error::" + m);
  if (missing.length) process.exitCode = 1;
}
