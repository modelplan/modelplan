// SPDX-License-Identifier: MIT
// pr-review-sol.yml job "resolve": which PR and head this event is about, decided before the PR's review job joins its
// concurrency group, so a stale delivery never takes the queue slot of the current head (Sol SOL-4).
// - ci (workflow_run of a pull_request run): the run's PR and head.
// Every branch reads the PR's current head as its last lookup.
// - workflow_dispatch: the PR input, at its current head or the SHA named by a connector fallback.
// Outputs pr (empty = nothing to review) and sha (the head the trigger was for; empty for a regular dispatch).
import { appendFileSync } from "node:fs";
import { client } from "../merge-gates/github.mjs";

const env = process.env;
const repo = env.GITHUB_REPOSITORY;
const out = (pr, sha, why) => {
  appendFileSync(env.GITHUB_OUTPUT, `pr=${pr}\nsha=${sha}\n`);
  console.log(`pr-review-sol: ${pr ? `PR #${pr}${sha ? ` @ ${sha}` : ""}` : "nothing to review"}${why ? ` (${why})` : ""}`);
  process.exit(0);
};
// GITHUB_API_URL is set by Actions (https://api.github.com); the tests point it at a local fake.
const gh = client({ token: env.GITHUB_TOKEN, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
const isSha = (s) => /^[0-9a-f]{40}$/.test(s ?? "");
const current = async (n, sha) => {
  const pr = await gh.get(`/pulls/${n}`);
  if (pr.state !== "open") out("", "", `PR #${n} is ${pr.state}`);
  if (sha && pr.head?.sha !== sha) out("", "", `PR #${n} moved from ${sha} to ${pr.head?.sha}`);
  return pr.head?.sha;
};

if (env.EVENT === "workflow_dispatch") {
  const n = String(env.PR_INPUT ?? "");
  if (!/^[1-9][0-9]*$/.test(n)) out("", "", `bad PR number '${n}'`);
  const sha = env.FALLBACK_HEAD ?? "";
  if (sha && !isSha(sha)) out("", "", "invalid connector fallback head");
  await current(n, sha);
  out(n, sha);
}
// "review-label": the label-trigger run of a pull_request (it only records that review:gpt was added); the label itself
// is read later from the REST pull request, never from this event.
if (env.WORKFLOW === "ci" || env.WORKFLOW === "review-label") {
  const n = String(env.PR_INPUT ?? ""), sha = String(env.TRIGGER_SHA ?? "");
  if (!/^[1-9][0-9]*$/.test(n) || !isSha(sha)) out("", "", "ci run without a PR or head");
  await current(n, sha);
  out(n, sha);
}
out("", "", `unexpected event ${env.EVENT}/${env.WORKFLOW}`);
