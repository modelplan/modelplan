// SPDX-License-Identifier: MIT
// pr-review-sol.yml job "claude-post" (#2802 PR A). Runs main's checkout with the job token and no model credential. It
// reads the result the model job left, reads the pull request again, and posts one advisory comment per head. An error
// goes to the log and the run summary as its fixed code only; nothing is posted for it while this is a shadow.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { client } from "../merge-gates/github.mjs";
import { secretHits } from "./brief.mjs";
import { claudeNoted, claudePrProblem, renderClaudeComment } from "./claude.mjs";
import { CLAUDE_CODES, CLAUDE_MODEL, checkClaudeAnswer } from "./providers.mjs";

const env = process.env;
const end = (code) => {
  console.log(`pr-review-claude: ${code}`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `Claude shadow review: ${code}\n`);
  process.exit(0);
};
process.on("uncaughtException", () => end("POST_FAILED"));

const head = String(env.HEAD_SHA ?? ""), n = Number(env.PR), repo = env.GITHUB_REPOSITORY;
if (!/^[0-9a-f]{40}$/.test(head) || !Number.isInteger(n) || n <= 0) end("PACKET_INVALID");
let result = null;
try { result = JSON.parse(readFileSync(join(env.RUNNER_TEMP, "claude-answer", "result.json"), "utf8")); } catch {}
if (!result) end("RESULT_MISSING");
if (result.code !== "OK") end(CLAUDE_CODES.includes(result.code) ? result.code : "RESULT_INVALID");
const checked = checkClaudeAnswer(result.answer, { head });
if (checked.code !== "OK") end(checked.code);
const counts = [result.seconds, result.usage?.input, result.usage?.cached, result.usage?.output];
if (result.head !== head || result.model !== CLAUDE_MODEL || !counts.every((x) => Number.isInteger(x) && x >= 0)) end("RESULT_INVALID");

const gh = client({ token: env.GITHUB_TOKEN, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
const comments = await gh.all(`/issues/${n}/comments`);
const late = claudePrProblem(await gh.get(`/pulls/${n}`), { repo, head });   // last read before the post
if (late) end(late);
if (claudeNoted(comments, head)) end("ALREADY_REVIEWED");
const body = renderClaudeComment({ result: { ...result, answer: checked.answer }, head, tier: Number(env.TIER), base: /^[0-9a-f]{40}$/.test(env.BASE ?? "") ? env.BASE : "unknown", runUrl: env.RUN_URL });
if (secretHits(JSON.stringify(checked.answer)) || secretHits(body)) end("CREDENTIAL_IN_ANSWER");   // raw too: escaping can break up a token
await gh.post(`/issues/${n}/comments`, { body }, { retry: false });
end("POSTED");
