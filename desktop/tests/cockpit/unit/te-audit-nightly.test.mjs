// SPDX-License-Identifier: MIT
// AUD-07: the nightly wrapper never credits an older report to a new commit, and only a complete run advances the audited marker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../audit/nightly.mjs', import.meta.url));
const sh = (cwd, ...a) => { const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };

function fixture(heavyBody, { blockCheckout = false } = {}) {
  const root = mkdtempSync(resolve(tmpdir(), 'nightly-'));
  const origin = resolve(root, 'origin'), repo = resolve(root, 'repo'), work = resolve(root, 'work'), sweep = resolve(root, 'sweep');
  mkdirSync(resolve(origin, 'desktop/cockpit/node_modules'), { recursive: true });
  writeFileSync(resolve(origin, 'desktop/cockpit/node_modules/.keep'), '');
  writeFileSync(resolve(origin, 'desktop/cockpit/x.ts'), '1');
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
  const run = () => spawnSync('node', [script], { encoding: 'utf8', env: { ...process.env, AUDIT_REPO: repo, AUDIT_WORK: work, AUDIT_SWEEP_DIR: sweep, AUDIT_PROTO: resolve(root, 'none.html'), AUDIT_HEAVY: heavy } });
  return { run, sweep, state: resolve(sweep, '.last-audit-sha'), origin };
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
  const f = fixture('while [ $# -gt 0 ]; do [ "$1" = --out ] && out=$2; shift; done\nmkdir -p "$out"; echo "GAPS: 3 (new)" > "$out/report.md"; echo "{}" > "$out/report.json"');
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(f.state));
  const published = readdirSync(f.sweep).filter(n => n.endsWith('.md')).map(n => readFileSync(resolve(f.sweep, n), 'utf8')).join('');
  assert.match(published, /GAPS: 3 \(new\)/);
  assert.ok(!published.includes('an older commit'));
});
