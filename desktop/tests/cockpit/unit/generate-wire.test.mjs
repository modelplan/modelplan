// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

test('wire drift check rejects an obsolete generated cockpit output', t => {
  const root = mkdtempSync(join(tmpdir(), 'cockpit-wire-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = new URL('../../../../', import.meta.url);
  const generator = 'desktop/cockpit/generate-wire.mjs';
  for (const path of [
    generator,
    'schema/app-cli/app-server.json',
    'schema/app-cli/provider-descriptors.json',
    ...['wire.ts', 'providers.ts', 'hardware.ts', 'te-params.ts']
      .map(name => `desktop/cockpit/generated/${name}`),
  ]) {
    const destination = join(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(new URL(path, repo), destination);
  }
  const check = () => spawnSync(process.execPath, [join(root, generator), '--check'], { encoding: 'utf8' });
  const clean = check();
  assert.ifError(clean.error);
  assert.equal(clean.status, 0, clean.stderr);

  writeFileSync(join(root, 'desktop/cockpit/generated/providers-old.ts'), 'export {};\n');
  const obsolete = check();
  assert.ifError(obsolete.error);
  assert.equal(obsolete.status, 1, 'obsolete generated output must fail the check');
  assert.match(obsolete.stderr, /Unexpected generated cockpit entries: providers-old\.ts/);
});
