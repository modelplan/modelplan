// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { teEdgeFixture } from '../te-edge-fixture.mjs';

linkCompiledStudy();
const { comparisonPoints } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');

function fixture(used, unused) {
  return Array.from({ length: used + unused }, (_, i) => ({
    model: { id: String(i), name: 'Model ' + i, recommended: 'medium',
      efforts: [{ effort: 'medium', label: 'Medium', ability: 10 + i, cost: 1 + i, time: 30, star: true }] },
    current: null, base: null, unused: i >= used,
  }));
}

test('#3581 the 2525 capture can identify the folded High point for both outside tiers', async () => {
  const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
  const { entryLower } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models-entry.js');
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  const harness = readFileSync(new URL('../../../native/tools/ci/design-capture-pilot/DesignCapture2487.swift', import.meta.url), 'utf8');
  const script = harness.split('private static let reviewScenes = """')[1].split('"""')[0];
  const reviewScene = Function(script + '\nreturn reviewScene')();
  for (const tier of ['extreme', 'none']) {
    const { details } = reviewScene(teEdgeFixture, tier, '2026-12-24T12:00:00Z', 'zai', { en: 'ZCode', zh: 'ZCode' });
    const keys = details.publishedModels.map(model => {
      const session = details.recentSessions.find(row => row.model === model.id);
      const current = session?.effort ?? null;
      return { model, current, base: current, unused: !session };
    });
    const selected = keys[0];
    assert.equal(selected.current, tier);
    const chart = modelMap(keys, selected, null, false, 'en').html;
    const lower = entryLower(keys, selected, false, {}, 'en');
    assert.match(lower, /data-role="te-base">vs Model 1 /);
    assert.doesNotMatch(chart, /data-role="te-preview-point"/);
    assert.match(chart, /data-role="te-lit-model" data-model-id="comparison-0" data-cost="3" role="img"/);
  }
});

test('nine used and six unused: nine used positions, no rings, nine in header', () => {
  const models = fixture(9, 6);
  const result = comparisonPoints(models, models[0]);
  assert.equal(result.used.length, 9);
  assert.equal(result.named.size, 8);
  assert.equal(result.rings.length, 0);
  assert.equal(result.count, 9);
});

test('five used and six unused: five used and three rings', () => {
  const models = fixture(5, 6);
  const result = comparisonPoints(models, models[0]);
  assert.equal(result.used.length, 5);
  assert.equal(result.rings.length, 3);
});

test('ninth selected: every used position stays, and the selected name is one of eight', () => {
  const models = fixture(9, 6);
  const result = comparisonPoints(models, models[8]);
  assert.deepEqual(result.used.map(({ key }) => key), models.slice(0, 9));
  assert.equal(result.named.size, 8);
  // The selected one, the models the answers name, then the most used.
  const answered = result.used.filter(({ answer }) => answer).map(({ key }) => key);
  assert.ok(answered.length > 0);
  assert.ok([models[8], ...answered, ...models.slice(0, 8 - 1 - answered.length)].every(model => result.named.has(model)));
  assert.equal(result.count, 9);
});

test('unused selection keeps the number of ring places and the used count', () => {
  const models = fixture(5, 6);
  const before = comparisonPoints(models, models[0]);
  const after = comparisonPoints(models, models[10]);
  // The selection moves a ring only by what the answers about it name (#2855): those take the first places.
  const answers = after.rings.filter(({ answer }) => answer).map(({ key }) => key);
  assert.deepEqual(answers, [models[9]]);
  const places = after.rings.map(({ key }) => key).filter(key => key !== models[10] && !answers.includes(key));
  assert.ok(places.every(key => before.rings.some(ring => ring.key === key)));
  // The selected unused model is drawn beside them as the lit point and takes none of their places.
  assert.equal(after.rings.length, before.rings.length + 1);
  assert.equal(after.rings.find(({ key }) => key === models[10]).lit, true);
  assert.equal(after.count, 5);
});

// The actual SVG seam keeps every used position, lights the selected one and draws no line.
test('the ninth model selection renders nine points, the selected one lit under the cross', async () => {
  const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  const models = fixture(9, 6);
  const rendered = modelMap(models, models[8], null, false, 'en').html;
  assert.equal((rendered.match(/class="used-model"/g) ?? []).length, 8);
  assert.equal((rendered.match(/class="used-model lit-model"/g) ?? []).length, 1);
  assert.equal((rendered.match(/<g class="focus">/g) ?? []).length, 0);
  // The one ring is the cheapest stronger model, drawn although the used ones leave no place (#2855).
  assert.equal((rendered.match(/class="unused-model"/g) ?? []).length, 1);
  assert.match(rendered, /data-role="te-selected-cross"/);
  assert.match(rendered, /9 used · 1 unused shown/);
});


test('a used model excluded by a verified roster does not take a chart place', () => {
  const models = fixture(5, 6);
  models[4].chartExcluded = true;
  const result = comparisonPoints(models, models[0]);
  assert.equal(result.count, 4);
  assert.deepEqual(result.used.map(({ key }) => key), models.slice(0, 4));
  assert.equal(result.rings.length, 4);
});

test('show all includes dominated unused models and removes the eight-point cap', () => {
  const models = fixture(9, 6);
  models[14].model.efforts[0].ability = 1;
  const result = comparisonPoints(models, models[0], true);
  assert.equal(result.used.length, 9);
  assert.equal(result.rings.length, 6);
  assert.equal(result.rings.at(-1).key, models[14]);
});

test('the best-value boundary starts at the selected ladder’s cheaper tier and excludes unused rings', async () => {
  const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
  const models = fixture(2, 1);
  models[0].model.efforts.push({ effort: 'low', label: 'Low', ability: 5, cost: 0.5, time: 30 });
  // Previewing the cheaper tier keeps the ladder unfolded.
  const chart = modelMap(models, models[0], 'low', false, 'en').html;
  const [, boundary] = chart.match(/data-role="te-frontier"><polyline points="([^"]+)"/);
  const [, selected] = chart.match(/<g class="focus"><polyline points="([^"]+)"/);
  const [, ringX, ringY] = chart.match(/class="unused-model" cx="([^"]+)" cy="([^"]+)"/);
  assert.equal(boundary.split(' ')[0], selected.split(' ')[0]);
  assert.ok(!boundary.split(' ').includes(ringX + ',' + ringY));
});

// #2117: a tentative (provisional) effort is drawn like any other point, but is never compared across models.
const tentative = model => { model.model.efforts[0].provisional = true; return model; };
const point = (model, ability, cost) => Object.assign(model.model.efforts[0], { ability, cost });

test('a provisional used model does not dominate an unused model', () => {
  // Four used points, so a beaten model is not needed to fill the chart.
  const models = fixture(4, 1);
  const [used, , , , unused] = models;
  // The other used ones answer the three rows, so the unused one is drawn only if nothing dominates it.
  [[20, 1], [15, 50], [5, 1.5], [5, 52]].forEach(([ability, cost], i) => point(models[i], ability, cost));
  point(unused, 10, 2);
  assert.equal(comparisonPoints(models, used).rings.length, 0);
  tentative(used);
  assert.deepEqual(comparisonPoints(models, used).rings.map(({ key }) => key), [unused]);
});

test('a provisional unused model is not dominated and keeps the ordinary ring', async () => {
  const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  const [used, unused] = fixture(1, 1);
  point(used, 20, 1);
  point(unused, 10, 2);
  tentative(unused);
  assert.deepEqual(comparisonPoints([used, unused], used).rings.map(({ key }) => key), [unused]);
  assert.match(modelMap([used, unused], used, null, false, 'en').html,
    /<circle class="unused-model" cx="[^"]+" cy="[^"]+" r="2\.5"\/>/);
});

test('a provisional unused model neither skips another one nor leads the unused frontier', () => {
  const [used, first, second] = fixture(1, 2);
  point(used, 10, 100);
  point(first, 90, 1);
  point(second, 50, 2);
  tentative(first);
  assert.deepEqual(comparisonPoints([used, first, second], used).rings.map(({ key }) => key).sort((a, b) => a.model.id - b.model.id),
    [first, second]);
  // With room for one ring only, the firm one takes it: the provisional one leads nothing.
  const capped = fixture(7, 2);
  capped.slice(0, 7).forEach((model, i) => point(model, 10 + i, 100 - i));
  point(capped[7], 90, 1);
  point(capped[8], 50, 2);
  tentative(capped[7]);
  assert.deepEqual(comparisonPoints(capped, capped[0]).rings.map(({ key }) => key), [capped[8]]);
});

test('a provisional model does not count towards the two a best-value line needs', async () => {
  const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  const models = fixture(2, 0);
  models[0].model.efforts.push({ effort: 'low', label: 'Low', ability: 5, cost: 0.5, time: 30 });
  // The entry view draws no best-value line at all; the unfolded levels do.
  assert.doesNotMatch(modelMap(models, models[0], null, false, 'en').html, /te-frontier/);
  assert.match(modelMap(models, models[0], 'low', false, 'en').html, /data-role="te-frontier"/);
  tentative(models[1]);
  const chart = modelMap(models, models[0], 'low', false, 'en').html;
  assert.doesNotMatch(chart, /te-frontier/);
  assert.match(chart, /<circle class="used-model" cx="[^"]+" cy="[^"]+" r="2\.5"\/>/);
});

test('a comparison with a provisional side never reads Close', async () => {
  const { compareModels } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/comparison.js');
  const ability = (selected, other, locale) => {
    const screen = { appearance: { locale }, text: key => key, chartModels: [selected, other] };
    return compareModels(screen, selected, other).match(/data-role="comparison-value">([^<]*)</)[1];
  };
  for (const [locale, close] of [['en', 'Similar'], ['zh-CN', '接近']]) {
    const pair = () => { const models = fixture(2, 0); point(models[1], 10.5, 2); return models; };
    assert.equal(ability(...pair(), locale), close);
    const [selected, other] = pair();
    assert.equal(ability(tentative(selected), other, locale), '+5%');
    const [firm, unsure] = pair();
    assert.equal(ability(firm, tentative(unsure), locale), '+5%');
  }
});

test('the comparison denominator names a provisional baseline', async () => {
  const { compareModels } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/comparison.js');
  const head = (selected, other, locale) => compareModels(
    { appearance: { locale }, text: key => key, chartModels: [selected, other] }, selected, other).match(/<small>([^<]*)</)[1];
  for (const [locale, firm, unsure] of [
    ['en', 'vs Model 0 ★M · compare only', 'vs Model 0 ★M (provisional) · compare only'],
    ['zh-CN', '比 Model 0 ★M · 只是比较', '比 Model 0 ★M（暂定） · 只是比较'],
  ]) {
    const [selected, other] = fixture(2, 0);
    assert.equal(head(selected, tentative(other), locale), firm);
    assert.equal(head(tentative(selected), other, locale), unsure);
  }
});
