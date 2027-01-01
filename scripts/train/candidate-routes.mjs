// SPDX-License-Identifier: MIT
// #3147: a release candidate needs a proof for every route that routes.registry.json marks as required. The proof is a
// journey case of the route in the candidate's own registry, and the train step that replays every case (D726) green at
// the candidate's commit. #3422: every required case also has to prove its figure on the Deck, the Glance and the widget;
// the step reads that from the assertions that ran (journey-surfaces.mjs). A route that is not required refuses nothing: without a proof it is printed as unproven for the
// release notes. #4337: what is open in the milestone of its version (#3057) is named, and refuses nothing here: the run
// makes a private signed candidate, and the feed job of macos-release.yml refuses its publication by the same rule.
// macos-release.yml runs this from main, for every build but the private owner test build:
//   node scripts/train/candidate-routes.mjs --sha <sha> --version <x.y.z-beta.N>     GITHUB_TOKEN; exit 0 only without a problem
import { appendFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { askAgain, client } from "../merge-gates/github.mjs";
import { optionalReason, REGISTRY, surfaceProof, SURFACES } from "./journey-surfaces.mjs";
import { gitTools, verify } from "./train.mjs";

export { REGISTRY };
export const JOURNEY_LEG = "desktop:cockpit-spi-tests";
export const JOURNEY_ACTION = ".github/actions/train-mac/cockpit-spi-tests/action.yml";
// The step greps its log for this line, so a skipped journey fails the step. Without the check a green step proves nothing.
export const JOURNEY_CHECK = `grep -Fq "Test Case '-[ModelPlanAppIntegrationTests.D726ReaderRouteJourneys testD726_ConsentToRealReaderCardByRoute]' passed"`;
// #3422: the step then reads from its log which surfaces the journeys proved, and fails when a required route lacks one.
const SURFACE_CHECK = /^node (\.\/)?scripts\/train\/journey-surfaces\.mjs "\$log"$/;
export const checksSurfaces = (step) => step.split("\n").some((line) => SURFACE_CHECK.test(line.trim()));

// Why the journeys did not run green in this train, or null. The train's own rules judge skipped, missing and foreign records.
export function journeyProblem(train, action) {
  if (!action.split("\n").some((line) => line.trim().startsWith(JOURNEY_CHECK))) return "its train step does not check that the journeys ran";
  if (!train) return null;
  const failed = train.failed.find((f) => f.key === JOURNEY_LEG);
  if (failed) return "the journey step did not pass: " + failed.why;
  const leg = train.legs.find((l) => l.key === JOURNEY_LEG);
  return leg?.conclusion === "success" ? null : "the journey step did not run: " + (train.reasons.join("; ") || "no record");
}

// main decides which routes are required, the candidate's commit holds the cases that ran. A route is left out only by
// required: false with a reason; a route that main no longer lists keeps the candidate's own mark. The step held a route to
// every surface only when the candidate's own registry requires it too.
export function routeProblems({ main, candidate, journey, action }) {
  const own = new Map(candidate.routes.map((r) => [r.id, r]));
  const required = [], problems = [], unproven = [];
  for (const { id, candidate: mark } of new Map([...candidate.routes, ...main.routes].map((r) => [r.id, r])).values()) {
    const reason = optionalReason(mark);
    const cases = own.get(id)?.journey?.cases;
    const why = !cases?.length || !cases.every((c) => c.fixture) ? (own.has(id) ? "no journey case" : "not in the candidate's registry") : journey;
    if (!reason) required.push(id);
    const checked = checksSurfaces(action) && (reason || !optionalReason(own.get(id)?.candidate));
    const whys = why ? [why] : checked ? [] : SURFACES.map((s) => "no proof on the " + s);
    (reason ? unproven : problems).push(...whys.map((w) => id + ": " + w));
  }
  if (!required.length) problems.push("the registry requires no route");
  return { required, problems, unproven };
}

// #3057: what bars the publication of this version. The milestone is named like the pre-release part of the version (beta.6), or like a version without one. Anything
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

export async function readJourneyLog(id) {
  const repo = process.env.GITHUB_REPOSITORY || "modelplan/modelplan";
  return askAgain(async () => {
    const response = await fetch(`https://api.github.com/repos/${repo}/actions/jobs/${id}/logs`, {
      headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, "user-agent": "modelplan-candidate-routes" },
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.text();
  });
}

// The train records a successful step even when an optional surface was absent. Read the physical job
// selected by the verdict, including on a partial rerun, and remove GitHub's line timestamps.
async function optionalSurfaces(candidate, train, readLog) {
  const routes = candidate.routes.filter((r) => optionalReason(r.candidate) && r.journey?.cases?.length);
  if (!routes.length) return [];
  const { id } = train.legs.find((l) => l.key === JOURNEY_LEG);
  let log;
  try {
    log = (await readLog(id)).replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /gm, "");
  } catch {
    return routes.map((r) => r.id + ": cannot read the journey log to verify " + SURFACES.join(", "));
  }
  const { missing, unproven } = surfaceProof({ routes }, log);
  return [...missing, ...unproven];
}

export function commitRoutes({ show, main, sha, train }) {
  const action = show(sha, JOURNEY_ACTION);
  const candidate = JSON.parse(show(sha, REGISTRY));
  const journey = journeyProblem(train, action);
  const routes = routeProblems({ main, candidate, journey, action });
  return { routes, candidate, action, journey };
}

export async function checkCandidate({ gh, git, show, main, sha, version, readLog = readJourneyLog }) {
  const milestone = await milestoneProblems({ gh, version });
  const { train } = await verify({ gh, git, sha });
  const { routes, candidate, action, journey } = commitRoutes({ show, main, sha, train: train.train });
  if (!journey && checksSurfaces(action)) {
    routes.unproven.push(...await optionalSurfaces(candidate, train.train, readLog));
  }
  return { ...routes, problems: routes.problems.map((p) => "Required route without proof: " + p), milestone };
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
    const { required, problems, unproven, milestone } = await checkCandidate({ gh, git: gitTools(), show, main, sha, version: arg("--version") });
    const say = (title, lines) => {
      if (!lines.length) return;
      const notes = [title, ...lines].join("\n");
      console.log(notes);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, notes + "\n\n");
    };
    say("For the release notes, unproven routes and surfaces:", unproven.map((u) => "- unproven: " + u));
    say("Private candidate only, publication is refused until this is settled:", milestone.map((m) => "- " + m));
    for (const p of problems) console.log("::error::" + p);
    if (problems.length) process.exitCode = 1;
    else console.log("Every required route is proven at " + sha + ": " + required.join(", "));
  } catch (e) { console.error(String(e?.stack || e)); process.exitCode = 1; }
}
