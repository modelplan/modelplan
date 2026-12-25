// SPDX-License-Identifier: MIT
// #3147: a release candidate needs a proof for every route that routes.registry.json marks as required. The proof is a
// journey case of the route in the candidate's own registry, and the train step that replays every case (D726) green at
// the candidate's commit. macos-release.yml runs this from main, for every build but the private owner test build:
//   node scripts/train/candidate-routes.mjs --sha <sha>     GITHUB_TOKEN; exit 0 only when every required route is proven
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { client } from "../merge-gates/github.mjs";
import { gitTools, verify } from "./train.mjs";

export const REGISTRY = "cli/internal/quota/routes.registry.json";
export const JOURNEY_LEG = "desktop:cockpit-spi-tests";
export const JOURNEY_ACTION = ".github/actions/train-mac/cockpit-spi-tests/action.yml";
// The step greps its log for this line, so a skipped journey fails the step. Without the check a green step proves nothing.
export const JOURNEY_CHECK = `grep -Fq "Test Case '-[ModelPlanAppIntegrationTests.D726ReaderRouteJourneys testD726_ConsentToRealReaderCardByRoute]' passed"`;

// Why the journeys did not run green in this train, or null. The train's own rules judge skipped, missing and foreign records.
export function journeyProblem(train, action) {
  if (!action.split("\n").some((line) => line.trim().startsWith(JOURNEY_CHECK))) return "its train step does not check that the journeys ran";
  const failed = train.failed.find((f) => f.key === JOURNEY_LEG);
  if (failed) return "the journey step did not pass: " + failed.why;
  const leg = train.legs.find((l) => l.key === JOURNEY_LEG);
  return leg?.conclusion === "success" ? null : "the journey step did not run: " + (train.reasons.join("; ") || "no record");
}

// main decides which routes are required, the candidate's commit holds the cases that ran. A route is left out only by
// required: false with a reason; a route that main no longer lists keeps the candidate's own mark.
export function routeProblems({ main, candidate, journey }) {
  const own = new Map(candidate.routes.map((r) => [r.id, r]));
  const required = [...new Map([...candidate.routes, ...main.routes].map((r) => [r.id, r])).values()]
    .filter((r) => !(r.candidate?.required === false && r.candidate.reason?.trim())).map((r) => r.id);
  const problems = required.flatMap((id) => {
    const cases = own.get(id)?.journey?.cases;
    if (!cases?.length || !cases.every((c) => c.fixture)) return [id + ": " + (own.has(id) ? "no journey case" : "not in the candidate's registry")];
    return journey ? [id + ": " + journey] : [];
  });
  return { required, problems: required.length ? problems : ["the registry requires no route"] };
}

export async function candidateRoutes({ gh, git, show, main, sha }) {
  const { train } = await verify({ gh, git, sha });
  return routeProblems({ main, candidate: JSON.parse(show(sha, REGISTRY)), journey: journeyProblem(train.train, show(sha, JOURNEY_ACTION)) });
}

if (import.meta.url === "file://" + process.argv[1]) {
  try {
    const sha = process.argv[process.argv.indexOf("--sha") + 1];
    const show = (at, path) => {
      const r = spawnSync("git", ["show", at + ":" + path], { encoding: "utf8", maxBuffer: 64 << 20 });
      if (r.status !== 0) throw new Error("cannot read " + path + " at " + at + ": " + r.stderr);
      return r.stdout;
    };
    const gh = client({ token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPOSITORY || "modelplan/modelplan" });
    const { required, problems } = await candidateRoutes({ gh, git: gitTools(), show, sha, main: JSON.parse(readFileSync(new URL("../../" + REGISTRY, import.meta.url), "utf8")) });
    for (const p of problems) console.log("::error::Required route without proof: " + p);
    if (problems.length) process.exitCode = 1;
    else console.log("Every required route is proven at " + sha + ": " + required.join(", "));
  } catch (e) { console.error(String(e?.stack || e)); process.exitCode = 1; }
}
