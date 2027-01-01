// SPDX-License-Identifier: MIT
// Trusted inputs for both repo checks and the merge gate. GitHub owns stack membership;
// Git proves which open PR histories the proposed head actually includes.
import { RateLimitError } from "./budget.mjs";
import { client } from "./github.mjs";
import * as G from "./git.mjs";

const SHA = /^[0-9a-f]{40}$/;
const OPEN_PULLS = "/pulls?state=open";
export const MAIN_REF = "refs/remotes/origin/main";
export const EVALUATION_BUDGET = 20;

// pending: the reads failed, are incomplete or contradict each other, so they establish nothing. failure: consistent reads
// establish a policy violation. The lander also releases lower priorities for drafts and conflicting heads.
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

// A branch name alone cannot distinguish a stale base from a rewritten history.
export async function advancedFrom(gh, before, after) {
  const c = await gh.get(`/compare/${before}...${after}?per_page=1`);
  return c?.status === "ahead" && c?.behind_by === 0 && c?.ahead_by > 0;
}

async function resolve(gh, pr, repo, stacks, pulls) {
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
    return fail(base ? `base is open PR #${base.number}; declare it as the native parent. Or, base is not main: retarget it to main, then re-run its "mac pr" run`
      : 'base is outside main; join a native stack on main. Or, base is not main: retarget it to main, then re-run its "mac pr" run');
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
  if (!active.some((p) => p.number === pr.number) || active.some((p) => !["open", "closed"].includes(p.state) || p.merged_at !== null)
    || historical.some((p) => p.state !== "closed" || !p.merged_at || live.has(p.number))) {
    return pending("GitHub stack has an unresolved member");
  }
  if (active.some((p) => live.has(p.number) !== (p.state === "open"))) return pending("GitHub stack and open PR list disagree");
  // The stack snapshot can be older than the open PR list: every member must match its live PR before a policy verdict.
  // GitHub lists a stacked PR with its stack number and omits the field on any other PR, so a missing number means it left.
  const members = [];
  let blocked = null;
  const blockSuffix = i => active.slice(i).map(next => ({
    number: next.number, sha: next.head.sha, live: live.get(next.number)?.head.sha,
  }));
  for (const [i, e] of active.entries()) {
    const p = live.get(e.number);
    const parent = members.at(-1);
    // A closed middle layer or a moved head with an open successor blocks the suffix.
    const hasSuccessor = parent && active.slice(i + 1).some(next => next.state === "open");
    if (!p && hasSuccessor) {
      blocked ??= blockSuffix(i);
      break;
    }
    if (!p || p.head.ref !== e.head.ref || p.head.repo?.full_name !== repo
      || (p.head.sha !== e.head.sha && !hasSuccessor)
      || p.base?.repo?.full_name !== repo || p.base.ref !== (parent?.ref ?? stack.base.ref)
      || p.stack?.number !== stack.number
      || !SHA.test(p.base.sha ?? "")
      || members.some((m) => m.ref === p.head.ref || m.sha === p.head.sha)) {
      return pending(`#${e.number} head or immediate base disagrees with its GitHub stack`);
    }
    if (p.head.sha !== e.head.sha) {
      blocked ??= blockSuffix(i);
      break;
    }
    if (parent && p.base.sha !== parent.sha) {
      if (members.some(m => m.baseSha === p.base.sha) || !await advancedFrom(gh, p.base.sha, parent.sha)) {
        return pending(`#${e.number} head or immediate base disagrees with its GitHub stack`);
      }
      // Continue checking the suffix for other disagreements, but admit only the prefix.
      if (!blocked) {
        blocked = blockSuffix(i);
        blocked[0].baseSha = p.base.sha;
      }
    }
    members.push({ number: p.number, ref: p.head.ref, sha: p.head.sha, base: p.base.ref, baseSha: p.base.sha });
  }
  if (blocked) members.length = active.length - blocked.length;
  if (stack.base.ref !== "main") return fail("native stack must target main");
  if (!members.some(m => m.number === pr.number)) return pending(`#${blocked[0].number} blocks the rest of the stack`);
  const landed = historical.map((p) => ({ number: p.number, sha: p.head.sha }));
  return known({ id: stack.id, number: stack.number, trunk: stack.base.ref, members, landed, ...(blocked && { blocked }) });
}

// Which head owns the commits two heads share (#3342). A merge's first parent is the branch that merged, so the owner has
// the newest shared commits on its own first-parent line, and the follower has no shared commit on its line: all of them
// came in through a merge. Anything else, such as a branch cut from the other, proves no direction.
function owns(shared, ownerSha, followerSha, commits) {
  const firstParents = (head) => {
    const parents = commits.parents(head), line = new Set();
    for (let sha = head; parents.has(sha); sha = parents.get(sha)[0]) line.add(sha);
    return { parents, line };
  };
  const owner = firstParents(ownerSha), follower = firstParents(followerSha);
  const older = new Set(shared.flatMap((sha) => owner.parents.get(sha)));
  return shared.every((sha) => !follower.line.has(sha) && (older.has(sha) || owner.line.has(sha)));
}

// Look for shared history even when the other PR has moved past the copied commits. A strict
// descendant is downstream. A recorded successor also stays downstream while it catches up.
// The head that reads as the owner of shared commits passes; the one that took them is refused until the owner is on main.
// `waits` marks a refusal that only waits for owners: every commit it shares without a direction belongs to one of them.
function dependencies(pr, stack, pulls, commits) {
  const index = stack?.members.findIndex((m) => m.number === pr.number) ?? -1;
  const parent = index > 0 ? stack.members[index - 1] : null;
  const successors = new Set(index < 0 ? [] : stack.members.slice(index + 1).map((m) => m.number));
  // A lagging successor can share the old base without containing the new head.
  // Keep checking any shared work beyond that base for undeclared dependencies.
  const lag = index >= 0 && stack.blocked?.[0]?.baseSha;
  const downstream = new Set(lag ? stack.blocked.map(m => m.number) : []);
  const head = commits(pr.head.sha);
  if (parent && !head.has(parent.sha)) return pending(`#${pr.number} does not contain current parent #${parent.number}; update the stack`);
  const inherited = parent ? commits(parent.sha) : new Set();
  const own = [...head].filter((sha) => !inherited.has(sha));
  if (!own.length) return null;
  const owned = new Set(), undirected = [];
  let owner = null;
  for (const other of pulls) {
    if (other.number === pr.number || other.number === parent?.number || successors.has(other.number)) continue;
    const foreign = commits(other.head.sha);
    if (other.head.sha !== pr.head.sha && foreign.has(pr.head.sha)) continue;
    // A recorded base can itself be a merge of this PR's work. Only the exact
    // base in this successor's history proves it inherited those commits.
    const inheritedByChild = downstream.has(other.number) && foreign.has(lag) ? commits(lag) : null;
    const shared = own.filter((sha) => foreign.has(sha) && !inheritedByChild?.has(sha));
    if (!shared.length || owns(shared, pr.head.sha, other.head.sha, commits)) continue;
    if (!owns(shared, other.head.sha, pr.head.sha, commits)) {
      undirected.push({ number: other.number, shared });
      continue;
    }
    owner ??= other.number;
    for (const sha of shared) owned.add(sha);
  }
  // Another follower of the same owner shares the owner's commits with this head; that needs no direction of its own.
  const unclear = undirected.find((u) => u.shared.some((sha) => !owned.has(sha)));
  if (unclear) return fail(`undeclared dependency #${unclear.number}; retarget as a native stack layer or drop its commits`);
  return owner && { ...fail(`undeclared dependency #${owner}: waits for it, this head merged its commits; land it first or drop them`), waits: true };
}

// Git results are immutable for the same main and head commits. API membership is read live.
export function commitReader(cwd, main, cache = new Map()) {
  if (G.git(cwd, ["rev-parse", "--is-shallow-repository"]).trim() !== "false") throw new Error("full Git history required");
  const read = (head) => {
    const key = `${main}:${head}`;
    if (!cache.has(key)) cache.set(key, G.commitsOnlyIn(cwd, head, main));
    return cache.get(key);
  };
  // The same commits with their parents, in order. Only heads that share commits are asked.
  read.parents = (head) => {
    const key = `parents:${main}:${head}`;
    if (!cache.has(key)) {
      const lines = G.git(cwd, ["rev-list", "--parents", head, `^${main}`]).split("\n").filter(Boolean);
      cache.set(key, new Map(lines.map((line) => line.split(" ")).map(([sha, ...parents]) => [sha, parents])));
    }
    return cache.get(key);
  };
  return read;
}

async function membership(gh, repo, pr, pulls) {
  const [stacks, open] = await Promise.all([completeList(gh, `/stacks?pull_request=${pr.number}`), pulls()]);
  return { admission: await resolve(gh, pr, repo, stacks, open), open };
}

// GitHub membership only, without the Git ancestry proof. The lander has no PR history; the modelplan-gates status
// at each member head carries readStackAdmission's ancestry verdict.
export async function readStackMembership({ gh, repo, pr, pulls = () => openPulls(gh) }) {
  try {
    if (!number(pr?.number)) return pending("PR number is unavailable");
    return (await membership(gh, repo, pr, pulls)).admission;
  } catch (e) {
    if (e instanceof RateLimitError) throw e;
    return pending("stack membership could not be established");
  }
}

export async function readStackAdmission({ gh, repo, pr, pulls = () => openPulls(gh), commits }) {
  try {
    if (!number(pr?.number)) return pending("PR number is unavailable");
    const { admission, open } = await membership(gh, repo, pr, pulls);
    if (admission.state !== "success") return admission;
    const readCommits = commits();
    const unproven = admission.stack?.landed.find((p) => readCommits(p.sha).size !== 0);
    if (unproven) return pending(`merged stack predecessor #${unproven.number} is not proven on main`);
    // The child's allowed prefix must itself have no undeclared open dependency.
    const members = admission.stack?.members ?? [];
    const index = members.findIndex(m => m.number === pr.number);
    let waiting = null;
    for (const member of members.slice(0, index)) {
      const below = dependencies(open.find(p => p.number === member.number), admission.stack, open, readCommits);
      if (below && !below.waits) return below;
      waiting ??= below;
    }
    const own = dependencies(pr, admission.stack, open, readCommits);
    if (own?.state === "failure" && !own.waits) return own;
    // A waiting predecessor does not hide anything else that is wrong with the child.
    return waiting ? { ...waiting, waits: !own || own.waits === true } : own || admission;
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
      // A follower is a warning here: nothing runs this job again on an unchanged head once the owner has landed.
      // modelplan-gates refuses the follower and evaluates it again by itself.
      if (result.waits) {
        console.log(`::warning::PR #${prNumber}: ${result.why}`);
      } else if (result.state !== "success") {
        console.error(`PR #${prNumber}: ${result.why}`);
        process.exitCode = 1;
      }
    }
  } catch {
    console.error("PR stack check could not establish GitHub membership and ancestry");
    process.exitCode = 1;
  }
}
