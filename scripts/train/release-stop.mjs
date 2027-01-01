// SPDX-License-Identifier: MIT
// #4338: which open work stops a release. With the switch on, only a real fault does:
//   - an open item with the label release-stop (wrong number, crash, privacy, lost data);
//   - an open report from outside that nobody has judged yet. A judged one carries release-stop or a priority:P0 to P3;
//   - a commit whose tests have no full proof (train.mjs verify);
//   - any list above that was not read completely.
// Everything else still open in the milestone of the version is only listed.
// With the switch off nothing here is read and the answer is today's (candidate-routes.mjs milestoneProblems).
// Daily planning reuses the full train verdict when the switch is on. The switch waits until beta.7 is published.
import { describe, verify } from "./train.mjs";

export const STOP_LABEL = "release-stop";
export const REPORT_LABEL = "user-report"; // every public issue form sets it
export const MAX_ITEMS = 3000;
const BOT_ID = 41898282; // github-actions[bot]
const INSIDE = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const JUDGED = /^priority:P[0-3]$/;

const reason = (e) => String(e?.message ?? e).split("\n")[0];
const numbers = (items) => items.map((i) => "#" + i.number).sort((a, b) => a.slice(1) - b.slice(1)).join(", ");
export const isStop = (name) => String(name).toLowerCase() === STOP_LABEL; // GitHub compares label names without case

// value: the variable RELEASE_STOP. A misspelt one throws, so it never looks like "off".
export function releaseStopOn(value) {
  if (value === "on") return true;
  if (value === undefined || value === "" || value === "off") return false;
  throw new Error("RELEASE_STOP must be on or off, not " + JSON.stringify(value));
}

// Every open issue and pull request, or an error. An item that closes while the pages are read moves a later one onto a page
// already read. So the list is read twice, an item of either read counts, and GitHub's own number of open items must be reached.
async function openItems(gh) {
  const count = (await gh.get(""))?.open_issues_count;
  if (!Number.isSafeInteger(count)) throw new Error("GitHub gave no number of open items");
  const open = new Map();
  for (let read = 0; read < 2; read++) {
    const { items, complete } = await gh.pages("/issues?state=open&sort=created&direction=asc", null, MAX_ITEMS);
    if (!complete) throw new Error("more than " + MAX_ITEMS + " open items");
    for (const item of items) {
      if (!Number.isSafeInteger(item?.number) || !Array.isArray(item.labels) || !item.labels.every((l) => typeof l?.name === "string"))
        throw new Error("an open item came without its number or labels");
      if (!open.get(item.number)?.labels.some((l) => isStop(l.name))) open.set(item.number, item);
    }
  }
  if (open.size < count) throw new Error("only " + open.size + " of " + count + " open items were read");
  return [...open.values()];
}

const fromOutside = (i) => !i.pull_request
  && (i.labels.some((l) => l.name === REPORT_LABEL) || (!INSIDE.has(i.author_association) && i.user?.id !== BOT_ID));
const judged = (i) => i.labels.some((l) => isStop(l.name) || JUDGED.test(l.name));

// What is still open in the milestone of the version: listed, never a refusal. A milestone that cannot be found or read is one,
// as today, because then the list would be wrong.
async function openWork(gh, items, version) {
  const name = /^\d+\.\d+\.\d+(?:-((?:beta|rc)\.\d+))?$/.exec(version ?? "");
  if (!name) throw new Error("the version " + JSON.stringify(version) + " names no milestone");
  const title = name[1] ?? name[0];
  const { items: milestones, complete } = await gh.pages("/milestones?state=all", null, MAX_ITEMS);
  if (!complete) throw new Error("more than " + MAX_ITEMS + " milestones");
  const milestone = milestones.find((m) => m.title === title);
  if (!milestone) throw new Error("milestone " + title + " does not exist");
  if (!(milestone.open_issues + milestone.closed_issues > 0)) throw new Error("milestone " + title + " is empty");
  const mine = items.filter((i) => i.milestone?.number === milestone.number);
  if (mine.length < milestone.open_issues) throw new Error("milestone " + title + " was not read completely: " + mine.length + " of " + milestone.open_issues + " open items");
  return mine.filter((i) => !i.pull_request && !i.labels.some((l) => isStop(l.name)));
}

// Check the issue list before requesting missing evidence or admitting a release.
export async function checkOpenWork({ gh, version, listReports = false }) {
  const problems = [];
  let listed = [];
  try {
    // Without the label nobody could mark a fault, and an empty answer would mean nothing.
    if (!isStop((await gh.get("/labels/" + STOP_LABEL))?.name)) throw new Error("the label " + STOP_LABEL + " does not exist");
    const items = await openItems(gh);
    const stops = items.filter((i) => i.labels.some((l) => isStop(l.name)));
    if (stops.length) problems.push("open with the label " + STOP_LABEL + ": " + numbers(stops));
    const waiting = items.filter((i) => fromOutside(i) && !judged(i));
    if (waiting.length && !listReports) problems.push("a report from outside has no judgement (" + STOP_LABEL + " or priority:P0 to P3): " + numbers(waiting));
    if (waiting.length && listReports) console.log('Unjudged reports', numbers(waiting));
    listed = (await openWork(gh, items, version)).map((i) => i.number).sort((a, b) => a - b);
  } catch (e) { problems.push("the open issues cannot be judged: " + reason(e)); }
  return { problems, listed };
}

// problems: each refuses the release. listed: the numbers of the open issues that do not. train: the run/attempt that proved
// the commit, or null.
export async function checkReleaseStop({ gh, git, sha, version, proof = verify, listReports = false }) {
  const { problems, listed } = await checkOpenWork({ gh, version, listReports });
  let train = null;
  try {
    const p = await proof({ gh, git, sha });
    const { run, attempt } = p?.train?.train ?? {};
    if (p?.ok === true && run && attempt) train = run + "/" + attempt;
    else problems.push("the tests have no full proof at " + sha + ": " + [describe(p.train), ...(p.owed ?? []).map((o) => "owed: " + o)].join("; ") + "; green is " + (p.green ?? "unset"));
  } catch (e) { problems.push("the test results of " + sha + " cannot be read: " + reason(e)); }
  return { problems, listed, train };
}

// The one entry for the release check. today: a function that gives the problems of the check in use now; it alone runs while
// the switch is off, and it does not run once the switch is on.
export async function releaseProblems({ value, today, ...rest }) {
  return releaseStopOn(value) ? checkReleaseStop(rest) : { problems: await today(), listed: [], train: null };
}
