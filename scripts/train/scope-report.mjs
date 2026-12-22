// SPDX-License-Identifier: MIT
// Read-only replay and comparison of full-train job records. No publication or routing.
import { readFileSync } from 'node:fs';
import { allLegs, POLICY, trainVerdict } from './train.mjs';
import { SHARED_MAC_LEGS, sharedMacJobs } from './shared-mac.mjs';
import { FALLBACK_LEGS, fallbackName } from './fallback.mjs';
import { planFromGit } from './scope.mjs';

const legs = allLegs(undefined, true);
const sharedNames = new Set(Object.values(SHARED_MAC_LEGS).map((leg) => leg.job));
const calledFamilies = new Map([
  ['hosted-macos-distribution', 'macos-distribution:neutral-build'],
  ['hosted-macos-distribution-retry', 'macos-distribution:neutral-build'],
  ['hosted-official-dock', 'official-dock:geometry'],
  ['hosted-u10-candidate', 'u10-candidate:candidate'],
  ['hosted-u11-native', 'u11-native:native'],
  ['hosted-u14-engine-drive', 'u14-engine-drive:engine-drive'],
  ['hosted-u4-swift-wire', 'u4-swift-wire:swift-decoder'],
]);

function familyFor(job) {
  return legs.find((leg) => leg.match(job) || (FALLBACK_LEGS[leg.key] && job.name === fallbackName(FALLBACK_LEGS[leg.key])))?.key
    ?? calledFamilies.get(job.name.split(' / ', 1)[0]);
}

function elapsed(record) {
  const duration = Date.parse(record.completed_at) - Date.parse(record.started_at);
  return record.status === 'completed' && Number.isFinite(duration) && duration > 0 ? duration : 0;
}

// Count physical runner time once. When a shared job still runs, only its omitted
// recorded steps contribute savings; checkout and other shared overhead remain.
export function skippedMacMilliseconds(plan, jobs) {
  if (plan.scope === 'full') return 0;
  return jobs.reduce((total, job) => {
    if (!job.runner_name || !job.labels?.some((label) => /^macos(?:-|$)/i.test(label)) || !elapsed(job)) return total;
    const members = Object.entries(SHARED_MAC_LEGS).filter(([, leg]) => leg.job === job.name);
    if (members.length) {
      if (!members.some(([key]) => plan.families.includes(key))) return total + elapsed(job);
      const skipped = new Set(members.filter(([key]) => !plan.families.includes(key)).map(([, leg]) => leg.step));
      const estimate = (job.steps ?? []).filter((step) => skipped.has(step.name)).reduce((sum, step) => sum + elapsed(step), 0);
      return total + Math.min(estimate, elapsed(job));
    }
    const family = familyFor(job);
    return total + (family && !plan.families.includes(family) ? elapsed(job) : 0);
  }, 0);
}

export function compare(plan, jobs) {
  const misses = new Set(), unknown = new Set(), failedFamilies = new Set();
  if (plan.scope !== 'full') {
    const projected = sharedMacJobs(jobs);
    const accountedShared = new Set();
    for (const job of projected) {
      if (job.conclusion !== 'failure') continue;
      if (job.shared) {
        if (!job.step) continue;
        accountedShared.add(job.id);
      }
      const family = familyFor(job);
      if (job.name === 'plan' || (!family && job.name.startsWith('hosted-repo-checks / '))
          || (!family && plan.scope === 'affected' && /^hosted-(ci|desktop) \/ /.test(job.name))) continue;
      if (!family || job.outsideChecks) unknown.add(job.name);
      else {
        failedFamilies.add(family);
        if (!plan.families.includes(family)) misses.add(family);
      }
    }
    for (const job of jobs) {
      if (job.conclusion === 'failure' && sharedNames.has(job.name) && !accountedShared.has(job.id)) unknown.add(job.name);
    }
  }
  return { misses: [...misses].sort(), unknown: [...unknown].sort(), failedFamilies: [...failedFamilies].sort() };
}

// Input is chronological run records with jobs for the current and earlier attempts; an optional initial green
// is a recorded verified baseline before the window. Superseded trains cannot advance it. A later verified
// full train advances the replay baseline only after completion, never before its own plan.
export function replay({ initialGreen = null, initialFullPassedAt = null, records, cwd }) {
  let green = initialGreen;
  const rows = [];
  let availableAt = 0;
  let fullPassedAt = initialFullPassedAt;
  for (const { run, jobs, carried = [], plan: loggedPlan, attempt, recordedState } of records) {
    if (!Array.isArray(jobs) || !Array.isArray(carried)) throw new Error('Missing job records for run ' + run.id);
    const planJob = jobs.find((job) => job.name === POLICY.planJob) ?? carried.filter((job) => job.name === POLICY.planJob && job.head_sha === run.head_sha)
      .sort((a, b) => b.run_attempt - a.run_attempt)[0];
    const now = planJob?.started_at ?? run.run_started_at ?? run.created_at;
    const plan = loggedPlan ?? planFromGit({ sha: run.head_sha, green: Date.parse(now) >= availableAt ? green : null, now, fullPassedAt, event: run.event, attempt: planJob?.run_attempt ?? run.run_attempt, cwd });
    const comparison = compare(plan, attempt === undefined ? [...jobs, ...carried] : jobs);
    const verdict = recordedState === undefined ? trainVerdict({ run, jobs, sha: run.head_sha, carried }) : null;
    rows.push({
      run: run.id, ...(attempt === undefined ? {} : { attempt }), sha: run.head_sha, plan, ...comparison,
      skippedMacMs: skippedMacMilliseconds(plan, jobs), state: recordedState ?? verdict.state,
    });
    if (verdict?.state === 'pass' && [...jobs, ...carried].every((job) => job.head_sha === run.head_sha) && run.updated_at && Number.isFinite(Date.parse(run.updated_at))) {
      green = run.head_sha;
      availableAt = Date.parse(run.updated_at);
      fullPassedAt = run.updated_at;
    }
  }
  return rows;
}

// Stable machine-readable replay output for callers. The rows keep their existing shape.
export function comparisonSummary(rows) {
  return {
    rows,
    forcedFullFamilies: [...new Set(rows.flatMap((row) => row.misses))].sort(),
    missedFamilies: rows.reduce((total, row) => total + row.misses.length, 0),
    unclassifiedFailures: rows.reduce((total, row) => total + row.unknown.length, 0),
    skippedMacMs: rows.reduce((total, row) => total + (row.skippedMacMs ?? 0), 0),
  };
}

export function report(rows) {
  const cell = (value) => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
  const lines = ['| Run | SHA | Green | Shadow scope | Full result | Missed families | Unclassified failures |', '|---|---|---|---|---|---|---|'];
  for (const row of rows) lines.push('| ' + [row.attempt === undefined ? row.run : row.run + ' (attempt ' + row.attempt + ')', row.sha, row.plan.green ?? 'unknown', row.plan.scope, row.state, row.misses.join(', ') || 'none', row.unknown.join(', ') || 'none'].map(cell).join(' | ') + ' |');
  const { missedFamilies: misses, unclassifiedFailures: unknown } = comparisonSummary(rows);
  return [...lines, '', `${new Set(rows.map((row) => row.run)).size} trains, ${misses} missed families, ${unknown} unclassified failures. Review the completeness of the input before interpreting the comparison.`].join('\n');
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const rows = replay(input);
  console.log(process.argv.includes('--json') ? JSON.stringify(comparisonSummary(rows), null, 2) : report(rows));
}
