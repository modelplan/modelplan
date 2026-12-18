// SPDX-License-Identifier: MIT
// Read-only replay and comparison of full-train job records. No publication or routing.
import { readFileSync } from 'node:fs';
import { allLegs, trainVerdict } from './train.mjs';
import { sharedMacJobs } from './shared-mac.mjs';
import { FALLBACK_LEGS, fallbackName } from './fallback.mjs';
import { planFromGit } from './scope.mjs';

const legs = allLegs(undefined, true);

export function compare(plan, jobs) {
  const misses = new Set(), unknown = new Set();
  for (const job of sharedMacJobs(jobs)) {
    if (job.conclusion !== 'failure') continue;
    const leg = legs.find((entry) => entry.match(job) || (FALLBACK_LEGS[entry.key] && job.name === fallbackName(FALLBACK_LEGS[entry.key])));
    if (plan.scope === 'full') continue;
    if (!leg || job.outsideChecks) unknown.add(job.name);
    else if (!plan.families.includes(leg.key)) misses.add(leg.key);
  }
  return { misses: [...misses].sort(), unknown: [...unknown].sort() };
}

// Input is chronological run records with jobs for the current and earlier attempts; an optional initial green
// is a recorded verified baseline before the window. Superseded trains cannot advance it. A later verified
// full train advances the replay baseline only after completion, never before its own plan.
export function replay({ initialGreen = null, records, cwd }) {
  let green = initialGreen;
  const rows = [];
  let availableAt = 0;
  for (const { run, jobs, carried = [], plan: loggedPlan } of records) {
    const now = run.run_started_at ?? run.created_at;
    if (!Array.isArray(jobs) || !Array.isArray(carried)) throw new Error('Missing job records for run ' + run.id);
    const plan = loggedPlan ?? planFromGit({ sha: run.head_sha, green: Date.parse(now) >= availableAt ? green : null, now, event: run.event, cwd });
    const comparison = compare(plan, [...jobs, ...carried]);
    const verdict = trainVerdict({ run, jobs, sha: run.head_sha, carried });
    rows.push({ run: run.id, sha: run.head_sha, plan, ...comparison, state: verdict.state });
    if (verdict.state === 'pass' && [...jobs, ...carried].every((job) => job.head_sha === run.head_sha) && run.updated_at && Number.isFinite(Date.parse(run.updated_at))) {
      green = run.head_sha;
      availableAt = Date.parse(run.updated_at);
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
  };
}

export function report(rows) {
  const cell = (value) => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
  const lines = ['| Run | SHA | Green | Shadow scope | Full result | Missed families | Unclassified failures |', '|---|---|---|---|---|---|---|'];
  for (const row of rows) lines.push('| ' + [row.run, row.sha, row.plan.green ?? 'unknown', row.plan.scope, row.state, row.misses.join(', ') || 'none', row.unknown.join(', ') || 'none'].map(cell).join(' | ') + ' |');
  const { missedFamilies: misses, unclassifiedFailures: unknown } = comparisonSummary(rows);
  return [...lines, '', `${rows.length} trains, ${misses} missed families, ${unknown} unclassified failures. Review the completeness of the input before interpreting the comparison.`].join('\n');
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const rows = replay(input);
  console.log(process.argv.includes('--json') ? JSON.stringify(comparisonSummary(rows), null, 2) : report(rows));
}
