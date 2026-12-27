// SPDX-License-Identifier: MIT
// AUD-07: the nightly wrapper never credits an older report to a new commit, and only a complete run advances the audited marker.
// #2640: a run is complete only with every comparison against the pinned prototype; planned and new differences are told apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const script = fileURLToPath(new URL('../audit/nightly.mjs', import.meta.url));
const sh = (cwd, ...a) => { const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };

const APPROVED = 'stand-in for the approved page', SHA = createHash('sha256').update(APPROVED).digest('hex');
const SCENARIOS = ['press-release', 'press-cancel', 'right-click', 'page-turn', 'knob-drag-hold', 'time-slider', 'state-stale', 'state-warning', 'state-exhausted'];
const ROW = { scenario: 'right-click', step: 'after-right-click', aspect: 'lamp key-sub-2 (change vs rest)', proto: 'off -> lit', skin: 'off -> off' };
const report = (rows = [], extra = {}) => ({ meta: { snapshot: SHA.slice(0, 12), tokensMatchSnapshot: true }, tokens: [], gaps: [], errors: [], missing: [],
  scenarios: SCENARIOS.map(id => ({ id, rows: rows.filter(r => r.scenario === id), frames: [] })), ...extra });
// a heavy that plays the three scripts the nightly starts: the product audit, the snapshot and the fidelity run
const HEAVY = `script=$3
while [ $# -gt 0 ]; do [ "$1" = --out ] && out=$2; shift; done
case "$script" in
  */audit/run.mjs) mkdir -p "$out"; echo "GAPS: 3 (new)" > "$out/report.md"; echo "{}" > "$out/report.json";;
  */fidelity/snapshot.mjs) exit "\${SNAPSHOT_EXIT:-0}";;
  */fidelity/run.mjs) if [ -f "$REPORT" ]; then mkdir -p "$out"; cp "$REPORT" "$out/report.json"; else exit 1; fi;;
esac`;

function fixture(heavyBody, { blockCheckout = false, fidelity = null, proto = APPROVED, env = {} } = {}) {
  const root = mkdtempSync(resolve(tmpdir(), 'nightly-'));
  const origin = resolve(root, 'origin'), repo = resolve(root, 'repo'), work = resolve(root, 'work'), sweep = resolve(root, 'sweep');
  mkdirSync(resolve(origin, 'desktop/cockpit/node_modules'), { recursive: true });
  writeFileSync(resolve(origin, 'desktop/cockpit/node_modules/.keep'), '');
  writeFileSync(resolve(origin, 'desktop/cockpit/x.ts'), '1');
  const dir = resolve(origin, 'desktop/tests/cockpit/fidelity');
  mkdirSync(resolve(dir, 'snapshot'), { recursive: true });
  writeFileSync(resolve(dir, 'snapshot/source.json'), JSON.stringify({ version: 5, file: 'approved.html', sha256: SHA, issue: 2640,
    parameterTable: { sha256: SHA, valuesSha256: SHA }, voidValuesSha256: [] }));
  writeFileSync(resolve(dir, 'planned-differences.json'), JSON.stringify({ planned: [{ issue: 2600, section: 'trace', ...ROW }] }));
  mkdirSync(resolve(root, 'proto'));
  writeFileSync(resolve(root, 'proto/approved.html'), proto);
  if (fidelity) writeFileSync(resolve(root, 'fidelity.json'), JSON.stringify(fidelity));
  sh(root, 'init', '-q', '-b', 'main', origin); sh(origin, 'add', '-A'); sh(origin, 'commit', '-qm', 'one');
  sh(root, 'clone', '-q', origin, repo);
  sh(repo, 'worktree', 'add', '-q', '--detach', work, 'origin/main');
  // a report left by an earlier audit in the persistent output directory
  mkdirSync(resolve(work, '.tmp/te-audit-nightly'), { recursive: true });
  writeFileSync(resolve(work, '.tmp/te-audit-nightly/report.md'), '# TE product audit\n\nGAPS: 0 (an older commit)\n');
  writeFileSync(resolve(work, '.tmp/te-audit-nightly/report.json'), '{"old":true}');
  if (blockCheckout) {
    // a tracked change in the audit worktree that the next commit also changes, so checkout refuses to move
    writeFileSync(resolve(work, 'desktop/cockpit/x.ts'), 'local edit');
    writeFileSync(resolve(origin, 'desktop/cockpit/x.ts'), '2');
    sh(origin, 'add', '-A'); sh(origin, 'commit', '-qm', 'two');
  }
  const heavy = resolve(root, 'heavy');
  writeFileSync(heavy, '#!/bin/sh\n' + heavyBody + '\n'); chmodSync(heavy, 0o755);
  const run = () => spawnSync('node', [script], { encoding: 'utf8', env: { ...process.env, AUDIT_REPO: repo, AUDIT_WORK: work, AUDIT_SWEEP_DIR: sweep,
    TE_PROTO_DIR: resolve(root, 'proto'), REPORT: resolve(root, 'fidelity.json'), AUDIT_HEAVY: heavy, ...env } });
  const published = () => readdirSync(sweep).filter(n => n.endsWith('.md')).map(n => readFileSync(resolve(sweep, n), 'utf8')).join('');
  return { run, sweep, state: resolve(sweep, '.last-audit-sha'), origin, published };
}

test('AUD-07: a run that fails before writing a report does not publish the old report or advance the marker', () => {
  const f = fixture('exit 1');
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(f.state), 'the marker stays so the commit is retried');
  const published = readdirSync(f.sweep).filter(n => n.endsWith('.md')).map(n => readFileSync(resolve(f.sweep, n), 'utf8')).join('');
  assert.ok(!published.includes('an older commit'));
  assert.match(published, /produced no report/);
});

test('AUD-07: a failed checkout never audits the old tree under the new commit', () => {
  const f = fixture('while [ $# -gt 0 ]; do [ "$1" = --out ] && out=$2; shift; done\nmkdir -p "$out"; echo "GAPS: 1 (old tree)" > "$out/report.md"; echo "{}" > "$out/report.json"', { blockCheckout: true });
  const r = f.run();
  assert.notEqual(r.status, 0);
  assert.ok(!existsSync(f.state), 'the marker stays');
  assert.ok(!existsSync(f.sweep) || readdirSync(f.sweep).filter(n => n.endsWith('.md')).length === 0, 'nothing is published');
});

test('AUD-07: a complete run publishes its own report and advances the marker', () => {
  const f = fixture(HEAVY, { fidelity: report() });
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(f.state));
  assert.match(f.published(), /GAPS: 3 \(new\)/);
  assert.match(f.published(), /Comparison: complete\./);
  assert.match(f.published(), /Prototype evidence for pages without a state table/);
  assert.ok(!f.published().includes('an older commit'));
});

test('#2640: a planned difference does not fail and is listed with its issue, apart from a new one', () => {
  const planned = fixture(HEAVY, { fidelity: report([ROW]) });
  const r = planned.run();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(planned.state), 'a planned difference is not a failure');
  assert.match(planned.published(), /### New differences \(0\)/);
  assert.match(planned.published(), /\| prototype \| build \|/);
  assert.match(planned.published(), /### Planned differences \(1\)\n\n.*\n.*\n\| #2600 \| right-click/);

  const fresh = fixture(HEAVY, { fidelity: report([ROW, { ...ROW, skin: 'off -> blinking' }]) });
  fresh.run();
  assert.match(fresh.published(), /### New differences \(1\)[^#]*off -> blinking/);
  assert.match(fresh.published(), /### Planned differences \(1\)/);
});

const incomplete = (f, why) => {
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(f.published(), /Comparison: INCOMPLETE/);
  assert.match(f.published(), why);
  assert.ok(!existsSync(f.state), 'the marker does not move');
  assert.match(r.stdout, /incomplete: will retry/);
};

test('#2640: a missing comparison is incomplete and keeps the audited marker', () => {
  incomplete(fixture(HEAVY, { fidelity: report(), env: { TE_PROTO_DIR: '' } }), /no directory for the pinned prototype/);
  incomplete(fixture(HEAVY, { fidelity: report(), proto: 'an older page' }), /wrong hash/);
  incomplete(fixture(HEAVY, { fidelity: report(), env: { SNAPSHOT_EXIT: '1' } }), /the snapshot failed \(exit 1\)/);
  incomplete(fixture(HEAVY), /produced no report/);
  incomplete(fixture(HEAVY, { fidelity: report([], { errors: ['right-click: part not found'] }) }), /right-click: part not found/);
  incomplete(fixture(HEAVY, { fidelity: report([], { scenarios: [] }) }), /scenario not compared: press-release/);
});
