// SPDX-License-Identifier: MIT
// Scope planning. The existing train evaluator remains the sole publisher of green.
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { allLegs } from './train.mjs';
import { AFFECTED_FAMILIES } from './scope-policy.mjs';

const SHA = /^[a-f0-9]{40}$/;
const DOCS = new Set(['README.md', 'README.zh-CN.md', 'docs/install-beta.md', 'docs/mac-beta-install.md', 'docs/mac-beta-install.zh-CN.md']);
const SMOKE = AFFECTED_FAMILIES.filter((key) => key !== 'ci:claude-code-macos');
const FULL = allLegs(undefined, true).map((leg) => leg.key).sort();
// Deliberately narrow allowlist. Anything outside known paths requires the full train.
const FAMILIES = [
  { path: /^claude-code\/(hooks|commands|tests)\//, keys: ['ci:claude-code-macos'] },
];
const SENSITIVE = /(?:^|\/)(?:build[^/]*|release[^/]*|[^/]*(?:lock|dependency|dependencies|credential|engine|wire|pin)[^/]*|package(?:\.json|\.swift|\.resolved)|go\.(?:mod|sum))(?:\/|$)/i;

export function readForcedFull() {
  try { return JSON.parse(readFileSync(new URL('./scope-forced-full.json', import.meta.url), 'utf8')); }
  catch { return null; }
}

export function executionScope(plan, variable) {
  return variable === 'on' && ['inert', 'affected'].includes(plan?.scope) ? plan.scope : 'full';
}

export function planScope({ sha, green, paths, now, greenTime, event, attempt = 1, forcedFull = readForcedFull() }) {
  const result = (scope, reason, families) => ({ version: 1, sha, green, scope, reason, families, paths, cheapChecks: true, eligibleForGreenAfterExactProof: scope === 'full', mode: 'shadow' });
  const full = (reason) => result('full', reason, FULL);
  if (!Array.isArray(forcedFull) || forcedFull.some((key) => !FULL.includes(key))) return full('uncertain forced-full policy');
  if (forcedFull.length) return full('replay miss requires full: ' + forcedFull.join(', '));
  if (event !== 'push') return full('dispatch or unknown event (release/build safety)');
  if (attempt !== 1) return full('rerun or unknown attempt requires full coverage');
  if (!SHA.test(sha ?? '') || !SHA.test(green ?? '') || !Array.isArray(paths) || !paths.length) return full('uncertain or empty cumulative diff');
  const date = Date.parse(now), prior = Date.parse(greenTime);
  if (!Number.isFinite(date) || !Number.isFinite(prior) || prior > date || new Date(date).toISOString().slice(0, 10) !== new Date(prior).toISOString().slice(0, 10)) return full('daily full train due or baseline date uncertain');
  const selected = new Set();
  for (const path of paths) {
    if (typeof path !== 'string' || SENSITIVE.test(path) || path.startsWith('.github/')) return full('sensitive or uncertain path');
    if (DOCS.has(path)) continue;
    const family = FAMILIES.find((entry) => entry.path.test(path));
    if (!family) return full('unmapped path');
    for (const key of family.keys) selected.add(key);
  }
  if (!selected.size) return result('inert', 'enumerated documentation only', []);
  return result('affected', 'mapped changes plus native smoke', [...new Set([...selected, ...SMOKE])].sort());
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

export function planFromGit({ sha, green, now, event, attempt, cwd }) {
  const paths = gitDiff(green, sha, cwd);
  // Commit time is a conservative proxy for the baseline date (a stale commit forces full).
  const greenTime = SHA.test(green ?? '') ? git(['show', '-s', '--format=%cI', green], cwd)?.trim() : null;
  return planScope({ sha, green, paths, now, greenTime, event, attempt });
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const { GITHUB_SHA: sha, GITHUB_EVENT_NAME: event, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, GITHUB_STEP_SUMMARY: summary } = process.env;
  const green = git(['rev-parse', '--verify', 'refs/remotes/origin/green^{commit}'])?.trim() ?? null;
  const plan = { ...planFromGit({ sha, green, now: new Date().toISOString(), event, attempt: Number(attempt) }), run, attempt };
  const actual = executionScope(plan, process.env.TRAIN_SCOPE_PLANNER);
  const line = JSON.stringify({ ...plan, mode: process.env.TRAIN_SCOPE_PLANNER === 'on' ? 'active' : 'shadow', executionScope: actual });
  console.log(line);
  if (summary) appendFileSync(summary, '\n### Main train scope\n\n```json\n' + line + '\n```\n');
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'scope=' + actual + '\n');
}
