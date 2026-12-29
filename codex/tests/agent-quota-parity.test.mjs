import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const finder = fileURLToPath(new URL('../hooks/find-cli.sh', import.meta.url));
const MIN_CLI = JSON.parse(readFileSync(new URL('../cli-pin.json', import.meta.url))).version;
const skill = fileURLToPath(new URL('../skills/model-plan/scripts/quota.py', import.meta.url));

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
        { id: 'codex', state: 'fresh', accounts: [{ valueState: 'current', resetCards: { count: 2 },
          windows: [{ remainingPercent: 28, current: true, observedAt: '2026-10-14T08:35:00Z' }] }] },
        { id: 'claude', state: 'stale', accounts: [{ valueState: 'retained', windows: [{ remainingPercent: 12, current: false }] }] },
        { id: 'cursor', state: 'failed', accounts: [] },
      ] };
      for (const report of [fixture, { schemaVersion: 1, status: 'unavailable', reason: 'engine_unavailable', rows: [] }]) {
        writeFileSync(selected, `#!/bin/sh\nif [ "$1" = version ]; then echo modelplan ${MIN_CLI}; exit 0; fi\n[ "$*" = 'agent-quota --json' ] || exit 2\ncat <<'JSON'\n${JSON.stringify(report)}\nJSON\n`);
        chmodSync(selected, 0o700);
        const found = execFileSync('sh', [finder], { env, encoding: 'utf8' }).trim();
        assert.equal(found, selected);
        const python = JSON.parse(execFileSync('python3', [skill], { env, encoding: 'utf8' }));
        const plugin = JSON.parse(execFileSync(found, ['agent-quota', '--json'], { env, encoding: 'utf8' }));
        assert.deepEqual(python, report);
        assert.deepEqual(plugin, report);
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
}
