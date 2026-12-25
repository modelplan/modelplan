// SPDX-License-Identifier: MIT
// #3147: a release candidate needs a proof for every route that routes.registry.json marks as required. The proof is a
// journey case of the route in the candidate's own registry, and the train step that replays every case (D726) green at
// the candidate's commit. A route that is not required refuses nothing: without a proof it is printed as unproven for the
// release notes. The candidate also waits until the milestone of its version (#3057) has no open issue.
// macos-release.yml runs this from main, for every build but the private owner test build:
//   node scripts/train/candidate-routes.mjs --sha <sha> --version <x.y.z-beta.N>     GITHUB_TOKEN; exit 0 only without a problem
import { appendFileSync, readFileSync } from "node:fs";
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
  const required = [], problems = [], unproven = [];
  for (const { id, candidate: mark } of new Map([...candidate.routes, ...main.routes].map((r) => [r.id, r])).values()) {
    const reason = mark?.required === false && mark.reason?.trim();
    const cases = own.get(id)?.journey?.cases;
    const why = !cases?.length || !cases.every((c) => c.fixture) ? (own.has(id) ? "no journey case" : "not in the candidate's registry") : journey;
    if (!reason) required.push(id);
    if (why) (reason ? unproven : problems).push(id + ": " + why);
  }
  if (!required.length) problems.push("the registry requires no route");
  return { required, problems, unproven };
}

// #3057: the milestone is named like the pre-release part of the version (beta.6), or like a version without one. Anything
// but a complete read of a milestone whose issues are all closed is a problem.
export async function milestoneProblems({ gh, version }) {
  const name = /^\d+\.\d+\.\d+(?:-((?:beta|rc)\.\d+))?$/.exec(version ?? "");
  if (!name) return ["the version " + JSON.stringify(version) + " names no milestone"];
  const title = name[1] ?? name[0], say = (why) => ["milestone " + title + " " + why];
  try {
    const milestone = (await gh.all("/milestones?state=all")).find((m) => m.title === title);
    if (!milestone) return say("does not exist");
    if (!(milestone.open_issues + milestone.closed_issues > 0)) return say("is empty");
    const items = await gh.all("/issues?state=open&milestone=" + milestone.number);
    const open = items.filter((i) => !i.pull_request).map((i) => "#" + i.number);
    if (open.length) return say("has open issues: " + open.join(", "));
    // GitHub counts pull requests as issues here, and so does the list.
    return items.length < milestone.open_issues ? say("was not read completely: " + items.length + " of " + milestone.open_issues + " open items") : [];
  } catch (e) { return say("cannot be read: " + String(e?.message ?? e).split("\n")[0]); }
}

export async function checkCandidate({ gh, git, show, main, sha, version }) {
  const milestone = await milestoneProblems({ gh, version });
  const { train } = await verify({ gh, git, sha });
  const routes = routeProblems({ main, candidate: JSON.parse(show(sha, REGISTRY)), journey: journeyProblem(train.train, show(sha, JOURNEY_ACTION)) });
  return { ...routes, problems: [...routes.problems.map((p) => "Required route without proof: " + p), ...milestone] };
}

if (import.meta.url === "file://" + process.argv[1]) {
  try {
    const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
    const sha = arg("--sha");
    const show = (at, path) => {
      const r = spawnSync("git", ["show", at + ":" + path], { encoding: "utf8", maxBuffer: 64 << 20 });
      if (r.status !== 0) throw new Error("cannot read " + path + " at " + at + ": " + r.stderr);
      return r.stdout;
    };
    const gh = client({ token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPOSITORY || "modelplan/modelplan" });
    const main = JSON.parse(readFileSync(new URL("../../" + REGISTRY, import.meta.url), "utf8"));
    const { required, problems, unproven } = await checkCandidate({ gh, git: gitTools(), show, main, sha, version: arg("--version") });
    const notes = ["For the release notes, routes that refuse no candidate but have no proof:", ...unproven.map((u) => "- unproven: " + u)].join("\n");
    if (unproven.length) {
      console.log(notes);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, notes + "\n");
    }
    for (const p of problems) console.log("::error::" + p);
    if (problems.length) process.exitCode = 1;
    else console.log("Every required route is proven at " + sha + ": " + required.join(", "));
  } catch (e) { console.error(String(e?.stack || e)); process.exitCode = 1; }
}
