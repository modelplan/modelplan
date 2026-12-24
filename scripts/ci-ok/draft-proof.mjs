// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import resultNames from "./results.json" with { type: "json" };

const workflow = ".github/workflows/ci.yml";
const macTail = ".github/workflows/mac-tail.yml";
const sha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
// The merge-group jobs of ci.yml (#2312) are listed as skipped in every draft run: the scope job, one call per workflow family
// and the results of those families. GitHub lists a skipped job whose name is one expression under the expression's own text.
export const queueOnlyJobs = [
  "shared-queue-scope",
  ...["desktop", "dock-host-port", "macos-distribution", "official-dock", "official-visuals", "repo-checks", "transport-fuzz",
    "u10-candidate", "u11-cockpit", "u11-native", "u11a-aggregate", "u14-engine-drive", "u14-harness", "u14-macos", "u4-swift-wire",
    "u4b-engine-client", "u6-engine-store-core", "u7-credential-agent", "u7-helper-producer", "verification-pointer-helper"],
  ...Object.entries(resultNames).filter(([path]) => path !== workflow)
    .map(([, name]) => `github.event_name == 'merge_group' && '${name}' || '${name} (non-admission)'`),
];
const evidenceJobs = {
  ...Object.fromEntries(queueOnlyJobs.map((name) => [name, "skipped"])),
  "draft-proof": "skipped",
  cli: "success",
  codex: "success",
  checks: "success",
  "mac-tail": "skipped",
  "claude-code-macos": "skipped",
  "ci result": "success",
};
const executedSteps = {
  cli: "CLI tests",
  codex: "Codex plugin on Node 24",
  checks: "skill: evals",
};
const readyOnlyScope = "mac-scope: does a ready PR need the claude-code macOS leg";

function passedStep(job, name) {
  return Array.isArray(job.steps) && job.steps.some((step) =>
    step?.name === name && step.status === "completed" && step.conclusion === "success");
}

export function matchingJobs({ total_count, jobs }) {
  const names = Object.keys(evidenceJobs);
  return total_count === names.length && Array.isArray(jobs) && jobs.length === names.length && names.every((name) => {
    const records = jobs.filter((job) => job?.name === name);
    if (records.length !== 1) return false;
    const [job] = records;
    if (job.status !== "completed" || job.conclusion !== evidenceJobs[name]) return false;
    if (name === "ci result") return passedStep(job, "Draft CI evidence");
    if (!Object.hasOwn(executedSteps, name)) return true;
    return passedStep(job, executedSteps[name]) && job.steps.every((step) =>
      step?.status === "completed" && (step.conclusion === "success"
        || (name === "checks" && step.name === readyOnlyScope && step.conclusion === "skipped")));
  });
}

export function findDraftProof({ api, repo, pr, base, routeBase, head, tree, revision, runNumber }) {
  if (!positive(pr) || !positive(runNumber) || ![base, routeBase, head, tree, revision].every(sha)) return null;
  try {
    if (api("git/ref/heads/main").object?.sha !== base) return null;
    const runs = api(`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=100`).workflow_runs;
    const prior = runs.filter((run) => run.path === workflow && run.event === "pull_request"
      && run.head_repository?.full_name === repo && run.head_sha === head
      && positive(run.run_number) && run.run_number < runNumber
      && run.pull_requests?.some((pull) => pull.number === pr && pull.head?.sha === head
        && pull.base?.ref === "main" && pull.base.sha === routeBase))
      .sort((a, b) => b.run_number - a.run_number)[0];
    if (prior?.status !== "completed" || prior.conclusion !== "success"
      || !positive(prior.id) || !positive(prior.run_attempt)) return null;

    // GitHub binds a local reusable workflow to the caller's commit. Its API
    // record identifies the tested PR merge commit even when the leg skipped.
    const refs = prior.referenced_workflows?.filter((ref) => ref.ref === `refs/pull/${pr}/merge`
      && sha(ref.sha) && ref.path === `${repo}/${macTail}@${ref.sha}`);
    if (refs?.length !== 1) return null;
    const merge = refs[0].sha;
    const commit = api(`git/commits/${merge}`);
    // The synthetic merge parent can differ from the PR payload base used by
    // the CLI route tests. Both must match their counterparts in the ready run.
    if (commit.sha !== merge || commit.tree?.sha !== tree || commit.parents?.length !== 2
      || commit.parents[0].sha !== base || commit.parents[1].sha !== head) return null;

    const file = api(`contents/${workflow}?ref=${merge}`);
    if (file.type !== "file" || file.sha !== revision) return null;

    const jobs = api(`actions/runs/${prior.id}/attempts/${prior.run_attempt}/jobs?per_page=100`);
    return matchingJobs(jobs) ? prior.id : null;
  } catch {
    return null;
  }
}

function main() {
  const env = process.env;
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const api = (path) => JSON.parse(execFileSync("gh", ["api", `repos/${env.GITHUB_REPOSITORY}/${path}`],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }));
  let proof = null;
  try {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    const pr = event.pull_request;
    if (event.action === "ready_for_review" && pr?.draft === false && pr.base?.ref === "main"
      && pr.head?.repo?.full_name === env.GITHUB_REPOSITORY && sha(env.GITHUB_SHA)
      && env.WORKFLOW_SHA === env.GITHUB_SHA && git("rev-parse", "HEAD") === env.GITHUB_SHA) {
      const [base, head, ...extra] = git("rev-list", "--parents", "-n", "1", "HEAD").split(" ").slice(1);
      if (head === pr.head.sha && extra.length === 0) {
        proof = findDraftProof({ api, repo: env.GITHUB_REPOSITORY, pr: pr.number, base, routeBase: pr.base.sha, head,
          tree: git("rev-parse", "HEAD^{tree}"), revision: git("rev-parse", `HEAD:${workflow}`),
          runNumber: Number(env.GITHUB_RUN_NUMBER) });
      }
    }
  } catch {
    // Missing event, checkout or workflow metadata leaves the full job set on.
  }
  console.log(proof ? `Reusing directly tested CI jobs from run ${proof}` : "No matching CI proof; running the full job set");
  appendFileSync(env.GITHUB_OUTPUT, `reuse=${proof !== null}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
