// SPDX-License-Identifier: MIT
// #2545: the evaluator skips a PR that is held, a draft or closed, so a modelplan-gates status from before the PR was
// released from that state says nothing about what changed meanwhile (a waiver label removed while held). The lander
// (auto-merge/shadow.mjs) lands and presses only on a status published after the last release, and evaluate.mjs publishes an
// unchanged success again when the previous one is older, so a released PR never waits for a status that nobody writes.
export const RELEASE_FIELDS = `releases: timelineItems(last: 50, itemTypes: [UNLABELED_EVENT, READY_FOR_REVIEW_EVENT, REOPENED_EVENT]) {
    nodes { __typename ... on UnlabeledEvent { createdAt label { name } } ... on ReadyForReviewEvent { createdAt } ... on ReopenedEvent { createdAt } }
    pageInfo { hasPreviousPage } }`;
export const RELEASES = `query Releases($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${RELEASE_FIELDS} } } }`;

// The time of the last release in ms: -Infinity without one, NaN when the history is unreadable. When the page holds no
// release but earlier events exist, any unread release is no later than the oldest event read.
export function lastRelease(releases) {
  const { nodes, pageInfo } = releases ?? {};
  if (!Array.isArray(nodes) || typeof pageInfo?.hasPreviousPage !== "boolean") return NaN;
  const at = (events) => events.map((e) => Date.parse(e?.createdAt));
  const own = nodes.filter((e) => e?.__typename !== "UnlabeledEvent" || e.label?.name === "hold");
  if (own.length) return Math.max(...at(own));
  return pageInfo.hasPreviousPage ? Math.min(...at(nodes)) : -Infinity;
}

// Whether the status was published after the last release. GitHub's times have whole seconds, so an equal time does not count.
export function gateCovers(gate, releases) {
  const release = lastRelease(releases);
  return release === -Infinity || Date.parse(gate?.created_at) > release;
}
