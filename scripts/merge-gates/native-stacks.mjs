// SPDX-License-Identifier: MIT
// Trusted inputs for both repo checks and the merge gate. GitHub owns stack membership;
// Git proves which open PR histories the proposed head actually includes.
import { RateLimitError } from "./budget.mjs";
import { client } from "./github.mjs";
import * as G from "./git.mjs";

const SHA = /^[0-9a-f]{40}$/;
const OPEN_PULLS = "/pulls?state=open";
export const MAX_STACK_LAYERS = 2;
export const MAIN_REF = "refs/remotes/origin/main";

const pending = (why) => ({ state: "pending", why });
const fail = (why) => ({ state: "failure", why });
const known = (stack = null) => ({ state: "success", stack });
const number = (n) => Number.isSafeInteger(n) && n > 0;
const held = (pr) => pr?.labels?.some((label) => label.name === "hold") === true;

export async function completeList(gh, path) {
  const { items, complete } = await gh.pages(path, undefined, 3000);
  if (!complete) throw new Error("incomplete GitHub list");
  return items;
}

// This read is also used by reviewers before they prepare an immutable comparison.
export async function readApprovalBase(gh, pr, stack = undefined) {
  if (typeof pr.base?.ref !== "string" || !pr.base.ref) throw new Error("review base unavailable");
  const timeline = await completeList(gh, `/issues/${pr.number}/timeline`);
  if (timeline.some((event) => typeof event?.event !== "string")) throw new Error("unreadable PR timeline");
  let scoped = pr.base.ref !== "main" || timeline.some((event) => event.event === "base_ref_changed");
  if (!scoped && stack === undefined) {
    const stacks = await completeList(gh, `/stacks?pull_request=${pr.number}`);
    for (const stack of stacks) {
      const entries = stack?.pull_requests;
      if (!Array.isArray(entries) || entries.some((p) => !number(p?.number) || !["open", "closed"].includes(p.state))) {
        throw new Error("unreadable stack history");
      }
      const index = entries.findIndex((p) => p.number === pr.number);
      if (index < 0) throw new Error("PR missing from stack history");
      scoped ||= entries.slice(0, index).some((p) => p.state === "closed" && !!p.merged_at);
    }
  } else if (stack?.landed.length) scoped = true;
  if (scoped && !SHA.test(pr.base.sha ?? "")) throw new Error("review base unavailable");
  return scoped ? pr.base.sha : null;
}

// Repository and PR scope the evidence feed; head and base scope the review within it.
export async function readReviewComparison(gh, repository, pr, stack) {
  if (!number(pr?.number) || !SHA.test(pr.head?.sha ?? "") || pr.base?.repo?.full_name !== repository) {
    throw new Error("review comparison unavailable");
  }
  return { repository, pr: pr.number, head: pr.head.sha, approvalBase: await readApprovalBase(gh, pr, stack) };
}

export async function reviewComparisonCurrent(gh, comparison, pr) {
  const path = `/pulls/${comparison.pr}`;
  const matches = (live) => live?.state === "open" && live.number === comparison.pr && live.head?.sha === comparison.head &&
    live.base?.repo?.full_name === comparison.repository && (comparison.approvalBase === null || live.base.sha === comparison.approvalBase);
  const live = pr ?? await gh.get(path);
  if (!matches(live) || await readApprovalBase(gh, live) !== comparison.approvalBase) return false;
  const latest = await gh.get(path);
  return matches(latest) && latest.base.ref === live.base.ref;
}

export const openPulls = (gh) => completeList(gh, OPEN_PULLS);

function validHead(pr) {
  return number(pr?.number) && SHA.test(pr.head?.sha ?? "") && typeof pr.head.ref === "string" && !!pr.head.ref;
}

export function samePr(a, b) {
  return a?.number === b?.number && a?.head?.sha === b?.head?.sha && a?.head?.ref === b?.head?.ref
    && a?.head?.repo?.full_name === b?.head?.repo?.full_name && a?.base?.repo?.full_name === b?.base?.repo?.full_name
    && a?.base?.ref === b?.base?.ref && (a?.base?.ref === "main" || a?.base?.sha === b?.base?.sha)
    && a?.state === b?.state && a?.draft === b?.draft && held(a) === held(b);
}

function resolve(pr, repo, stacks, pulls) {
  if (!validHead(pr) || !SHA.test(pr.base?.sha ?? "") || pr.base?.repo?.full_name !== repo
    || typeof pr.base.ref !== "string" || !pr.base.ref) return pending("PR head or base is unavailable");
  const live = new Map();
  for (const p of pulls) {
    if (!validHead(p) || p.state !== "open" || live.has(p.number)) return pending("open PR membership is incomplete");
    live.set(p.number, p);
  }
  if (!samePr(pr, live.get(pr.number))) return pending(`#${pr.number} head or base changed during membership read`);
  if (!stacks.length) {
    if (pr.stack != null) return pending("GitHub stack membership reads disagree");
    if (pr.base.ref === "main") return known();
    const base = pulls.find((p) => p.head.ref === pr.base.ref && p.head.repo?.full_name === repo);
    return fail(base ? `base is open PR #${base.number}; declare it as the native parent or retarget to main`
      : "base is outside main; join a native stack on main or retarget to main");
  }
  const [stack] = stacks;
  const entries = stack?.pull_requests;
  if (stacks.length !== 1 || !number(stack?.id) || !number(stack.number) || stack.open !== true
    || typeof stack.base?.ref !== "string" || !stack.base.ref || !Array.isArray(entries) || !entries.length
    || !entries.every(validHead) || new Set(entries.map((p) => p.number)).size !== entries.length) {
    return pending("GitHub stack membership is missing or ambiguous");
  }
  if (pr.stack != null && pr.stack.number !== stack.number) return pending("GitHub stack membership reads disagree");
  // GitHub can retain the already-landed prefix after a bottom-only landing.
  const firstOpen = entries.findIndex((p) => p.state === "open");
  if (firstOpen < 0) return pending("GitHub stack has no open members");
  const active = entries.slice(firstOpen);
  const historical = entries.slice(0, firstOpen);
  if (!active.some((p) => p.number === pr.number) || active.some((p) => p.state !== "open" || p.merged_at !== null)
    || historical.some((p) => p.state !== "closed" || !p.merged_at || live.has(p.number))) {
    return pending("GitHub stack has an unresolved member");
  }
  if (stack.base.ref !== "main") return fail("native stack must target main");
  if (active.length > MAX_STACK_LAYERS) return fail(`native stack exceeds ${MAX_STACK_LAYERS} open layers`);
  const members = [];
  for (const e of active) {
    const p = live.get(e.number);
    const parent = members.at(-1);
    if (!p || p.head.ref !== e.head.ref || p.head.sha !== e.head.sha || p.head.repo?.full_name !== repo
      || p.base?.repo?.full_name !== repo || p.base.ref !== (parent?.ref ?? stack.base.ref)
      || !SHA.test(p.base.sha ?? "") || (parent && p.base.sha !== parent.sha)
      || members.some((m) => m.ref === p.head.ref || m.sha === p.head.sha)) {
      return pending(`#${e.number} head or immediate base disagrees with its GitHub stack`);
    }
    members.push({ number: p.number, ref: p.head.ref, sha: p.head.sha, base: p.base.ref, baseSha: p.base.sha });
  }
  const landed = historical.map((p) => ({ number: p.number, sha: p.head.sha }));
  return known({ id: stack.id, number: stack.number, trunk: stack.base.ref, members, landed });
}

// Look for shared history even when the other PR has moved past the copied commits. A strict
// descendant is downstream. A recorded successor also stays downstream while it catches up.
function dependencies(pr, stack, pulls, commits) {
  const index = stack?.members.findIndex((m) => m.number === pr.number) ?? -1;
  const parent = index > 0 ? stack.members[index - 1] : null;
  const successors = new Set(index < 0 ? [] : stack.members.slice(index + 1).map((m) => m.number));
  const head = commits(pr.head.sha);
  if (parent && !head.has(parent.sha)) return pending(`#${pr.number} does not contain current parent #${parent.number}; update the stack`);
  const inherited = parent ? commits(parent.sha) : new Set();
  const own = [...head].filter((sha) => !inherited.has(sha));
  if (!own.length) return null;
  for (const other of pulls) {
    if (other.number === pr.number || other.number === parent?.number || successors.has(other.number)) continue;
    const foreign = commits(other.head.sha);
    if (other.head.sha !== pr.head.sha && foreign.has(pr.head.sha)) continue;
    if (own.some((sha) => foreign.has(sha))) {
      return fail(`undeclared dependency #${other.number}; retarget as a native stack layer or drop its commits`);
    }
  }
  return null;
}

// Git results are immutable for the same main and head commits. API membership is read live.
export function commitReader(cwd, main, cache = new Map()) {
  if (G.git(cwd, ["rev-parse", "--is-shallow-repository"]).trim() !== "false") throw new Error("full Git history required");
  return (head) => {
    const key = `${main}:${head}`;
    if (!cache.has(key)) cache.set(key, G.commitsOnlyIn(cwd, head, main));
    return cache.get(key);
  };
}

export async function readStackAdmission({ gh, repo, pr, pulls = () => openPulls(gh), commits }) {
  try {
    if (!number(pr?.number)) return pending("PR number is unavailable");
    const [stacks, open] = await Promise.all([completeList(gh, `/stacks?pull_request=${pr.number}`), pulls()]);
    const admission = resolve(pr, repo, stacks, open);
    if (admission.state !== "success") return admission;
    const readCommits = commits();
    const unproven = admission.stack?.landed.find((p) => readCommits(p.sha).size !== 0);
    if (unproven) return pending(`merged stack predecessor #${unproven.number} is not proven on main`);
    // The child's allowed prefix must itself have no undeclared open dependency.
    const members = admission.stack?.members ?? [];
    const parent = members[1]?.number === pr.number ? open.find((p) => p.number === members[0].number) : null;
    return (parent && dependencies(parent, admission.stack, open, readCommits))
      || dependencies(pr, admission.stack, open, readCommits) || admission;
  } catch (e) {
    if (e instanceof RateLimitError) throw e;
    return pending("stack membership or open PR ancestry could not be established");
  }
}

export const sameStack = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function stackOrder(steps) {
  for (const [i, step] of steps.entries()) {
    const stack = step.prResult.stack;
    if (!stack) continue;
    const at = stack.members.findIndex((m) => m.number === step.pr && m.sha === step.prResult.head);
    if (at < 0) return pending(`#${step.pr} head is outside the verified native stack`);
    if (at === 0) continue;
    const predecessor = steps[i - 1];
    const parent = stack.members[at - 1];
    if (predecessor?.pr !== parent.number || predecessor.prResult.head !== parent.sha
      || !sameStack(stack, predecessor.prResult.stack)) {
      return pending(`#${step.pr} needs current predecessor #${parent.number} in the queue group`);
    }
  }
  return null;
}

// repo-checks runs this entry point from a snapshot of main, with its read-only token.
if (import.meta.main) {
  const { GITHUB_REPOSITORY: repo, GITHUB_TOKEN: token, GITHUB_API_URL: api } = process.env;
  const [rawNumber, eventHead] = process.argv.slice(2);
  const prNumber = Number(rawNumber);
  try {
    if (!repo || !token || !number(prNumber) || !SHA.test(eventHead ?? "")) throw new Error("invalid PR event");
    const gh = client({ repo, token, api });
    const pr = await gh.get(`/pulls/${prNumber}`);
    if (!validHead(pr) || pr.number !== prNumber || !["open", "closed"].includes(pr.state)) throw new Error("invalid PR response");
    if (pr.state !== "open" || pr.head.sha !== eventHead) {
      console.log(`PR #${prNumber} event was superseded by a newer head or closure`);
    } else {
      const cwd = process.cwd();
      const result = await readStackAdmission({ gh, repo, pr, commits: () => commitReader(cwd, G.git(cwd, ["rev-parse", MAIN_REF]).trim()) });
      if (result.state !== "success") {
        console.error(`PR #${prNumber}: ${result.why}`);
        process.exitCode = 1;
      }
    }
  } catch {
    console.error("PR stack check could not establish GitHub membership and ancestry");
    process.exitCode = 1;
  }
}
