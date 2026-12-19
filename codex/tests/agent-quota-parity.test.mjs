import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readQuota } from '../quota.mjs';

const skill = fileURLToPath(new URL('../../skills/model-plan/scripts/quota.py', import.meta.url));

test('the same engine summary reaches both agent-facing paths unchanged', async () => {
  const home = mkdtempSync(join(tmpdir(), 'modelplan-agent-quota-'));
  try {
    const cli = join(home, 'modelplan');
    const fixture = { schemaVersion: 1, status: 'ok', evaluatedAt: '2026-10-14T10:00:00Z', rows: [
      { id: 'codex', state: 'fresh', accounts: [{ valueState: 'current', windows: [{ remainingPercent: 28, current: true }] }] },
      { id: 'claude', state: 'stale', accounts: [{ valueState: 'retained', windows: [{ remainingPercent: 12, current: false }] }] },
      { id: 'cursor', state: 'failed', accounts: [] },
    ] };
    for (const report of [fixture, { schemaVersion: 1, status: 'unavailable', reason: 'engine_unavailable', rows: [] }]) {
      writeFileSync(cli, `#!/bin/sh\n[ "$*" = 'agent-quota --json' ] || exit 2\ncat <<'JSON'\n${JSON.stringify(report)}\nJSON\n`);
      chmodSync(cli, 0o700);
      const python = JSON.parse(execFileSync('python3', [skill], { env: { HOME: home, PATH: `${home}:/usr/bin:/bin` }, encoding: 'utf8' }));
      const plugin = await readQuota({ cli });
      assert.deepEqual(python, report);
      assert.deepEqual(plugin.summary, report);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});
