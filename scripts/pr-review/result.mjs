// SPDX-License-Identifier: MIT
// pr-review.yml job "publish" (#3036): decides the required result "review" with the gate's own review rules (rules.mjs evaluatePr, reviewOnly:
// verdicts, sensitive paths, design receipt, PR body) and publishes it as the gates App. Nothing in the event is evidence. A commit that
// once passed never waits again: whatever withdraws the pass turns it red, and with it every live merge group that contains it.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as G from "../merge-gates/git.mjs";
import { client } from "../merge-gates/github.mjs";
import { readCodexForLoop, readDataSyncEvidence } from "../merge-gates/codex.mjs";
import { MAIN_REF as MAIN, completeList } from "../merge-gates/native-stacks.mjs";
import { resolveCitations } from "../merge-gates/port-refs.mjs";
import { FAILURE, PENDING, SUCCESS, changesRequestedBy, description, evaluatePr, feed, parseDesignConf, parseGlmTiers, parseLocalScope, portCitations, portTouch, prPaths } from "../merge-gates/rules.mjs";
const CONTEXT = "review";
const isOurs = (s) => s?.context === CONTEXT && s.creator?.id === 364911924 && s.creator.login === "modelplan-gates[bot]";
const conf = parseDesignConf(readFileSync(new URL("../merge-gates/design-paths.conf", import.meta.url), "utf8"));
export async function publishReview({ gh, repo, cwd, env, log = console.log }) {
  const codexAutoReview = env.CODEX_AUTO_REVIEW === "on", codexDecides = codexAutoReview || env.CODEX_REVIEW_MODE === "on";
  const localScope = parseLocalScope(env.LOCAL_REVIEW_SCOPE, codexDecides);
  const prove = (verify) => (from, to) => { try { return verify(cwd, from, to, MAIN); } catch { return { ok: false, why: "git error" }; } };
  async function read({ number }) {
    const pr = await gh.get(`/pulls/${number}`), head = pr.head.sha;
    const [comments, reviews] = await Promise.all(["issues", "pulls"].map((kind) => completeList(gh, `/${kind}/${number}/${kind === "pulls" ? "reviews" : "comments"}`)));
    const codex = localScope || codexDecides ? await readCodexForLoop({ gh, repo, number, comments, head, loopMode: env.CODEX_LOOP_MODE, log }) : null;
    const items = feed(comments, reviews), requested = changesRequestedBy(reviews, head);
    return { pr, items, requested, codex, key: JSON.stringify([head, pr.base.ref, pr.base.sha, pr.state, pr.draft, pr.title, pr.body, pr.labels, items, requested, codex]) };
  }
  async function judge({ number, head }, { pr, items, requested, codex }) {
    if (pr.head.sha !== head) return { state: FAILURE, why: `#${number} is no longer at ${head.slice(0, 8)}` };
    if (requested.length) return { state: FAILURE, why: `changes requested by ${requested.join(", ")}` };
    const files = await gh.all(`/pulls/${number}/files`), since = G.decisionTestsIntroduction(cwd, MAIN);
    if (![head, pr.base.sha].every((sha) => G.ensure(cwd, sha))) throw new Error(`#${number}: commits unavailable`);
    // As in evaluate.mjs: an enforced design decision reads a pin file's own diff.
    for (const f of files) if (conf.pinonly.some(({ re }) => re.test(f.filename)))
      f.patch = G.git(cwd, ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", `${pr.base.sha}...${head}`, "--", ...prPaths([f])]);
    return evaluatePr({ reviewOnly: true, designMode: "enforce", filesComplete: files.length === pr.changed_files, pr, items, files, runs: [], statuses: [], conf,
      codex, codexAutoReview, codexDecides, localScope, glmTiers: parseGlmTiers(env.REVIEW_GLM_TIERS), sync: await readDataSyncEvidence(gh, pr),
      verifiedEdge: (from, to) => prove(G.verifyCarry)(from, to).ok, proveMainMerges: prove(G.verifyMainMerges), decisionTests: !!since && G.isAncestor(cwd, since, head),
      portRefs: portTouch(prPaths(files)) ? await resolveCitations(portCitations(pr.body), (url) => gh.get(url)) : null });
  }
  async function write(sha, { state, why }) {
    const before = (await completeList(gh, `/commits/${sha}/statuses`)).filter((s) => s.context === CONTEXT);   // newest first
    if (state === PENDING && before.some((s) => isOurs(s) && s.state === SUCCESS)) [state, why] = [FAILURE, `withdrawn: ${why}`];
    log(JSON.stringify({ sha, state, why }));
    const body = { state, context: CONTEXT, description: description(why), target_url: `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${env.GITHUB_RUN_ID}` };
    const same = isOurs(before[0]) && before[0].state === state && before[0].description === body.description;
    if (!same && !isOurs(await gh.post(`/statuses/${sha}`, body, { retry: state !== SUCCESS }))) throw new Error("the status was not published by the gates App");
    return state;
  }
  // Head and decision are read again directly before the write, and once more after a pass.
  async function publish(sha, members, group = false) {
    for (let round = 0; round < 3; round++) {
      const readAll = () => Promise.all(members.map(read)), seen = await readAll(), results = [];
      const moved = async () => (await readAll()).some(({ key }, i) => key !== seen[i].key);
      for (const [i, member] of members.entries()) results.push(await judge(member, seen[i]));
      const bad = results.findIndex((r) => r.state !== SUCCESS);
      // A group is judged once, so a member that would still wait fails it.
      const verdict = !group ? results[0] : bad < 0 ? { state: SUCCESS, why: `group of ${members.length}: review passes` } : { state: FAILURE, why: `#${members[bad].number}: ${results[bad].why}` };
      if (await moved()) continue;
      const state = await write(sha, verdict);
      if (state !== SUCCESS || !await moved()) return state;
    }
    return write(sha, { state: FAILURE, why: "review evidence kept changing during the evaluation" });
  }
  // A queue commit is a chain of GitHub's own clean merges of open pull requests, down to main; a commit on main needs no result.
  async function publishGroup(sha) {
    const members = [];
    if (!G.ensure(cwd, sha)) throw new Error(`group commit ${sha} unavailable`);
    for (let c = sha; !G.isAncestor(cwd, c, MAIN); c = G.parents(cwd, c)[0]) {
      const clean = G.verifyCleanMerge(cwd, c), head = G.parents(cwd, c)[1];
      if (clean.unreadable) throw new Error(`group ${sha}: ${clean.why}`);
      const signed = clean.ok && (await gh.get(`/commits/${c}`)).commit?.verification?.verified === true;
      const open = signed ? (await completeList(gh, `/commits/${head}/pulls`)).filter((p) => p.state === "open" && p.head?.sha === head) : [];
      if (open.length !== 1 || members.length >= 10) return write(sha, { state: FAILURE, why: `${c.slice(0, 8)} is not the queue's merge of one open pull request` });
      members.unshift({ number: open[0].number, head });
    }
    return members.length ? publish(sha, members, true) : null;
  }
  G.git(cwd, ["fetch", "-q", "--no-tags", "--filter=blob:none", "origin", `+refs/heads/main:${MAIN}`]);
  if (env.GROUP_SHA) return publishGroup(env.GROUP_SHA);
  const pr = await gh.get(`/pulls/${Number(env.PR)}`), head = pr.head.sha;
  if (pr.merged_at) return null;
  const state = await publish(head, [{ number: pr.number, head }]);
  if (state !== SUCCESS) for (const { object: { sha } } of await completeList(gh, "/git/matching-refs/heads/gh-readonly-queue/main/"))
    if (!G.ensure(cwd, sha) || G.isAncestor(cwd, head, sha)) await publishGroup(sha);
  return state;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { env } = process, repo = env.GITHUB_REPOSITORY;
  await publishReview({ gh: client({ token: env.GITHUB_TOKEN, repo, api: env.GITHUB_API_URL || undefined }), repo, cwd: process.cwd(), env });
}
