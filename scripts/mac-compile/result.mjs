// SPDX-License-Identifier: MIT
import { appendFileSync } from "node:fs";
import { client } from "../merge-gates/github.mjs";
import { COMPILE_CONTEXT } from "../merge-gates/rules.mjs";
import { compileRunIdentityProblem, compileRunProblem, compileStatusRun } from "../pr-review/sol.mjs";

export async function compileResult(gh, repo, sha, pr, { retryFailure = false, review = false } = {}) {
  const history = await gh.all(`/commits/${sha}/statuses`, undefined, Infinity);
  for (const status of history) {
    if (status.context !== COMPILE_CONTEXT ||
        (status.state !== "success" && !(review && status.state === "pending") &&
         (retryFailure || !["failure", "error"].includes(status.state)))) continue;
    const link = compileStatusRun(status, repo);
    if (!link.ok) continue;
    const run = await gh.get(`/actions/runs/${link.runId}`).catch((error) => {
      if (error.message.includes(": HTTP 404 ")) return null;
      throw error;
    });
    // A rerun keeps its run id and title. Its new attempt must not erase a recorded success.
    const validate = review && status.state === "success" ? compileRunProblem : compileRunIdentityProblem;
    if (!validate(run, repo, sha, pr)) return status;
  }
  return null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { GITHUB_REPOSITORY: repo, GH_TOKEN: token, GITHUB_API_URL: api, SHA, PR, GITHUB_RUN_ATTEMPT, GITHUB_OUTPUT } = process.env;
  if (await compileResult(client({ repo, token, api }), repo, SHA, PR, { retryFailure: Number(GITHUB_RUN_ATTEMPT) > 1 })) {
    appendFileSync(GITHUB_OUTPUT, "already_done=true\n");
  }
}
