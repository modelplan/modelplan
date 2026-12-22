// SPDX-License-Identifier: MIT
// Scope planning. The existing train evaluator remains the sole publisher of green.
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { client } from '../merge-gates/github.mjs';
import { GITHUB_ACTIONS_APP_ID, parseExternal, POLICY, trustedPublisherRun } from './train.mjs';
import { familyTokens, NATIVE_SMOKE, TRAIN_FAMILIES } from './scope-policy.mjs';
import { FAMILY_PATHS } from './scope-paths.mjs';
import { SHARED_MAC_CHECKS, SHARED_MAC_EVIDENCE, SHARED_MAC_LEGS } from './shared-mac.mjs';

const SHA = /^[a-f0-9]{40}$/;
const DOCS = new Set(['README.md', 'README.zh-CN.md', 'cli/README.md', 'docs/install-beta.md', 'docs/mac-beta-install.md', 'docs/mac-beta-install.zh-CN.md']);
// Workflow and local action inputs of the train, including nested callers and proof publication.
export const TRAIN_GITHUB_PATHS = new Set([
  ...['ci', 'desktop', 'mac-compile', 'mac-tail', 'macos-distribution', 'nongui-pool', 'official-dock',
    'repo-checks', 'runner-inventory', 'train', 'train-ok', 'trusted-mac', 'u10-candidate', 'u11-native', 'u14-engine-drive',
    'u4-swift-wire'].map((name) => '.github/workflows/' + name + '.yml'),
  ...['claude-code-macos', 'dock-contracts', 'engine-drive', 'fake-contract', 'notices-macos', 'pointer-helper',
    'reset-checkout', 'sequences', 'swift-decoder', 'transport', 'u10-candidate', 'u14-macos-skeleton',
    'universal-helper', 'cockpit-spi-tests', 'geometry', 'app-smoke'].map((name) => '.github/actions/train-mac/' + name + '/action.yml'),
]);
const FULL = TRAIN_FAMILIES;
const SENSITIVE = /(?:^|\/)(?:build[^/]*|release[^/]*|[^/]*(?:dependency|dependencies|credential|engine|wire)[^/]*|package(?:\.json|\.swift|\.resolved)|go\.(?:mod|sum))(?:\/|$)/i;
const LOCK_OR_PIN = /(?:^|[\/._-])(?:locks?|lockfile|pins?)(?=$|[\/._-])/i;

export function readForcedFull() {
  try { return JSON.parse(readFileSync(new URL('./scope-forced-full.json', import.meta.url), 'utf8')); }
  catch { return null; }
}

export function executionScope(plan, variable) {
  return variable === 'on' && ['inert', 'affected'].includes(plan?.scope) ? plan.scope : 'full';
}

export function passedToday(passedAt, now) {
  const date = Date.parse(now), pass = Date.parse(passedAt);
  return Number.isFinite(date) && Number.isFinite(pass) && pass <= date
    && new Date(date).toISOString().slice(0, 10) === new Date(pass).toISOString().slice(0, 10);
}

export function fullProof(check, sha) {
  const ids = parseExternal(check?.external_id);
  return check && check.head_sha === sha && check.name === POLICY.context && check.app?.id === GITHUB_ACTIONS_APP_ID
    && check.status === 'completed' && check.conclusion === 'success' && ids && Object.values(ids).every((id) => Number.isSafeInteger(id) && id > 0)
    ? ids : null;
}

// A full proof may be published today for an older commit or for a reservation behind green.
// Look at green first, then recent main trains that could have acquired proof today.
export async function readDailyFull({ gh, green, sha, now, cwd }) {
  const checked = new Set();
  const cache = new Map();
  const read = async (head) => {
    if (!SHA.test(head ?? '') || checked.has(head) || git(['merge-base', '--is-ancestor', head, sha], cwd) === null) return null;
    checked.add(head);
    const page = await gh.pages('/commits/' + head + '/check-runs?check_name=train-ok&filter=all', 'check_runs', 300);
    if (!page.complete) throw new Error('incomplete full train proof listing');
    for (const check of page.items) {
      const proof = fullProof(check, head);
      if (proof && passedToday(check.completed_at, now) && await trustedPublisherRun(gh, proof.publisher, cache)) return check.completed_at;
    }
    return null;
  };
  const greenProof = await read(green);
  if (greenProof) return greenProof;
  const page = await gh.pages('/actions/workflows/train.yml/runs?branch=main&status=completed', 'workflow_runs', POLICY.window);
  for (const run of page.items) {
    if (run.head_branch !== 'main' || !['push', 'workflow_dispatch'].includes(run.event)
        || Date.parse(run.updated_at) < Date.parse(now.slice(0, 10))) continue;
    const proof = await read(run.head_sha);
    if (proof) return proof;
  }
  return null;
}

export function planScope({ sha, green, paths, now, fullPassedAt, event, attempt = 1, forcedFull = readForcedFull() }) {
  const result = (scope, reason, families) => ({ version: 1, sha, green, scope, reason, families, paths, cheapChecks: true, eligibleForGreenAfterExactProof: scope === 'full', mode: 'shadow' });
  const full = (reason) => result('full', reason, FULL);
  if (!Array.isArray(forcedFull) || forcedFull.some((key) => !FULL.includes(key))) return full('uncertain forced-full policy');
  if (forcedFull.length) return full('replay miss requires full: ' + forcedFull.join(', '));
  if (event !== 'push') return full('dispatch or unknown event (release/build safety)');
  if (attempt !== 1) return full('rerun or unknown attempt requires full coverage');
  if (!SHA.test(sha ?? '') || !SHA.test(green ?? '') || !Array.isArray(paths) || !paths.length) return full('uncertain or empty cumulative diff');
  if (!passedToday(fullPassedAt, now)) return full('no verified full train pass today');
  const selected = new Set();
  for (const path of paths) {
    if (typeof path !== 'string' || TRAIN_GITHUB_PATHS.has(path)) return full('sensitive or uncertain path');
    if (DOCS.has(path) || path === 'CHANGELOG.md' || /^changelog\.d\/[^/]+$/.test(path)
        || /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path) || path.startsWith('.github/actions/')) continue;
    if (SENSITIVE.test(path) || LOCK_OR_PIN.test(path) || path.startsWith('.github/')) return full('sensitive or uncertain path');
    const families = FAMILY_PATHS.filter((entry) => entry.path.test(path));
    if (!families.length) return full('unmapped path');
    for (const { keys } of families) for (const key of keys) selected.add(key);
  }
  if (!selected.size) return result('inert', 'documentation or non-train workflows only', []);
  const families = [...new Set([...selected, ...NATIVE_SMOKE])].sort();
  if (families.length === FULL.length) return full('mapped changes reach every family');
  return result('affected', 'mapped changes plus native smoke', families);
}

function git(args, cwd) {
  const output = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return output.status === 0 ? output.stdout : null;
}

// Compare trees at the verified ancestor and the actual train SHA. Never use the event's before SHA.
// Disable rename detection so both old and new paths count. Reject non-regular files and ambiguous records.
export function gitDiff(green, sha, cwd) {
  if (!SHA.test(green ?? '') || !SHA.test(sha ?? '') || git(['merge-base', '--is-ancestor', green, sha], cwd) === null) return null;
  const raw = git(['diff', '--raw', '-z', '--no-renames', '--no-ext-diff', green, sha, '--'], cwd);
  if (raw === null) return null;
  const fields = raw.split('\0');
  if (fields.pop() !== '' || fields.length % 2) return null;
  const paths = [];
  for (let i = 0; i < fields.length; i += 2) {
    if (!/^:(?:100644|100755|000000) (?:100644|100755|000000) [a-f0-9]+ [a-f0-9]+ [AMD]$/.test(fields[i]) || !fields[i + 1] || fields[i + 1].includes('\ufffd')) return null;
    paths.push(fields[i + 1]);
  }
  return paths.sort();
}

export function planFromGit({ sha, green, now, fullPassedAt, event, attempt, cwd }) {
  const paths = gitDiff(green, sha, cwd);
  return planScope({ sha, green, paths, now, fullPassedAt, event, attempt });
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const { GITHUB_SHA: sha, GITHUB_EVENT_NAME: event, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, GITHUB_STEP_SUMMARY: summary,
    GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo } = process.env;
  const green = git(['rev-parse', '--verify', 'refs/remotes/origin/green^{commit}'])?.trim() ?? null;
  const now = new Date().toISOString();
  let fullPassedAt = null;
  if (token && repo && green && event === 'push' && attempt === '1') {
    try { fullPassedAt = await readDailyFull({ gh: client({ token, repo }), green, sha, now }); }
    catch { console.error('Daily full train proof unavailable; retaining full coverage.'); }
  }
  const plan = { ...planFromGit({ sha, green, now, fullPassedAt, event, attempt: Number(attempt) }), run, attempt };
  const actual = executionScope(plan, process.env.TRAIN_SCOPE_PLANNER);
  const line = JSON.stringify({ ...plan, mode: process.env.TRAIN_SCOPE_PLANNER === 'on' ? 'active' : 'shadow', executionScope: actual });
  console.log(line);
  if (summary) appendFileSync(summary, '\n### Main train scope\n\n```json\n' + line + '\n```\n');
  if (process.env.GITHUB_OUTPUT) {
    const families = actual === 'affected' ? plan.families : [];
    const hasSharedJob = (job) => families.some((key) => SHARED_MAC_LEGS[key]?.job === job);
    appendFileSync(process.env.GITHUB_OUTPUT, [
      'families=' + familyTokens(families),
      'mac_checks=' + hasSharedJob(SHARED_MAC_CHECKS),
      'mac_evidence=' + hasSharedJob(SHARED_MAC_EVIDENCE),
      'scope=' + actual, '',
    ].join('\n'));
  }
}
