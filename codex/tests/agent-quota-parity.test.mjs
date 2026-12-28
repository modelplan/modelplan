import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findCli, MIN_CLI, readQuota } from '../quota.mjs';
import { renderQuota } from '../render.mjs';

const skill = fileURLToPath(new URL('../../skills/model-plan/scripts/quota.py', import.meta.url));

test('doctor checks the Codex row and gives engine failure precedence', () => {
  const home = mkdtempSync(join(tmpdir(), 'modelplan-doctor-'));
  try {
    const cli = join(home, 'modelplan');
    const doctor = fileURLToPath(new URL('../doctor.cjs', import.meta.url));
    const check = report => {
      writeFileSync(cli, `#!/bin/sh
if [ "$1" = version ]; then echo modelplan ${MIN_CLI}; exit 0; fi
[ "$*" = 'agent-quota --json' ] || exit 2
echo '${JSON.stringify(report)}'
`, { mode: 0o700 });
      const result = spawnSync(process.execPath, [doctor, '--json', '--lang', 'en', '--codex', join(home, 'absent')], {
        env: { HOME: home, PATH: home + ':/usr/bin:/bin' }, encoding: 'utf8',
      });
      assert.equal(result.status, 1, 'Codex is absent, but the CLI can still report quota');
      return JSON.parse(result.stdout).checks.find(c => c.id === 'quota');
    };
    const rows = [{ id: 'claude', state: 'failed', accounts: [] },
      { id: 'codex', state: 'fresh', accounts: [{ valueState: 'current', windows: [{ current: true }] }] }];
    const report = { schemaVersion: 1, status: 'ok', rows };
    const fresh = check(report);
    assert.equal(fresh.status, 'ok');
    assert.match(fresh.detail, /fresh/);
    assert.equal(fresh.fix, null);
    assert.equal(check({ ...report, rows: rows.slice(0, 1) }).status, 'info');
    assert.equal(check({ ...report, status: 'unavailable' }).status, 'warn');
    rows[1].state = 'stale';
    assert.equal(check(report).status, 'warn');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('window ages use the engine evaluation time in both languages', () => {
  const windows = [{ role: 'session', observedAt: '2026-10-14T08:35:00Z' },
    { role: 'weekly', observedAt: '2026-10-14T10:01:00Z' },
    { role: 'other', observedAt: 'invalid' }];
  const summary = { status: 'ok', evaluatedAt: '2026-10-14T10:00:00Z',
    rows: [{ id: 'codex', state: 'fresh', accounts: [{ windows }] }] };
  const en = renderQuota({ summary }, 'en');
  assert.match(en, /seen 1h25m ago/);
  assert.match(en, /seen 0m ago/);
  assert.doesNotMatch(en, /seen (?:2026|invalid|NaN)/);
  assert.match(renderQuota({ summary }, 'zh'), /1时25分前观测/);
});

for (const lang of ['zh', 'en']) {
  test(`reset wording follows the tool row (${lang})`, () => {
    const row = (id, count) => ({
      id, state: 'fresh', accounts: [{ route: 'api', valueState: 'current', windows: [], resetCards: { count } }],
    });
    const summary = { status: 'ok', rows: [row('zcode', 2), row('codex', 2)] };
    const lines = renderQuota({ summary }, lang).split('\n').map(line => line.trim());
    const zcode = lines[lines.indexOf('zcode · fresh') + 2];
    assert.equal(zcode, lang === 'zh' ? '可用的重置机会 2 次' : '2 reset opportunities available');
    assert.doesNotMatch(zcode, /Codex|full reset|完整重置/);
    assert.equal(lines[lines.indexOf('codex · fresh') + 2], lang === 'zh'
      ? '2 次完整重置可用 · 需在 Codex 中自己兑换'
      : '2 full reset credit(s) available · redeem them in Codex yourself');
    if (lang === 'en') {
      const single = { status: 'ok', rows: [row('zcode', 1)] };
      assert.match(renderQuota({ summary: single }, lang), /1 reset opportunity available/);
    }
  });
}

for (const location of ['PATH', 'pinned', 'newer on PATH', 'local install']) {
  test(`the same engine summary reaches both agent-facing paths unchanged (${location})`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'modelplan-agent-quota-'));
    try {
      const cli = join(home, 'modelplan');
      const later = location === 'newer on PATH' ? join(home, 'second') : join(home, '.local', 'bin');
      const selected = location === 'pinned' ? join(home, '.cache', 'modelplan-cli', MIN_CLI, 'modelplan')
        : location === 'PATH' ? cli : join(later, 'modelplan');
      if (location === 'newer on PATH' || location === 'local install') {
        mkdirSync(later, { recursive: true });
        writeFileSync(cli, '#!/bin/sh\n[ "$1" = version ] && echo modelplan 0.5.1 || exit 2\n', { mode: 0o700 });
      }
      if (location === 'pinned') {
        mkdirSync(join(home, '.cache', 'modelplan-cli', MIN_CLI), { recursive: true });
        // An older CLI on PATH cannot answer agent-quota. Both readers must use the pin.
        writeFileSync(cli, '#!/bin/sh\nexit 2\n', { mode: 0o700 });
      }
      const env = { HOME: home, PATH: `${home}:${location === 'newer on PATH' ? later + ':' : ''}/usr/bin:/bin` };
      const fixture = { schemaVersion: 1, status: 'ok', evaluatedAt: '2026-10-14T10:00:00Z', rows: [
        { id: 'codex', state: 'fresh', accounts: [{ valueState: 'current', windows: [{ remainingPercent: 28, current: true }] }] },
        { id: 'claude', state: 'stale', accounts: [{ valueState: 'retained', windows: [{ remainingPercent: 12, current: false }] }] },
        { id: 'cursor', state: 'failed', accounts: [] },
      ] };
      for (const report of [fixture, { schemaVersion: 1, status: 'unavailable', reason: 'engine_unavailable', rows: [] }]) {
        writeFileSync(selected, `#!/bin/sh\nif [ "$1" = version ]; then echo modelplan ${MIN_CLI}; exit 0; fi\n[ "$*" = 'agent-quota --json' ] || exit 2\ncat <<'JSON'\n${JSON.stringify(report)}\nJSON\n`);
        chmodSync(selected, 0o700);
        assert.equal(findCli({ home, env }), selected);
        const python = JSON.parse(execFileSync('python3', [skill], { env, encoding: 'utf8' }));
        const plugin = await readQuota({ cli: findCli({ home, env }) });
        assert.deepEqual(python, report);
        assert.deepEqual(plugin.summary, report);
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
}
