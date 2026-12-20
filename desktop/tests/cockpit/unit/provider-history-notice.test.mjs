// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { providerHistoryNotice } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage-data.js');
const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
const { createModelsPage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/models.js');

test('selected provider local history explains empty usage independently of quota', () => {
  const selected = { id: 'fixture', row: { id: 'antigravity', name: { en: 'Antigravity', zh: 'Antigravity' } }, consent: false };
  const now = Date.parse('2026-12-18T12:00:00Z');
  for (const [availability, message] of Object.entries({
    consent_required: 'Allow local history in Settings',
    not_detected: 'Local history not found',
    not_supported_yet: 'Local history format is not supported',
  })) {
    const data = { subscriptions: [], history: { coverage: 'unavailable', providerHistory: [{ tool: 'antigravity', availability }] } };
    const usage = usageHTML(data, [selected], [selected], selected, [], now, now, '30d', 'en', () => '', () => '', () => '');
    assert.match(usage.lower, new RegExp(message));
    const models = createModelsPage().render({ screenPage: 3, detected: [], local: name => name.en }, {
      model: { data }, appearance: { locale: 'en' }, rows: [selected], selected, models: [], preview: null,
    });
    assert.match(models.top, new RegExp(message));
    assert.equal(providerHistoryNotice(data, selected, 'en'), message);
    assert.equal(providerHistoryNotice(data, { row: { id: 'codex' } }, 'en'), undefined);
    assert.equal(providerHistoryNotice(data, undefined, 'en'), undefined);
  }
});
