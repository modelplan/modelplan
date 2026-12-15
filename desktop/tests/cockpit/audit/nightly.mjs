#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// The revived nightly sweep, TE edition (D863; successor of the rocket-era D182/D219 sweep). Cron on the Linux dev box, 11:00Z (D342):
//   0 11 * * * cd /home/dev/coordinator && flock -n nightly-audit.lock node /mnt/dev-data/work/product-audit-main/desktop/tests/cockpit/audit/nightly.mjs
// Skips when main has no UI-path change since the last audited commit. Otherwise it audits a detached checkout of main with the full matrix under
// heavy (no GitHub-hosted minutes), writes <sweep dir>/<date>.md, and appends the D815 fidelity summary against the final prototype (D791 scenarios excluded) when that file exists.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const repo = process.env.AUDIT_REPO || '/mnt/dev-data/work/modelplan-public';
const sweep = process.env.AUDIT_SWEEP_DIR || '/mnt/shared/modelplan/handoffs/shared/nightly-sweep';
const work = process.env.AUDIT_WORK || '/mnt/dev-data/work/audit-nightly';
const proto = process.env.AUDIT_PROTO || '/mnt/dev-data/exchange/te-final-1214/d26-final-v2.html';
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
let fidelity = '\n## Prototype fidelity (baseline d26-final-v2)\n\n';
if (existsSync(proto)) {
  // D791: the scenarios the prototype gets wrong (PA-05, PA-09, PA-10, PA-17, PA-18, PA-26) are left out of the comparison; the product audit above covers them as rules.
  const scenarios = 'press-release,press-cancel,right-click,page-turn,knob-drag-hold,time-slider,state-stale,state-warning,state-exhausted';
  run(heavy, ['--exclusive', 'node', resolve(cockpit, '../tests/cockpit/fidelity/snapshot.mjs'), proto], { cwd: cockpit });
  const diff = run(heavy, ['--exclusive', 'node', resolve(cockpit, '../tests/cockpit/fidelity/run.mjs'), '--no-build', '--scenarios', scenarios, '--out', resolve(out, 'fidelity')], { cwd: cockpit });
  const report = resolve(out, 'fidelity/report.md');
  fidelity += (existsSync(report) ? readFileSync(report, 'utf8').split('\n').slice(0, 12).join('\n') : 'the fidelity run printed no report (exit ' + diff.status + ').') + '\n';
} else fidelity += 'SKIP: ' + proto + ' is not on this machine.\n';
mkdirSync(sweep, { recursive: true });
const date = new Date().toISOString().slice(0, 10);
writeFileSync(resolve(sweep, date + '.md'), body + fidelity + '\nMain commit: ' + head + '\nNative leg (owner-Mac nightly, D555) is unchanged; it joins after P2-23 mounts the TE skin natively.\n');
if (existsSync(resolve(out, 'report.json'))) copyFileSync(resolve(out, 'report.json'), resolve(sweep, date + '-te-audit.json'));
// Only a run that wrote both its report and its data for this commit counts as audited; otherwise the next night retries it.
const complete = existsSync(resolve(out, 'report.md')) && existsSync(resolve(out, 'report.json'));
if (complete) writeFileSync(state, head + '\n');
console.log('nightly audit: wrote ' + resolve(sweep, date + '.md') + ' (audit exit ' + audit.status + (complete ? '' : ', incomplete: will retry') + ')');
