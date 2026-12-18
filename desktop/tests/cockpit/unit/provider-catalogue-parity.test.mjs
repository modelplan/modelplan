// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {providerCatalogue} from '../../../cockpit/.tmp/compiled/generated/providers.js';

test('generated TypeScript provider catalogue matches the normalized engine catalogue', () => {
  const expected = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/provider-descriptors.json', import.meta.url), 'utf8'));
  assert.deepEqual(providerCatalogue, expected);
});
