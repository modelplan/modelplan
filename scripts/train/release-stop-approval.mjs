// SPDX-License-Identifier: MIT
// #4338: the final approval of a release names one exact file and its proof. It is one comment of the approver on the release
// issue that holds this line and nothing else:
//   RELEASE-APPROVAL file=<name> sha256=<hash> commit=<sha> train=<run>/<attempt> run=<release run>
// It is void when one byte of the file, the commit, its train or the release run differs, when a stop is open, or was set or reopened
// after it, when it was edited or deleted, and after a later comment "RELEASE-APPROVAL withdrawn". A second approval counts only
// after a withdrawal, so there is never a choice between two.
// It adds to the approvals of the release environments and replaces none. It only reads.
// With the switch off it reads nothing and refuses nothing. Nothing calls it yet: the wiring follows #4337.
//   RELEASE_STOP=on node scripts/train/release-stop-approval.mjs --file <path> --sha <commit> --version <x.y.z-beta.N>
//     --run <release run id> --issue <n>     GITHUB_TOKEN; exit 0 only without a problem
import { createHash } from "node:crypto";
import { createReadStream, lstatSync } from "node:fs";
import { basename } from "node:path";
import { client } from "../merge-gates/github.mjs";
import { checkReleaseStop, isStop, releaseStopOn } from "./release-stop.mjs";
import { gitTools } from "./train.mjs";

export const APPROVER_ID = 11829005; // the owner of the release environments
export const MAX_EVENT_PAGES = 50;
const MAX_COMMENTS = 3000;
const MAX_HISTORY = 3000;
const MARK = /^\W*release-approval\b/im;
const WITHDRAWN = /^\W*release-approval\W+withdrawn\b/im;
const LINE = /^RELEASE-APPROVAL file=\S+ sha256=[0-9a-f]{64} commit=[0-9a-f]{40} train=\d+\/\d+ run=\d+$/;
const ID = /^[1-9]\d*$/;
const reason = (e) => String(e?.message ?? e).split("\n")[0];

// The line that approves exactly this file with exactly this proof, or an error.
export async function approvalLine({ file, version, sha, train, run }) {
  const name = basename(file ?? "");
  if (!version || !name.startsWith("ModelPlan-" + version + "-") || !/^\d+-arm64\.zip$/.test(name.slice(("ModelPlan-" + version + "-").length)))
    throw new Error(JSON.stringify(name) + " is not named ModelPlan-" + version + "-<build>-arm64.zip");
  if (!lstatSync(file).isFile()) throw new Error(name + " is not a plain file");
  if (!train) throw new Error("no train proves the commit");
  if (!ID.test(run ?? "")) throw new Error("no release run is named");
  const hash = createHash("sha256");
  for await (const block of createReadStream(file)) hash.update(block);
  const line = "RELEASE-APPROVAL file=" + name + " sha256=" + hash.digest("hex") + " commit=" + sha + " train=" + train + " run=" + run;
  if (!LINE.test(line)) throw new Error("the proof is incomplete: " + line);
  return line;
}

// The one approval in force on the issue: { id, at, line }, or an error that says why there is none.
export async function readApproval(gh, issue) {
  if (!ID.test(issue ?? "")) throw new Error("no release issue is named");
  const count = (await gh.get("/issues/" + issue))?.comments;
  const { items, complete } = await gh.pages("/issues/" + issue + "/comments", null, MAX_COMMENTS);
  // A comment left out could be the withdrawal.
  if (!complete || !Number.isSafeInteger(count) || items.length < count) throw new Error("the comments of #" + issue + " were not read completely");
  const said = items.filter((c) => c.user?.id === APPROVER_ID && MARK.test(c.body ?? "")).sort((a, b) => a.id - b.id);
  const last = said.findLastIndex((c) => WITHDRAWN.test(c.body));
  const live = said.slice(last + 1);
  if (!live.length) throw new Error(last < 0 ? "#" + issue + " holds no approval" : "the approval was withdrawn");
  if (live.length > 1) throw new Error("#" + issue + " holds " + live.length + " approvals; withdraw them, then approve one file");
  const [c] = live, line = c.body.trim();
  if (!LINE.test(line)) throw new Error("the approval is not the one exact line");
  // Assistants comment with the approver's account through an app. That is not the approver's own word.
  if (c.performed_via_github_app !== null) throw new Error("the approval was written through an app");
  if (!c.created_at || c.updated_at !== c.created_at) throw new Error("the approval was edited after it was given");
  return { id: c.id, at: c.created_at, line };
}

// Whether the item carried the stop label when it was reopened, by its own events, oldest first. The answer counts only when
// those events explain the whole life of the label: a renamed or deleted label, or a cut list, leaves a gap that throws.
async function stoppedAt(gh, number, reopened) {
  const gap = (why) => new Error("the label history of #" + number + " is unclear: " + why);
  const { items, complete } = await gh.pages("/issues/" + number + "/events", null, MAX_HISTORY);
  if (!complete) throw gap("more than " + MAX_HISTORY + " events");
  let on = false, then = null;
  for (const e of items) {
    if (e.id === reopened) then = on;
    if (!["labeled", "unlabeled"].includes(e.event)) continue;
    if (typeof e.label?.name !== "string") throw gap("an event names no label");
    if (!isStop(e.label.name)) continue;
    if (e.event === "unlabeled" && !on) throw gap("the label was removed but never set");
    on = e.event === "labeled";
  }
  if (then === null) throw gap("the reopening is missing");
  const labels = (await gh.get("/issues/" + number))?.labels;
  if (!Array.isArray(labels) || labels.some((l) => isStop(l?.name)) !== on) throw gap("it does not end at the labels of today");
  return then;
}

// The items that became a stop at or after a time, also when they are none again: the label was set, or an item that carried it
// was reopened, which sets no label anew. GitHub lists the newest event first.
export async function stopsSince(gh, at) {
  const since = Date.parse(at), found = new Set(), reopened = new Map();
  if (!Number.isFinite(since)) throw new Error("the approval has no date");
  for (let page = 1; ; page++) {
    if (page > MAX_EVENT_PAGES) throw new Error("the events do not reach back to the approval; approve again");
    const events = await gh.get("/issues/events?per_page=100&page=" + page);
    if (!Array.isArray(events) || !events.every((e) => Number.isFinite(Date.parse(e?.created_at)))) throw new Error("invalid event list");
    for (const e of events) {
      if (Date.parse(e.created_at) < since) continue;
      if (e.event === "labeled" && isStop(e.label?.name)) found.add("#" + e.issue?.number);
      if (e.event !== "reopened") continue;
      if (!Number.isSafeInteger(e.id) || !Number.isSafeInteger(e.issue?.number)) throw new Error("a reopening came without its issue");
      reopened.set(e.id, e.issue.number); // a page can repeat an event
    }
    if (events.length < 100 || events.some((e) => Date.parse(e.created_at) < since)) break;
  }
  for (const [id, number] of reopened) if (!found.has("#" + number) && await stoppedAt(gh, number, id)) found.add("#" + number);
  return [...found];
}

// problems: each makes the approval void. line: what an approval of this file says. listed: open work that stops nothing.
export async function approvalProblems({ value, gh, git, file, sha, version, run, issue, check = checkReleaseStop }) {
  if (!releaseStopOn(value)) return { on: false, problems: [], listed: [], line: null };
  const problems = [];
  const attempt = async (what, read) => { try { return await read(); } catch (e) { problems.push(what + reason(e)); return null; } };
  let first = null;
  try { first = await readApproval(gh, issue); } catch { /* the second read says why */ }
  const { problems: stops, listed, train } = await check({ gh, git, sha, version });
  problems.push(...stops);
  if (first) {
    const late = await attempt("the stops since the approval cannot be read: ", () => stopsSince(gh, first.at));
    if (late?.length) problems.push("a stop was set after the approval: " + late.join(", ") + "; approve again");
  }
  // Read again last: a withdrawal during the reads above counts.
  const approval = await attempt("no final approval: ", () => readApproval(gh, issue));
  if (approval && (approval.id !== first?.id || approval.line !== first.line)) problems.push("the approval changed while it was checked");
  const line = await attempt("the file and its proof cannot be named: ", () => approvalLine({ file, version, sha, train, run }));
  if (approval && line && approval.line !== line) {
    const given = approval.line.split(" "), differ = line.split(" ").filter((part, i) => part !== given[i]).map((part) => part.split("=")[0]);
    problems.push("the approval is for another " + differ.join(", "));
  }
  return { on: true, problems, listed, line };
}

if (import.meta.url === "file://" + process.argv[1]) {
  try {
    const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
    const env = process.env;
    const { on, problems, listed, line } = await approvalProblems({ value: env.RELEASE_STOP,
      gh: client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY || "modelplan/modelplan" }), git: gitTools(),
      file: arg("--file"), sha: arg("--sha"), version: arg("--version"), run: arg("--run"), issue: arg("--issue") });
    if (!on) console.log("RELEASE_STOP is off: no final approval is read");
    if (listed.length) console.log("Open in the milestone, no reason to stop: " + listed.map((n) => "#" + n).join(", "));
    if (line) console.log("This file and its proof:\n" + line);
    for (const p of problems) console.log("::error::" + p);
    if (problems.length) process.exitCode = 1;
    else if (on) console.log("The final approval holds for exactly this file.");
  } catch (e) { console.error(String(e?.stack || e)); process.exitCode = 1; }
}
