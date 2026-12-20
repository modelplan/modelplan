// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { shortModelName } from '../../../cockpit/.tmp/compiled/src/short-model-name.js';

test('Shared model labels retain family, version and distinguishing snapshot dates', () => {
  const vectors = JSON.parse(readFileSync(new URL('../../../cockpit/src/model-name-vectors.json', import.meta.url)));
  for (const { names, short } of vectors) {
    assert.deepEqual(names.map(name => shortModelName(name, names)), short);
  }
});
