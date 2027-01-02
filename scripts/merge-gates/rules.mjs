// SPDX-License-Identifier: MIT
// Merge-queue gate rules: pure functions, no I/O. They compute the `modelplan-gates` state of one PR head
// from trusted PR comments, reviews, the changed-file list and the head's workflow runs, and the state of
// one merge-group commit from the per-PR states plus the group's own proofs. evaluate.mjs feeds them.
//
// The rules are a port of the coordinator's landing scripts (tier, trusted-author, verdict, carry, GLM,
// and design checks). Deliberate differences are marked "Stricter:". D243 (owner 2026-11-13, process audit steps 2
// and 5) made the gate lean: one GPT review verdict, green CI, exact head and the queue decide. Scenario evidence,
// Scenarios lines, trains, GLMREV, DESIGN and non-GPT verdict blocks are still read but only reported (the status
// description's "info:" part); device evidence moved to the build gate. There is no stale-base check (owner 2026-11-07): a PR need not contain the latest main, because the queue's own CI on
// the group commit (QUEUE_WORKFLOWS) tests "PR + latest main".

import { createHash } from "node:crypto";
import { designVerdict, isTrusted, isTarget, passRenewal, visible } from "../approved-target.mjs";
import { declares } from "../design-captures-plan.mjs";
import { distributionTest } from "../ci-ok/mac-inputs.mjs";
import { bindGroup, bindPr, VISUAL_WORKFLOW, parseVisualChange, pictureChanged, reportOnlyVisual, skinSplit, visualAccepted, visualState } from "./visual.mjs";
import resultNames from "../ci-ok/results.json" with { type: "json" };
import { HOSTED_RETRY_WORKFLOWS, HOSTED_WAIT, hostedRetryFailure } from "./hosted-retry.mjs";
import referenceMap from "./reference-map.json" with { type: "json" };
import reviewRouting from "./review-routing.json" with { type: "json" };
import { PORT_CITATION_LIMIT, symbolsDeclared } from "./port-refs.mjs";
import { bareNames, mappedClasses, parseAbsent, parseRecord, setHash } from "./gui-map.mjs";
import { decisionTestProblem } from "./decision-tests.mjs";
import { CODEX_LANE, fallbackMarked } from "./codex.mjs";
import { stackOrder } from "./native-stacks.mjs";
export { designReviews, designVerdict, isTrusted, TRUSTED } from "../approved-target.mjs";
export { DECISION_TESTS_RULE } from "./decision-tests.mjs";
export const CONTEXT = "modelplan-gates";
// The repository whose runs count; evaluate.mjs passes GITHUB_REPOSITORY, this is the default.
export const REPO = "modelplan/modelplan";
// Workflows that belong to the gate itself never count as CI for the head they judge.
export const SELF_WORKFLOWS = Object.freeze([".github/workflows/merge-gates.yml", ".github/workflows/merge-gates-probe.yml"]);
export const REPORT_ONLY_WORKFLOWS = Object.freeze([
  ".github/workflows/te-fidelity-report.yml",
  ".github/workflows/rocket-widget-report.yml",
  ".github/workflows/design-captures.yml", // retired (#3032); runs on older heads stay report-only
]);
// Report-only workflows, the retired CI shadow and the auto-merge lander, which acts on gate results (#2541), are never
// gate evidence.
const IGNORED_WORKFLOWS = new Set([
  ...SELF_WORKFLOWS,
  ".github/workflows/ci-ok.yml",
  ".github/workflows/auto-merge-on-approval.yml",
  ...REPORT_ONLY_WORKFLOWS,
]);
// A head counts as CI-checked only once this workflow has run; every other run of the same push is created
// with it, so its completion means the head's run list is complete.
export const ANCHOR_WORKFLOW = ".github/workflows/ci.yml";
// Workflows that must pass on the merge-group commit itself. Only ci.yml has a merge_group trigger; it calls every other one
// in the same run (#2312). desktop.yml carries the Mac build and native-headless checks; a group outside its paths skips them.
// The Linux-only path-filtered workflows (D112, 11-09: #801 + #764 each passed alone and broke main's U11 cockpit
// web together) run in the queue too. ci.yml's shared-queue-scope job decides for each one with that workflow's own
// pull_request path list and records the decision, so a skipped job counts as green only with a recorded "false".
export const QUEUE_WORKFLOWS = Object.freeze([
  ".github/workflows/ci.yml", ".github/workflows/desktop.yml",
  ".github/workflows/u11-cockpit.yml", ".github/workflows/official-visuals.yml", ".github/workflows/u11a-aggregate.yml",
  ".github/workflows/u14-harness.yml", ".github/workflows/transport-fuzz.yml",
  // D508 (owner 2026-11-30): every check that runs on a push to main also runs in the queue, so main cannot turn red from a
  // check the queue never ran. The workflows below joined the queue for that.
  ".github/workflows/repo-checks.yml", ".github/workflows/dock-host-port.yml", ".github/workflows/macos-distribution.yml",
  ".github/workflows/official-dock.yml", ".github/workflows/u10-candidate.yml", ".github/workflows/u11-native.yml",
  ".github/workflows/u14-engine-drive.yml", ".github/workflows/u14-macos.yml", ".github/workflows/u4-swift-wire.yml",
  ".github/workflows/u4b-engine-client.yml", ".github/workflows/u6-engine-store-core.yml",
  ".github/workflows/u7-credential-agent.yml", ".github/workflows/u7-helper-producer.yml",
  ".github/workflows/verification-pointer-helper.yml",
]);
export const RETRY_WORKFLOWS = Object.freeze([...QUEUE_WORKFLOWS, ...HOSTED_RETRY_WORKFLOWS]);
const SHA = /^[0-9a-f]{40}$/;

export const PENDING = "pending";
export const SUCCESS = "success";
export const FAILURE = "failure";

// WP4 (D552, owner 2026-12-03): the separate reviewer identity. The modelplan-reviewer GitHub App (App ID 6050054, installed
// only on this repository) submits the workflow reviewer's result as a native PR review. Its key lives only in the
// main-only Actions environment pr-review and is used only by pr-review-sol.yml's mint step (scripts/workflow-policy.mjs),
// so a review from this bot user is as trusted as a VERDICT comment from TRUSTED. Login, numeric user id and type are all
// checked, like TRUSTED: a renamed or recycled login never inherits the trust.
export const REVIEWER_APP = Object.freeze({ login: "modelplan-reviewer[bot]", id: 364608488, type: "Bot", appId: 6050054 });
export function isReviewerApp(user) {
  return !!user && user.login === REVIEWER_APP.login && user.id === REVIEWER_APP.id && user.type === REVIEWER_APP.type;
}
// Lanes the App may speak for: only the workflow reviewer's counting lanes (pr-review-sol.yml posts (ghsol), (ghglm) or (ghclaude));
// interactive lanes and every shadow lane never come through the App.
export const CLAUDE_LANE = "(ghclaude)";   // #2802: counts only as an App review at the exact head (verdicts), on the heads of claudeReviews
export const APP_REVIEW_LANES = Object.freeze(["(ghsol)", "(ghglm)", CLAUDE_LANE]);
// First line of the App's review body (scripts/pr-review/app.mjs writes it): "REVIEWER-APP: merge|block @ <40 hex> (<lane>)".
export const APP_REVIEW_RE = /^REVIEWER-APP: (merge|block) @ ([0-9a-f]{40}) \(([a-z0-9]+(?:-[a-z0-9]+)*)\)$/;
// A native review from the App counts as that lane's VERDICT at the reviewed commit only when everything agrees: the
// review state (APPROVED = merge, CHANGES_REQUESTED = block; COMMENTED, DISMISSED and PENDING never count), the commit the
// review is bound to (commit_id) and the first body line, which names the same verdict, the same commit and a lane in
// APP_REVIEW_LANES. Anything else is null and the review is ignored.
export function appReviewVerdict(r) {
  if (!r?.submitted_at || !isReviewerApp(r.user)) return null;
  const want = r.state === "APPROVED" ? "merge" : r.state === "CHANGES_REQUESTED" ? "block" : null;
  if (!want || !SHA.test(String(r.commit_id ?? ""))) return null;
  const m = APP_REVIEW_RE.exec(String(r.body ?? "").split("\n")[0].replace(/\r$/, ""));
  if (!m || m[1] !== want || m[2] !== r.commit_id || !APP_REVIEW_LANES.includes(`(${m[3]})`)) return null;
  const notesKey = /^REVIEWED-NOTES: ([0-9a-f]{64})$/.exec(lines(r.body)[1])?.[1];
  return { verdict: want, sha: r.commit_id, lane: `(${m[3]})`, ...(notesKey && { notesKey }) };
}

// #2791: the accounts whose native "changes requested" review stands: the trusted account and the reviewer App, nobody else
// (author_association does not say who may write). Per account the latest approval, change request or dismissal counts; a
// comment leaves it in place. The trusted account's request stays across pushes until it approves or the request is
// dismissed, as GitHub does it. The reviewer App judges one commit, so only its reviews of the current head count.
const OPINIONS = ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"];
export function changesRequestedBy(reviews = [], head) {
  const latest = new Map();
  for (const r of reviews.filter((x) => x?.submitted_at && OPINIONS.includes(x.state)).sort((a, b) => (a.submitted_at < b.submitted_at ? -1 : a.submitted_at > b.submitted_at ? 1 : 0))) {
    if (isReviewerApp(r.user) ? r.commit_id === head : isTrusted(r.user)) latest.set(r.user.id, r);
  }
  return [...latest.values()].filter((r) => r.state === "CHANGES_REQUESTED").map((r) => r.user.login);
}

// Comments and reviews as one time-ordered list of {kind, user, body, at}. A review without a
// submission time (a pending draft review) is not visible to anyone and never counts.
// A counting native review from the reviewer App (appReviewVerdict) enters as an item whose body is exactly the equivalent
// VERDICT line, so every rule that reads VERDICT lines (verdicts, carry, blocks) treats it as that lane's verdict; the
// Only the fixed second-line notes digest may accompany that verdict.
export function feed(comments = [], reviews = []) {
  const items = [
    ...comments.map((c, i) => ({ kind: "comment", user: c.user, body: c.body ?? "", at: c.created_at ?? "", i })),
    ...reviews.filter((r) => r.submitted_at).map((r, i) => {
      const app = isReviewerApp(r.user) ? appReviewVerdict(r) : null;
      return app
        ? { kind: "review", user: r.user, app: true, body: `VERDICT: ${app.verdict} @ ${app.sha} ${app.lane}` +
            (app.notesKey ? `\nREVIEWED-NOTES: ${app.notesKey}` : ""), at: r.submitted_at, i: comments.length + i }
        : { kind: "review", user: r.user, body: r.body ?? "", at: r.submitted_at, i: comments.length + i };
    }),
  ];
  return items.filter((x) => isTrusted(x.user) || x.app === true).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.i - b.i));
}

const lines = (body) => body.split("\n").map((l) => l.replace(/\r$/, ""));

// ---- Tier (tier.sh) ----
// 0 docs, assets, CI config only; 1 ordinary code and test-only PRs; 2 seams, credentials, privacy,
// signing, release. A trusted comment that starts with "REVIEW-TIER: N" overrides; the latest one wins.
const TEST_RE = /(^|\/)Tests\/|^desktop\/tests\/|(^|\/)tests?\/|_test\.go$|\.(test|spec)\.m?[jt]s$/;
// D491 (owner 2026-11-28): ModelPlanCockpitWeb, ModelPlanEngineStore and desktop/cockpit/src/bridge are ordinary code (tier 1); the wire
// schema/contracts, ModelPlanEngineClient, credentials/privacy, quota/readers/connections and signing/release stay tier 2.
const TIER2_RE = /^schema\/app-cli\/|^cli\/internal\/appserver\/wire\/|^cli\/internal\/swiftwire\/|^clients\/swift\/|keychain|consent|credential|secret|privacy|signing|codesign|notari[sz]|sparkle|\.github\/workflows\/[^/]*(release|packag|candidate|sign|notar|distribution)[^/]*$|desktop\/native\/tools\/[^/]*(identity|sign|seal|bundle)[^/]*$|^scripts\/release|^cli\/internal\/(quota|readers|connections)\/|^desktop\/native\/ModelPlanEngineClient\//i;
const TIER0_RE = /^docs\/|\.md$|^NOTICE|^LICEN|\.(png|jpe?g|svg|webp|woff2?|ttf|otf)$|^desktop\/official-visuals\/|^desktop\/third-party\/|^scripts\/check-[a-z-]+\.mjs$|^scripts\/tests\/(check-|[a-z-]+-pack\.test\.mjs$)|^\.github\/|^source-policy\.json$/;
// Stricter: the gate's own rules and workflows are tier 2, so a PR cannot loosen the gate that judges it
// with less review than a seam change gets. The tier table counts too: it decides which scenarios need evidence.
// So do the workflow reviewers (pr-review.yml, pr-review-sol.yml and scripts/pr-review/): they write verdicts and
// hold review credentials. approved-target.mjs and design-captures-plan.mjs too: needsMac reads them.
const GATE_SELF_RE = /^scripts\/merge-gates\/|^scripts\/(approved-target|design-captures-plan)\.mjs$|^\.github\/workflows\/merge-gates[^/]*$|^desktop\/native\/verification\/scenario-tiers\.tsv$|^\.github\/workflows\/pr-review(-sol)?\.yml$|^scripts\/pr-review\//;

export function tierOverride(items) {
  let t = null;
  for (const x of items) if (x.kind === "comment") {
    const m = /^REVIEW-TIER: ([012])/.exec(x.body);
    if (m) t = Number(m[1]);
  }
  return t;
}

// paths: every path the PR touches (Stricter: renamed files contribute their old path too).
export function pathTier(paths) {
  if (paths.length && paths.every((p) => TEST_RE.test(p))) return 1;
  if (paths.some((p) => GATE_SELF_RE.test(p) || TIER2_RE.test(p))) return 2;
  if (!paths.length || paths.some((p) => !TIER0_RE.test(p))) return 1;
  return 0;
}

// R13 (2026-11-12): a ledger PR (its body has a "Ledger: ... G3-nn" line) needs a Sol verdict whatever it touches. Before
// R13, tier-1 files let Terra alone land #785 #788 #848 #863 #865 #870 #884 #887. D482 (owner 2026-11-28): R13 lives in the
// review class (reviewClass: a ledger PR is IMPORTANT, so only a Sol lane admits it), and its tier floor is
// review-routing.json "ledgerMinTier" (1: a docs- or assets-only ledger PR still needs that verdict, and no override lowers it
// to tier 0) instead of 2, so the gate and the coordinator compute the same tier (decide.py tier). The pattern is
// review-routing.json "ledger" (multi-line, case-insensitive), which the coordinator reads too.
const LEDGER_RE = new RegExp(reviewRouting.ledger, "im");
export function ledgerPr(pr) {
  return LEDGER_RE.test(pr?.body ?? "");
}
// The one tier rule both gates use: the trusted override, else the path tier; a ledger PR at least ledgerMinTier.
export const prTier = (paths, override = null, ledger = false) => {
  const t = override ?? pathTier(paths);
  return ledger ? Math.max(reviewRouting.ledgerMinTier, t) : t;
};

// #3032: the paths that provably cannot change what the pull request Mac job (mac-compile-pr.yml) builds, tests or
// captures. Every other path counts, an unknown one too: dependencies, build settings, generators and test fixtures are
// inputs. scripts/tests/mac-compile-pr.test.mjs checks that no repository path a Swift source names is listed here.
export const MAC_UNAFFECTED = Object.freeze([
  /^(?!(desktop|clients|testdata|schema)\/).*\.md$/,
  /(^|\/)(AGENTS|CLAUDE|README)(\.[\w-]+)?\.md$/,
  /^(docs|data|reader|changelog\.d|claude-code|skills|\.claude-plugin|\.agents)\//,
  /^codex\/(?!cli-pin\.json$)/,
  // The web cockpit, its tests and their shared tables: their Linux checks judge them until the main train after the merge (#3032 review
  // point 2 and its ruling). MAC_READS names the files in these folders that the Mac job does read.
  /^desktop\/cockpit\//,
  /^desktop\/tests\/(cockpit|shared)\//,
  // The TE drawings no Swift file reads; a visual change still declares its captures, and gets the Mac through that. The
  // package's resources, sources and menu bar pictures count.
  /^desktop\/official-visuals\/te\/(deck-(black|silver)\.svg|deck\.css)$/,
  /^cli\/(?!go\.(mod|sum)$|internal\/(snapshot|digest|desktopcontract|contracttest|detect|catalogue)\/|internal\/quota\/routes\.registry\.json$)/,
  /^\.github\/(?!workflows\/(mac-compile|desktop\.yml$|trusted-mac\.yml$)|actions\/)/,
  // Of scripts/, only what a build or the Mac job reads counts: its own scripts, the generators and the pack checks.
  /^scripts\/(?!mac-compile\/|gen|check-[a-z-]+-pack|visual-pack|design-captures-plan|quota-colour|surfaces\/load\.mjs$)/,
  /^desktop\/native\/verification\/.+\.(py|md)$/,
]);
// What Swift sources, Swift tests and the Mac job's planner read in the folders above, and what those fixtures import.
// scripts/tests/mac-compile-pr.test.mjs finds the reads and fails when this list differs from them.
export const MAC_READS = Object.freeze([
  "desktop/cockpit/build.mjs",
  "desktop/cockpit/tools/te-proto-diff-scenes.mjs",
  "desktop/tests/cockpit/acceptance-fixture.mjs",
  "desktop/tests/cockpit/deck-click-fixture.mjs",
  "desktop/tests/cockpit/deck-first-frame-legends.json",
  "desktop/tests/cockpit/fidelity/provider-surfaces.json",
  "desktop/tests/cockpit/fixture.mjs",
  "desktop/tests/cockpit/port.mjs",
  "desktop/tests/cockpit/quota-display-fixture.mjs",
  "desktop/tests/cockpit/quota-states-fixture.mjs",
  "desktop/tests/cockpit/te-comparison-fixture.mjs",
  "desktop/tests/cockpit/te-edge-fixture.mjs",
  "desktop/tests/cockpit/te-moment-capture-fixture.mjs",
  "desktop/tests/cockpit/te-quota-capture-fixture.mjs",
  "desktop/tests/shared/alert-sentences.json",
  "desktop/tests/shared/cause-words.json",
  "desktop/tests/shared/deck-quota-figures.js",
  "desktop/tests/shared/glance-scenes.json",
  "desktop/tests/shared/provider-surfaces.json",
  "desktop/tests/shared/reader-causes.json",
  "desktop/tests/shared/reserve-expiry.json",
  "desktop/tests/shared/run-out-wording.json",
  "desktop/tests/shared/saved-key-scenes.json",
  "desktop/tests/shared/seen-subscriptions.json",
  "desktop/tests/shared/states/glance.json",
  "desktop/tests/shared/states/movements.json",
  "desktop/tests/shared/states/presses.json",
  "desktop/tests/shared/states/quota.json",
  "desktop/tests/shared/states/widget.json",
  "desktop/tests/shared/surface-figures.generated.json",
  "desktop/tests/shared/surface-figures.json",
]);
export const macAffected = (path) => MAC_READS.includes(path) || !distributionTest(path) && !MAC_UNAFFECTED.some((re) => re.test(path));
// A PR that changes (or renames away) such a file cannot merge without a mac-compile success status at its head.
// Except a PR of the approved target alone (#3052): it needs no Mac job. Swift tests read some state tables, so this holds
// only for the change as a whole; beside any other file a target counts like every file.
export const needsCompile = (paths) => !paths.every(isTarget) && paths.some(macAffected);
// The one answer for the planner (mac-compile/pr.mjs) and this gate: a change that needs the Mac, a capture the body asks
// for, or a file list GitHub cut off. listed: the number of changed files GitHub reports.
export const needsMac = ({ paths, body = "", listed = paths.length, labels = [] }) =>
  listed >= FILE_LIST_LIMIT || declares(body) || needsCompile(paths)
  || (paths.some(distributionTest) && labels.some((label) => label.name === "pictures"));
export const COMPILE_CONTEXT = "mac-compile";

// The pull request runs its own definition of the job, so these files decide what its mac-compile verdict means. A head
// that changes one needs the reviewer App's approval as well (appApprovedImportant).
export const MAC_PROOF_FILES = /^(\.github\/workflows\/mac-compile-pr(-job)?\.yml|scripts\/mac-compile\/.+|scripts\/design-captures-plan\.mjs)$/;
const TRANSLATOR_RE = /^CODEX-TRANSLATOR: [0-9a-f]{64}$/;
// The App's latest opinion of exactly this head is an approval that counts on an IMPORTANT pull request: the connector's
// translation, (ghsol) or (ghclaude). (ghglm) never decides there.
export function appApprovedImportant(reviews, head) {
  const latest = (reviews ?? []).filter((r) => r?.submitted_at && isReviewerApp(r.user) && r.commit_id === head && OPINIONS.includes(r.state))
    .sort((a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at)).at(-1);
  if (latest?.state !== "APPROVED") return false;
  return TRANSLATOR_RE.test(String(latest.body ?? "").split("\n")[0].replace(/\r$/, "")) || ["(ghsol)", CLAUDE_LANE].includes(appReviewVerdict(latest)?.lane);
}

// ---- The pull request Mac job's build-and-test job (#3032 review point 7) ----
export const MAC_BUILD_JOB = /(^|\/ )build$/;
export const MAC_PICTURES_JOB = /(^|\/ )pictures$/;
export const MAC_HEAD_CHECK_STEP = "Check that this is still the pull request's head";
// The job of the latest attempt that did something. One that was skipped, refused by the head check, or cancelled before
// any step ran says nothing about the head.
export function macBuildJob(jobs) {
  const did = (j) => j.conclusion !== "skipped"
    && !(j.steps ?? []).some((s) => s.name === MAC_HEAD_CHECK_STEP && s.conclusion === "failure")
    && !(j.conclusion === "cancelled" && !(j.steps ?? []).some((s) => s.conclusion && s.conclusion !== "skipped"));
  return (jobs ?? []).filter((j) => MAC_BUILD_JOB.test(j.name) && did(j)).sort((a, b) => (b.run_attempt ?? 1) - (a.run_attempt ?? 1))[0] ?? null;
}
// Before #4098 the build carried the capture steps. Even a cancelled or
// skipped pictures job rules out that fallback for its own attempt.
export function macPicturesJob(jobs, run, attempt = run.run_attempt) {
  if (!Number.isSafeInteger(attempt) || attempt < 1) return null;
  const current = jobs.filter(job => job.run_attempt === attempt);
  const pictures = current.filter(job => MAC_PICTURES_JOB.test(job.name));
  const matches = pictures.length ? pictures : current.filter(job => MAC_BUILD_JOB.test(job.name));
  if (matches.length !== 1) return null;
  const [job] = matches;
  if (job.run_id !== run.id || job.head_sha !== run.head_sha || job.status !== "completed" ||
      job.conclusion !== "success" || job.steps?.some(s => s.name === MAC_HEAD_CHECK_STEP && s.conclusion === "failure")) return null;
  if (!pictures.length && !job.steps?.some(s => s.name === "The captures are made and kept" ||
      s.name === "Say what the captures gave")) return null;
  return job;
}
// A parent can land on main at the same SHA. The two comparisons can then use
// different exclusions, so the proof also identifies which base the PR targets.
export function macComparison(pr, base) {
  return `${pr.base.ref === "main" ? "main" : "parent"}:${base}`;
}
// A workflow run can be retried after a retarget. Only the build attempt's own steps
// identify which comparison it used. A missing, ambiguous or failed record proves nothing.
export function macBuildMatchesBase(job, base) {
  const records = (job.steps ?? []).filter((s) => s.name?.startsWith("Mac comparison base "));
  return /^(main|parent):[0-9a-f]{40}$/.test(base) && records.length === 1 && records[0].conclusion === "success"
    && records[0].name === `Mac comparison base ${base}`;
}

export const DECK_LIGHT_TESTS = "desktop/native/ModelPlanTEShell/Tests/ModelPlanTEShellTests/TEDeckLightTests.swift";
export const deckLightChanged = paths => paths.includes(DECK_LIGHT_TESTS)
  || paths.includes("desktop/native/ModelPlanTEShell/Sources/ModelPlanTEShell/TEDeckLight.swift");

// #4129: the selected build must itself carry the hosted package result. A queued
// job's labels alone can identify a hosted leg but cannot prove where it ran.
export function deckLightProof({ run, job } = {}, { number, head, repo }, comparison) {
  if (!run || !job || !macPrRunsOf([run], { number, head, repo }).length ||
      job.run_id !== run.id || job.head_sha !== head || !MAC_BUILD_JOB.test(job.name) ||
      job.status !== "completed" || job.conclusion !== "success" || !macBuildMatchesBase(job, comparison)) return false;
  if (job.runner_group_name !== HOSTED_RUNNER_GROUP || !Array.isArray(job.labels) || !onHostedMac(job) ||
      !job.labels.every(label => /^macos-/i.test(label))) return false;
  if (job.runner_group_id != null && (!Number.isSafeInteger(job.runner_group_id) || job.runner_group_id < 0)) return false;
  if (job.runner_id != null && (!Number.isSafeInteger(job.runner_id) || job.runner_id <= 0)) return false;
  if (job.runner_name != null && (!/^GitHub Actions \d+$/.test(job.runner_name) ||
      (job.runner_id != null && job.runner_name !== `GitHub Actions ${job.runner_id}`))) return false;
  const steps = job.steps.filter(s => s.name === "Tests of the touched packages (Deck light v1)");
  return steps.length === 1 && steps[0].status === "completed" && steps[0].conclusion === "success";
}
// The "mac pr" runs of this pull request at this head, newest first. The run title names both.
export function macPrRunsOf(runs, { number, head, repo }) {
  return runs.filter((r) => String(r.path ?? "").split("@")[0] === MAC_PR_WORKFLOW && r.head_sha === head && r.head_repository?.full_name === repo
    && r.display_title === `mac pr #${number} @ ${head}` && !["skipped", "action_required"].includes(r.conclusion)).sort((a, b) => b.id - a.id);
}
// The build-and-test job that decides: the newest one that did something, so a later run that did nothing replaces no
// result. jobsOf(run): that run's jobs, of earlier attempts too when the latest one built nothing.
export async function newestMacBuild(runs, jobsOf) {
  for (const run of runs) {
    const job = macBuildJob(await jobsOf(run));
    if (job) return { run, job };
  }
  return null;
}

export function prPaths(files) {
  const out = [];
  for (const f of files) {
    out.push(f.filename);
    if (f.previous_filename && f.previous_filename !== f.filename) out.push(f.previous_filename);
  }
  return [...new Set(out)];
}

// ---- Design-touching (design-touch.sh + design-paths.conf) ----
const bashEre = (re) => new RegExp(re.replaceAll("[[:space:]]", "\\s"));

export function parseDesignConf(text) {
  const conf = { include: [], exclude: [], pinonly: [] };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [kind, a, b, ...rest] = line.split(/\s+/);
    if (kind === "include") conf.include.push({ surface: a, re: bashEre(b), prefixes: rest });
    else if (kind === "exclude") conf.exclude.push(bashEre(b));
    else if (kind === "pinonly") conf.pinonly.push({ re: bashEre(a), line: bashEre(b) });
    else throw new Error(`design-paths.conf: unknown rule '${kind}'`);
  }
  return conf;
}

// The changed lines of one file's API patch; null when GitHub sent no patch (binary or too large).
function changedLines(patch) {
  if (typeof patch !== "string") return null;
  const out = [];
  for (const l of patch.split("\n")) if ((l.startsWith("+") || l.startsWith("-")) && !l.startsWith("+++ ") && !l.startsWith("--- ")) out.push(l.slice(1));
  return out;
}

// GitHub lists at most 3000 files for a PR; a list that long may be cut, so it counts as design-touching.
export const FILE_LIST_LIMIT = 3000;

export function designTouch(files, conf, complete = true) {
  if (!complete || !Array.isArray(files) || files.some((f) => typeof f?.filename !== "string" || !f.filename || (f.status === "renamed" && !f.previous_filename)) || new Set(files.map((f) => f.filename)).size !== files.length) return { touching: true, surfaces: ["file-list-incomplete"] };
  if (files.length >= FILE_LIST_LIMIT) return { touching: true, surfaces: ["file-list-truncated"] };
  const surfaces = new Set();
  const consider = (path, patch) => {
    if (conf.exclude.some((re) => re.test(path))) return;
    for (const p of conf.pinonly) if (p.re.test(path)) {
      const ch = changedLines(patch);
      if (ch && ch.length && ch.every((l) => p.line.test(l))) return;
    }
    const inc = conf.include.find((r) => r.re.test(path));
    if (inc) surfaces.add(inc.surface);
  };
  for (const f of files) {
    consider(f.filename, f.patch);
    // Stricter: moving a file out of a design path is a design change too.
    if (f.previous_filename && f.previous_filename !== f.filename) consider(f.previous_filename, null);
  }
  return { touching: surfaces.size > 0, surfaces: [...surfaces] };
}

// ---- Carry (VERDICT-CARRY lines, review-land.sh) ----
// Edges come from trusted comments only, in posting order. From the head, follow the first edge whose new
// side is the current sha, at most 6 hops. Stricter: an edge counts only if `verified(old, new)` says the
// gate re-proved it from Git objects (evaluate.mjs: first parent is the reviewed head, second parent is on
// main, and the PR's own contribution is object-identical).
export function carryEdges(items) {
  const edges = [];
  for (const x of items) if (x.kind === "comment")
    for (const l of lines(x.body)) {
      const m = /^VERDICT-CARRY: ([0-9a-f]{40}) -> ([0-9a-f]{40})\b/.exec(l);
      if (m) edges.push({ old: m[1], new: m[2] });
    }
  return edges;
}

export function carryChain(edges, head, verified = () => false) {
  const chain = [];
  let f = head;
  for (let hop = 0; hop < 6; hop++) {
    const e = edges.find((x) => x.new === f);
    if (!e || !verified(e.old, e.new)) break;
    chain.push(e.old);
    f = e.old;
  }
  return chain;
}

// ---- Verdicts ----
// GPT reviewer lanes (owner D149): Sol = tier 2 (and tier 1), Terra = tier 1 only. macrevd is the third Sol lane
// (owner 2026-11-12, until the v1 candidate). (ghsol) is the Sol workflow reviewer (pr-review-sol.yml, owner D352):
// the official Sol review run in Actions. It is a Sol lane for tiers 1 and 2 and can be the sticky REVIEWER; the
// workflow posts under it only once vars.PR_REVIEW_SOL_MODE is "count". Its shadow name (ghsolshadow) counts for
// nothing, like any other named lane.
export const SOL_LANES = Object.freeze(["(macrev2)", "(macrevb)", "(macrevd)", "(ghsol)"]);
// (gh-terra) is the GitHub workflow reviewer (pr-review.yml, owner 2026-11-15 pilot): the same Terra model run by a
// workflow on the owner's review runner instead of an interactive pane. Its shadow name (gh-terra-shadow) counts
// for nothing, like any other named lane.
export const TERRA_LANES = Object.freeze(["(macrevc)", "(macrev)", "(gh-terra)"]);
// (ghglm) is the GLM provider of the workflow reviewer (pr-review-sol.yml, D352): it reviews as a fallback when
// the OpenAI quota is out, or by routing (vars.REVIEW_PROVIDER_MODE). The tiers it may decide are configuration, not a
// constant: the repository variable REVIEW_GLM_TIERS (default empty; D358/D361, D366 fallback) reaches evaluatePr as glmTiers,
// and since D395 it also decides every tier-1/2 head of a NORMAL PR (reviewClass below).
// On a tier it may not decide, its verdict (a block too) is advice. Its shadow name (ghglmshadow) counts for nothing.
export const GLM_LANE = "(ghglm)";
export const DEFAULT_GLM_TIERS = Object.freeze([]);   // D358/D361: GLM is advisory only unless REVIEW_GLM_TIERS names a tier
// "1", "1,2", "2", "none" -> tiers; empty or malformed -> the default. Tier 0 needs no verdict, so it is never listed.
export function parseGlmTiers(value) {
  const v = String(value ?? "").trim().toLowerCase();
  if (v === "none") return [];
  if (!/^[12](\s*,\s*[12])*$/.test(v)) return [...DEFAULT_GLM_TIERS];
  return [...new Set(v.split(",").map((x) => Number(x.trim())))].sort();
}
// ---- Review routing (owner D395/D396/D404, 2026-11-24; narrowed by D482, 2026-11-28) ----
// Most PRs are reviewed by the GitHub GLM reviewer and its exact-head (ghglm) verdict counts. D482: only an IMPORTANT PR needs
// a Sol-tier GPT lane verdict: (a) privacy, consent, credentials, tokens, security; (b) merge gates, CI workflows, release,
// signing (the areas of review-routing.json); (c) an owner-reported fix PR (ledgerPr, R13), except (D520, 2026-11-30) one that
// touches only UI/layout/copy paths (ledgerUiOnly, minus ledgerHard readers/adapters/placement): that one is NORMAL, GLM counts. A review:codex or review:gpt label,
// a trusted "REVIEW-TIER: 2" comment, a file list of maxFiles or more (it may be cut), none at all, or a rename (fail closed)
// make a PR important too. Path tier 2, spanning native Swift and cockpit web, and design-touching no longer do by themselves.
// The coordinator classifies with the same file from main (decide.py review_class) and tests the same "examples", so the two
// gates agree.
export const REVIEW_ROUTING = reviewRouting;
// macrevb-1367-2: the exception needs BOTH patterns as non-empty strings; a table missing either keeps every ledger PR IMPORTANT
// (an empty JS regex would match every path).
export function ledgerUiOnlyWith(table, paths) {
  const ok = (s) => typeof s === "string" && s.length > 0;
  if (!ok(table?.ledgerUiOnly) || !ok(table?.ledgerHard)) return false;
  const ui = new RegExp(table.ledgerUiOnly, "i"), hard = new RegExp(table.ledgerHard, "i");
  return paths.filter((x) => !TEST_RE.test(x)).every((p) => ui.test(p) && !hard.test(p));
}
const ledgerUiOnly = (paths) => ledgerUiOnlyWith(reviewRouting, paths);
// D870 (owner 12-15): vars.LOCAL_REVIEW_SCOPE decides which PRs also need a local Sol verdict at the exact head, besides the connector:
// "product" (the default, also for unknown values) asks for Sol on every PR needing a review.
// "sensitive" asks for Sol only for sensitive changes. "off" selects the connector for every head.
// The 2026-12-17 scope ruling limits "minimal" to product source in the existing consent, privacy and credential areas,
// plus any head whose file list is at the API cap: its unread remainder is not cleared, so no path exemption applies either (#2251).
// A function default of null (no scope) is the pre-D870 behaviour; the workflows pass the parsed variable.
// reviewNeeds: the one table behind LOCAL_REVIEW_SCOPE. scope x (needs a review, sensitivity, exemption). "both": a clean
// connector result and a local Sol merge at the exact head. "connector": the connector alone. "legacy": the pre-D870 routes.
export function reviewNeeds({ scope, sensitive = false, minimal = false, needsReview = true, exempt = false } = {}) {
  if (scope === "off") return "connector";
  if (scope === "minimal") return minimal && needsReview && !exempt ? "both" : "connector";
  if (!scope || exempt || !needsReview) return "legacy";
  if (scope === "product") return "both";
  return scope === "sensitive" && sensitive ? "both" : "legacy";
}
export const parseLocalScope = (v, codexOn = true) => v || codexOn ? (reviewRouting.localScopes.includes(v) ? v : "product") : null;
const LOCAL_EXEMPT = new RegExp(reviewRouting.localExempt, "i");
const ROUTING_AREAS = reviewRouting.areas.map((a) => ({ area: a.area, re: new RegExp(a.re, "i") }));
// The post-merge audit also covers workflows that supply required results. A
// routine test leg in one of those workflows keeps its ordinary review routing.
const GATE_PATH = ROUTING_AREAS.find(({ area }) => area === "gates-ci").re;
const AUDIT_ONLY_GATE_PATHS = [
  /^\.github\/workflows\/(dependency-wake|mac-tail|runner-smoke|train)[^/]*$/i,
  /^scripts\/(ci-pool|train)\/|^scripts\/(approved-target|repair-marks|dependency-wake|workflow-policy|route-selectors|mac-ci-routing|check-source-policy|check-pr-body|check-font-pack|check-porthole-pack|check-visual-pack|check-i18n-pairs|check-swift-test-targets|swift-texts)\.mjs$/i,
  /^scripts\/(mac-ci-routing|step-timeout-baseline|i18n-pairs-allow)\.json$|^scripts\/third-party-notices\.py$/i,
  /^desktop\/native\/tools\/ci\/[^/]+$|^source-policy\.json$/i,
];
const REQUIRED_CHECK_PATHS = new Set([
  ...QUEUE_WORKFLOWS,
  ...HOSTED_RETRY_WORKFLOWS,
  ".github/workflows/review-label.yml",
  ".github/workflows/mac-compile-pr.yml",
  ".github/workflows/mac-compile-pr-job.yml",
  "scripts/design-captures-plan.mjs", // decides which captures the pictures job makes.
  "desktop/native/tools/check-fixture-manifests.py", // a step of the required Mac job.
  "scripts/changelog.mjs", // repo-checks runs its validation mode.
  "scripts/desktop-surface-copy.mjs", // selects the copy test in repo-checks.
  // repo-checks runs the checker from the merge checkout and its tests from the detached PR-head checkout.
  "desktop/native/tools/distribution/check_cli_pin_consistency.py",
  "desktop/native/tools/distribution/test_cli_pin_consistency.py",
  // Other required workflows: scripts whose result can leave a wrong change green or ship a wrong artifact.
  "scripts/catalogue/generate.mjs", // validates the native resources and builds the cockpit catalogue
  "scripts/pin-cli.mjs", "scripts/data-sync.mjs", "scripts/package-skill.mjs", "scripts/visual-pack-format.mjs",
  "scripts/test-transport-fuzz.sh", "scripts/test-consent-engine.py", "desktop/native/tools/package-neutral.sh",
  "desktop/native/tools/app-smoke/check-app-smoke.py", "desktop/native/tools/app-smoke/test_bundle_identity.py", "desktop/native/tools/distribution/fetch_credential_artifact.py",
  "desktop/native/tools/distribution/release.py", "desktop/native/tools/distribution/check_release_names.py",
  "desktop/native/tools/distribution/source_cli.py", // builds the engine that owner packages ship.
  "desktop/native/tools/perf/perf_report.py", // its exit status decides a required train leg
  "tools/u10/package_candidate.py",
  "desktop/native/tools/perf/reader_perf.py", // enforces the nightly reader and engine budgets
]);
export function auditGatePath(path) {
  return !TEST_RE.test(path) && (GATE_PATH.test(path) || AUDIT_ONLY_GATE_PATHS.some((pattern) => pattern.test(path)) || REQUIRED_CHECK_PATHS.has(path));
}
// #3594 (#3571 landed over its own "VERDICT: block"): a process change (label process, or the line of the
// description) that reaches a gate path lands only on a merge of its independent review at the exact head. A block at that
// head holds every pull request, whatever its label, description or files say by now. The program that marks drafts ready follows the same rule.
const PROCESS_LINE = /^\W*process change:(?!\W*no\b)/im;
const REVIEWED_ALWAYS = /^\.github\/(workflows|actions)\/|(^|\/)AGENTS\.md$|(^|\/)rocket-frozen\.json$/;   // also in a test directory
const REVIEWED_SHIPS = /^desktop\/native\/tools\/(distribution\/|[^/]*(identity|sign|seal|bundle))|^scripts\/(lander\/|[^/]*(release|sign|notar))|^cli\/internal\/releaseguard\/|^cli\/(internal\/cliupdate\/|cmd\/modelplan\/update\.go$)|^install\.sh$|^scripts\/install|(^|\/)(fetch|install)-cli\.sh$|\/AppUpdate\.swift$|^desktop\/native\/ModelPlanCredentialAgent\/tools\//;
const REVIEWED_EXEMPT = /(^|\/)(tests?|Tests|testdata|fixtures)\/|(^|\/)test_[^/]*$|_test\.go$|\.(test|spec)\.m?[jt]s$/;
// A renamed or copied file counts by both of its paths (prPaths); a list that is incomplete or gives no old path needs the review.
export function needsIndependentReview(pr, files, complete = true) {
  if (!(pr.labels ?? []).some((l) => l?.name === "process") && !PROCESS_LINE.test(pr.body ?? "")) return false;
  if (!complete || !files.length || files.length >= FILE_LIST_LIMIT || files.some((f) => (f.status === "renamed" || f.status === "copied") && !f.previous_filename)) return true;
  return prPaths(files).some((p) => REVIEWED_ALWAYS.test(p) || !p.endsWith(".md") && (REVIEWED_SHIPS.test(p) && !REVIEWED_EXEMPT.test(p) || auditGatePath(p)));
}
// #3973: a block anywhere holds the head, even in an example. A merge needs a
// final bare verdict and no fence lines. The gate can ask why a merge was skipped.
export function independentVerdict(items, head, fencedMerge = null) {
  let said = null;
  for (const x of items) {
    if (x.kind !== "comment" || !isTrusted(x.user)) continue;
    const review = lines(x.body);
    if (review[0].trimEnd() !== `Independent review of ${head}`) continue;
    let hasFence = false, last = "";
    for (const line of review) {
      if (line.trim()) last = line.trimEnd();
      const plain = line.replace(/^(?:[\s>*_+-]|\d+\.|`(?!``))+/, "");
      if (/^(?:`{3,}|~{3,})/.test(plain)) hasFence = true;
      const block = /^VERDICT: block\b(?: at\b\W*([0-9a-f]*))?/i.exec(plain);
      if (block && (block[1] === undefined || block[1] === head)) return "block";
    }
    if (last === "VERDICT: merge" || last === `VERDICT: merge at ${head}`)
      said = hasFence ? said ?? fencedMerge : "merge";
  }
  return said;
}
export const NORMAL = "normal";
export const IMPORTANT = "important";
// paths: prPaths(files); labels: REST label objects or names; override: tierOverride(items) (only review-routing.json
// overrideTier raises; a lower override never lowers); ledger: ledgerPr(pr); fileCount: files.length;
// renamed: a file of the PR is a rename (the coordinator's GraphQL file list has no old path, so any rename is IMPORTANT on both
// sides: the two gates classify alike). Returns { cls: "normal" | "important", why }. The tier does not take part (D482).
export const hasRename = (files) => (files ?? []).some((f) => f?.status === "renamed" || f?.previous_filename);
export function reviewClass({ paths = [], labels = [], override = null, ledger = false, fileCount = paths.length, renamed = false } = {}) {
  const names = (labels ?? []).map((l) => (typeof l === "string" ? l : l?.name));
  const lab = reviewRouting.labels.find((l) => names.includes(l));
  if (lab) return { cls: IMPORTANT, why: `label ${lab}` };
  if (override !== null && override !== undefined && Number(override) === reviewRouting.overrideTier) return { cls: IMPORTANT, why: `REVIEW-TIER: ${reviewRouting.overrideTier}` };
  if (!paths.length) return { cls: IMPORTANT, why: "no file list" };
  if (renamed) return { cls: IMPORTANT, why: "renamed file" };
  if (fileCount >= reviewRouting.maxFiles || paths.length >= reviewRouting.maxFiles) return { cls: IMPORTANT, why: `${reviewRouting.maxFiles}+ files` };
  for (const p of paths.filter((x) => !TEST_RE.test(x))) for (const a of ROUTING_AREAS) if (a.re.test(p)) return { cls: IMPORTANT, why: `${a.area}: ${p}` };
  // D520: an owner-reported PR is IMPORTANT (R13) unless every non-test path is UI/layout/copy and none is a reader, adapter or placement path.
  if (ledger) return ledgerUiOnly(paths) ? { cls: NORMAL, why: "ledger UI only (D520)" } : { cls: IMPORTANT, why: "ledger PR (R13)" };
  return { cls: NORMAL, why: "no important path" };
}
// D482 (macrevb-1311-1): the PR's review tier and class together, the one entry point of the gate, the workflow reviewer and the
// coordinator (decide.py review_tier). An IMPORTANT PR is at least importantMinTier (1): a workflow-only or docs-only IMPORTANT PR
// (path tier 0) still needs an exact-head Sol verdict. A NORMAL tier-0 PR keeps needing none.
//
// D566 (owner 2026-12-05): with the official Codex review on (codexDecides: vars.CODEX_REVIEW_MODE "on"), an IMPORTANT head that
// is not "sensitive" (sensitiveReview below) is decided by Codex first. Until the Codex fallback (fallback: the CODEX-FALLBACK marker
// for this head) it stays IMPORTANT for lane purposes, so an earlier advisory GLM verdict neither counts nor suppresses the
// Codex request; codexDecided marks it for the gate (the Codex lane counts) and for the reviewer workflow (leave it to Codex).
// After the fallback it is routed as NORMAL (GLM counts). The tier keeps the importantMinTier floor. Sensitive heads, an
// explicit label or REVIEW-TIER request and an unreadable file list stay IMPORTANT (Sol required). With the mode on, a head
// D482 calls NORMAL (a desktop.yml edit) whose diff changes CI trust (sensitiveReview kind "ci") becomes IMPORTANT too.
// Without codexDecides nothing changes.
export function prReview({ paths = [], labels = [], override = null, ledger = false, fileCount = paths.length, renamed = false, files = null, codexDecides = false, fallback = false, localScope = null } = {}) {
  const route = reviewClass({ paths, labels, override, ledger, fileCount, renamed });
  const base = prTier(paths, override, ledger);
  const tier = route.cls === IMPORTANT ? Math.max(reviewRouting.importantMinTier, base) : base;
  // D663 (owner 2026-12-09, supersedes D482/D566 and macrev2-1254 for this case only): at the Codex fallback (the CODEX-FALLBACK
  // marker for this head: Codex has no quota or did not answer) a (ghglm) verdict counts for EVERY head, sensitive heads, explicit
  // labels (review:gpt, review:codex) and REVIEW-TIER included. Sol stays eligible and its verdict still counts. The tier keeps
  // the importantMinTier floor. Outside the fallback nothing changes. codexDecided marks it for D567 (stale advisory GLM verdicts).
  const d663 = (why) => ({ tier: Math.max(reviewRouting.importantMinTier, base), cls: NORMAL, why: `D663: Codex fallback, GLM counts (${why})`, codexDecided: true });
  // D870 (owner 12-15): ONE function (reviewNeeds) answers, for every entry path (label, REVIEW-TIER, ledger, rename, file count, path
  // class, CI-trust diff, sensitive path), which results the head needs. "both": a clean connector result and a local Sol merge at the
  // exact head (localOnly: only local Sol lanes count, nothing carries; connectorWaived after the connector's own timeout, the local
  // verdict then decides alone). "connector": only the connector can admit until its timeout, when D663 applies.
  // "legacy": the pre-D870 routes below. localScope null (a caller that passes none) is always legacy.
  if (localScope) {
    const s = sensitiveReview({ files: files ?? [] });
    const minimal = localScope === "minimal" && minimalReview(files);
    const need = reviewNeeds({ scope: localScope, sensitive: s.sensitive, minimal, needsReview: minimal || route.cls === IMPORTANT || base >= 1 || s.sensitive, exempt: !listCapped(files) && (!files?.length || paths.every((p) => LOCAL_EXEMPT.test(p))) });
    const floor = Math.max(reviewRouting.importantMinTier, base);
    if (need === "connector") return fallback
      ? { ...d663(route.why), connectorFallback: true }
      : { tier: floor, cls: IMPORTANT, why: `D901: connector decides (${route.why})`, codexDecided: true, connectorOnly: true };
    if (need === "both") {
      const why = minimal && !listCapped(files) ? "credential or privacy policy source" : s.sensitive ? s.why : route.why;
      return { tier: floor, cls: IMPORTANT, why: `D870: local Sol decides (${why})`, codexDecided: true, localOnly: true, connectorWaived: !!fallback };
    }
  }
  if (codexDecides && fallback && route.cls === IMPORTANT) return d663(route.why);
  if (codexDecides && Array.isArray(files)) {
    const s = files.length ? sensitiveReview({ files }) : null;
    if (route.cls === NORMAL && s?.sensitive && s.kind === "ci") return fallback ? d663(s.why) : { tier: Math.max(reviewRouting.importantMinTier, base), cls: IMPORTANT, why: `D566: ${s.why}` };
    if (route.cls === IMPORTANT && s && !s.sensitive && !EXPLICIT_IMPORTANT.test(route.why))
      return { tier, cls: IMPORTANT, why: `D566: Codex decides (${route.why})`, codexDecided: true };
  }
  return { tier, cls: route.cls, why: route.why };
}
// Reasons that always keep Sol: an explicit label or REVIEW-TIER request, or no usable file list (reviewClass whys).
const EXPLICIT_IMPORTANT = /^(label |REVIEW-TIER|no file list)/;

// D566: the heads that keep Sol (and only Sol) required whatever Codex says. Returns { sensitive, why, kind } (kind "ci" for a
// CI-trust finding from the diff). Fail closed: a file list that may be truncated, or a CI file record without a diff (either
// path of a rename, a mode-only change, a binary or oversized diff), is sensitive.
//  - credentials/tokens: the review-routing areas credentials (credential helpers, keychain, auth/login, token and key code),
//    pins of credential helpers and CLIs, and any path with an auth or token word;
//  - privacy/consent: the review-routing areas privacy and consent, reader allow-lists and the readers' privacy docs;
//  - CI permissions/secrets/runner trust: trusted-mac.yml, runner groups, and a changed line (either side of the diff) in a
//    workflow, action, gate or reviewer script that names permissions (the key, or a scope entry such as "contents: read", which
//    a hunk may show without its mapping header), environment(s), secrets, an id-token, a runner group or a self-hosted runner.
// Test files never match a path rule (rules.mjs TEST_RE), as for the D482 areas.
const SENSITIVE_AREAS = new Set(["consent", "privacy", "credentials"]);
const SENSITIVE_PATH = [
  { area: "credentials", re: /(^|\/)(auth|oauth|login|keychain|credentials?|tokens?)([\/_.-]|$)|[_.-]tokens?([_.-]|\.[a-z]+$)|-pin[^/]*$/i, not: /\.(css|md|svg|png)$/i },
  { area: "privacy/consent", re: /allow[-_ ]?list|^docs\/readers?\/.*privacy|privacy.*readers?|readers?.*privacy/i },
  // Owner 12-15 (D866): merge gate and reviewer code decides every other PR's review, so only a Sol verdict admits a change to it.
  { area: "merge-gate", re: /^scripts\/(merge-gates|pr-review|auto-merge|ci-ok)\/|^scripts\/(merge-gates-wake|rerun-once)\.mjs$|^\.github\/workflows\/(merge-gates|pr-review|review-label|codex-review|codex-loop|rerun-once|auto-merge-on-approval|ci-ok)[^/]*$/i },
  // D870 sensitive scope: reader transport and the stamped wire seam (the Go/Swift envelope definitions).
  { area: "reader-seam", re: /^cli\/internal\/readers\/[^/]*transport[^/]*\.go$|^cli\/internal\/appserver\/wire\/[^/]*\.go$/i },
  { area: "ci-trust", re: /(^|\/)trusted-mac\.yml$|runner[-_ ]?groups?/i, not: /\.md$/i },
];
// Select product source from the credential, consent and privacy patterns already used by sensitiveReview.
const MINIMAL_SOURCE = /^(cli\/|clients\/swift\/|desktop\/(native|cockpit)\/|reader\/|codex\/|claude-code\/).+\.(go|swift|[mc]?[jt]sx?)$/i;
const MINIMAL_EXCLUDES = [
  /(^|\/)(docs?|scripts|tools|verification|testdata|fixtures?|strings|locales|l10n|i18n|prototype|study)([\/._-]|$)/i,
  /[-_]pin[^/]*$|(^|\/)(Package\.swift|[^/]+\.(generated|bundle)\.[^/]+)$/i,
  /(^|\/)(ui|design)-tokens\.[^/]+$/i,
  /^desktop\/cockpit\/src\/skins\/[^/]+\/overlays\/|(?:View|Presentation|Preview|Text|Copy|Layout|BuildSigning|Marks)\.swift$/i,
  /^cli\/internal\/readers\/[^/]*transport[^/]*\.go$|^cli\/internal\/appserver\/wire\/(?!redact\.go$)/i,
];
const MINIMAL_AREAS = [
  ...ROUTING_AREAS.filter(({ area }) => SENSITIVE_AREAS.has(area)),
  ...SENSITIVE_PATH.filter(({ area }) => SENSITIVE_AREAS.has(area) || area === "privacy/consent"),
];
// A list at the API cap may hide such a file, so it counts as policy source whatever the visible part holds (#2251).
const listCapped = (files) => (files?.length ?? 0) >= FILE_LIST_LIMIT;
function minimalReview(files) {
  return listCapped(files) || !!files?.length && prPaths(files).some((path) =>
    MINIMAL_SOURCE.test(path) && !TEST_RE.test(path) && !LOCAL_EXEMPT.test(path) && !MINIMAL_EXCLUDES.some((re) => re.test(path)) &&
    MINIMAL_AREAS.some(({ re, not }) => re.test(path) && !not?.test(path)));
}
export const connectorReviewScope = (scope, files) =>
  scope === "off" || scope === "minimal" && reviewNeeds({ scope, minimal: minimalReview(files) }) === "connector";

export const CI_FILE = /^\.github\/(workflows|actions)\/|^scripts\/(merge-gates|pr-review|mac-compile)\//;
const CI_TRUST_LINE = /\bpermissions['"]?\s*:|^\s*['"]?[a-z][a-z-]*['"]?\s*:\s*['"]?(read|write|none)['"]?\s*(#.*)?$|\benvironments?['"]?\s*:|\bid-token\b|\bsecrets\b|\bGH_TOKEN\b|runner[-_ ]?groups?|self-hosted|runs-on['"]?\s*:[^\n]*\bgroup\b|^\s*['"]?group['"]?\s*:|trusted-mac/i;
// #2802: the heads Claude reviews, the one answer for the request script, the prepare and post jobs and the gate: a head the
// connector decides alone (D901, LOCAL_REVIEW_SCOPE off), from the trusted account in this repository into main, without an
// explicit review label or REVIEW-TIER comment. Sensitive heads included (#3150). A head with no file list, or one that may be
// cut off, is not Claude's. The provider variable is no part of it, so switching back keeps a given review.
export function claudeReviews({ pr, files, items, localScope }) {
  const own = pr?.base?.repo?.full_name;
  return localScope === "off" && isTrusted(pr?.user) && !!own && pr.head?.repo?.full_name === own && pr.base.ref === "main" &&
    !(pr.labels ?? []).some((l) => reviewRouting.labels.includes(l?.name ?? l)) && tierOverride(items) === null && !!files?.length && !listCapped(files);
}
// vars.AUTO_REVIEW_PROVIDER, compared as the workflow's == does (without case). Anything but "claude" is the connector.
export const claudeSelected = (v) => String(v ?? "").toLowerCase() === "claude";
export const claudeHeadline = (head) => `Claude review @ ${head} ${CLAUDE_LANE}: `;
// What a head without a Claude verdict waits for, with the fixed code of the Actions bot's notice. Text only: it admits nothing.
export function claudeWait(comments, head) {
  const notice = comments.findLast((c) => c.user?.id === DATA_SYNC.bot.id && String(c.body).startsWith(claudeHeadline(head)));
  const code = /^[A-Z][A-Z_]{2,30}$/.exec(String(notice?.body ?? "").split("\n")[0].slice(claudeHeadline(head).length))?.[0];
  return `waiting for the Claude review${code ? `: ${code}` : ""}`;
}
// D567: at the Codex fallback an earlier advisory (ghglm) verdict (posted while the head was IMPORTANT) never becomes binding: the
// fallback review runs fresh. The feed without the (ghglm) verdict comments that precede the newest CODEX-FALLBACK marker of
// this head; unchanged when there is none.
export function withoutStaleGlm(items, head) {
  const i = items.findLastIndex((x) => fallbackMarked([x], head));
  if (i < 0) return items;
  return items.filter((x, j) => j > i || !/^VERDICT: (?:merge|block) @ [0-9a-f]{40}\b \(ghglm\)/im.test(String(x.body ?? "")));
}
// In connector-only scope, a fallback asks for a fresh approval, but existing binding
// exact-head blocks still hold. A dispatched run can start preparing before the marker is written.
export function withoutPreFallbackVerdicts(items, head) {
  const marker = items.findIndex((item) => fallbackMarked([item], head));
  const prior = verdicts(marker < 0 ? items : items.slice(0, marker + 1), head, []);
  const blockers = [...SOL_LANES, ...TERRA_LANES, "(unnamed)"].filter((lane) => prior.get(lane) === "block");
  const bindingBlock = (lanes) => blockers.some((lane) => lanes.get(lane) === "block");
  return items.flatMap((item, index) => {
    if (marker >= 0 && index > marker) return [item];
    const lanes = verdicts([item], head, []);
    if (!lanes.size) return [item];
    if (!bindingBlock(lanes)) return [];
    // Keep the block's context without admitting a stale approval in the same comment.
    const body = lines(item.body).filter((line) => {
      const onLine = verdicts([{ body: line }], head, []);
      return !onLine.size || bindingBlock(onLine);
    }).join("\n");
    return [{ ...item, body }];
  });
}
export function sensitiveReview({ files = [] } = {}) {
  if (!files.length) return { sensitive: true, why: "no file list" };
  if (files.length >= FILE_LIST_LIMIT) return { sensitive: true, why: "file list may be truncated" };
  for (const f of files) {
    const ci = [f.filename, f.previous_filename].filter((x) => x && CI_FILE.test(x) && !TEST_RE.test(x));
    if (!ci.length) continue;
    if (typeof f.patch !== "string") return { sensitive: true, kind: "ci", why: `ci-trust: no diff for ${ci[0]}` };
    const line = f.patch.split("\n").find((l) => /^[+-](?![+-]{2})/.test(l) && CI_TRUST_LINE.test(l.slice(1)));
    if (line) return { sensitive: true, kind: "ci", why: `ci-trust: ${ci[0]}` };
  }
  for (const p of prPaths(files).filter((x) => !TEST_RE.test(x))) {
    for (const a of ROUTING_AREAS) if (SENSITIVE_AREAS.has(a.area) && a.re.test(p)) return { sensitive: true, why: `${a.area}: ${p}` };
    for (const a of SENSITIVE_PATH) if (a.re.test(p) && !a.not?.test(p)) return { sensitive: true, why: `${a.area}: ${p}` };
  }
  return { sensitive: false, why: "no credential, privacy or CI-trust change" };
}
// The GPT/GLM lanes whose verdict decides a head of this tier: Sol always; Terra on tier 1 (never on an IMPORTANT PR,
// macrevb-1311-2); (ghglm), by D395, on every
// tier-1/2 head of a NORMAL PR (cls) and never on an IMPORTANT one (D482: a Sol verdict is required there, whatever
// REVIEW_GLM_TIERS says). Without a class (cls null: a caller that has none) glmTiers (D366/D469) decides as before.
// localOnly (prReview, D870): the local Sol verdict is required, so only a local Sol lane counts.
export function eligibleLanes(tier, glmTiers = DEFAULT_GLM_TIERS, cls = null, only = false) {
  if (only === "connector") return [];
  if (only) return SOL_LANES.filter((l) => l !== "(ghsol)");   // D870: only a local Sol lane (macrev2, macrevb, macrevd); not hosted Sol, Terra or GLM
  // (ghglm) decides only tiers 1 and 2: tier 0 needs no verdict, so a GLM verdict never counts there.
  const glm = (tier === 1 || tier === 2) && (cls === NORMAL || (cls !== IMPORTANT && glmTiers.includes(tier)));
  return [...SOL_LANES, ...(tier === 2 || cls === IMPORTANT ? [] : TERRA_LANES), ...(glm ? [GLM_LANE] : [])];
}
// The workflow reviewer pair: "REVIEWER: ghsol" or "REVIEWER: ghglm" assigns the Actions workflow, whichever provider answers
// (D396: GPT in the Zhipu peak, GLM otherwise, each the other's quota fallback). So a sticky (ghsol) also accepts the (ghglm)
// verdict, and the reverse, wherever (ghglm) may decide; any other sticky lane stays the only one.
export const stickyLanes = (sticky, eligible) =>
  !sticky ? null : ["(ghsol)", GLM_LANE].includes(sticky) ? ["(ghsol)", GLM_LANE].filter((l) => eligible.includes(l)) : [sticky];
// D482: "REVIEWER: ghglm" names the workflow pair (D396-1). Where (ghglm) may not decide (an IMPORTANT PR) the pair's Sol
// provider (ghsol) is that assignment, so an assignment made before the PR became IMPORTANT never stalls the workflow review.
// macrevb-1311-2: on an IMPORTANT PR any other assignment that cannot decide it (a stale Terra one) is dropped, so the workflow's
// Sol reviewer takes the head (landing is stateless: assignments are dispatch hints only).
export const pairLane = (assigned, eligible, cls = null) => {
  const a = assigned === GLM_LANE && !eligible.includes(GLM_LANE) && eligible.includes("(ghsol)") ? "(ghsol)" : assigned;
  return cls === IMPORTANT && a && !eligible.includes(a) ? null : a;
};
// Every lane that could be eligible on some tier (an assignment to anything else is never valid).
// A shadow lane (any lane name ending in "shadow": (ghsolshadow), (gh-terra-shadow)) is advisory and counts nowhere.
export const isShadowLane = (lane) => /shadow\)?$/i.test(String(lane));
export const REVIEW_LANES = Object.freeze([...SOL_LANES, ...TERRA_LANES, GLM_LANE]);
// "VERDICT: merge|block @ <40 hex> (<lane>)" on its own line, case-insensitive, in trusted comments and
// reviews. Counts for the head or a carried head; per lane the latest wins. A lane name is lower-case letters,
// digits and inner hyphens; any other parenthesised suffix leaves the verdict unnamed.
export function verdicts(items, head, carried, notesKey = null, connectorOnly = false) {
  // A verdict on the current head always beats a carried one from the same lane, whatever the posting order: a
  // delayed review of an older head must not override an explicit block of this head (macrevc-946-1).
  const at = new Set([head, ...carried]);
  const lanes = new Map(), own = new Map();
  for (const x of items)
    for (const l of lines(x.body)) {
      const m = /^VERDICT: (merge|block) @ ([0-9a-f]{40})\b(?: \(([a-z0-9]+(?:-[a-z0-9]+)*)\))?/i.exec(l);
      if (!m) continue;
      const sha = m[2].toLowerCase();
      if (!at.has(sha)) continue;
      if (m[1].toLowerCase() === "merge" && !reviewedNotes(x.body, notesKey, connectorOnly)) continue;
      const lane = m[3] ? `(${m[3].toLowerCase()})` : "(unnamed)";
      if (lane === CLAUDE_LANE && (x.app !== true || sha !== head)) continue;   // never from a comment, never carried
      (sha === head ? own : lanes).set(lane, m[1].toLowerCase());
    }
  for (const [lane, v] of own) lanes.set(lane, v);
  return lanes;
}

// ---- Auto-carry (D243 G6, owner 2026-11-14) ----
// A PR that only merged main keeps its review without a VERDICT-CARRY comment. The candidate is the head named by
// the most recently posted VERDICT line (any lane except shadow lanes, merge or block); when that names the current head, nothing carries. It carries when
// prove(old, head) (evaluate.mjs: git.verifyMainMerges) shows only main merges since it and an identical own diff,
// and no VERDICT line names a commit between it and the head. Only the newest candidate is tried, so a later review
// of another head is never skipped over. The carried head's verdicts then count under the same tier rules; a block
// carries too. Returns { from, why } or null.
// ignore(lane): verdict lines of these lanes are skipped too (evaluatePr: (ghglm) on a tier it may not decide, whose
// verdict can outlive a narrowed REVIEW_GLM_TIERS, SOL-8).
export function autoCarry(items, head, prove = () => ({ ok: false }), ignore = () => false) {
  const named = [];
  for (const x of items)
    for (const l of lines(x.body)) {
      const m = /^VERDICT: (?:merge|block) @ ([0-9a-f]{40})\b(?: \(([a-z0-9]+(?:-[a-z0-9]+)*)\))?/i.exec(l);
      // A shadow lane (a name ending in -shadow, e.g. the workflow reviewers' pilots) counts for nothing anywhere, so it
      // must not pick or block the carry candidate either (Sol SOL-6).
      if (m && !isShadowLane(m[2] ?? "") && `(${m[2]?.toLowerCase()})` !== CLAUDE_LANE && !ignore(m[2] ? `(${m[2].toLowerCase()})` : "(unnamed)")) named.push(m[1].toLowerCase());
    }
  // The latest posted head across all lanes is the only candidate. When it is the current head, the PR was reviewed
  // here and nothing carries, so an older verdict of another lane never stands in for it (macrevb-946-1).
  const old = named.at(-1);
  if (!old || old === head) return null;
  const proof = prove(old, head);
  if (!proof?.ok) return null;
  const after = new Set((proof.between ?? []).filter((s) => s !== head));
  if (named.some((s) => after.has(s))) return null;
  return { from: old, why: `verdict carried from ${old.slice(0, 8)} (main merges only, diff unchanged)` };
}

// Sticky reviewer (owner 2026-11-18): "REVIEWER: <lane>" on its own line in a trusted comment names the one GPT lane
// whose VERDICT counts for the PR; the latest such line wins. Other lanes become advisory notes. Null = no sticky.
// gpt: the PR carries review:gpt (gptLabelled); then an assignment to (ghglm) pins nothing, so ghsol reviews it.
export function reviewerLane(items, gpt = false) {
  let lane = null;
  // Comments only: the workflow re-evaluates on issue_comment events, not on review submit/edit/dismiss, so a
  // review-borne assignment could leave a stale gate status.
  for (const x of items.filter((i) => i.kind === "comment"))
    for (const l of lines(x.body)) {
      const m = /^REVIEWER: \(?([a-z0-9]+(?:-[a-z0-9]+)*)\)?\s*$/i.exec(l);
      if (m) lane = `(${m[1].toLowerCase()})`;
    }
  return gpt && lane === GLM_LANE ? null : lane;
}
// Per-PR override (owner D367 addendum): the label review:gpt, read from the trusted REST pull request, never from a PR
// file. On such a PR the GPT verdict decides: (ghglm) is advisory (counts for nothing, blocks nothing) whatever
// REVIEW_GLM_TIERS says, and a REVIEWER: ghglm assignment pins nothing.
export const GPT_LABEL = "review:gpt";
// The one exception: when GPT is out of quota the workflow's GLM fallback verdict counts. It is a normal (ghglm) verdict
// whose own comment also carries this exact marker line (posted by the workflow only: the model's text is defused),
// at the exact head. Without the marker (ghglm) stays advisory on a labelled PR. Returns "merge" | "block" | null.
export const GPT_FALLBACK_MARKER = "REVIEW-GPT-FALLBACK: GPT quota out; GLM verdict counts; mandatory nightly sampling";
// macrev2-1254 (owner invariant): a GLM fallback answer NEVER counts for an IMPORTANT PR; a review:gpt label makes a PR IMPORTANT.
// The marker is therefore no longer honoured (old marked comments included): the verdict stays advisory and a Sol/GPT verdict
// is still required. The function is kept so callers and old comments still parse; it always answers null.
export function gptFallbackVerdict(items, head) {
  return null;
  // eslint-disable-next-line no-unreachable
  let out = null;
  for (const x of items) {
    const ls = lines(x.body);
    if (!ls.includes(GPT_FALLBACK_MARKER)) continue;
    const m = verdicts([x], head, []).get(GLM_LANE);
    if (m) out = m;
  }
  return out;
}
export const gptLabelled = (pr) => (pr?.labels ?? []).some((l) => l?.name === GPT_LABEL);

// ---- GLM-out fallback (owner 2026-11-09: "GLM fails -> there must be a fallback; mix them") ----
// D243: GLMREV no longer gates. The rules below still decide which marker the description reports.
// While the GLM quota is out, a Claude Sonnet reviewer stands in for GLM under its own label:
// "GLMREV (sonnet): OK|ISSUES @ <sha>". A (sonnet) pass/OK counts only
// inside a time-boxed window (the repository variable GLM_FALLBACK_UNTIL, the GLM reset time) and only when it was
// posted before the window closed; a (sonnet) fail/ISSUES always counts. Outside the window, only GLM markers count.
export const GLM_FALLBACK_MAX_MS = 8 * 24 * 3600 * 1000;
// parseFallbackUntil("2026-11-14T12:17:50Z", now) -> epoch ms, or null when unset, malformed or too far ahead.
export function parseFallbackUntil(value, now) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return null;
  const t = Date.parse(value);
  if (!Number.isFinite(t) || t > now + GLM_FALLBACK_MAX_MS) return null;
  return t;
}
// fb: {until: epoch ms | null, now: epoch ms, used: [] (markers that counted are pushed here)}.
const fallbackCounts = (fb, x) => !!fb && fb.until != null && fb.now < fb.until && Date.parse(x.at) < fb.until;

// Mixing rules (review of #813): a (sonnet) pass/OK counts only at the EXACT head (never over a carry edge), only
// inside the window, and never over a fail/ISSUES from either reviewer seen earlier at that head. A (sonnet)
// fail/ISSUES always counts and stays blocking against a later GLM pass/OK; only GLMREV-ACCEPTED (the coordinator's
// explicit lift) clears an ISSUES. GLM-only sequences keep "latest wins".

// GLM cross-review (merge-when.sh): a trusted comment that starts with "GLMREV: OK|ISSUES @ <head>" or
// "GLMREV-ACCEPTED @ <head>" for the exact head (never carried); the latest one decides.
const GLM_SCOPE_RE = /^(desktop\/native\/|cli\/|clients\/swift\/|schema\/app-cli\/)/;
export const glmInScope = (paths) => paths.some((p) => GLM_SCOPE_RE.test(p));

// "GLMREV (sonnet): OK|ISSUES @ <head>" is the GLM-out fallback form (see the mixing rules above).
export function glmVerdict(items, head, fb = null) {
  let r = null, src = null, issuesSeen = false, sonnetIssues = false;
  const re = new RegExp(`^(GLMREV( \\(sonnet\\))?: (OK|ISSUES)|GLMREV-ACCEPTED) @ ${head}(\\s|$)`);
  for (const x of items) if (x.kind === "comment") {
    const m = re.exec(x.body);
    if (!m) continue;
    const sonnet = !!m[2];
    if (m[3] === "ISSUES") { r = "issues"; src = sonnet ? "sonnet" : "glm"; issuesSeen = true; sonnetIssues ||= sonnet; continue; }
    if (!m[3]) { r = "ok"; src = "glm"; issuesSeen = sonnetIssues = false; continue; }   // GLMREV-ACCEPTED lifts
    if (sonnet ? issuesSeen || !fallbackCounts(fb, x) : sonnetIssues) continue;
    r = "ok"; src = sonnet ? "sonnet" : "glm";
  }
  if (r === "ok" && src === "sonnet") fb?.used?.push("GLMREV (sonnet)");
  return r;
}

// ---- Exact-head scenario evidence (evidence-gate.sh); advisory since D243 ----
const SCENARIO_LINE = /^\s*\**Scenarios:?\**:?/i;
// Two digits, or three without a leading zero: ledger rows passed G3-99 (G3-100 and up were rejected as malformed).
const SCENARIO_ID = /^[A-Z][A-Z0-9]{0,3}-(?:[0-9]{2}|[1-9][0-9]{2})$/;

// The first matching body line is the declaration. It is either "none" (a bracketed note may follow) or spec
// scenario IDs separated by commas, semicolons or "and", each with an optional bracketed note. Anything else
// (requirement IDs, free text, an empty line) is malformed and reported as unreadable; it never fails (D243).
export function parseScenarios(body) {
  const line = lines(body ?? "").find((l) => SCENARIO_LINE.test(l));
  if (line === undefined) return { declared: false, ids: [], malformed: null };
  const rest = line.replace(SCENARIO_LINE, "").replace(/\*+\s*$/, "").trim();
  if (/^none\s*(\(.*\))?$/i.test(rest)) return { declared: true, ids: [], malformed: null };
  let bare = rest;
  for (let prev = null; prev !== bare;) { prev = bare; bare = bare.replace(/\([^()]*\)/g, " "); }
  const tokens = bare.split(/[,;\s]+/).filter((t) => t && t !== "and");
  // A note stays free text, but cannot hide a mistyped ID.
  const shaped = rest.match(/\b[A-Za-z][A-Za-z0-9-]*[0-9][A-Za-z0-9-]*\b/g) ?? [];
  const bad = [...tokens, ...shaped].filter((t) => !SCENARIO_ID.test(t));
  if (bad.length || !tokens.length)
    return { declared: true, ids: [], malformed: `Scenarios line must be spec scenario IDs or none${bad.length ? `, not: ${bad.slice(0, 3).join(" ")}` : ""}` };
  return { declared: true, ids: [...new Set(rest.match(/\b[A-Z][A-Z0-9]{0,3}-(?:[0-9]{2}|[1-9][0-9]{2})\b/g))].sort(), malformed: null };
}

// Lowest sufficient evidence per scenario (verification plan v2). Read from the default branch, never from a PR.
export const TIER_TABLE = "desktop/native/verification/scenario-tiers.tsv";
const CI_TIER = /^(T0|T1|T1P|T2|T2a|T2b)$/;

export function parseTiers(text) {
  const tiers = new Map();
  for (const l of lines(text)) {
    const [id, tier] = l.split("\t");
    if (SCENARIO_ID.test(id) && /^T[0-9][A-Za-z0-9]*$/.test(tier ?? "")) tiers.set(id, tier);
  }
  return tiers;
}

// A table that cannot be read comes back empty, so every scenario then needs evidence.
export function tiersFrom(read) {
  try { return parseTiers(read()); } catch { return new Map(); }
}

// D97 (owner 2026-11-09, changes R13): a ledger PR may land on its automated gates. The coordinator checks them
// (auto-verify.sh) and posts a trusted comment whose FIRST line is
//   AUTO-VERIFIED: <scenario IDs, comma or space separated> @ <40-hex head sha> gates=<gates that applied>
// The gate list is in canonical order and always starts ci,gui,review; design follows when the PR is design-touching
// (required then, as in evidence-gate.sh), visual when it is visual-touching. The older form with walkthrough still
// parses. It satisfies exactly the listed IDs (G3 rows and real-Mac tiers included) at that exact head; never carried.
const AUTO_VERIFIED = /^AUTO-VERIFIED: ([A-Z][A-Z0-9]{0,3}-(?:[0-9]{2}|[1-9][0-9]{2})(?:[, ]+[A-Z][A-Z0-9]{0,3}-(?:[0-9]{2}|[1-9][0-9]{2}))*) @ ([0-9a-f]{40}) gates=([a-z,]+)$/;
export const AUTO_VERIFIED_GATES = Object.freeze(["ci,gui,review", "ci,gui,review,design", "ci,gui,review,visual",
  "ci,gui,review,design,visual", "ci,gui,review,design,visual,walkthrough"]);

// The IDs one comment body's first line auto-verifies at `head`, or [] when it is not a valid AUTO-VERIFIED line.
export function autoVerified(body, head, { designTouching = false } = {}) {
  const m = AUTO_VERIFIED.exec(lines(body ?? "")[0] ?? "");
  if (!m || m[2] !== head || !AUTO_VERIFIED_GATES.includes(m[3])) return [];
  if (designTouching && !m[3].split(",").includes("design")) return [];
  return m[1].split(/[, ]+/).filter(Boolean);
}

// Only trusted issue comments count. Evidence is tied to the actual head and is never carried across a merge
// or other commit. As in evidence-gate.sh (D21): every scenario that is not on a CI tier needs a line, so real-Mac
// tiers, G3 rows and IDs missing from `tiers` all do. A CI-tier scenario needs no line because evaluatePr requires
// green CI at the head anyway. D243: the result is never FAILURE (a malformed line is PENDING with its reason), and
// the ledger rule (a "g3-NN" anywhere in title, body or branch forced a Scenarios line) is gone: it fired on
// incidental mentions and caught nothing.
export function evidenceState(pr, items, head, tiers = new Map(), { designTouching = false } = {}) {
  const { ids: scenarios, malformed } = parseScenarios(pr.body ?? "");
  if (malformed) return { state: PENDING, why: malformed };
  if (!scenarios.length) return { state: SUCCESS, why: "not an evidence-tier-1 PR" };
  const verified = new Set();
  for (const item of items) if (item.kind === "comment") {
    for (const id of autoVerified(item.body, head, { designTouching })) verified.add(id);
    for (const line of lines(item.body)) {
      const match = /^VERIFIED: ([A-Z][A-Z0-9]{0,3}-(?:[0-9]{2}|[1-9][0-9]{2})) @ ([0-9a-f]{40}) evidence=[^ ]+/.exec(line);
      if (match && match[2] === head) verified.add(match[1]);
      // Owner 2026-11-07: device evidence runs once after v1 development. An exact-head deferral lets the PR land;
      // #470 stays open until every deferred scenario has real evidence, so this is never a VERIFIED line.
      const deferred = /^EVIDENCE-DEFERRED: ([A-Z][A-Z0-9]{0,3}-(?:[0-9]{2}|[1-9][0-9]{2})) @ ([0-9a-f]{40}) issue=470$/.exec(line);
      if (deferred && deferred[2] === head) verified.add(deferred[1]);
    }
  }
  const onCi = (id) => CI_TIER.test(tiers.get(id) ?? "");
  const missing = scenarios.filter((id) => !verified.has(id) && !onCi(id));
  return missing.length ? { state: PENDING, why: `evidence pending: ${missing.join(", ")}` }
    : { state: SUCCESS, why: "scenario evidence verified" };
}

// ---- Reference apps (D239, owner 2026-11-13) ----
// Reader, detection and metric work follows a named reference app (docs/readers/integration-standard.md §3).
// A PR touching these paths must carry a body line
//   Reference: <app>@<commit-or-tag> <path>[, <path>][; <app>@<ref> <path> ...]
// naming at least one app allowed for the touched area (scripts/merge-gates/reference-map.json), or "Reference: none (<reason>)". D243 step 3 (owner 2026-11-13): advisory only. A
// missing or malformed line is reported in the status description ("info:"), drafts too, and never fails.
const REFERENCE_MAP = referenceMap;
const REFERENCE_GROUPS = REFERENCE_MAP.groups.map((g) => {
  const paths = g.portGate ? [...g.paths, ...REFERENCE_MAP.routeShared] : g.paths;
  return { ...g, re: paths.map((p) => new RegExp(p, "i")) };
});
const NONE_MIN = REFERENCE_MAP.noneReasonMinLength;
export const REFERENCE_APPS = Object.freeze({ codexbar: "CodexBar", pulse: "Pulse", tokenmonitor: "TokenMonitor", ccusage: "ccusage", tokei: "Tokei", stats: "Stats", maccy: "Maccy", zcode: "ZCode", openusage: "OpenUsage" });
const REFERENCE_LINE = /^\s*\*{0,2}Reference(?::\*{0,2}|\*{0,2}:)\s*/i;
const REFERENCE_REF = /^([0-9a-f]{7,40}|v?[0-9][A-Za-z0-9._-]*)$/;

// The reference groups a set of changed paths touches (renamed-from paths included by the caller).
export const referenceGroups = (paths) => REFERENCE_GROUPS.filter((g) => paths.some((p) => g.re.some((re) => re.test(p))));
export const referenceTouch = (paths) => referenceGroups(paths).length > 0;

// The first matching body line is the declaration. refs: [{app, ref, paths}]; none: true for "Reference: none (reason)".
export function parseReference(body) {
  const line = lines(body ?? "").find((l) => REFERENCE_LINE.test(l));
  if (line === undefined) return { declared: false, refs: [], none: false, malformed: null };
  const rest = line.replace(REFERENCE_LINE, "").replace(/\*+\s*$/, "").trim();
  if (/^none\b/i.test(rest)) {
    const reason = /^none\s*\(([^()]*)\)$/i.exec(rest)?.[1].trim();
    if (reason === undefined || reason === "") return { declared: true, refs: [], none: true, malformed: "none needs a reason in brackets" };
    return reason.length < NONE_MIN ? { declared: true, refs: [], none: true, malformed: `none needs a reason of at least ${NONE_MIN} characters` }
      : { declared: true, refs: [], none: true, malformed: null };
  }
  const refs = [];
  for (const entry of rest.split(";").map((e) => e.trim())) {
    const m = /^([A-Za-z][A-Za-z -]*?)\s*@\s*(\S+)\s+(.+)$/.exec(entry);
    const app = m && REFERENCE_APPS[m[1].toLowerCase().replace(/[\s-]/g, "")];
    const paths = m ? m[3].split(/[,\s]+/).filter(Boolean) : [];
    if (!m || !app || !REFERENCE_REF.test(m[2]) || !paths.length || paths.some((p) => !/[./]/.test(p)))
      return { declared: true, refs: [], none: false, malformed: `malformed entry '${entry || "(empty)"}'` };
    refs.push({ app, ref: m[2], paths });
  }
  return { declared: true, refs, none: false, malformed: null };
}

// null when the PR is out of scope or declares an allowed reference; else why it falls short.
// gated: true checks only the port-gated groups, false only the advisory ones, null all (macrev2-1410-2: a mixed PR keeps the
// widget and shell groups advisory).
export function referenceProblem(pr, paths, gated = null) {
  const groups = referenceGroups(paths).filter((g) => gated === null || Boolean(g.portGate) === gated);
  if (!groups.length) return null;
  const names = groups.map((g) => g.name).join(" + ");
  const { declared, refs, none, malformed } = parseReference(pr.body);
  if (!declared) return `${names} PR: no Reference: line (D239)`;
  if (malformed) return `Reference: line ${malformed} (D239)`;
  if (none) return null;
  const used = new Set(refs.map((r) => r.app));
  const bad = groups.find((g) => !g.apps.some((a) => used.has(a)));
  return bad ? `${bad.name} PR must follow one of ${bad.apps.join(", ")} (D239); got ${[...used].join(", ")}` : null;
}

// ---- Port gate (D507, owner 2026-12-02: "port the reference, do not invent") ----
// A group marked "portGate" in reference-map.json (the reader group) is enforced. Besides the Reference: line the body needs
//   Ported from:
//   - <app>@<sha> <path>:<function> -> <our path>:<function>      (one line per ported behaviour)
//   Deviations: none      (or one line per deviation, each with its reason: "... because ...", "... - ...", "reason: ...")
// Every cited <app>@<sha> <path> must exist in the app's repository at that sha (port-refs.mjs resolves them; evaluate.mjs
// passes the result as refs). "Reference: none (...)" passes only with the PORT_NONE_LABEL label, applied by the coordinator.
export const PORT_NONE_LABEL = "reference-none-ok";
const PORTED_LINE = /^\s*\*{0,2}Ported from(?::\*{0,2}|\*{0,2}:)\s*/i;
const DEVIATIONS_LINE = /^\s*\*{0,2}Deviations(?::\*{0,2}|\*{0,2}:)\s*/i;
const BULLET = /^\s*(?:[-*+]|\d+\.)\s+/;
const HEADER_LIKE = /^\s*(?:#{1,6}\s|\*{0,2}[A-Z][A-Za-z -]{0,40}(?::\*{0,2}|\*{0,2}:))/;
const PORTED_ENTRY = /^([A-Za-z][A-Za-z -]*?)\s*@\s*(\S+)\s+([^\s:]+):(.+?)\s*->\s*([^\s:]+):(\S.*)$/;
// "original -> <our path>: <reason>" marks one destination file as ModelPlan-original (no reference app to port from); the reason must be 20+ characters.
const ORIGINAL_ENTRY = /^original\s*->\s*([^\s:]+):\s*(.*)$/i;
const ORIGINAL_REASON_MIN = 20;
const REASON_MARK = /(?:\b(?:because|reason:)|\s[—–-]\s)\s*[\p{L}\p{N}]/iu;   // the marker must be followed by an explanation (macrev2-1410-5)

// The text lines of a block that starts at the first line matching `re`: the rest of that line, then following lines up to a
// blank line, a heading or another "Name:" line. HTML comments (the PR template's) are ignored. null: no such line.
function blockLines(body, re) {
  const ls = lines((body ?? "").replace(/<!--[\s\S]*?-->/g, ""));
  const i = ls.findIndex((l) => re.test(l));
  if (i < 0) return null;
  const first = ls[i].replace(re, "").replace(/\*+\s*$/, "").trim();
  const out = first ? [first] : [];
  let j = i + 1;
  if (!first) while (j < ls.length && !ls[j].trim()) j++;
  for (; j < ls.length && ls[j].trim(); j++) {
    if (!BULLET.test(ls[j]) && HEADER_LIKE.test(ls[j]) && !PORTED_ENTRY.test(ls[j].trim()) && !ORIGINAL_ENTRY.test(ls[j].trim())) break;
    out.push(ls[j].replace(BULLET, "").trim());
  }
  return out;
}

const repoOf = (app) => /github\.com\/([^/]+\/[^/]+?)\/?$/.exec(REFERENCE_MAP.repos[app] ?? "")?.[1] ?? null;

// {declared, entries: [{app, repo, sha, path, fn, ours, oursFn, key}], originals: [{ours, reason}], malformed}
export function parsePorted(body) {
  const block = blockLines(body, PORTED_LINE);
  if (block === null) return { declared: false, entries: [], originals: [], malformed: null };
  if (!block.length) return { declared: true, entries: [], originals: [], malformed: "is empty" };
  const entries = [];
  const originals = [];
  for (const l of block) {
    const o = ORIGINAL_ENTRY.exec(l);
    if (o) {
      const reason = o[2].trim();
      if (!/[./]/.test(o[1]) || reason.length < ORIGINAL_REASON_MIN)
        return { declared: true, entries: [], originals: [], malformed: `has an 'original' line without a path or with a reason under ${ORIGINAL_REASON_MIN} characters '${l.slice(0, 60)}' (want original -> <our path>: <reason>)` };
      originals.push({ ours: o[1], reason });
      continue;
    }
    const m = PORTED_ENTRY.exec(l);
    const app = m && REFERENCE_APPS[m[1].toLowerCase().replace(/[\s-]/g, "")];
    if (!m || !app || !REFERENCE_REF.test(m[2]) || !/[./]/.test(m[3]) || !/[./]/.test(m[5]) || !repoOf(app) || !symbolsDeclared(m[4]))
      return { declared: true, entries: [], originals: [], malformed: `has a malformed line '${l.slice(0, 60)}' (want <app>@<sha> <path>:<function> -> <our path>:<function>, or original -> <our path>: <reason>)` };
    entries.push({ app, repo: repoOf(app), sha: m[2], path: m[3], fn: m[4], ours: m[5], oursFn: m[6], key: `${app}@${m[2]} ${m[3]}` });
  }
  return { declared: true, entries, originals, malformed: null };
}

// {declared, none, items, malformed}
export function parseDeviations(body) {
  const block = blockLines(body, DEVIATIONS_LINE);
  if (block === null) return { declared: false, none: false, items: [], malformed: null };
  if (!block.length) return { declared: true, none: false, items: [], malformed: "is empty" };
  if (block.length === 1 && /^none\.?$/i.test(block[0])) return { declared: true, none: true, items: [], malformed: null };
  const bad = block.find((l) => /^none\b/i.test(l) || !REASON_MARK.test(l));
  return { declared: true, none: false, items: block, malformed: bad === undefined ? null : `needs a reason on '${bad.slice(0, 60)}' (because ..., - ..., reason: ...) or 'Deviations: none'` };
}

// The distinct citations a body names (valid lines only), for the caller to resolve.
// Both the Ported from lines and every path of the Reference: line (macrev2-1410-3); a Reference path may end in :<line>[-<line>].
export function portCitations(body) {
  const out = new Map();
  for (const e of parsePorted(body).entries) {
    const prev = out.get(e.key);
    out.set(e.key, { ...(prev ?? e), fns: [...(prev?.fns ?? []), e.fn] });
  }
  const ref = parseReference(body);
  for (const r of ref.refs) {
    const repo = repoOf(r.app);
    if (!repo) continue;
    for (const raw of r.paths) {
      const path = raw.replace(/:\d+(?:-\d+)?$/, "");
      const key = `${r.app}@${r.ref} ${path}`;
      if (!out.has(key)) out.set(key, { app: r.app, repo, sha: r.ref, path, key });
    }
  }
  return [...out.values()];
}
export const portTouch = (paths) => referenceGroups(paths).some((g) => g.portGate);

// ---- Per-tool reference (D507, owner 2026-12-02) ----
// reference-map.json "tools": tool -> aspect (quota, credential, local, reset, activity) -> path regexes, a primary and a secondary
// reference. In "toolScope" every changed path (tests and Markdown aside) must match a tool aspect or a "shared" regex. A tool path
// needs its aspect's PRIMARY app in "Ported from:"; the secondary alone needs a Deviations line naming the primary. A path that
// matches nothing is a new adapter: its tool needs an entry first. A shared file changed for one tool is attributed with a body line
// "Tool: <tool>/<aspect>".
const rx = (list) => (list ?? []).map((p) => new RegExp(p, "i"));
const TOOL_SCOPE = rx([...REFERENCE_MAP.toolScope, ...REFERENCE_MAP.routeShared]);
const TOOL_SHARED = rx([...REFERENCE_MAP.shared, ...REFERENCE_MAP.routeShared]);
const TOOL_ASPECTS = (REFERENCE_MAP.tools ?? []).flatMap((t) => Object.entries(t.aspects).map(([aspect, a]) => ({ tool: t.tool, aspect, re: rx(a.paths), primary: a.primary, secondary: a.secondary ?? null })));
const TOOL_EXEMPT = /(_test\.go|\.md)$|\/testdata\//;
export const NEW_ADAPTER = "new adapter: add the tool's entry to reference-map.json tools first (see integration-standard.md section 3a)";
const TOOL_LINE = /^\s*\*{0,2}Tool(?::\*{0,2}|\*{0,2}:)\s*(.*)$/i;

// The "Tool: <tool>/<aspect>[, ...]" declarations of a body: {declared: [{tool, aspect, ok}]}.
export function parseToolDecl(body) {
  const line = lines((body ?? "").replace(/<!--[\s\S]*?-->/g, "")).map((l) => TOOL_LINE.exec(l)).find(Boolean);
  const declared = (line?.[1] ?? "").split(/[,\s]+/).filter(Boolean).map((s) => {
    const [tool, aspect] = s.toLowerCase().split("/");
    return { tool, aspect, entry: TOOL_ASPECTS.find((a) => a.tool === tool && a.aspect === aspect) ?? null };
  });
  return { declared };
}

// Why the changed paths fall short of the per-tool rule, or null. Evidence is per changed file: a Ported from line must name the
// file as its destination (our path) and cite the primary of the file's part (macrev2-1410-8). A path that is neither mapped to a
// tool nor shared is a new adapter and fails whatever Tool: line the body has (macrev2-1410-7); Tool: only binds a shared file.
export function toolProblem(pr, paths) {
  const scoped = [...new Set(paths)].filter((p) => TOOL_SCOPE.some((re) => re.test(p)) && !TOOL_EXEMPT.test(p));
  if (!scoped.length) return null;
  const { declared } = parseToolDecl(pr.body);
  const unknownDecl = declared.filter((d) => !d.entry);
  const named = declared.filter((d) => d.entry).map((d) => d.entry);
  const { entries, originals } = parsePorted(pr.body);
  const original = new Set(originals.map((o) => o.ours));
  const deviations = parseDeviations(pr.body);
  const notes = [];
  for (const p of scoped) {
    const own = TOOL_ASPECTS.filter((a) => a.re.some((re) => re.test(p)));
    const shared = !own.length && TOOL_SHARED.some((re) => re.test(p));
    if (!own.length && !shared) return `${NEW_ADAPTER}: ${p}`;   // registering a new adapter is never waived by an original line
    if (original.has(p)) continue;   // declared ModelPlan-original: exempt from the citation rule for this file only
    if (shared && !named.length) {
      if (unknownDecl.length) return `${NEW_ADAPTER}; 'Tool: ${unknownDecl.map((d) => [d.tool, d.aspect].filter(Boolean).join("/")).join(", ")}' names no entry`;
      continue;
    }
    const cands = own.length ? own : named;
    const here = entries.filter((e) => e.ours === p);
    const label = cands.map((c) => `${c.tool}/${c.aspect}`).join(" or ");
    const primary = [...new Set(cands.map((c) => c.primary.app))].join(" or ");
    if (here.some((e) => cands.some((c) => c.primary.app === e.app))) continue;
    const second = here.some((e) => cands.some((c) => c.secondary?.app === e.app));
    const why = deviations.items.some((d) => cands.some((c) => d.toLowerCase().includes(c.primary.app.toLowerCase())));
    if (second && why) continue;
    notes.push(second ? `${p} (${label}) cites only the secondary: add a Deviations line naming ${primary} and why`
      : `${p} (${label}) needs a Ported from line with it as destination, citing ${cands.map((c) => `${c.primary.app} ${c.primary.file}`).join(" or ")}`);
  }
  return notes.length ? `per-tool reference (D507): ${notes.slice(0, 3).join("; ")}${notes.length > 3 ? `; +${notes.length - 3} more` : ""}` : null;
}

// {fail, pending: null} when an 'original' line names a path the diff does not change, else null.
function originalStray(ported, paths) {
  const changed = new Set(paths);
  const stray = ported.originals.filter((o) => !changed.has(o.ours));
  return stray.length ? { fail: `Ported from: 'original' names a path not changed in this PR: ${stray.map((o) => o.ours).join(", ")} (D507)`, pending: null } : null;
}

// {fail, pending} for a PR that touches a portGate group; null otherwise. refs: Map or object, citation key -> "ok" |
// "missing" | "error" (unreadable); a citation without an entry stays pending, never passes.
export function portProblem(pr, paths, refs = null) {
  if (!portTouch(paths)) return null;
  const names = referenceGroups(paths).filter((g) => g.portGate).map((g) => g.name).join(" + ");
  const fail = (why) => ({ fail: why, pending: null });
  const ref = parseReference(pr.body);
  if (!ref.declared) return fail(`${names} PR: no Reference: line (D239)`);
  if (ref.malformed) return fail(`Reference: line ${ref.malformed} (D239)`);
  if (ref.none) {
    const labelled = (pr.labels ?? []).some((l) => (typeof l === "string" ? l : l?.name) === PORT_NONE_LABEL);
    if (!labelled) return fail(`Reference: none in a ${names} PR needs the ${PORT_NONE_LABEL} label (D507)`);
    // the waiver skips the citation rules, not the form of an 'original' declaration that is supplied anyway
    const w = parsePorted(pr.body);
    if (w.malformed && /'original' line/.test(w.malformed)) return fail(`Ported from: block ${w.malformed} (D507)`);
    return originalStray(w, paths);
  }
  const app = referenceProblem(pr, paths, true);
  if (app) return fail(app);
  const ported = parsePorted(pr.body);
  if (!ported.declared) return fail(`${names} PR: no Ported from: block (D507)`);
  if (ported.malformed) return fail(`Ported from: block ${ported.malformed} (D507)`);
  const strayFail = originalStray(ported, paths);
  if (strayFail) return strayFail;
  const dev = parseDeviations(pr.body);
  if (!dev.declared) return fail(`${names} PR: no Deviations: block (D507); write 'Deviations: none' if there are none`);
  if (dev.malformed) return fail(`Deviations: block ${dev.malformed} (D507)`);
  const tool = toolProblem(pr, paths);
  if (tool) return fail(tool);
  const cites = portCitations(pr.body);
  if (cites.length > PORT_CITATION_LIMIT) return fail(`${cites.length} distinct citations in Reference: and Ported from: (D507); the gate resolves at most ${PORT_CITATION_LIMIT}, so cite fewer files`);
  const get = (k) => (refs instanceof Map ? refs.get(k) : refs?.[k]);
  const missing = cites.filter((c) => get(c.key) === "missing");
  if (missing.length) return fail(`cited reference not found: ${missing.map((c) => `${c.app}@${c.sha.slice(0, 12)} ${c.path}`).join(", ")} (D507)`);
  const nosym = cites.filter((c) => String(get(c.key) ?? "").startsWith("symbol-missing:"));
  if (nosym.length) return fail(`cited symbol not found: ${nosym.map((c) => `${c.app}@${c.sha.slice(0, 12)} ${c.path}: ${String(get(c.key)).slice("symbol-missing:".length)}`).join("; ")} (D507)`);
  const unknown = cites.filter((c) => get(c.key) !== "ok");
  return unknown.length ? { fail: null, pending: `reference citations not verified yet (GitHub unreachable?): ${unknown.map((c) => c.path).join(", ")}` } : null;
}

// ---- One body verdict (owner 2026-12-03: one source of truth for PR-body rules) ----
// The label enables approval. A live coordinator comment binds it to the admitted workflow SHA.
function macPinPending(pr, files, items) {
  const pins = (lines) => lines.flatMap((line) => [...line.matchAll(/trusted-mac\.yml@([0-9a-f]{40})\b/g)].map((m) => m[1]));
  const newPins = new Set();
  const removed = new Set();
  for (const f of files) {
    if (!touchesWorkflows(prPaths([f])) || typeof f.patch !== "string") continue;
    const lines = f.patch.split("\n");
    const before = pins(lines.filter((l) => l.startsWith("-") && !l.startsWith("--- ")));
    const after = pins(lines.filter((l) => l.startsWith("+") && !l.startsWith("+++ ")));
    if (before.join(",") === after.join(",")) continue;
    for (const sha of after) newPins.add(sha);
    if (after.length < before.length) for (const sha of before) removed.add(sha);
  }
  if (!newPins.size && !removed.size) return null;
  const labelled = (pr.labels ?? []).some((l) => (typeof l === "string" ? l : l?.name) === "mac-pin-allowed");
  if (labelled) {
    for (const item of items) {
      if (item.kind !== "comment" || !isTrusted(item.user)) continue;
      const approval = /^MAC-PIN-ALLOWED: ([0-9a-f]{40})(?:\r?\n|$)/.exec(item.body);
      if (approval) newPins.delete(approval[1]);
    }
    if (!newPins.size) return null;
  }
  const refs = [...newPins, ...(!labelled ? [...removed].map((sha) => `pin removed ${sha}`) : [])].join(", ");
  return `Ask the coordinator for mac-pin-allowed: ${refs}`;
}

// Every human author makes a claim. The reviewer judges its truth against the diff.
export const releaseNotesFix = "Write 'Release notes: no visible change' or two standalone lines 'Release notes (en): <English sentence>.' and 'Release notes (zh): <Chinese sentence>。'.";

function sentence(text, language) {
  if (!text || /[<>\x00-\x1f\u2028\u2029]/u.test(text) || /^(?:[-+#]|\*\s|\d+[.)]\s)/.test(text)) return false;
  if (language === "en") return /[a-z]/i.test(text) && !/\p{Script=Han}/u.test(text)
    && /[.!?]$/.test(text) && !/[.!?]\s|[。！？]|[!?].|\.(?![0-9])(?=[A-Z])/u.test(text);
  return /\p{Script=Han}/u.test(text) && /[。！？]$/.test(text) && !/[。！？].|[.!?]\s/u.test(text);
}

export function releaseNotes(pr, { generated = false } = {}) {
  if (generated || pr.user?.type === "Bot") return { exempt: true };
  const declarations = lines(visible(pr.body)).filter(line => /^\s*Release notes\b/i.test(line));
  if (declarations.length === 1 && declarations[0].trimEnd() === "Release notes: no visible change") return { none: true };
  if (declarations.length === 2) {
    const pair = {};
    for (const line of declarations) {
      const match = /^Release notes \((en|zh)\): (.+)$/.exec(line.trimEnd());
      if (match) pair[match[1]] = match[2].trim();
    }
    if (sentence(pair.en, "en") && sentence(pair.zh, "zh")) return { en: pair.en, zh: pair.zh };
  }
  return { problem: "Release notes declaration missing or invalid" };
}

// Hash the same trimmed sentences the release draft uses, in language order.
export function releaseNotesKey(pr, mode, options) {
  if (mode !== "on") return null;
  const notes = releaseNotes(pr, options);
  if (notes.exempt || notes.problem) return null;
  return createHash("sha256").update(JSON.stringify(notes)).digest("hex");
}

export function reviewedNotes(body, key, connectorOnly = false) {
  const review = lines(body);
  const markers = review.filter(line => /^REVIEWED-NOTES(?:-ONLY)?:/.test(line));
  const scoped = markers.some(line => line.startsWith("REVIEWED-NOTES-ONLY:"));
  if (scoped && !connectorOnly) return false;
  if (!key) return !scoped;
  const prefix = scoped ? "REVIEWED-NOTES-ONLY" : "REVIEWED-NOTES";
  return markers.length === 1 && markers[0] === `${prefix}: ${key}`
    && review.filter(line => /^VERDICT: (merge|block) @ /i.test(line)).length === 1;
}

// ---- Size of a pull request ----
// Handwritten files are the changed files without the generated ones (generated.mjs); a rename is one file, tests count.
// Over WHY_OVER the body says why they are together; over LARGE_OVER the coordinator also applies LARGE_LABEL. Pull requests
// opened before SIZE_SINCE are only told.
export const SIZE_SINCE = "2027-01-02T12:00:00Z";
export const WHY_OVER = 10, LARGE_OVER = 30, WHY_MIN = 30;
export const LARGE_LABEL = "large-ok";
const WHY_LINE = /^ {0,3}\*{0,2}Why together(?::\*{0,2}|\*{0,2}:)\s*(.*?)[\s*]*$/i;
const WHY_ADD = `add the line "Why together: <reason, at least ${WHY_MIN} characters>"`;

// A reason of WHY_MIN characters, outside comments and code; marks, anything in angle brackets and the words of the prompt are none.
const whyTogether = (body) => lines(visible(body)).some((line) => {
  const reason = (WHY_LINE.exec(line)?.[1] ?? "").replace(/[`*]/g, "").replace(/<[^>]*>|&lt;.*?&gt;/gi, "").trim();
  return [...reason].length >= WHY_MIN && !/at least \d+ characters/i.test(reason);
});

// The text catalogue keeps one file per text so that two new texts never conflict (#4589): however many, they are one table.
const TEXTS = /^cli\/internal\/catalogue\/i18n\/messages\//;

// What the body or labels still lack for the size of this file list, else null. complete: false when the list is cut off,
// which counts as over LARGE_OVER whatever it shows. A rename is generated only when both of its paths are.
export function sizeProblem(pr, files, { isGenerated = () => false, complete = true } = {}) {
  const cut = !complete || files.length >= FILE_LIST_LIMIT;
  const written = files.filter((f) => !(isGenerated(f.filename) && (!f.previous_filename || isGenerated(f.previous_filename))));
  const others = written.filter((f) => !TEXTS.test(f.filename) || (f.previous_filename && !TEXTS.test(f.previous_filename))).length;
  const count = others + (others < written.length ? 1 : 0);
  if (!cut && count <= WHY_OVER) return null;
  const why = whyTogether(pr.body);
  const large = cut || count > LARGE_OVER;
  const allowed = !large || (pr.labels ?? []).some((l) => (typeof l === "string" ? l : l?.name) === LARGE_LABEL);
  if (why && allowed) return null;
  const what = cut ? "cut-off list of handwritten files counts as" : `${count} handwritten files,`;
  const over = `${what} over ${large ? LARGE_OVER : WHY_OVER}:`;
  if (allowed) return `${over} ${WHY_ADD}`;
  return why ? `${over} the coordinator adds the label ${LARGE_LABEL}` : `${over} add label ${LARGE_LABEL}; ${WHY_ADD}`;
}

// The part of the gate that reads the PR body, labels and pin approvals against the changed files. evaluatePr and scripts/check-pr-body.mjs both call
// it, so the local check and modelplan-gates cannot disagree. Returns {fail, fails, pending, advisory}: fail (the first of the port
// gate, D493, release notes, then the size) is what the gate stops on; fails lists every independent failure so the local checker can print them all; and
// pending (unverified citations or Mac pin approval) is what the gate acts on; advisory lists what it only reports in "info:" (Reference outside the
// port gate, a Scenarios line it cannot read, the size of an older pull request). files: the PR files with their patch;
// dataSync as evaluatePr; isGenerated and filesComplete as sizeProblem reads them.
export function bodyVerdict(pr, files, { portRefs = null, dataSync = false, items = [], notesMode, generated = false, isGenerated, filesComplete = true } = {}) {
  const paths = prPaths(files);
  const port = portProblem(pr, paths, portRefs);
  const decision = dataSync ? null : decisionTestProblem(pr, files);
  const advisory = [];
  const refNote = referenceProblem(pr, paths, false);
  if (refNote) advisory.push(refNote);
  const scen = parseScenarios(pr.body ?? "");
  if (scen.malformed) advisory.push(scen.malformed);
  const notes = notesMode === "on" ? releaseNotes(pr, { generated: generated || dataSync }) : null;
  const size = dataSync ? null : sizeProblem(pr, files, { isGenerated, complete: filesComplete });
  // A pull request without a creation time (a branch that has none yet) is a new one.
  const older = Date.parse(pr.created_at) < Date.parse(SIZE_SINCE);
  if (size && older) advisory.push(size);
  const fails = [port?.fail, decision, notes?.problem, older ? null : size].filter(Boolean);
  return { fail: fails[0] ?? null, fails, pending: macPinPending(pr, files, items) ?? port?.pending ?? null, advisory };
}

// ---- Trains ----
// A train lands many PRs under one Scenarios line, and only that line is checked for evidence, so a member's
// scenario missing from it would land unaccounted for (#650 dropped seven). evaluate.mjs reads members only for
// a PR that looks like a train: "train" in the title, a b/ branch, or a Supersedes section.
export const isTrain = (pr) => /\btrain\b/i.test(pr.title ?? "") || (pr.head.ref ?? "").startsWith("b/") || /^#{2,3}\s*Supersedes\b/im.test(pr.body ?? "");

// The PR numbers in the body's Supersedes section.
export function supersededPrs(body) {
  const section = /^#{2,3}\s*Supersedes\b.*\n((?:(?!#{1,3}\s).*(?:\n|$))*)/im.exec(body ?? "");
  return [...new Set([...(section?.[1] ?? "").matchAll(/#([0-9]+)/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
}

// based: PRs into the train's branch; open: open PRs into main; superseded: the PRs named in Supersedes;
// commits: the train head's commits that main lacks. A PR merged through GitHub or carried at its exact head is
// a member; a PR the train says it supersedes is one by declaration, unless it already landed on main under its
// own gate.
export function trainMembers(pr, { based, open, superseded, commits }) {
  const members = new Map();
  for (const p of [...based, ...open]) if (p.merged_at || commits.has(p.head.sha)) members.set(p.number, p);
  for (const p of superseded) if (!(p.merged_at && p.base?.ref === "main")) members.set(p.number, p);
  return [...members.values()].filter((p) => p.head.sha !== pr.head.sha).sort((a, b) => a.number - b.number);
}

// members: [{number, body}].
export function trainScenarioGap(pr, members) {
  const own = new Set(parseScenarios(pr.body).ids);
  const gaps = [];
  for (const m of members) {
    const { ids, malformed } = parseScenarios(m.body);
    if (malformed) gaps.push(`#${m.number}: unreadable Scenarios line`);
    const lost = ids.filter((id) => !own.has(id));
    if (lost.length) gaps.push(`#${m.number}: ${lost.join(" ")}`);
  }
  return gaps.length ? `train Scenarios line misses ${gaps.join("; ")}` : null;
}

// ---- CI at one commit (merge-when.sh) ----
// (An import may sit anywhere at module top level; it is here, next to its only users, to keep the file's head stable.)
import { HOSTED_MAC_LEGS, HOSTED_RUNNER_GROUP, MAC_PR_WORKFLOW, hostedInfo, hostedJobIds, onHostedMac, runWithoutHostedLegs, touchesWorkflows } from "./hosted.mjs";
import { TRAIN, builtInTrainMode, nativeSmokeEvidence, runWithoutTrainLegs, sharedQueueScope, queueFamilyRuns, queueRequiredEvidence, queueSmokeLayout, trainBuiltRuns, trainJobIds, TRAIN_MARKER_STEP } from "./queue-mac.mjs";
// runs: Actions workflow runs whose head_sha is the commit. A head sha is not unique to us: a fork can open a PR
// with the same head and produce its own runs, which the head_sha listing returns too. So only runs that
// `scope` accepts count (prRunScope / queueRunScope below), and of those only the newest run per workflow, so a
// superseded or re-triggered run never blocks. A cancelled duplicate yields to a run of the same workflow,
// head and event that finished or is still running, unless the cancellation is a confirmed hosted capacity miss.
// A lone cancellation or startup_failure still reaches CI.
// statuses: commit statuses at the commit other than our own context.
const OK_CONCLUSIONS = new Set(["success", "skipped", "neutral"]);
const ACTIVE_RUN_STATES = new Set(["queued", "in_progress", "pending", "requested", "waiting"]);
const cancelledRun = (run) => run.status === "completed" && run.conclusion === "cancelled";
export { MAC_PR_WORKFLOW };

function runChoices(runs, scope) {
  const workflows = new Map();
  for (const r of runs) {
    const path = String(r.path ?? "").split("@")[0];
    if (IGNORED_WORKFLOWS.has(path) || !scope(r)) continue;
    // action_required: GitHub holds the run for approval (a bot-opened or fork PR) and never executes it, so it
    // proves nothing and must not displace a real run; with no executed run the workflow stays "waiting to start".
    if (r.status === "completed" && r.conclusion === "action_required") continue;
    // #3032: a mac pr run that started no job (a draft, or another label) says nothing about its head, so it must not
    // replace the run that did the work.
    if (path === MAC_PR_WORKFLOW && r.status === "completed" && r.conclusion === "skipped") continue;
    const workflow = r.workflow_id ?? path;
    if (!workflows.has(workflow)) workflows.set(workflow, new Map());
    const byId = workflows.get(workflow);
    const previous = byId.get(r.id);
    if (!previous || (r.run_attempt ?? 1) > (previous.run_attempt ?? 1)) byId.set(r.id, r);
  }
  return [...workflows.values()].map((byId) => {
    const [latest, ...older] = [...byId.values()].sort((a, b) => b.id - a.id);
    if (!cancelledRun(latest)) return [latest];
    return [latest, ...older.filter((r) => r.head_sha === latest.head_sha && r.event === latest.event
      && (["completed", "in_progress"].includes(r.status) || (r.run_attempt > 1 && ACTIVE_RUN_STATES.has(r.status))))];
  });
}

const usableRun = (run) => !cancelledRun(run) || run.hostedCapacityOnly;

export function latestRuns(runs, scope = () => true, { keepCancelled = false } = {}) {
  return runChoices(runs, scope).map((choices) => (keepCancelled ? choices[0] : choices.find(usableRun) ?? choices[0]));
}

// Classify each cancellation that could displace the next eligible run.
export async function selectRuns(runs, scope, classifyCancellation) {
  return Promise.all(runChoices(runs, scope).map(async (choices) => {
    for (const run of choices) {
      if (cancelledRun(run) && run.hostedCapacityOnly === undefined) await classifyCancellation(run);
      if (usableRun(run)) return run;
    }
    return choices[0];
  }));
}

// A PR head's runs: made in this repository (never a fork's run for the same sha) and owned by this PR. A
// same-repository run lists its PRs; one that lists none (a manual run on the branch) must be on the PR's branch.
export function prRunScope(pr) {
  const repo = pr.base.repo.full_name;
  return (r) => r.head_sha === pr.head.sha && r.head_repository?.full_name === repo
    && (r.pull_requests?.length ? r.pull_requests.some((p) => p.number === pr.number) : r.head_branch === pr.head.ref);
}

// A merge-group commit's runs: the queue's own merge_group runs in this repository.
export function queueRunScope(repo) {
  return (r) => r.head_repository?.full_name === repo && r.event === "merge_group"
    && String(r.head_branch).startsWith("gh-readonly-queue/main/");
}

// D314 (hosted.mjs): with hosted = true, a run whose jobs were read (run.jobs) is judged without its GitHub-hosted
// macOS legs; they are only reported (`info`). A run without jobs is judged whole, as before.
// D587 WP1 (queue-mac.mjs): with train = true, every run is judged by its jobs with the train legs (macOS, GUI and their defer
// waiters) set aside, a non-green run whose jobs were not read is pending, and a required run that ran no job at all fails.
export function ciState(runs, statuses = [], { required = [ANCHOR_WORKFLOW], scope, hosted = false, train = false, sharedScope = null, now = Date.now() } = {}) {
  const latest = latestRuns(runs, scope);
  const failed = [], waiting = [], aside = [];
  let hostedWait = false, confirmAttempts = false;
  for (const r of latest) {
    if (train && required.includes(r.path) && r.status === "completed" && ["skipped", "neutral"].includes(r.conclusion)) {
      failed.push(`${r.name} ${r.conclusion} (a required queue run that ran no job)`);
      continue;
    }
    if (String(r.path ?? "").split("@")[0] === DATA_SYNC.repoChecks && r.status === "completed" && r.conclusion === "skipped") {
      waiting.push(`${r.name} (workflow skipped)`);
      continue;
    }
    const v = train ? runWithoutTrainLegs(r, sharedScope) : hosted ? runWithoutHostedLegs(r) : null;
    if (r.hostedCapacityOnly && (!v || v.failed.length)) {
      const stop = hostedRetryFailure(r, now);
      if (stop) {
        failed.push(`hosted Mac infrastructure: ${r.name} had no runner (${stop.why})`);
        confirmAttempts ||= stop.confirmAttempts;
      } else {
        hostedWait = true;
        waiting.push(r.name);
      }
      continue;
    }
    if (v) {
      aside.push(...v.hosted);
      failed.push(...v.failed.map((j) => `${r.name}: ${j}`));
      waiting.push(...v.waiting.map((j) => `${r.name}: ${j}`));
      continue;
    }
    if (r.status !== "completed") waiting.push(r.name);
    else if (r.conclusion === "cancelled") failed.push(`${r.name} cancelled upstream (timed out or stopped; re-run it)`);
    else if (!OK_CONCLUSIONS.has(r.conclusion)) failed.push(`${r.name} ${r.conclusion}`);
  }
  for (const s of statuses) {
    if (s.context === CONTEXT) continue;
    if (s.state === "pending") waiting.push(s.context);
    else if (s.state !== "success") failed.push(`${s.context} ${s.state}`);
  }
  const info = hostedInfo(aside);
  if (failed.length) return { state: FAILURE, why: `failed: ${failed.join(", ")}`, info, ...(confirmAttempts && { confirmAttempts }) };
  const missing = required.filter((p) => !latest.some((r) => r.path === p));
  if (missing.length) return { state: PENDING, why: `waiting for ${missing.join(", ")} to start`, info };
  if (hostedWait) return { state: PENDING, why: `${HOSTED_WAIT}: ${waiting.join(", ")}`, info, checksInProgress: true };
  if (waiting.length) return { state: PENDING, why: `running: ${waiting.join(", ")}`, info, checksInProgress: true };
  return { state: SUCCESS, why: "checks green", info };
}

// ---- Data-sync admission ----
// .github/workflows/data-sync.yml opens a PR as the github-actions bot. That PR is admitted, instead of failing
// the trusted-same-repository rule, only when every check below holds; the verdict and CI rules still apply.
// pr.user is the PR author. `sync` is read by evaluate.mjs: {run: the workflow run named by the branch, commit:
// the head commit, mirror: the byte comparison with the published release (open-data.mjs readMirror)}. A PR that does not pass stays
// "not a trusted same-repository PR" as before. #3183: a mirror that equals its release needs no model review; one that does not, or
// whose release cannot be read, stays closed whatever a review says. A high-risk label still asks for its two reviews.
export const DATA_SYNC = Object.freeze({
  bot: { login: "github-actions[bot]", id: 41898282 },
  workflow: ".github/workflows/data-sync.yml",
  repoChecks: ".github/workflows/repo-checks.yml",
  branch: /^data\/sync-[0-9A-Za-z._+-]+-([0-9]+)$/,
  runEvents: ["schedule", "workflow_dispatch"],
});
const isBot = (u) => !!u && u.login === DATA_SYNC.bot.login && u.id === DATA_SYNC.bot.id;

// The run id the branch name claims, or null when the PR does not look like a data-sync PR at all.
export function dataSyncRunId(pr) {
  if (!isBot(pr.user)) return null;
  const m = DATA_SYNC.branch.exec(pr.head?.ref ?? "");
  return m ? Number(m[1]) : null;
}

// The release the branch name claims, or null. The gate compares data/ with that release (open-data.mjs readMirror, #3183).
export const mirrorVersion = (pr) => (dataSyncRunId(pr) ? /^data\/sync-(\d+\.\d+\.\d+)-\d+$/.exec(pr.head.ref)?.[1] ?? null : null);

// Returns null when the PR is an admitted data-sync PR, else the first reason it is not.
export function dataSyncProblem({ pr, files, items, sync, glmTiers = DEFAULT_GLM_TIERS, requireVerdict = true }) {
  const repo = pr.base?.repo?.full_name;
  if (!isBot(pr.user)) return "author is not the github-actions bot";
  if (repo !== REPO || pr.head?.repo?.full_name !== REPO) return `head and base must both be ${REPO}`;
  if (pr.base.ref !== "main") return "base is not main";
  const runId = dataSyncRunId(pr);
  if (!runId) return "branch is not data/sync-<version>-<run id>";
  const paths = prPaths(files);
  if (files.length >= FILE_LIST_LIMIT) return "file list may be truncated (API cap)";
  if (!files.length || paths.some((f) => !f.startsWith("data/") || f.split("/").includes(".."))) return "a changed file is outside data/";
  const { run, commit } = sync ?? {};
  if (!run) return "the data-sync run could not be read";
  if (run.id !== runId || String(run.path ?? "").split("@")[0] !== DATA_SYNC.workflow) return "branch run is not a data-sync.yml run";
  if (run.repository?.full_name !== REPO || run.head_repository?.full_name !== REPO) return "data-sync run is not from this repository";
  if (!DATA_SYNC.runEvents.includes(run.event) || run.head_branch !== "main") return "data-sync run was not a scheduled or manual run on main";
  if (!run.head_sha || !run.created_at || !run.updated_at || !pr.created_at || pr.created_at < run.created_at || pr.created_at > run.updated_at)
    return "PR was not opened while the data-sync run was running";
  if (!commit || commit.sha !== pr.head.sha) return "head commit could not be read";
  if (!isBot(commit.author) || (commit.parents ?? []).length !== 1) return "head commit is not a single commit authored by github-actions";
  // The commit sits directly on the main commit the run checked out (this also rules out a tag or branch that merely
  // shares the name "main").
  if (commit.parents[0].sha !== run.head_sha) return "head commit is not on the commit the data-sync run checked out";
  if (!requireVerdict) return null;
  // The assigned reviewer (REVIEWER:) is the only lane whose merge counts here too. A shadow lane never admits, and
  // (ghglm) only on a tier it may decide.
  if (gptLabelled(pr)) glmTiers = [];
  const sticky = reviewerLane(items, gptLabelled(pr));
  const t = tierOverride(items) ?? pathTier(prPaths(files));
  if (sticky && !eligibleLanes(t, glmTiers).includes(sticky)) return `assigned reviewer ${sticky} is not an eligible GPT lane for tier ${t}`;
  const fbGlm = gptLabelled(pr) ? gptFallbackVerdict(items, pr.head.sha) : null;
  const admits = (l) => !isShadowLane(l) && l !== CLAUDE_LANE && (l !== GLM_LANE || fbGlm !== null || eligibleLanes(t, glmTiers).includes(GLM_LANE));
  const dsVerdicts = verdicts(items, pr.head.sha, []);
  if (fbGlm) dsVerdicts.set(GLM_LANE, fbGlm);
  if (![...dsVerdicts].some(([l, v]) => v === "merge" && admits(l) && (!sticky || l === sticky))) return "needs a trusted VERDICT: merge @ the exact head";
  return null;
}

// ---- One PR head ----
export const highRiskLabel = (labels = []) =>
  labels.some((l) => String(l?.name ?? l).toLowerCase() === "high-risk");

// pr: REST pull request; items: feed(); files: REST PR files; runs/statuses: CI at the head;
// verifiedEdge(old, new): carry proof; proveMainMerges(old, new): auto-carry proof (autoCarry); conf: parsed design-paths.conf; members: a train's member PRs;
// tiers: parseTiers(); sync: dataSyncRunId's run and head commit, and the mirror comparison (see DATA_SYNC).
// isGenerated: generatedFiles() of main's .gitattributes.
// glmFallbackUntil/now: the GLM-out fallback window (parseFallbackUntil); null keeps it closed.
// glmTiers: parseGlmTiers(vars.REVIEW_GLM_TIERS), the tiers on which (ghglm) decides.
// guiMaps: the parsed GUI test maps (gui-map.mjs; evaluate.mjs passes main's, plus the head's when the PR changes it). A
// PR whose changed paths map to a class needs a successful exact-head PR GUI run (D481, prGuiState); null or [] = no map.
// codex: the official Codex review of this head (codex.mjs codexReview: { state: pass|block|pending, why }), or null while
// vars.CODEX_REVIEW_MODE is not "on". WP4b: on a NORMAL tier-1/2 head a pass counts as a (codex) merge and a block (an open
// P0/P1 finding) as a (codex) block, beside the workflow lanes; on an IMPORTANT head (D520 risk paths) it is advice only.
// readCodex adds "incomplete" (a partial findings read), which holds a head where the Codex result counts, and "unreadable" (no findings
// read at all), which holds every head (#2519).
// Resolving a finding thread is not an Actions event: it takes effect at the next evaluation of the PR.
// The native checks cover CI on PRs into main. Keep the desktop run for its PR Mac leg,
// the data-sync dispatch contract, and default-branch judging on changes to workflows
// (which also contain scope decisions) or the executable that judges their results.
const touchesCiPolicy = (paths) => touchesWorkflows(paths) || paths.includes("scripts/ci-ok/final.mjs");
// #2422, #4022: a draft result verifies only declared skips. A deferred
// family needs a successful latest ready run on the same head, regardless of draft run IDs.
// This uses the existing workflow run listing and does not read extra job lists.
export const DRAFT_DEFERRED_TITLE = "Ready-only CI deferred: draft PR (no ready proof)";
export const READY_PROOF_TITLE = "Ready-only CI: ready PR";
function readyOnlyPending(runs, pr) {
  const scope = prRunScope(pr);
  const candidates = runs.filter((run) => run.event === "pull_request" && scope(run)
    && Object.hasOwn(resultNames, run.path) && ![ANCHOR_WORKFLOW, DATA_SYNC.repoChecks].includes(run.path));
  const routed = new Set(candidates.filter((run) => [DRAFT_DEFERRED_TITLE, READY_PROOF_TITLE].includes(run.display_title)).map((run) => run.path));
  const ready = latestRuns(candidates, (run) => run.display_title === READY_PROOF_TITLE, { keepCancelled: true });
  const latest = latestRuns(candidates, () => true, { keepCancelled: true });
  return latest.filter((run) => routed.has(run.path))
    .map((run) => ready.find((proof) => proof.path === run.path) ?? run)
    .filter((run) => run.display_title !== READY_PROOF_TITLE || run.status !== "completed" || run.conclusion !== "success");
}

export function prPolicyRuns(runs, paths, { dataSync = false, base = "main", strictVisual = false } = {}) {
  if (dataSync || base !== "main" || touchesCiPolicy(paths) || paths.length >= FILE_LIST_LIMIT) return runs;
  return runs.filter((run) => run.event !== "pull_request" || run.path === DESKTOP_WORKFLOW
    || (strictVisual && run.path === VISUAL_WORKFLOW) || !Object.hasOwn(resultNames, run.path));
}

export function evaluatePr({ pr, items, files, runs, statuses, verifiedEdge, proveMainMerges, conf, members = [], tiers = new Map(), sync = null, glmFallbackUntil = null, now = Date.now(), glmTiers = DEFAULT_GLM_TIERS, guiMaps = null, guiMapError = null, ownerGui = null, visual = null, portRefs = null, codex = null, codexAutoReview = false, localScope = null, codexDecides = !!codex, admission = null, designMode = "shadow", designSource, filesComplete = true, claudeWait = null, reviews = [], macBuild = null, macBase, notesMode, generated = false, isGenerated }) {
  const head = pr.head.sha;
  const labelled = codexAutoReview && highRiskLabel(pr.labels);
  // A labelled mirror needs both reviews even where the connector would decide alone.
  const connectorScope = connectorReviewScope(localScope, files) && !(labelled && dataSyncRunId(pr));
  const highRisk = labelled && !connectorScope;
  const gpt = gptLabelled(pr);
  if (gpt) glmTiers = [];
  const stack = admission?.state === SUCCESS ? admission.stack : null;
  // #3322: every verdict on a proven data mirror begins with the proof: that status is the gate's record of it (open-data.mjs).
  const proof = sync?.mirror?.state === SUCCESS ? sync.mirror.why : null;
  const res = (state, why, extra = {}) => ({ state, why: proof ? `${proof}; ${why}` : why, head, ...(stack && { stack }), ...extra });
  if (!SHA.test(head)) return res(FAILURE, "head is not a full sha");
  if (pr.state !== "open") return res(FAILURE, `PR is ${pr.state}`);
  if (admission && admission.state !== SUCCESS) return res(admission.state, admission.why, { admissionPending: admission.state === PENDING });
  if (pr.base.ref !== "main" && !(stack?.trunk === "main" && stack.members.some((m) => m.number === pr.number && m.sha === head && m.base === pr.base.ref && m.baseSha === pr.base.sha))) {
    return res(FAILURE, `base is ${pr.base.ref}, not main; coordinator decides`);
  }
  // Only the trusted account's own same-repository PRs land; a stranger's or a fork PR waits for the coordinator.
  // Narrow exception: a data-sync PR from the github-actions bot (dataSyncProblem); the gates below still apply.
  let dataSync = false, mirrored = false;
  if (!isTrusted(pr.user) || pr.head.repo?.full_name !== pr.base.repo.full_name) {
    const mirror = sync?.mirror ?? null, unproven = !!mirror && mirror.state !== SUCCESS;
    mirrored = mirror?.state === SUCCESS && !highRisk;
    const problem = dataSyncRunId(pr) ? dataSyncProblem({ pr, files, items, sync, glmTiers, requireVerdict: !connectorScope && !mirrored && !unproven }) : "not data-sync";
    if (problem) return res(FAILURE, dataSyncRunId(pr) ? `data-sync PR not admitted: ${problem}` : "not a trusted same-repository PR; coordinator decides");
    if (unproven) return res(mirror.state === PENDING ? PENDING : FAILURE, `data mirror not proven: ${mirror.why}`);
    dataSync = true;
  }
  // #3594: read before the fallback filters below drop older items. The process mark decides only whether a merge is required:
  // label and description can change at the same head, so a block never depends on them.
  const reviewed = independentVerdict(items, head, "fenced");
  const independent = reviewed === "block" ? reviewed : needsIndependentReview(pr, files, filesComplete) ? reviewed ?? "missing" : null;
  const design = designTouch(files, conf, filesComplete);
  const designDecision = design.touching || designSource !== undefined ? designVerdict(items, head, designSource) : "not-required";
  const paths = prPaths(files);
  const override = tierOverride(items);
  // D482: the tier is the trusted override or the path tier; a ledger PR (R13) at least ledgerMinTier (1) and IMPORTANT; an
  // IMPORTANT PR at least importantMinTier (1). On a NORMAL PR the (ghglm) verdict decides tiers 1 and 2 like a GPT lane; on an
  // IMPORTANT one only Sol does.
  const fallback = (codexDecides || !!localScope) && fallbackMarked(items, head);
  const rv = prReview({ paths, labels: pr.labels, override, ledger: ledgerPr(pr), fileCount: files.length, renamed: hasRename(files), files, codexDecides, fallback, localScope: dataSync && !connectorScope ? null : localScope });
  const tier = rv.tier, route = { cls: rv.cls, why: rv.why };
  const lo = !!rv.localOnly, only = rv.connectorOnly ? "connector" : lo ? "local" : false;
  const claudeHead = claudeReviews({ pr, files, items, localScope });   // #2802, read before the fallback filters drop older items
  const notesKey = releaseNotesKey(pr, notesMode, { generated: generated || dataSync });
  const claudeNotes = claudeHead && notesKey && verdicts(items, head, [], notesKey).get(CLAUDE_LANE) === "merge";
  const claude = claudeHead ? verdicts(items, head, []).get(CLAUDE_LANE) : undefined;
  const exact = lo || rv.connectorOnly || rv.connectorFallback;   // D870: the local Sol verdict (and a clean connector result) are required at THIS head: nothing carries
  if (rv.connectorFallback) items = withoutPreFallbackVerdicts(items, head);
  else if (rv.codexDecided && rv.cls === NORMAL) items = withoutStaleGlm(items, head);   // D567
  const chain = exact ? [] : carryChain(carryEdges(items), head, verifiedEdge);
  // labelled PR, GPT out of quota: the marked GLM verdict counts, on tiers 1 and 2 only (macrevb-1237-2: tier 0 stays advisory, so a
  // labelled tier-0 GLM block never vetoes)
  const fbGlm = !rv.connectorOnly && gpt && tier !== 0 ? gptFallbackVerdict(items, head) : null;
  const glmAdvice = !eligibleLanes(tier, glmTiers, route.cls, only).includes(GLM_LANE) && fbGlm === null;
  const auto = chain.length || exact ? null : autoCarry(items, head, proveMainMerges, (lane) => glmAdvice && lane === GLM_LANE);
  const carried = auto ? [auto.from] : chain;
  const fb = { until: glmFallbackUntil, now, used: [] };

  // One review gate (D243 step 5; amends R1/R4/R13/R14/R16 and the D161/D235 lifts). Tier 2 needs a Sol verdict
  // (macrev2, macrevb or macrevd); tier 1 a Terra (macrevc, legacy macrev) or Sol one (owner D149). Owner 2026-11-04
  // tier split: on tier 2 a macrev (Terra) verdict is advice. A block from a counting GPT lane, or an unnamed one, at the
  // head (or a verified carried head) stops every tier, tier 0 included. GLM, (sonnet) and other lanes are input.
  const allLanes = verdicts(items, head, carried, notesKey);
  if (fbGlm) allLanes.set(GLM_LANE, fbGlm);
  // WP4b: the Codex review is read from Codex's own records at THIS head (never carried, never from a comment line).
  allLanes.delete(CODEX_LANE);
  const codexCounts = !!codex && (codexDecides || lo || connectorScope) && (highRisk || (!dataSync || connectorScope) && (route.cls === NORMAL || !!rv.codexDecided) && (tier === 1 || tier === 2));
  if (codex && (codex.state === "pass" || codex.state === "block")) allLanes.set(CODEX_LANE, codex.state === "pass" ? "merge" : "block");
  // #2802: a Claude merge admits beside a connector that has no review here, never over connector findings that cannot be read.
  if (claude) allLanes.set(CLAUDE_LANE, claude);
  const claudeAdmits = claude === "merge" && (codex?.state === "pass" || codex?.clear === true);
  // D395 stateless landing (coordinator design, 2026-11-25): landing never depends on who was assigned (REVIEWER: lines are dispatch
  // hints only), which removes the whole class of reassignment races. An IMPORTANT tier-1/2 head lands only on an exact-head (or
  // verified carried) merge from ANY Sol lane, or (ghglm) inside a D366 fallback (glmTiers) / the review:gpt marked fallback; a NORMAL
  // head on a (ghglm) merge or any GPT (Sol or Terra) merge. A block from ANY of these lanes, Terra included, or an unnamed one blocks.
  const glmCounts = eligibleLanes(tier, glmTiers, route.cls, only).includes(GLM_LANE) || fbGlm !== null;
  // D482: Terra admits only tier 1 of a NORMAL PR (owner D149: Terra is advice on tier 2; coordinator lanes.sh lane_admits).
  const eligible = [...eligibleLanes(tier, glmTiers, route.cls, only).filter((l) => l !== GLM_LANE), ...(glmCounts ? [GLM_LANE] : []), ...(codexCounts ? [CODEX_LANE] : [])];
  const blockers = [...SOL_LANES, ...TERRA_LANES, ...(glmCounts ? [GLM_LANE] : []), ...(codexCounts || rv.connectorOnly ? [CODEX_LANE] : []), ...(claudeHead ? [CLAUDE_LANE] : []), "(unnamed)"];
  const assigned = reviewerLane(items, gpt);
  const sticky = assigned && eligible.includes(assigned) ? assigned : null;   // reported only
  const lanes = new Map([...allLanes].filter(([l]) => blockers.includes(l)));
  // Advisory notes, shortest and most useful first, so the 140-character description keeps them.
  const notes = [...allLanes].filter(([l, v]) => v === "block" && !lanes.has(l)).map(([l]) => `${l} block`);
  if (sticky) notes.unshift(`reviewer ${sticky}`);
  if (!mirrored && tier !== 0) notes.push(route.cls === NORMAL ? "D482 normal: GLM counts" : `D482 important (${route.why.slice(0, 60)})`);
  if (codex && !mirrored && tier !== 0 && codex.state === "pending") notes.push(`codex: ${codex.why}`);
  if (codex && !codexCounts && codex.state === "pass") notes.push("codex pass (advice)");
  if (tier !== 0 && glmInScope(paths)) {
    const g = glmVerdict(items, head, fb);
    if (g) notes.push(`GLMREV ${g}`);
  }
  // Shadow keeps the advisory note, so a status reads as it did before enforcement; the decision itself is only logged.
  if (designMode !== "enforce" && ["pass", "fail"].includes(designDecision)) notes.push(`DESIGN ${designDecision}`);
  // D243 step 2 (amends D2/D3/D97 at PR level): device evidence moved to the build gate; a missing or unreadable
  // Scenarios line or evidence line is reported only.
  const evidence = evidenceState(pr, items, head, tiers, { designTouching: design.touching });
  if (evidence.state !== SUCCESS) notes.push(evidence.why);
  const gap = trainScenarioGap(pr, members);
  if (gap) notes.push(gap);
  const body = bodyVerdict(pr, files, { portRefs, dataSync, items, notesMode, generated, isGenerated, filesComplete });
  for (const a of body.advisory) if (!notes.includes(a)) notes.push(a);   // the shared advisory output; the unreadable-Scenarios text may already be there
  const extra = { designMode, designDecision, picture: pictureChanged(visual, head), tier, review: route.cls, design: design.touching ? design.surfaces : [], carried, ...(auto ? { autoCarried: auto.from } : {}), glmFallback: fb.used, notes };
  const say = (why) => [why, ...(auto ? [auto.why] : []), ...(notes.length ? [`info: ${notes.join("; ")}`] : [])].join("; ");
  if (pr.draft) return res(PENDING, say("draft"), extra);
  if (body.fail) return res(FAILURE, say(body.fail), extra);

  const blocked = [...lanes].filter(([, v]) => v === "block").map(([l]) => l);
  if (blocked.length) return res(FAILURE, say(`VERDICT block ${blocked.join(" ")}`), extra);
  if (independent === "block") return res(FAILURE, say("independent review says block at this head"), extra);
  if (body.pending) return res(PENDING, say(body.pending), extra);
  if (designDecision === "stale") return res(FAILURE, `DESIGN: renew the pass at this head ${passRenewal(designSource)}`, extra);
  if (designMode === "enforce" && design.touching && designDecision !== "pass") return res(FAILURE, `DESIGN ${designDecision}: exact-head designer pass required`, extra);

  // #2695: the flag is held by a finding whose clearance does not count here. Name it and the next step: codex-request.mjs never asks the
  // connector on a head Claude reviews, only once the label hands it over; on every other head it asks once by itself.
  const cleanCodex = !codex?.staleClearance ? null
    : `fresh Codex review (${codex.why}): ${claude ? "add label review:codex" : highRisk ? "asked once, else push" : "asked once, then fallback"}`;
  const missing = [];
  const merged = (names) => names.some((n) => lanes.get(n) === "merge");
  if (mirrored) {
    // #3183: every byte below data/ is the published release's, which was reviewed upstream. A block above still blocks.
  } else if (rv.connectorOnly) {
    if (!merged([CODEX_LANE]) && !claudeAdmits) missing.push(cleanCodex ?? (claude ? `readable Codex findings (${codex?.why ?? "not read"})` : "clean Codex review at the exact head"));
  } else if (lo && !highRisk && (tier === 1 || tier === 2)) {
    // D870: both results at the exact head. Connector: clean (or its own timeout passed, so the local verdict alone decides); local: a local Sol merge.
    const local = eligibleLanes(tier, glmTiers, route.cls, "local");
    if (!merged(local)) missing.push(`VERDICT ${local.join(" or ")} merge at the exact head`);
    if (!rv.connectorWaived && lanes.get(CODEX_LANE) !== "merge") missing.push(cleanCodex ?? "clean Codex review at the exact head");
  } else if (highRisk) {
    if (verdicts(items, head, [], notesKey).get("(macrevb)") !== "merge") missing.push("macrevb VERDICT merge at the exact head");
    if (codex?.state !== "pass") missing.push(cleanCodex ?? "clean Codex review at the exact head");
  } else if ((tier === 2 || tier === 1 && (!dataSync || connectorScope)) && !merged(eligible) && !claudeAdmits) {
    const choices = tier === 1 ? [...eligible.filter((l) => !SOL_LANES.includes(l)), ...SOL_LANES] : eligible;
    missing.push(`VERDICT ${choices.join(" or ")} merge`);
  }
  if (independent === "missing") missing.push("an independent review merge at the exact head");
  if (notesKey && tier !== 0) {
    // A connector result alone carries no statement. A trusted reviewer can
    // attest to the notes alongside it without changing the connector gate.
    const reviewers = rv.connectorOnly ? eligibleLanes(tier, glmTiers, route.cls) : eligible;
    // A scoped attestation can settle the declaration at this head only.
    // It never supplies a code verdict or substitutes for a local review.
    const solNotes = !lo && verdicts(items, head, [], notesKey, true).get("(ghsol)") === "merge";
    if (!claudeNotes && !solNotes && !merged(reviewers.filter(l => l !== CODEX_LANE))) {
      missing.push(`review of release notes (REVIEWED-NOTES: ${notesKey})`);
    }
  }
  if (independent === "fenced") missing.push("an independent review merge (the review contains a code block; post it again without one)");
  // A PR opened with the workflow token starts no pull_request run, so data-sync.yml dispatches ci.yml and
  // repo-checks.yml on the branch; prRunScope accepts those same-repository runs on the PR's branch. Both are
  // required before an admitted PR can pass.
  // D314: hosted macOS legs are post-merge only, unless the PR changes a workflow (hosted.mjs explains why).
  extra.hostedExempt = !touchesCiPolicy(paths) && files.length < FILE_LIST_LIMIT;
  if (!extra.hostedExempt) notes.push("workflow change: hosted legs gate");
  // D481: a PR GUI run (a desktop dispatch titled "desktop PR GUI #<n> @ <sha>") is judged by prGuiState below, never by
  // ciState: as the newest desktop run at the head it would otherwise displace the PR's own pull_request desktop run.
  const policyRuns = prPolicyRuns(runs, paths, { dataSync, base: pr.base.ref, strictVisual: skinSplit(pr) });
  const required = dataSync ? [ANCHOR_WORKFLOW, DATA_SYNC.repoChecks] : policyRuns === runs ? [ANCHOR_WORKFLOW] : [];
  const ci = ciState(policyRuns.filter((r) => !isPrGuiRun(r)), statuses, { scope: prRunScope(pr), hosted: extra.hostedExempt, required });
  if (ci.info) notes.push(ci.info);
  if (ci.state === FAILURE) return res(FAILURE, say(ci.why), extra);
  // #3032 review point 7: the status comes right after the build, so the build-and-test job itself has to have passed.
  const built = dataSync ? null : macBuild?.job;
  if (built && built.status === "completed" && built.conclusion !== "success")
    return res(FAILURE, say(`mac build and tests ${built.conclusion} at this head`), extra);
  const readyPending = readyOnlyPending(runs, pr);
  if (readyPending.length) {
    const checksInProgress = ci.checksInProgress || readyPending.some((run) => ACTIVE_RUN_STATES.has(run.status));
    return res(PENDING, say("waiting for ready-only CI: " + readyPending.map((run) => resultNames[run.path]).join(", ")), { ...extra, checksInProgress });
  }

  // D489: the full-cockpit visual diff of the head's U11 cockpit run, judged against the live Visual-change line and a trusted
  // VISUAL-ACCEPT at this head (visual.mjs). extra.visual feeds the merge-group check.
  const declared = parseVisualChange(pr.body);
  // D681: ordinary PRs only report; a content/skin split PR (extra.visual.strict) must show zero pixel change.
  extra.visual = { declared: declared.areas, present: declared.present, accepted: visualAccepted(items, head), strict: skinSplit(pr) };
  const judged = visualState(visual, bindPr(head, extra.visual, visual?.expectedBase ?? null));
  const vis = extra.visual.strict ? judged : reportOnlyVisual(judged);
  if (vis?.note && vis.state !== FAILURE) notes.push(vis.note);
  if (vis?.report) notes.push(vis.report);
  if (vis?.state === FAILURE) return res(FAILURE, say(vis.why), extra);
  if (vis && extra.visual.accepted && vis.outside.length) notes.push("VISUAL-ACCEPT");
  const guiClasses = dataSync ? [] : requiredGuiClasses(paths, guiMaps, { truncated: files.length >= FILE_LIST_LIMIT });
  if (guiClasses.length) extra.guiClasses = guiClasses;
  const gui = guiClasses.length ? prGuiState(runs, pr, guiClasses, requiredGuiClasses([], guiMaps, { truncated: true }), ownerGui) : null;
  // D547 (owner 2026-12-03): the PR head is never held for a PR GUI run; a failed one that exists is reported as a note only.
  // macrevb-1451-2: the required text comes first in the status and the info last; the GUI advisory leads the info so the
  // 140-character cut drops other notes before it.
  if (gui?.state === FAILURE) notes.unshift(gui.why);
  if (guiMapError) notes.unshift(guiMapError);
  if (codex?.state === "unreadable" || (codexCounts || rv.connectorFallback) && codex?.state === "incomplete") return res(PENDING, say(codex.why), extra);
  if (missing.length) return res(PENDING, say(claudeHead && !claude && claudeWait || `tier ${tier}: needs ${missing.join(", ")}`), extra);
  // D374: a native head (or one whose file list was cut off) needs mac-compile at this head. ciState already
  // judges a recorded status. A missing status must still block group admission when other checks are running.
  const mac = !dataSync && needsMac({ paths, body: pr.body, listed: files.length, labels: pr.labels });
  if (mac && !(statuses ?? []).some((s) => s.context === COMPILE_CONTEXT))
    return res(PENDING, say(`waiting for mac-compile at this head${needsCompile(paths) || files.length >= FILE_LIST_LIMIT ? "" : " (Design-captures asks: re-run mac pr)"}`), extra);
  if (!dataSync && macBuild?.unreadable) return res(PENDING, say("the mac pr jobs cannot be read"), extra);
  if (built && built.status !== "completed") return res(PENDING, say("waiting for the mac build and tests at this head"), { ...extra, checksInProgress: true });
  if (mac && built && !macBuildMatchesBase(built, macComparison(pr, macBase)))
    return res(PENDING, say("waiting for a mac pr build against the current comparison base; re-run mac pr"), extra);
  if (deckLightChanged(paths) && !deckLightProof(macBuild ?? {}, { number: pr.number, head, repo: pr.head.repo?.full_name },
      macComparison(pr, macBase)))
    return res(PENDING, say("waiting for hosted Deck light v1 package tests at this head and comparison; re-run mac pr"), extra);
  // A success posted by a "mac pr" run is its early one: without that run's build-and-test job it proves nothing yet.
  const early = (s) => s.context === COMPILE_CONTEXT && (s.macPr || runs.some((r) =>
    String(r.path ?? "").split("@")[0] === MAC_PR_WORKFLOW && String(s.target_url ?? "").endsWith(`/actions/runs/${r.id}`)));
  if (!dataSync && !built && (statuses ?? []).some(early))
    return res(PENDING, say("waiting for the mac build-and-test job of this pull request and head"), { ...extra, checksInProgress: true });
  // The list is whole: evaluate.mjs reads a comparison past GitHub's cap from git, so a proof file cannot hide behind it.
  if (mac && paths.some((p) => MAC_PROOF_FILES.test(p)) && !appApprovedImportant(reviews, head))
    return res(PENDING, say("mac proof files changed: needs the reviewer App's approval of this head (important)"), extra);
  // D489 R11: a report for another base than the current merge ref's waits for a U11 re-run.
  if (vis?.state === PENDING) return res(PENDING, say(vis.why), extra);
  if (ci.state === PENDING) return res(PENDING, say(ci.why), { ...extra, checksInProgress: ci.checksInProgress });
  return res(SUCCESS, say(`tier ${tier}: gates pass${chain.length ? ` (carried ${chain.length})` : ""}`), extra);
}

// ---- One merge-group commit ----
// steps: one per PR in the group, base first: {pr, prResult, mergeProof: {ok, why}}.
// queueRuns/queueStatuses: CI on the group commit itself; repo: the repository whose queue runs count.
// queueCheckRuns: the group commit's check runs (GET /commits/{sha}/check-runs). A workflow run is only as current as
// the run list read, and a reusable-workflow job (desktop.yml's GUI leg, "native (macos-latest) / native (macos-latest)")
// can still be queued on the single GUI Mac while the list says otherwise (2026-11-15 incident: #803 and others merged
// with that job queued). So every check run of a counted queue run must also be completed and green; it is read
// per job, not through the run. Fail closed: failed, cancelled or timed-out jobs fail the group; unfinished ones keep
// it pending. Timeouts never count time spent waiting for a runner against a job's running time (2026-12-03: #1457 and #1392
// were failed after 85 min while hosted macOS jobs were still queued): a job that has RUNNING past GROUP_WAIT_MS (85 min by
// default, from the job's own started_at) fails the group, and a job that has been QUEUED past QUEUED_WAIT_MS (170 min) fails
// it too, so a job that never gets a runner still ends in bounded time. The status text names the rule that fired.
// Note: the timeout is only checked when the gate is evaluated (any workflow_run completion or dispatch); a group
// with no further event is dropped by the queue's own check_response_timeout (follow-up #989).
// A workflow_run of desktop completing re-evaluates the group (merge-gates.yml), so no polling is needed.
// Coupling: the repository ruleset's merge-queue check_response_timeout is 180 min; GitHub drops a group after that, so
// the queued cap (170 min) must stay below it or the gate's timeout never fires. Override with env GROUP_WAIT_MINUTES
// (running cap) and QUEUED_WAIT_MINUTES (queued cap).
export const GROUP_WAIT_MS = (Number(process.env.GROUP_WAIT_MINUTES) > 0 ? Number(process.env.GROUP_WAIT_MINUTES) : 85) * 60 * 1000;
export const QUEUED_WAIT_MS = (Number(process.env.QUEUED_WAIT_MINUTES) > 0 ? Number(process.env.QUEUED_WAIT_MINUTES) : 170) * 60 * 1000;
const mins = (ms) => Math.round(ms / 60000);
// The first timeout rule that fired for the unfinished jobs of one queue commit, or null. Running time is measured from
// each job's own started_at; a queued job (GitHub sets its started_at to the time it was queued) is only held to the queued cap.
// skip: job ids (= check-run ids) that never time a group out (D587 train legs).
export function groupTimeout(queueRuns, queueCheckRuns, repo = REPO, now = Date.now(), jobs = [], skip = new Set()) {
  const counted = latestRuns(queueRuns, queueRunScope(repo));
  const suites = new Map(counted.map((r) => [r.check_suite_id, r]).filter(([id]) => id != null));
  const covered = new Set(); // runs with any per-job evidence: their own jobs decide, never the workflow's age
  const t = (x) => Date.parse(x);
  const fired = [];
  const judge = (name, status, since, id) => {
    if (skip.has(id)) return;
    if (!Number.isFinite(since)) return; // an unknown job start is never replaced by the workflow's time
    if (status === "in_progress") { if (now - since > GROUP_WAIT_MS) fired.push(`running cap: ${name} running ${mins(now - since)} min (cap ${mins(GROUP_WAIT_MS)} min)`); }
    else if (now - since > QUEUED_WAIT_MS) fired.push(`queued cap: ${name} queued ${mins(now - since)} min without a runner (cap ${mins(QUEUED_WAIT_MS)} min)`);
  };
  // AUD-05: the Jobs API is read after the Checks API and its record of a job (check run id = job id) is the fresher one. A job the Checks
  // snapshot still shows queued can already be running (or done) in the Jobs record: the job's own, newer status and timestamp decide.
  const freshJob = new Map();
  for (const r of counted) for (const j of [...(r.jobs ?? []), ...jobs.filter((x) => x.run_id === r.id)]) if (j && typeof j === "object" && j.id != null) freshJob.set(j.id, j);
  const seenJobs = new Set();
  const jobSince = (j) => t(j.status === "in_progress" ? j.started_at : (j.created_at ?? j.started_at));
  for (const c of queueCheckRuns) {
    const run = suites.get(c.check_suite?.id);
    if (!run) continue;
    const j = freshJob.get(c.id);
    // A completed rerun shares its suite with previous attempts. Only its Jobs response can identify its checks.
    if (!j && run.run_attempt > 1 && run.status === "completed") continue;
    covered.add(run);
    if (j) { seenJobs.add(j.id); if (j.status !== "completed") judge(j.name ?? c.name, j.status, jobSince(j), j.id); continue; }
    if (c.status !== "completed") judge(c.name, c.status, t(c.started_at), c.id);
  }
  // The Jobs API is read after the Checks API, so it may show a job the checks snapshot does not have yet (a job queued
  // after its upstream finished): it counts too, from its own created_at.
  for (const r of counted) for (const j of [...(r.jobs ?? []), ...jobs.filter((x) => x.run_id === r.id)]) {
    if (seenJobs.has(j.id ?? j)) continue;
    seenJobs.add(j.id ?? j);
    covered.add(r);
    if (j.status !== "completed") judge(j.name, j.status, jobSince(j), j.id);
  }
  for (const r of counted) {
    // A run with no job evidence at all: only one that never started can be timed (queued cap from its creation); a started
    // run without job records has no job start to measure, so it is not timed here.
    if (r.status === "completed" || r.status === "in_progress" || covered.has(r)) continue;
    const since = t(r.created_at);
    if (Number.isFinite(since) && now - since > QUEUED_WAIT_MS) fired.push(`queued cap: run ${r.name} queued ${mins(now - since)} min (cap ${mins(QUEUED_WAIT_MS)} min)`);
  }
  return fired.length ? fired.join("; ") : null;
}
const OK_CHECK = new Set(["success", "skipped", "neutral"]);
// D314: with hosted = true, the check runs of hosted macOS legs (hosted.mjs; check-run id = job id) are skipped.
// D587 WP1: with train = true, the check runs of the train legs (queue-mac.mjs) are skipped instead.
export function queueCheckState(queueRuns, queueCheckRuns, repo = REPO, { hosted = false, train = false, completedOnly = false, now = Date.now() } = {}) {
  const counted = latestRuns(queueRuns, queueRunScope(repo));
  // Active attempts must not inherit failure from an earlier attempt in the same suite.
  const suites = new Map();
  const failed = [], waiting = [], unreadable = [];
  for (const r of counted) {
    const jobsRead = Array.isArray(r.jobs);
    const rerun = r.run_attempt > 1;
    // Without current IDs, the shared suite cannot identify checks belonging to this attempt.
    if (!jobsRead && (r.jobsUnreadable || rerun && r.status === "completed")) {
      unreadable.push(r.name ?? r.path);
      continue;
    }
    if (r.check_suite_id == null || rerun && !jobsRead ||
        completedOnly && (r.status !== "completed" || r.hostedCapacityOnly || (train || hosted) && !jobsRead)) continue;
    // Families of one shared run share its suite: each brings only its own checks.
    const ids = rerun || r.sharedRun ? new Set(r.jobs.map((job) => job.id)) : null;
    const previous = suites.get(r.check_suite_id);
    // Several reusable families can share one real workflow run and check suite.
    suites.set(r.check_suite_id, ids && previous ? new Set([...previous, ...ids]) : previous === null ? null : ids);
  }
  const skip = train ? trainJobIds(counted) : hosted ? hostedJobIds(counted) : new Set();
  for (const c of queueCheckRuns) {
    const jobs = suites.get(c.check_suite?.id);
    if (jobs === undefined || jobs !== null && !jobs.has(c.id) || skip.has(c.id)) continue;
    if (c.status !== "completed") waiting.push(c.name);
    else if (!OK_CHECK.has(c.conclusion)) failed.push(`${c.name} ${c.conclusion}`);
  }
  if (failed.length) return { state: FAILURE, why: `failed: ${failed.join(", ")}` };
  if (unreadable.length) return { state: PENDING, why: `jobs not read: ${unreadable.join(", ")}` };
  if (waiting.length) return { state: PENDING, why: `jobs not finished: ${waiting.join(", ")}` };
  return { state: SUCCESS, why: "jobs green" };
}

// The GUI leg of desktop.yml's queue run, read from its jobs (GET /actions/runs/{id}/jobs). A skipped GUI job is
// ok only when queue-scope's "GUI share not needed" step succeeded (desktop.yml's design decision), or (D488) when
// gui-defer's "GUI covered by a later group" step succeeded AND guiCoverState verifies the covering run itself
// (`cover`, read by evaluate.mjs; the step's claim alone never passes). Otherwise the leg must have actually run:
// one pool green (native, or native-hosted + native-owner-gui). A skip for any other reason, or no GUI job at all,
// fails closed. null jobs = not read: no check.
export const GUI_NOT_NEEDED_STEP = "GUI share not needed";
export function guiLegState(jobs, { cover = null, groupSha = null, runId = null, repo = REPO } = {}) {
  if (jobs == null) return { state: SUCCESS, why: "GUI leg not read" };
  if (jobs.some((j) => j.name === "queue-scope" && (j.steps ?? []).some((s) => s.name === GUI_NOT_NEEDED_STEP && s.conclusion === "success"))) return { state: SUCCESS, why: "GUI share not needed" };
  // A recorded deferral stands in for native-owner-gui only; the hosted half must still be green.
  const leg = guiPoolState(jobs, { ownerSkipped: ownerLegDeferred(jobs) });
  if (!leg.missing) return leg;
  if (jobs.some((j) => j.name === GUI_DEFER_JOB && j.conclusion === "success" && (j.steps ?? []).some((s) => s.name === GUI_COVERED_STEP && s.conclusion === "success")))
    return guiCoverState(cover, { groupSha, runId, repo });
  return { state: FAILURE, why: `${leg.why} without queue-scope saying it is not needed` };
}

// ---- Merge-queue GUI leg for the group tail only (D488, owner 2026-11-28) ----
// The queue builds up to four groups at once and every group commit contains the groups before it, but the owner
// has one GUI Mac. desktop.yml's gui-defer job (gui-defer.mjs) lets an entry that is not the tail of the building
// window wait for a later group's GUI leg instead of queueing its own. It records the covering run as a notice
// annotation titled GUI_COVER_TITLE ("run=<id> sha=<head>") and runs its "GUI covered by a later group" step.
// The gate trusts neither: guiCoverState re-reads that run and passes only when it is a desktop.yml merge_group run of
// this repository on a queue branch, other than this group's run, at a different commit whose history contains this
// group commit (cover.contains: git merge-base --is-ancestor in evaluate.mjs), with gui-scope green and a GUI leg
// that actually ran green. Anything missing or unreadable fails.
// The marker gui-defer.mjs looks for in main's rules.mjs before it defers (merge-gates.yml runs main's evaluator, so a
// group may only skip its GUI leg once main can verify the cover). Keep the line exactly; change the value only together
// with gui-defer.mjs COVER_MARKER. D524: bumped from D488-v1 because the cover now also needs the head's native-headless
// green (coverGuiState); a main without this line makes gui-defer answer own=true, so no group skips native-headless
// before main can verify its cover.
export const GUI_COVER_MARKER = "D547-v1";
export const GUI_DEFER_JOB = "gui-defer";
// Owner 2026-12-02 (gui-pool): in the merge queue native-owner-gui may be deferred when the owner
// GUI Macs started no GUI job for 30 minutes. desktop.yml's gui-owner-deferral job (and its recording step) then runs in place
// of that leg; native-hosted must still be green. The marker lets desktop.yml defer only once main's gate can verify it.
export const GUI_OWNER_DEFER_MARKER = "D530-v1";
export const GUI_OWNER_DEFER_JOB = "gui-owner-deferral";
// Historical step name is part of the gate record.
export const GUI_OWNER_DEFER_STEP = "Owner GUI leg deferred to the nightly main GUI run";
export const ownerLegDeferred = (jobs) => jobs.some((j) => j.name === GUI_OWNER_DEFER_JOB && j.conclusion === "success" && (j.steps ?? []).some((s) => s.name === GUI_OWNER_DEFER_STEP && s.conclusion === "success"));
export const GUI_COVERED_STEP = "GUI covered by a later group";
export const GUI_COVER_TITLE = "D488 GUI covered by";
export const parseCoverRecord = (msg) => {
  const m = /^run=([1-9][0-9]*) sha=([0-9a-f]{40})$/.exec(String(msg ?? ""));
  return m ? { runId: Number(m[1]), sha: m[2] } : null;
};
export const queuePrOf = (branch) => {
  const m = /^(?:refs\/heads\/)?gh-readonly-queue\/main\/pr-([1-9][0-9]*)-[0-9a-f]{40}$/.exec(String(branch ?? ""));
  return m ? Number(m[1]) : null;
};
// A run that can cover another group's GUI leg, without the containment proof (callers add it).
export function coverCandidate(run, { repo = REPO, runId = null, groupSha = null } = {}) {
  return !!run && Number.isInteger(run.id) && run.id !== Number(runId)
    && String(run.path ?? "").split("@")[0] === DESKTOP_WORKFLOW && run.event === "merge_group"
    && run.head_repository?.full_name === repo && queuePrOf(run.head_branch) != null
    && SHA.test(run.head_sha ?? "") && run.head_sha !== groupSha;
}
// D524: the deferred group skipped native-headless too, so the covering run's native-headless must also be green.
export const HEADLESS_JOB = /^native-headless \([^)$]*\) \/ native-headless \([^)$]*\)$/;
// D547: cockpit-spi-tests and app-smoke (hosted macOS legs of desktop.yml) are deferred together with native-headless.
export const DESKTOP_HOSTED_JOBS = Object.freeze(["cockpit-spi-tests", "app-smoke"]);
// The covering run's own GUI leg: gui-scope green and one pool green (a "not needed" declaration never covers).
export function coverGuiState(jobs) {
  if (!Array.isArray(jobs)) return { state: PENDING, why: "covering run's jobs not read" };
  if (!jobs.some((j) => j.name === "gui-scope" && j.conclusion === "success")) return { state: PENDING, why: "covering run has no successful gui-scope job" };
  // A covering run whose owner leg was validly deferred (recorded gui-owner-deferral, hosted half green) covers like the
  // tail's own leg does. Owner evidence remains owed for a public release.
  const ownerSkipped = ownerLegDeferred(jobs);
  const leg = guiPoolState(jobs, { ownerSkipped });
  if (leg.missing) return { state: PENDING, why: "covering run's GUI leg has not run" };
  if (leg.state !== SUCCESS) return leg;
  const H = jobs.filter((j) => HEADLESS_JOB.test(j.name));
  const bad = H.filter((j) => j.conclusion !== "success");
  if (bad.length) return { state: FAILURE, why: `covering run's ${bad.map((j) => `${j.name} ${j.conclusion}`).join(", ")}` };
  if (!H.length) return { state: PENDING, why: "covering run's native-headless has not run" };
  for (const name of DESKTOP_HOSTED_JOBS) {
    const J = jobs.filter((j) => j.name === name);
    if (J.some((j) => j.conclusion !== "success")) return { state: FAILURE, why: `covering run's ${name} ${J.map((j) => j.conclusion).join(", ")}` };
    if (!J.length) return { state: PENDING, why: `covering run's ${name} has not run` };
  }
  return leg;
}
export function guiCoverState(cover, { groupSha = null, runId = null, repo = REPO } = {}) {
  const no = (why) => ({ state: FAILURE, why: `GUI leg deferred (D488) but ${why}` });
  if (!cover?.run) return no("the covering run could not be read");
  const r = cover.run;
  if (!coverCandidate(r, { repo, runId, groupSha })) return no(`run ${r.id} is not another merge_group desktop run of ${repo}`);
  if (cover.record && (cover.record.runId !== r.id || cover.record.sha !== r.head_sha)) return no(`run ${r.id} does not match the recorded cover`);
  if (cover.contains !== true) return no(`run ${r.id}'s commit ${String(r.head_sha).slice(0, 8)} does not contain this group commit`);
  // macrev2-1467-1: the whole covering run must have succeeded, not only its listed jobs.
  if (r.status !== "completed" || r.conclusion !== "success") return no(`run ${r.id} is ${r.status === "completed" ? r.conclusion : "not finished"}`);
  const leg = coverGuiState(cover.jobs);
  if (leg.state !== SUCCESS) return no(`run ${r.id}: ${leg.why}`);
  return { state: SUCCESS, why: `GUI leg covered by #${queuePrOf(r.head_branch)} merge_group run ${r.id}` };
}

// The GUI leg jobs of one desktop run: one pool green (native, or native-hosted + native-owner-gui), none failed.
export function guiPoolState(jobs, { ownerSkipped = false } = {}) {
  // Only the actual GUI leg jobs count (names from a real merge-group run: the reusable workflow's job named after the
  // task, "<caller> (os) / <task> (os)"). Its other child jobs (probe, sequences, transport, u11-native, ...) are skipped
  // by design and ignored, and so is a whole job skipped before it expanded (its name keeps "${{ matrix.os }}").
  const A = jobs.filter((j) => /^native \(([^)$]*)\) \/ native \(\1\)$/.test(j.name));
  const H = jobs.filter((j) => /^native-hosted \([^)$]*\) \/ native-hosted-gui \([^)$]*\)$/.test(j.name));
  const O = jobs.filter((j) => /^native-owner-gui \([^)$]*\) \/ native-owner-gui \([^)$]*\)$/.test(j.name));
  const leg = [...A, ...H, ...O];
  if (leg.some((j) => j.conclusion !== "success")) return { state: FAILURE, why: `GUI leg ${leg.filter((j) => j.conclusion !== "success").map((j) => `${j.name} ${j.conclusion}`).join(", ")}` };
  if (A.length || (H.length && (O.length || ownerSkipped))) return { state: SUCCESS, why: "GUI leg green" };
  return { state: FAILURE, why: "GUI leg skipped or missing", missing: true };
}

// ---- PR GUI leg (D481, owner 2026-11-27; no longer required, D547 2026-12-03) ----
// D547: native GUI test classes run only in the merge queue (group tail, D488). evaluatePr no longer requires a PR GUI run; a
// failed one is shown as an info note. The manual run below (label needs-pr-gui) and prGuiState stay for that report.
// Formerly: a ready PR whose changed paths map to at least one class of the GUI test map (gui-map.mjs) needed a successful PR GUI run
// at its exact head before this gate passed: a desktop.yml workflow_dispatch of the PR's own head branch with pr=<n> and
// sha=<head>, titled "desktop PR GUI #<n> @ <head>" (desktop.yml run-name; the runs API carries no inputs, so the title
// binds the run to the head, as mac-compile.yml's title does). It runs only the mapped classes, through the pinned
// trusted-mac.yml (`gui_classes`). PRs with no mapped class are unaffected; the merge queue still runs the whole share.
export const DESKTOP_WORKFLOW = ".github/workflows/desktop.yml";
export const PR_GUI_TITLE = /^desktop PR GUI #([1-9][0-9]*) @ ([0-9a-f]{40})$/;
export const isPrGuiRun = (r) => String(r?.path ?? "").split("@")[0] === DESKTOP_WORKFLOW && r?.event === "workflow_dispatch"
  && PR_GUI_TITLE.test(r?.display_title ?? "");

// The PR GUI runs that count for this PR head: the title names this PR and head, GitHub ran it at that very commit on the
// PR's own branch in this repository, and the trusted account dispatched it (trusted-mac.yml admits the owner's GUI Macs
// only for that actor anyway).
export function prGuiRunScope(pr) {
  const repo = pr.base.repo.full_name;
  return (r) => {
    const m = PR_GUI_TITLE.exec(r?.display_title ?? "");
    return isPrGuiRun(r) && !!m && Number(m[1]) === pr.number && m[2] === pr.head.sha && r.head_sha === pr.head.sha
      && r.head_repository?.full_name === repo && r.head_branch === pr.head.ref && isTrusted(r.actor) && isTrusted(r.triggering_actor);
  };
}

export const requiredGuiClasses = (paths, maps, { truncated = false } = {}) => (maps?.length ? mappedClasses(paths, maps, { truncated }) : []);

// classes: the required "<package>:<Class>" list. The newest bound run decides, whatever its state (a newer queued or
// running one holds the PR even after an older green one; merge-gates.yml re-evaluates when it is requested). Its jobs
// (run.jobs, read by evaluate.mjs) must show gui-scope green and a GUI leg that actually ran green: a run whose GUI jobs
// were skipped found no class to run, which disagrees with this gate's map, and fails closed. Then the two gui-scope
// records (run.guiRecord / run.guiAbsent, gui-map.mjs RECORD_TITLE / ABSENT_TITLE, read by evaluate.mjs):
// - a required class the run found undeclared at the head: PENDING "merge main first" (it cannot run at this head);
// - the record must cover every required class: a plain list must contain them; "all@<hash>" must equal setHash of
//   this gate's full set (full: every class of its maps); "sha256:<hash>:<n>" must equal setHash and the size of the
//   required set itself. Anything else (no record, a smaller or other set, the map changed since) waits for a re-run.
// The gate's maps are main's plus the head's (evaluate.mjs), the same union the run selects with, so the hashes agree.
// The ownerGui class list of a native-test-partition manifest, or null when every GUI class must count as owner-leg work:
// with the hosted GUI leg disabled (hostedGuiLeg, in manifests older than #3053) the owner leg runs the whole GUI share.
export function ownerGuiList(manifest) {
  if (manifest?.hostedGuiLeg === "disabled") return null;
  return Object.values(manifest?.packages ?? {}).flatMap((p) => p?.ownerGui ?? []);
}

export function prGuiState(runs, pr, classes, full = classes, ownerGui = null) {
  const names = bareNames(classes);
  const list = names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", ");
  const r = runs.filter(prGuiRunScope(pr)).sort((a, b) => b.id - a.id)[0];
  if (!r) return { state: PENDING, why: `waiting for PR GUI run (classes: ${list})` };
  if (r.status !== "completed") return { state: PENDING, why: `PR GUI run in progress (classes: ${list})` };
  if (r.conclusion !== "success") return { state: FAILURE, why: `PR GUI run ${r.conclusion} (classes: ${list}); fix or re-dispatch` };
  if (!Array.isArray(r.jobs)) return { state: PENDING, why: `PR GUI run jobs not read (classes: ${list})` };
  if (!r.jobs.some((j) => j.name === "gui-scope" && j.conclusion === "success")) return { state: FAILURE, why: "PR GUI run has no successful gui-scope job" };
  const short = (l) => (l.length > 3 ? `${l.slice(0, 3).join(", ")} +${l.length - 3}` : l.join(", "));
  const rec = r.guiRecord == null ? null : parseRecord(r.guiRecord);
  const abs = r.guiAbsent == null ? null : parseAbsent(r.guiAbsent);
  if (!rec || !abs) return { state: PENDING, why: `re-run needed: PR GUI run recorded no class set (classes: ${list})` };
  if (abs.many) return { state: PENDING, why: `merge main first: ${abs.many} mapped classes do not exist at this head` };
  const gone = bareNames(classes.filter((c) => abs.list.includes(c)));
  if (gone.length) return { state: PENDING, why: `merge main first: class ${short(gone)} does not exist at this head` };
  // Owner 2026-12-02 (gui-pool): a hosted run skips native-owner-gui when its recorded classes include no ownerGui class
  // of main's native-test-partition.json; unknown ownerGui or a hashed record keeps the pair required.
  const ownerSkipped = Array.isArray(ownerGui) && !!rec.list && !bareNames(rec.list).some((c) => ownerGui.includes(c));
  const leg = guiPoolState(r.jobs, { ownerSkipped });
  if (leg.state !== SUCCESS) return { state: FAILURE, why: leg.missing ? `PR GUI run ran no GUI leg, but the map needs classes: ${list}` : `PR GUI run: ${leg.why} (classes: ${list})` };
  if (rec.list) {
    const missing = bareNames(classes.filter((c) => !rec.list.includes(c)));
    if (missing.length) return { state: PENDING, why: `re-run needed: PR GUI run did not cover ${short(missing)}` };
  } else if (rec.all ? rec.all !== setHash(full) : rec.hash !== setHash(classes) || rec.count !== new Set(classes).size) {
    return { state: PENDING, why: `re-run needed: PR GUI run's hashed class set is not the gate's (classes: ${list})` };
  }
  return { state: SUCCESS, why: `PR GUI run green (classes: ${list})` };
}

// One queue commit's own CI: its merge_group runs, their jobs (check runs) and its GUI leg, with the group wait timeout.
// ---- Merge-queue macOS legs for the last entry that needs them only (D547, owner 2026-12-03; D488 for the GUI leg) ----
// The workflows in MAC_TAIL_WORKFLOWS call the reusable mac-tail.yml (job "mac-tail / defer", mac-tail.mjs) before their macOS
// jobs. An entry whose own diff touches the workflow's watched paths runs its macOS legs only when no later queue entry
// that touches them is left to run them; otherwise it waits (bounded) for a later merge_group run of the same workflow
// whose commit contains this group commit and whose macOS legs ran green, and records the step MAC_COVERED_STEP. The gate
// never takes that claim alone: macCoverState re-verifies the covering run (evaluate.mjs readMacCover reads it).
// MAC_COVER_MARKER is the exact line main's rules.mjs must carry before any group defers (mac-tail.mjs mainSupportsMacCover).
export const MAC_COVER_MARKER = "D547-mac-v1";
export const MAC_TAIL_JOB = "mac-tail / defer";
export const MAC_RAN_STEP = "macOS legs run in this group";
export const MAC_COVERED_STEP = "macOS legs covered by a later group";
export const MAC_TAIL_WORKFLOWS = Object.freeze([
  ".github/workflows/ci.yml", ".github/workflows/repo-checks.yml", ".github/workflows/dock-host-port.yml",
  ".github/workflows/macos-distribution.yml", ".github/workflows/official-dock.yml", ".github/workflows/u10-candidate.yml",
  ".github/workflows/u11-native.yml", ".github/workflows/u14-engine-drive.yml", ".github/workflows/u14-macos.yml",
  ".github/workflows/u4-swift-wire.yml", ".github/workflows/u4b-engine-client.yml", ".github/workflows/u6-engine-store-core.yml",
  ".github/workflows/u7-credential-agent.yml", ".github/workflows/u7-helper-producer.yml",
  ".github/workflows/verification-pointer-helper.yml",
]);
const macStep = (jobs, step) => (Array.isArray(jobs) ? jobs : []).some((j) => j.name === MAC_TAIL_JOB && j.conclusion === "success"
  && (j.steps ?? []).some((s) => s.name === step && s.conclusion === "success"));
export const macCovered = (jobs) => macStep(jobs, MAC_COVERED_STEP);
export const macRan = (jobs) => macStep(jobs, MAC_RAN_STEP);
// A run that can cover another group's macOS legs of `workflow`, without the containment proof (callers add it).
export function macCoverCandidate(run, { workflow, repo = REPO, runId = null, groupSha = null } = {}) {
  return !!run && Number.isInteger(run.id) && run.id !== Number(runId)
    && String(run.path ?? "").split("@")[0] === workflow && run.event === "merge_group"
    && run.head_repository?.full_name === repo && queuePrOf(run.head_branch) != null
    && SHA.test(run.head_sha ?? "") && run.head_sha !== groupSha;
}
// macrev2-1467-4: the macOS jobs a run of each MAC_TAIL_WORKFLOWS workflow must have actually run (display names as the jobs API
// reports them). The defer job's step only records that the legs were selected; a skipped or missing leg is no cover.
export const MAC_LEG_JOBS = Object.freeze({
  ...Object.fromEntries(HOSTED_MAC_LEGS.map((l) => [l.workflow, []])),
  ".github/workflows/u4b-engine-client.yml": [],
  ".github/workflows/u6-engine-store-core.yml": [],
});
for (const l of HOSTED_MAC_LEGS) MAC_LEG_JOBS[l.workflow].push(l.name);
MAC_LEG_JOBS[".github/workflows/u4b-engine-client.yml"].push(/^transport \/ transport(?: \(macos-15\))?$/);
MAC_LEG_JOBS[".github/workflows/u6-engine-store-core.yml"].push(/^sequences \/ sequences(?: \(macos-15\))?$/);
// The covering run's own state: completed green, its macOS legs actually run and green (a "covered" or "not needed" run never
// covers, and neither does a marker without the jobs it announced).
export function macCoverRunState(run, jobs, workflow = String(run?.path ?? "").split("@")[0]) {
  if (!run || run.status !== "completed") return { state: PENDING, why: "covering run has not finished" };
  if (run.conclusion !== "success") return { state: FAILURE, why: `covering run ${run.id} ${run.conclusion}` };
  if (!macRan(jobs)) return { state: FAILURE, why: `covering run ${run.id} did not run its macOS legs` };
  const legs = MAC_LEG_JOBS[workflow];
  if (!legs?.length) return { state: FAILURE, why: `no macOS leg is known for ${workflow}` };
  for (const re of legs) {
    const J = (jobs ?? []).filter((j) => re.test(j.name));
    if (!J.length) return { state: FAILURE, why: `covering run ${run.id} has no job matching ${re}` };
    const bad = J.filter((j) => j.conclusion !== "success");
    if (bad.length) return { state: FAILURE, why: `covering run ${run.id}: ${bad.map((j) => `${j.name} ${j.conclusion}`).join(", ")}` };
  }
  return { state: SUCCESS, why: "covering run green" };
}
export function macCoverState(cover, { workflow, groupSha = null, runId = null, repo = REPO } = {}) {
  const no = (why) => ({ state: FAILURE, why: `macOS legs of ${workflow} deferred (D547) but ${why}` });
  if (!cover?.run) return no("no covering run could be found");
  const r = cover.run;
  if (!macCoverCandidate(r, { workflow, repo, runId, groupSha })) return no(`run ${r.id} is not another merge_group run of ${workflow}`);
  if (cover.contains !== true) return no(`run ${r.id}'s commit ${String(r.head_sha).slice(0, 8)} does not contain this group commit`);
  const s = macCoverRunState(r, cover.jobs, workflow);
  if (s.state !== SUCCESS) return no(`run ${r.id}: ${s.why}`);
  return { state: SUCCESS, why: `macOS legs of ${workflow} covered by #${queuePrOf(r.head_branch)} merge_group run ${r.id}` };
}
export function verifiedMacCover(groupSha, repo) {
  return (jobs, run) => macCovered(jobs)
    && macCoverState(run.macCover, { workflow: run.path, groupSha, runId: run.id, repo }).state === SUCCESS;
}

// Every deferred run of one queue commit must have a verified cover (run.macCover, read by evaluate.mjs).
export function macCoversState(queueRuns, { groupSha = null, repo = REPO } = {}) {
  for (const r of latestRuns(queueRuns, queueRunScope(repo))) {
    const workflow = String(r.path ?? "").split("@")[0];
    if (!MAC_TAIL_WORKFLOWS.includes(workflow)) continue;
    if (r.jobsUnreadable && !Array.isArray(r.jobs)) return { state: PENDING, why: `${r.name}: jobs not read` };
    if (!macCovered(r.jobs)) continue;
    const s = macCoverState(r.macCover, { workflow, groupSha, runId: r.id, repo });
    if (s.state !== SUCCESS) return s;
  }
  return { state: SUCCESS, why: "macOS covers verified" };
}

// D508 (supersedes D314 for groups): hosted macOS legs run in the queue and gate it, so nothing is post-merge only.
// PRs still set them aside (hosted legs never start on a pull request).
// D587 WP1 (queue-mac.mjs): queueMac = "train" (repository variable QUEUE_MAC_MODE) defers the full macOS and GUI legs:
// with macExempt (no PR of the group changes a workflow) each run is judged by its jobs with the train legs set aside, those
// legs never time the group out, and no GUI leg or macOS cover is read or judged. Without macExempt every job that ran is
// judged (hosted.mjs rule 3). The hosted native smoke remains required in both modes when in scope. Every Linux job, commit
// status, the required-workflow list and both timeouts stay as before. In legacy mode a commit built in train mode fails.
export function queueCommitState({ queueRuns, queueStatuses = [], queueCheckRuns = [], desktopJobs = null, guiCover = null, groupSha = null, desktopRunId = null, repo = REPO, now = Date.now(), queueMac = "legacy", macExempt = false }) {
  const hosted = false;
  const trainMode = queueMac === TRAIN;
  const train = trainMode && macExempt === true;
  const familyRuns = queueFamilyRuns(latestRuns(queueRuns, queueRunScope(repo)));
  if (familyRuns.problem) return { state: FAILURE, why: `shared queue scope: ${familyRuns.problem}` };
  if (familyRuns.runs.some((r) => r.sharedFamily)) {
    queueRuns = familyRuns.runs;
    const desktop = queueRuns.find((r) => r.path === DESKTOP_WORKFLOW);
    desktopJobs = desktop?.jobs ?? null;
    desktopRunId = desktop?.id ?? null;
  }
  const selected = latestRuns(queueRuns, queueRunScope(repo));
  const shared = sharedQueueScope(selected, groupSha);
  const sharedScope = shared?.state === SUCCESS ? shared.decisions : null;
  let ci = ciState(queueRuns, queueStatuses, { required: QUEUE_WORKFLOWS, scope: queueRunScope(repo), hosted, train, sharedScope, now });
  if (shared && shared.state !== SUCCESS && ci.state !== FAILURE) ci = shared;
  // Every actual group has a SHA. Legacy callers without one retain their whole-run
  // contract; an exact group requires readable family scope and job evidence in both modes.
  if (ci.state === SUCCESS && (sharedScope || (!train && groupSha))) {
    const evidence = queueRequiredEvidence(selected, sharedScope, {
      train: trainMode, hasMacCover: trainMode ? verifiedMacCover(groupSha, repo) : macCovered,
    });
    if (evidence.unexpected.length) ci = { state: FAILURE, why: evidence.unexpected.join(", ") };
    else if (evidence.missing.length) ci = { state: PENDING, why: evidence.missing.join(", ") };
  }
  if (ci.state !== FAILURE) {
    const checks = queueCheckState(queueRuns, queueCheckRuns, repo, { hosted, train, completedOnly: ci.state === PENDING, now });
    if (ci.state === SUCCESS || checks.state === FAILURE) ci = checks;
  }
  if (!train && ci.state === SUCCESS && Array.isArray(desktopJobs)) {
    const smoke = nativeSmokeEvidence(desktopJobs, sharedScope);
    if (smoke?.unexpected.length) ci = { state: FAILURE, why: smoke.unexpected.join(", ") };
    else if (smoke?.missing.length) ci = { state: PENDING, why: smoke.missing.join(", ") };
  }
  if (!trainMode) {
    // Any producer of this commit that ran in train mode (desktop's marker step, or a mac-tail skipped by the train guard) means its
    // macOS legs never ran here: after a rollback the commit needs fresh legacy evidence (macrevb-1541-2).
    const trainBuilt = [...((sharedScope?.get(".github/workflows/desktop.yml:train") || builtInTrainMode(desktopJobs)) ? [`desktop ("${TRAIN_MARKER_STEP}")`] : []), ...trainBuiltRuns(latestRuns(queueRuns, queueRunScope(repo)))];
    if (ci.state !== FAILURE && trainBuilt.length)
      ci = { state: FAILURE, why: `built without macOS legs in train mode (${trainBuilt.join(", ")}) but QUEUE_MAC_MODE is legacy now: needs a fresh group` };
    if (ci.state === SUCCESS && sharedScope?.get(".github/workflows/desktop.yml:gui") !== false) ci = guiLegState(desktopJobs, { cover: guiCover, groupSha, runId: desktopRunId, repo });
    if (ci.state === SUCCESS) ci = macCoversState(queueRuns, { groupSha, repo });
  }
  if (ci.state === PENDING) {
    const skip = train ? trainJobIds(latestRuns(queueRuns, queueRunScope(repo))) : new Set();
    const fired = groupTimeout(queueRuns, queueCheckRuns, repo, now, (desktopJobs ?? []).filter((j) => !skip.has(j?.id)), skip);
    if (fired) return { state: FAILURE, why: `timed out (${fired}); ${ci.why}` };
    // a required workflow that never started at all: bounded by the queued cap from the group's first run
    const starts = queueRuns.filter(queueRunScope(repo)).map((r) => Date.parse(r.created_at)).filter(Number.isFinite);
    if (/^waiting for .* to start$/.test(ci.why) && starts.length && now - Math.min(...starts) > QUEUED_WAIT_MS) return { state: FAILURE, why: `timed out (queued cap: ${ci.why} for ${mins(now - Math.min(...starts))} min, cap ${mins(QUEUED_WAIT_MS)} min)` };
  }
  return ci;
}

// With ALLGREEN, earlier commits have their own required checks. Their own
// visual evidence still matters because this commit's diff uses its immediate
// queue base, which may already contain an earlier entry's visual change.
// The native Linux checks are required on each group SHA. In train mode the
// desktop native smoke is the only pre-merge Mac job; its scope and job evidence
// still come from the exact group, along with the shared run's required results.
export function queueNativeSmoke({ queueRuns, queueStatuses, groupSha, repo = REPO, now = Date.now() }) {
  const status = ciState([], queueStatuses, { required: [] });
  if (status.state === FAILURE) return status;
  const selected = latestRuns(queueRuns, queueRunScope(repo), { keepCancelled: true });
  const layout = queueSmokeLayout(selected, groupSha, now);
  if (layout.state !== SUCCESS) return layout;
  const evidence = queueRequiredEvidence(layout.runs, layout.decisions, { train: true, exactJobs: true, hasMacCover: verifiedMacCover(groupSha, repo) });
  const shared = layout.runs.find((run) => run.path === ANCHOR_WORKFLOW && run.sharedRun);
  if (shared) {
    for (const name of Object.values(resultNames)) {
      const jobs = shared.jobs.filter((job) => job.name === name);
      if (jobs.length > 1) evidence.unexpected.push(`multiple ${name} jobs`);
      else if (!jobs.length || jobs[0].status !== "completed") evidence.missing.push(`waiting for ${name}`);
      else if (jobs[0].conclusion !== "success") evidence.unexpected.push(`${name} must succeed`);
    }
  }
  if (evidence.unexpected.length) return { state: FAILURE, why: evidence.unexpected.join(", ") };
  if (layout.smokeRetry) return layout.smokeRetry;
  const desktop = layout.runs.find((run) => run.path === DESKTOP_WORKFLOW);
  const jobs = desktop.jobs.filter((job) => job.name === "queue-scope" || job.name === "native-smoke");
  const timeout = groupTimeout([{ ...desktop, jobs }], [], repo, now);
  if (timeout) return { state: FAILURE, why: `timed out (${timeout})` };
  if (evidence.missing.length) return { state: PENDING, why: evidence.missing.join(", ") };
  return status;
}

export function evaluateGroup({ steps, queueRuns, queueStatuses = [], queueCheckRuns = [], desktopJobs = null, guiCover = null, groupSha = null, desktopRunId = null, repo = REPO, now = Date.now(), visual = null, members = [], queueMac = "legacy", mac = null, producer = null }) {
  if (!steps.length) return { state: FAILURE, why: "no PR found in the merge group" };
  const macExempt = steps.every((s) => s.prResult?.hostedExempt === true);
  let pendingPr;
  let pendingAdmission;
  for (const s of steps) {
    const n = `#${s.pr}`;
    if (!s.mergeProof.ok) {
      const why = `${n}: ${s.mergeProof.why}`;
      if (!s.mergeProof.unreadable) return { state: FAILURE, why };
      pendingPr ??= { state: PENDING, why };
    }
    if (s.prResult.state === SUCCESS) continue;
    const why = `${n}: ${s.prResult.why}`;
    if (s.prResult.state !== PENDING || !(s.prResult.checksInProgress || s.prResult.carryUnreadable || s.prResult.admissionPending)) return { state: FAILURE, why };
    if (s.prResult.admissionPending) pendingAdmission ??= { state: PENDING, why };
    pendingPr ??= { state: PENDING, why };
  }
  if (pendingAdmission) return pendingAdmission;
  const order = stackOrder(steps);
  if (order) return order;
  const decls = (upto) => steps.slice(0, upto + 1).map((s) => ({ decl: s.prResult.visual }));
  const memberState = (m, i) => {
    const at = steps.findIndex((s) => s.sha && s.sha === m.sha);
    const upto = decls(at >= 0 ? at : i);
    const judged = visualState(m.visual ?? null, bindGroup(m.sha ?? null, upto));
    const vis = upto.some((d) => d.decl?.strict) ? judged : reportOnlyVisual(judged);
    return vis?.state === FAILURE ? { state: FAILURE, why: vis.why } : { state: SUCCESS };
  };
  const own = { queueRuns, queueStatuses, queueCheckRuns, desktopJobs, guiCover, groupSha, desktopRunId, repo, now, queueMac, macExempt };
  const legs = [
    ...(producer ? [{ name: "group", ...producer }] : []),
    { name: "group", ...(mac ?? queueCommitState(own)) },
    ...members.map((m, i) => ({ name: `group member #${m.pr}`, ...memberState(m, i) })),
  ];
  const ci = legs.find((l) => l.state === FAILURE) ?? legs.find((l) => l.state !== SUCCESS);
  if (ci?.state === FAILURE) return { state: FAILURE, why: `${ci.name} ${ci.why}`,
    ...(ci.confirmAttempts && { confirmAttempts: true }) };
  if (ci) return pendingPr ?? { state: PENDING, why: `${ci.name} ${ci.why}` };
  // D489: the group commit's visual diff against the queue base may change only the areas its PRs declare (union), unless
  // one of them carries a trusted VISUAL-ACCEPT at its head.
  // The report must name this group commit and the run's merge_group.base_sha (visual.mjs bindGroup).
  // D681: report-only unless a PR of the group is a content/skin split (its decl.strict).
  const judged = visualState(visual, bindGroup(groupSha, steps.map((s) => ({ decl: s.prResult.visual }))));
  const vis = steps.some((s) => s.prResult.visual?.strict) ? judged : reportOnlyVisual(judged);
  if (vis?.state === FAILURE) return { state: FAILURE, why: `group ${vis.why}` };
  return pendingPr ?? { state: SUCCESS, why: `group of ${steps.length}: gates pass` };
}

// macrevb-1445-2: evaluations of one queue commit can overlap. Each workflow_run event has its own concurrency key (the
// run's head sha), and an entry's completion re-evaluates the heads stacked on it (evaluate.mjs fromRun), so a head can be
// evaluated by its own event and by an earlier entry's event at once. Commit-status writes are last-writer-wins: a writer
// that read the entry as pending could land its write after a fresher writer's success and leave the head pending with
// no event left to fix it. So every writer reads the evidence again after its own write and writes again while the state
// changed. Whichever write lands last, its writer's next read starts after it, so after every other writer's write and the
// read behind it, and sees evidence at least as new; a stale write is then corrected by that writer itself.
// evaluate() -> { state, ... } or null (nothing to post: skipped); write(result) posts it. Returns the last written result.
export const SETTLE_ROUNDS = 3;
export async function postSettled(evaluate, write, rounds = SETTLE_ROUNDS) {
  let last = await evaluate();
  if (!last) return null;
  await write(last);
  for (let i = 0; i < rounds; i++) {
    const again = await evaluate();
    if (!again || again.state === last.state) return last;
    await write(again);
    last = again;
  }
  return last;
}

export function description(text) {
  return text.length <= 140 ? text : text.slice(0, 139) + "…";
}
