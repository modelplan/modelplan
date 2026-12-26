// SPDX-License-Identifier: MIT
// #3422: a reader journey proves its figure on the Deck, on the native Glance and on the widget. D726ReaderRouteJourneys
// writes one line for each assertion that passed: the journey, the answer (0 is the first reading) and the surface. The step
// that runs the journeys calls this with its log:
//   node scripts/train/journey-surfaces.mjs <log>     exit 0 only when no proof is missing
// A required route needs every surface after every answer. An optional route needs only the surfaces it has: those that showed
// its first reading, after every later answer too. The others are printed.
import { readFileSync } from "node:fs";

export const REGISTRY = "cli/internal/quota/routes.registry.json";
export const SURFACES = ["deck", "glance", "widget"];
export const provenLine = (fixture, answer, surface) => `D726 journey ${fixture} answer ${answer} proved its figure on: ${surface}`;
// Why a release candidate does not need a route: only required: false with a reason counts.
export const optionalReason = (mark) => mark?.required === false && mark.reason?.trim();

export function surfaceProof(registry, log) {
  const lines = new Set(log.split(/\r?\n/)), missing = [], unproven = [];
  const journeys = [...registry.routes.flatMap((r) => (r.journey?.cases ?? []).map((c) => [r.id, c, optionalReason(r.candidate)])),
    ...(registry.supplementaryJourneys ?? []).map((c) => ["supplementary", c, false])];
  if (!journeys.length) missing.push("the registry has no journey");
  for (const [id, { fixture, steps = [] }, optional] of journeys) {
    for (const surface of SURFACES) {
      const answers = ["first reading", ...steps.map((s) => s.answer)].filter((_, i) => !lines.has(provenLine(fixture, i, surface)));
      if (!answers.length) continue;
      // An optional route has no such surface when not one of its answers was asserted there.
      const absent = optional && answers.length === steps.length + 1;
      (absent ? unproven : missing).push(`${id}: the journey ${fixture} did not prove its figure on the ${surface} (${answers.join(", ")})`);
    }
  }
  return { missing, unproven };
}

if (import.meta.url === "file://" + process.argv[1]) {
  const { missing, unproven } = surfaceProof(JSON.parse(readFileSync(new URL("../../" + REGISTRY, import.meta.url), "utf8")), readFileSync(process.argv[2], "utf8"));
  for (const u of unproven) console.log("::notice::not required: " + u);
  for (const m of missing) console.log("::error::" + m);
  if (missing.length) process.exitCode = 1;
}
