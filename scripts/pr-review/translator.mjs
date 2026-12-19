// SPDX-License-Identifier: MIT
import { connectorDecision } from "./app.mjs";
import { fallbackBody, fallbackMarked, readThreads } from "../merge-gates/codex.mjs";
import { isReviewerApp, isTrusted } from "../merge-gates/rules.mjs";

// The workflow serializes all translator deliveries, including the reconciliation sweep.
export async function translate({ gh, fallback, repo, number }) {
  const pr = await gh.get(`/pulls/${number}`);
  if (pr?.state !== "open" || pr.draft || pr.base?.repo?.full_name !== repo) return "wait";
  const head = pr.head?.sha;
  const read = async (path) => {
    const { items, complete } = await gh.pages(path, null, 3000);
    if (!complete || !Array.isArray(items)) throw new Error("incomplete evidence");
    return items;
  };
  let comments, reviews, request;
  try {
    const [issueComments, reviewComments, threads, nativeReviews] = await Promise.all([
      read(`/issues/${number}/comments`), read(`/pulls/${number}/comments`),
      readThreads(gh, repo, number), read(`/pulls/${number}/reviews`),
    ]);
    comments = issueComments;
    reviews = nativeReviews;
    request = connectorDecision({ head, comments, reviewComments, threads });
  } catch { return "wait"; }
  if (!request || fallbackMarked(comments, head)) return "wait";
  const current = await gh.get(`/pulls/${number}`);
  if (current.state !== "open" || current.draft || current.head?.sha !== head || current.base?.ref !== pr.base?.ref || current.base?.sha !== pr.base?.sha) return "wait";
  if (request.fallback) {
    if (!fallback || pr.head?.repo?.full_name !== repo) return "wait";
    // Reserve the dispatch before sending it. An ambiguous transport failure must never
    // trigger another paid review. The owner can inspect the reservation and run history.
    const mark = await fallback.post(`/issues/${number}/comments`, { body: fallbackBody("quota", head) }, { retry: false });
    if (!isTrusted(mark?.user)) throw new Error("fallback reservation is not trusted");
    await fallback.post("/actions/workflows/pr-review-sol.yml/dispatches", {
      ref: "main", inputs: { pr: String(number), fallback_head: head, fallback_reason: "quota" }, return_run_details: true,
    }, { retry: false });
    return "fallback";
  }
  const marker = request.body.split("\n")[0];
  // GitHub returns reviews in chronological order. The latest effective review
  // controls the verdict; a matching older fingerprint cannot hide a reopening.
  const appReviews = reviews.filter((r) => isReviewerApp(r.user) && r.commit_id === head);
  const effective = appReviews.findLast((r) => ["APPROVED", "CHANGES_REQUESTED"].includes(r.state));
  const latest = effective ?? appReviews.findLast((r) => r.state === "DISMISSED");
  const expectedState = request.event === "APPROVE" ? "APPROVED" : "CHANGES_REQUESTED";
  if (latest && (latest.state === expectedState || latest.state === "DISMISSED") && String(latest.body).split("\n")[0] === marker) return "duplicate";
  const review = await gh.post(`/pulls/${number}/reviews`, request, { retry: false });
  if (!isReviewerApp(review?.user) || review.commit_id !== head || review.state !== expectedState) throw new Error("native review unconfirmed");
  return request.event;
}
