// SPDX-License-Identifier: MIT
// #2545/#2564: a modelplan-gates verdict from before a PR was released from a hold, overlap, draft or closed state
// says nothing about what changed meanwhile (a waiver label removed while held). evaluate.mjs
// reads the last release before it reads the PR and names that release in the status it publishes; the lander
// (auto-merge/admission.mjs) lands and presses only on a status that names the PR's current last release. The time of a
// status proves nothing: a slow evaluation or a retried write can publish an older verdict after the release.
export const RELEASE_FIELDS = `releases: timelineItems(last: 100, itemTypes: [UNLABELED_EVENT, READY_FOR_REVIEW_EVENT, REOPENED_EVENT]) {
    nodes { __typename ... on UnlabeledEvent { id label { name } } ... on ReadyForReviewEvent { id } ... on ReopenedEvent { id } }
    pageInfo { hasPreviousPage } }`;
export const RELEASES = `query Releases($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${RELEASE_FIELDS} } } }`;
export const NEVER_RELEASED = "none";

// Group approval covers the release of every member, in queue order.
export const groupRelease = (steps) => steps.every(({ release }) => release === NEVER_RELEASED)
  ? NEVER_RELEASED : steps.map(({ pr, release }) => `${pr}-${release}`).join(".");

// The id of the last release event, NEVER_RELEASED, or null when the history is unreadable. When the page (oldest first) holds
// no release but earlier events exist, its oldest event stands for a release that may lie before it.
export function lastRelease(releases) {
  const { nodes, pageInfo } = releases ?? {};
  if (!Array.isArray(nodes) || typeof pageInfo?.hasPreviousPage !== "boolean") return null;
  const event = nodes.findLast((e) => e?.__typename !== "UnlabeledEvent" || ["hold", "overlap"].includes(e.label?.name)) ?? (pageInfo.hasPreviousPage ? nodes[0] : null);
  if (!event) return pageInfo.hasPreviousPage ? null : NEVER_RELEASED;
  return typeof event.id === "string" && /^[\w=-]+$/.test(event.id) ? event.id : null;
}

// The status link that names the release: a fragment, so it still opens the run.
const MARK = "#release-";
export const releaseUrl = (url, release) => (url && release && release !== NEVER_RELEASED ? `${url}${MARK}${release}` : url);

// Whether the verdict was evaluated after this last release.
export const gateCovers = (gate, release) => release === NEVER_RELEASED
  || (release !== null && String(gate?.target_url ?? "").split(MARK)[1] === release);
