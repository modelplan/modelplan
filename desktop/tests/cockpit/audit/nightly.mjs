#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// The revived nightly sweep, TE edition (D863; successor of the rocket-era D182/D219 sweep). Cron on the Linux dev box, 11:00Z (D342):
//   0 11 * * * cd /home/dev/coordinator && TE_PROTO_DIR=<directory of the approved reference> flock -n nightly-audit.lock node /mnt/dev-data/work/product-audit-main/desktop/tests/cockpit/audit/nightly.mjs
// Skips when main has no UI-path change since the last audited commit. Otherwise it audits a detached checkout of main with the full matrix under
// heavy (no GitHub-hosted minutes), writes <sweep dir>/<date>.md, and appends the D815 fidelity comparison against the approved reference
// (#2640: fidelity/snapshot/source.json; the file is looked up in $TE_PROTO_DIR and its hash verified): planned differences, new differences,
// and missing or failed comparisons apart. A missing comparison makes the run incomplete, so the marker stays and the next night retries.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { DIR_ENV, readReference, resolvePrototype } from '../fidelity/reference.mjs';
import { fidelityVerdict, incompleteVerdict, loadPlanned, renderVerdict } from '../fidelity/classify.mjs';

const repo = process.env.AUDIT_REPO || '/mnt/dev-data/work/modelplan-public';
const sweep = process.env.AUDIT_SWEEP_DIR || '/mnt/shared/modelplan/handoffs/shared/nightly-sweep';
const work = process.env.AUDIT_WORK || '/mnt/dev-data/work/audit-nightly';
const state = resolve(sweep, '.last-audit-sha');
const UI = ['desktop/cockpit', 'desktop/tests/cockpit', 'desktop/official-visuals', 'desktop/shared', 'schema/app-cli'];
const env = { ...process.env, PATH: '/home/dev/.local/node24/bin:' + process.env.PATH, PLAYWRIGHT_BROWSERS_PATH: '/mnt/dev-data/ms-playwright' };
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', env, maxBuffer: 1 << 28, ...opts });
const git = (...a) => run('git', ['-C', repo, ...a]);

git('fetch', '-q', 'origin', 'main');
const head = git('rev-parse', 'origin/main').stdout.trim();
const last = existsSync(state) ? readFileSync(state, 'utf8').trim() : '';
if (last && git('diff', '--quiet', last, head, '--', ...UI).status === 0) { console.log('nightly audit: no UI-path change since ' + last.slice(0, 8) + ', skipped'); process.exit(0); }

// The audit must run the tree it names: a checkout that failed, or left another commit in place, ends the run before any report or marker.
const checkout = existsSync(work) ? run('git', ['-C', work, 'checkout', '-q', '--detach', head]) : git('worktree', 'add', '--detach', work, head);
const at = run('git', ['-C', work, 'rev-parse', 'HEAD']).stdout.trim();
if (checkout.status !== 0 || at !== head) {
  console.error('nightly audit: the audit worktree is at ' + (at || 'unknown') + ', not ' + head + '; nothing published, marker unchanged');
  process.exit(1);
}
const cockpit = resolve(work, 'desktop/cockpit');
if (!existsSync(resolve(cockpit, 'node_modules'))) run('npm', ['ci', '--ignore-scripts'], { cwd: cockpit, stdio: 'inherit' });
// A fresh output directory per run: a report left by an earlier commit can never be read as this commit's result.
const out = resolve(work, '.tmp/te-audit-nightly-' + head.slice(0, 12));
rmSync(out, { recursive: true, force: true });
const heavy = process.env.AUDIT_HEAVY || '/home/dev/.local/bin/heavy';
const audit = run(heavy, ['--exclusive', 'node', resolve(work, 'desktop/tests/cockpit/audit/run.mjs'), '--full', '--out', out], { cwd: work });
let body = existsSync(resolve(out, 'report.md')) ? readFileSync(resolve(out, 'report.md'), 'utf8') : '# TE product audit\n\nThe run produced no report.\n\n' + (audit.stdout + audit.stderr).slice(-3000);
// D791: scenarios left out of the comparison (PA-05, PA-09, PA-10, PA-17, PA-18, PA-26); the product audit above covers them as rules.
const scenarios = ['press-release', 'press-cancel', 'right-click', 'page-turn', 'knob-drag-hold', 'time-slider', 'state-stale', 'state-warning', 'state-exhausted'];
// The reference and the planned list come from the audited tree, so the comparison runs against what that commit names.
function compare() {
  const dir = resolve(work, 'desktop/tests/cockpit/fidelity');
  let ref = null;
  try {
    ref = readReference(resolve(dir, 'snapshot/source.json'));
    const planned = loadPlanned(resolve(dir, 'planned-differences.json'));
    const found = resolvePrototype(ref, process.env[DIR_ENV]);
    if (found.problem) return { ref, verdict: incompleteVerdict(found.problem.message) };
    const tail = r => (String(r.stderr || '') + String(r.stdout || '')).trim().split('\n').pop() || 'no output';
    const snap = run(heavy, ['--exclusive', 'node', resolve(dir, 'snapshot.mjs'), found.path], { cwd: cockpit });
    if (snap.status !== 0) return { ref, verdict: incompleteVerdict('the snapshot failed (exit ' + snap.status + '): ' + tail(snap)) };
    const diff = run(heavy, ['--exclusive', 'node', resolve(dir, 'run.mjs'), '--no-build', '--scenarios', scenarios.join(','), '--out', resolve(out, 'fidelity')], { cwd: cockpit });
    const file = resolve(out, 'fidelity/report.json');
    const verdict = fidelityVerdict(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null, planned, { wanted: scenarios, approved: ref.sha256 });
    if (diff.status !== 0 && verdict.complete) Object.assign(verdict, { complete: false, reasons: ['the fidelity run exited ' + diff.status + ': ' + tail(diff)] });
    return { ref, verdict };
  } catch (error) { return { ref, verdict: incompleteVerdict(String(error.message).split('\n')[0]) }; }
}
const { ref, verdict } = compare();
const fidelity = renderVerdict(verdict, ref);
mkdirSync(sweep, { recursive: true });
const date = new Date().toISOString().slice(0, 10);
writeFileSync(resolve(sweep, date + '.md'), body + fidelity + '\nMain commit: ' + head + '\nNative leg (owner-Mac nightly, D555) is unchanged; it joins after P2-23 mounts the TE skin natively.\n');
if (existsSync(resolve(out, 'report.json'))) copyFileSync(resolve(out, 'report.json'), resolve(sweep, date + '-te-audit.json'));
// Only a run that wrote its report and data for this commit and made every comparison counts as audited; otherwise the next night retries it.
const complete = existsSync(resolve(out, 'report.md')) && existsSync(resolve(out, 'report.json')) && verdict.complete;
if (complete) writeFileSync(state, head + '\n');
console.log('nightly audit: wrote ' + resolve(sweep, date + '.md') + ' (audit exit ' + audit.status + ', ' + verdict.fresh.length + ' new and ' + verdict.planned.length + ' planned differences' + (complete ? '' : ', incomplete: will retry') + ')');
