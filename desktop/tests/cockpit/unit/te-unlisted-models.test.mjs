// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';

const { modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const at = '2026-11-04T12:00:00Z';
const now = Date.parse(at);
test('Model keys name readable unpublished models and reject unsafe display names', () => {
  const rows = [{ id: 'sub', account: { subscriptionRef: 'sub' } }];
  const data = { projection: { rows: [] }, subscriptions: [{ subscriptionRef: 'sub' }],
    details: { publishedModels: [] }, history: { coverage: 'local-history', usage: {
      measure: 'total-tokens', today: { subscriptionProjects: [{ subscriptionRef: 'sub', models: [
        { model: 'unpublished-id', modelDisplay: 'Aurora', tokens: 3000, lastObservedAt: at },
        { model: 'unknown', modelDisplay: 'secret-key', tokens: 2000, lastObservedAt: at },
      ] }] },
    } } };
  const keys = modelKeys(data, rows, 'today', now, false);
  assert.deepEqual(keys.map(key => [key.model.name, key.tokens, key.model.efforts, key.model.recommended]),
    [['Aurora', 3000, [], ''], ['Unknown model', 2000, [], '']]);
  assert.equal(modelKeys(data, rows, 'today', now, false, true, 'zh')[1].model.name, '未知型号');
});

test('Shared model names retain family, version and distinguishing snapshot dates', async () => {
  const { modelName } = await import('../../../cockpit/.tmp/compiled/src/model-name.js');
  const { readFileSync } = await import('node:fs');
  const vectors = JSON.parse(readFileSync(new URL('../../../cockpit/src/model-name-vectors.json', import.meta.url)));
  for (const { names, short } of vectors) {
    const result = names.map(name => modelName(name, undefined, 'en', names));
    assert.deepEqual(result.map(name => name.short), short);
    assert.deepEqual(result.map(name => name.label), names);
  }
  assert.equal(modelName(undefined, 'GPT-6.1 Terra').shortLabel, 'Terra 6.1 · Unlisted');
});
