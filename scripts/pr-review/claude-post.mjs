// SPDX-License-Identifier: MIT
// pr-review-sol.yml job "claude-post" (#2802). Runs main's checkout with the job token and no model credential. It reads the
// result the model job left, reads the pull request again and writes the head's one comment: the findings, or the fixed code
// of a failure. For findings it also leaves the job file app-review.mjs submits as the reviewer App, the only thing that
// counts at the merge gate. "claude-post.mjs failed" runs when a later step failed, so the comment never claims a verdict
// that was not submitted. The log holds one fixed code, with the HTTP status of a failed request, and the run summary the code.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { client } from "../merge-gates/github.mjs";
import { claudeReviews, feed, parseLocalScope, releaseNotesKey } from "../merge-gates/rules.mjs";
import { secretHits } from "./brief.mjs";
import { claudeComment, claudeFailure, claudePrProblem, claudeReviewed, renderClaudeComment, renderClaudeNotice } from "./claude.mjs";
import { CLAUDE_MODEL, checkClaudeAnswer } from "./providers.mjs";

const env = process.env;
const end = (code, status = 0, http = "") => {
  console.log(`pr-review-claude: ${code}${http && ` (HTTP ${http})`}`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `Claude review: ${code}\n`);
  process.exit(status);
};
// Of an error only the HTTP status is shown: a refused write is then visible (#2812).
process.on("uncaughtException", (error) => end("POST_FAILED", 1, /: HTTP (\d{3})\b/.exec(String(error?.message))?.[1]));

const head = String(env.HEAD_SHA ?? ""), n = Number(env.PR), repo = env.GITHUB_REPOSITORY;
if (!/^[0-9a-f]{40}$/.test(head) || !Number.isInteger(n) || n <= 0) end("PACKET_INVALID");
const base = /^[0-9a-f]{40}$/.test(env.BASE ?? "") ? env.BASE : "unknown";

// { code: "OK", verdict, body } or { code } with the code of the failure.
function outcome() {
  if (process.argv[2] === "failed") return { code: "POST_FAILED" };
  if (env.CODE) return { code: claudeFailure(env.CODE) };
  let result = null;
  try { result = JSON.parse(readFileSync(join(env.RUNNER_TEMP, "claude-answer", "result.json"), "utf8")); } catch {}
  if (!result) return { code: "RESULT_MISSING" };
  if (result.code !== "OK") return { code: claudeFailure(result.code) };
  const checked = checkClaudeAnswer(result.answer, { head });
  if (checked.code !== "OK") return { code: checked.code };
  const counts = [result.seconds, result.usage?.input, result.usage?.cached, result.usage?.output];
  if (result.head !== head || result.model !== CLAUDE_MODEL || !counts.every((x) => Number.isInteger(x) && x >= 0)) return { code: "RESULT_INVALID" };
  const body = renderClaudeComment({ result: { ...result, answer: checked.answer }, head, tier: Number(env.TIER), base, runUrl: env.RUN_URL });
  if (secretHits(JSON.stringify(checked.answer)) || secretHits(body)) return { code: "CREDENTIAL_IN_ANSWER" };   // raw too: escaping can break up a token
  return { code: "OK", verdict: checked.answer.verdict, body };
}

const done = outcome();
const gh = client({ token: env.GITHUB_TOKEN, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
const files = await gh.all(`/pulls/${n}/files`), comments = await gh.all(`/issues/${n}/comments`);
const items = feed(comments, await gh.all(`/pulls/${n}/reviews`));
const pr = await gh.get(`/pulls/${n}`);   // last read before the write
const late = claudePrProblem(pr, { repo, head });
if (late) end(late);
if (!claudeReviews({ pr, files, items, localScope: parseLocalScope(env.LOCAL_REVIEW_SCOPE) })) end("NOT_ELIGIBLE");
const notesKey = releaseNotesKey(pr, env.RELEASE_NOTES_MODE);
if (claudeReviewed(items, head, notesKey)) end("ALREADY_REVIEWED");
if (done.verdict === "merge" && (env.NOTES_KEY || null) !== notesKey) end("NOTES_STALE");
const body = done.body ?? renderClaudeNotice({ code: done.code, head, runUrl: env.RUN_URL });
const old = claudeComment(comments, head);
const written = old ? await gh.patch(`/issues/comments/${old.id}`, { body }) : await gh.post(`/issues/${n}/comments`, { body }, { retry: false });
if (done.code !== "OK") end(done.code);
mkdirSync(join(env.RUNNER_TEMP, "pr-review-sol"), { recursive: true });
writeFileSync(join(env.RUNNER_TEMP, "pr-review-sol", "app-review.json"), JSON.stringify({
  pr: n, head, verdict: done.verdict, lane: "ghclaude", comment: written?.html_url,
  ...(env.NOTES_KEY && { notesKey: env.NOTES_KEY }),
}));
appendFileSync(env.GITHUB_OUTPUT, "app_review=true\n");
end("POSTED");
