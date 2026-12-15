#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Product audit runner (D863). Under /home/dev/.local/bin/heavy:
//   heavy --exclusive node desktop/tests/cockpit/audit/run.mjs [--fast | --full] [--out dir] [--no-build] [--scenarios a,b] [--finishes silver] [--langs zh]
// Writes report.md and report.json. Exit 0 = every violation is a known bug and every known bug still reproduces (full runs); 1 = otherwise.
import { webkit } from '../../../cockpit/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_SCENARIOS, FAST, FULL, auditScenario, brandFilesOf } from './matrix.mjs';
import { INVARIANTS } from './invariants.mjs';
import { KNOWN, classify } from './known.mjs';

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i >= 0 ? process.argv[i + 1] : d; };
const flag = n => process.argv.includes('--' + n);
const cockpit = resolve(fileURLToPath(new URL('../../../cockpit', import.meta.url)));
const official = resolve(cockpit, '.tmp/official');
const full = flag('full');
const cfg = { ...(full ? FULL : FAST) };
if (arg('scenarios')) cfg.scenarios = arg('scenarios').split(',');
if (arg('finishes')) cfg.finishes = arg('finishes').split(',');
if (arg('langs')) cfg.langs = arg('langs').split(',');
const complete = full && !arg('scenarios') && !arg('finishes') && !arg('langs');
const out = resolve(arg('out', resolve(cockpit, '.tmp/te-audit')));
mkdirSync(out, { recursive: true });

if (!flag('no-build')) {
  const code = await new Promise(ok => spawn('node', ['build.mjs', '--official'], { cwd: cockpit, stdio: 'inherit' }).on('close', ok));
  if (code !== 0) throw new Error('official build failed');
}
if (!existsSync(resolve(official, 'index.html'))) throw new Error('no official build at ' + official);
const port = await new Promise((ok, no) => { const s = createServer(); s.once('error', no); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const server = spawn('node', [fileURLToPath(new URL('../serve.mjs', import.meta.url))], { env: { ...process.env, COCKPIT_TEST_ROOT: official, COCKPIT_TEST_PORT: String(port) }, stdio: 'ignore' });
const base = 'http://127.0.0.1:' + port;
for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/index.html')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
const browser = await webkit.launch();
const brandFiles = brandFilesOf(official);
const states = [], violations = [], started = Date.now();
try {
  for (const finish of cfg.finishes) for (const lang of cfg.langs) for (const scenario of cfg.scenarios) {
    let r;
    try { r = await auditScenario(browser, base, scenario, finish, lang, cfg, brandFiles); }
    catch (error) {
      // a scenario the harness cannot drive is a finding of its own, not a crash that hides the other scenarios
      r = { states: [{ scenario, finish, lang, view: { kind: 'deck', page: 0, range: 'today', scope: 'all' } }],
        violations: [{ invariant: 'audit-error', detail: String(error.message).split('\n')[0], scenario, finish, lang, view: { kind: 'deck', page: 0, range: 'today', scope: 'all', selected: null } }] };
    }
    states.push(...r.states); violations.push(...r.violations);
    console.log(finish + ' ' + lang + ' ' + scenario + ': ' + r.states.length + ' states, ' + r.violations.length + ' violations');
  }
} finally { await browser.close(); server.kill(); }

const ran = new Set(states.map(s => s.scenario));
const verdict = classify(violations, ran, { full: complete });
const viewName = v => v.kind + ' p' + v.page + ' ' + v.range + ' ' + (v.scope === 'all' ? 'all' : 'sub' + v.scope);
const groups = new Map();
for (const v of violations) {
  const key = v.invariant + ' | ' + v.scenario;
  const g = groups.get(key) ?? { invariant: v.invariant, scenario: v.scenario, count: 0, example: v, details: new Set() };
  g.count++; g.details.add(v.detail); groups.set(key, g);
}
const entryOf = g => KNOWN.find(e => e.invariant === g.invariant && (e.scenario === '*' || e.scenario === g.scenario));
// Open gaps: every distinct known bug still reproducing plus every distinct unexpected (invariant, scenario) pair. Release readiness G2 reads this line.
const gaps = [...verdict.expected.values()].filter(n => n > 0).length + new Set(verdict.unexpected.map(v => v.invariant + '|' + v.scenario)).size;
const lines = [
  '# TE product audit (' + (full ? 'full matrix' : 'fast subset') + ')', '', 'GAPS: ' + gaps, '',
  '- States rendered: ' + states.length + ' (' + cfg.finishes.join('/') + ' x ' + cfg.langs.join('/') + ' x ' + cfg.scenarios.length + ' scenarios), ' + Math.round((Date.now() - started) / 1000) + ' s',
  '- Invariants checked per state: ' + INVARIANTS.length,
  '- Violations: ' + violations.length + ' (' + (violations.length - verdict.unexpected.length) + ' known, ' + verdict.unexpected.length + ' unexpected)',
  '- Known bugs that no longer reproduce: ' + (complete ? verdict.flipped.length : 'not judged (partial run)'), '',
  '## Invariants', '', ...INVARIANTS.map(i => '- ' + i.id + ': ' + i.rule), '',
  '## Violations by invariant and scenario', '', '| invariant | scenario | states | known | example |', '| --- | --- | --- | --- | --- |',
  ...[...groups.values()].map(g => '| ' + g.invariant + ' | ' + g.scenario + ' | ' + g.count + ' | ' + (entryOf(g)?.id ?? '**NEW**') + ' | ' + [...g.details][0].replace(/\|/g, '/') + ' (' + viewName(g.example.view) + ', ' + g.example.finish + ' ' + g.example.lang + ') |'), '',
];
if (verdict.flipped.length) lines.push('## Fixed: delete these known-bugs.json entries', '', ...verdict.flipped.map(e => '- ' + e.id + ' (' + e.invariant + ' on ' + e.scenario + '): ' + e.ref), '');
writeFileSync(resolve(out, 'report.md'), lines.join('\n'));
writeFileSync(resolve(out, 'report.json'), JSON.stringify({ cfg, states: states.length, violations, unexpected: verdict.unexpected, flipped: verdict.flipped.map(e => e.id) }, null, 1));
console.log(lines.slice(0, 9).join('\n'));
if (verdict.unexpected.length) console.log('UNEXPECTED:\n' + verdict.unexpected.slice(0, 20).map(v => '  ' + v.invariant + ' ' + v.scenario + ' ' + viewName(v.view) + ' ' + v.finish + ' ' + v.lang + ': ' + v.detail).join('\n'));
process.exit(verdict.unexpected.length || verdict.flipped.length ? 1 : 0);
