// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const repo = new URL('../../../../', import.meta.url);
const wire = {
  generator: 'desktop/cockpit/generate-wire.mjs',
  inputs: ['schema/app-cli/app-server.json', 'schema/app-cli/provider-descriptors.json',
    'schema/app-cli/display-messages.json',
    // Hand-owned here: this generator only checks that no other file sits beside its own outputs.
    'desktop/cockpit/generated/hardware.ts', 'desktop/cockpit/generated/te-params.ts'],
  outputs: ['desktop/cockpit/generated/wire.ts', 'desktop/cockpit/generated/providers.ts'],
  schema: 'schema/app-cli/app-server.json',
  definition: 'CockpitData',
};
const hardware = {
  generator: 'scripts/generate-te-hardware.mjs',
  inputs: ['schema/te-hardware/v1/hardware.schema.json'],
  outputs: ['desktop/cockpit/generated/hardware.ts',
    'desktop/native/ModelPlanTEShell/Sources/ModelPlanShellInterface/HardwareV1.generated.swift'],
  schema: 'schema/te-hardware/v1/hardware.schema.json',
  definition: 'HardwareFrame',
};

// A copy of one generator and its inputs, with outputs generated afresh, so these tests do not depend on the committed files.
function fixture(t, { generator, inputs, outputs }) {
  const root = mkdtempSync(join(tmpdir(), 'cockpit-wire-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of [generator, ...inputs, ...outputs]) mkdirSync(dirname(join(root, path)), { recursive: true });
  for (const path of [generator, ...inputs]) copyFileSync(new URL(path, repo), join(root, path));
  const run = (...args) => {
    const result = spawnSync(process.execPath, [join(root, generator), ...args], { encoding: 'utf8' });
    assert.ifError(result.error);
    return result;
  };
  const generated = run();
  assert.equal(generated.status, 0, generated.stderr);
  const clean = run('--check');
  assert.equal(clean.status, 0, clean.stderr);
  return { root, check: () => run('--check') };
}

test('wire drift check rejects an obsolete generated cockpit output', t => {
  const { root, check } = fixture(t, wire);
  writeFileSync(join(root, 'desktop/cockpit/generated/providers-old.ts'), 'export {};\n');
  const obsolete = check();
  assert.equal(obsolete.status, 1, 'obsolete generated output must fail the check');
  assert.match(obsolete.stderr, /Unexpected generated cockpit entries: providers-old\.ts/);
});

for (const [name, target, drift] of [['wire', wire, /drift/], ['hardware', hardware, /Hardware v1 drift/]]) {
  test(`${name} outputs carry no schema hash line`, t => {
    const { root } = fixture(t, target);
    for (const path of target.outputs) assert.doesNotMatch(readFileSync(join(root, path), 'utf8'), /SHA-256/, path);
  });

  test(`${name} drift check rejects a generated file changed by hand`, t => {
    const { root, check } = fixture(t, target);
    for (const path of target.outputs) {
      const file = join(root, path), original = readFileSync(file);
      appendFileSync(file, '// edited by hand\n');
      const edited = check();
      assert.equal(edited.status, 1, `${path} changed by hand must fail the check`);
      assert.match(edited.stderr, drift);
      writeFileSync(file, original);
    }
  });

  test(`${name} drift check rejects a schema change without a new file`, t => {
    const { root, check } = fixture(t, target);
    const file = join(root, target.schema), schema = JSON.parse(readFileSync(file, 'utf8'));
    schema.$defs[target.definition].properties.addedByTest = { type: 'string' };
    writeFileSync(file, JSON.stringify(schema));
    const stale = check();
    assert.equal(stale.status, 1, 'a schema change without regeneration must fail the check');
    assert.match(stale.stderr, drift);
  });
}

test('the native Deck holds the fixed key names of the page strings', () => {
  const result = spawnSync(process.execPath, [new URL('desktop/cockpit/generate-fixed-keys.mjs', repo).pathname, '--check'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
