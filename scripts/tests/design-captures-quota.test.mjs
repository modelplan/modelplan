// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { definitions } from '../../desktop/cockpit/generated/wire.ts';
import { conforms } from '../../desktop/cockpit/src/schema.ts';
import { teEdgeFixture } from '../../desktop/tests/cockpit/te-edge-fixture.mjs';
import { plan, readCaptures } from '../design-captures-plan.mjs';

test('#4205 pictures both Quota views in both finishes and languages', () => {
  const result = plan('Design-captures: 4205-te-quota', readCaptures());
  assert.equal(result.error, undefined);
  assert.equal(result.npm, true);
  const [scene] = result.scenarios;
  const file = scene.harnessFiles.find(path => path.endsWith('DesignCapture4205.swift'));
  const harness = readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
  assert.ok(harness.includes('func ' + scene.filter.split('/')[1] + '()'));
  const pictures = [...harness.matchAll(/page\.image\("([\w-]+)"\)/g)].map(match => match[1]);
  assert.deepEqual(pictures, ['deck-quota-all', 'deck-quota-one']);
  assert.deepEqual(scene.outputs, ['manifest.json', ...pictures.flatMap(name =>
    ['silver', 'black'].flatMap(finish => ['en-US', 'zh-CN'].map(locale => `${name}-${finish}-${locale}.png`)))]);
});

test('#4205 the engine response carries an hour forecast, paid use, a late reading and past weeks', () => {
  const data = teEdgeFixture('quota-verdict', '2026-12-30T10:00:00Z');
  assert.ok(conforms(JSON.parse(JSON.stringify(data)), { $ref: '#/$defs/CockpitData' }, definitions));
  const [codex, claude] = data.projection.rows.map(row => row.accounts[0]);
  assert.deepEqual(codex.quotaDisplay[0].conclusion.span, { count: 18, unit: 'hours' });
  assert.equal(claude.quotaDisplay[0].conclusion.payAsYouGo, true);
  const days = data.history.quotaDays.find(entry => entry.subscriptionRef === codex.subscriptionRef);
  assert.equal(days.days.at(-1).since, '2026-12-30T09:10:00Z');
  assert.equal(days.days.at(-1).today, true);
  assert.equal(days.days.length, 4);
  const weeks = data.history.cycles.find(entry => entry.subscriptionRef === codex.subscriptionRef);
  assert.deepEqual(weeks.pastQuotaWeeks, { state: 'some_ran_out', counted: 8, ranOut: 3, lasted: 5, averageLeft: 35 });
});
