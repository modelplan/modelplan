// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('generated TS provider catalogue matches the engine artifact', async () => {
  const { providerCatalogue } = await import('../../../cockpit/.tmp/compiled/generated/providers.js');
  const json = JSON.parse(await readFile(new URL('../../../../schema/app-cli/provider-descriptors.json', import.meta.url)));
  assert.deepEqual(providerCatalogue, json);
});
