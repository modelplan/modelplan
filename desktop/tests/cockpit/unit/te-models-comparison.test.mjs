// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildModelsComparison } from '../../../cockpit/.tmp/compiled/src/skins/te/models-comparison.js';

const level = (effort, ability, cost, time = null) => ({ effort, label: effort, ability, cost, time });
const model = (id, ability, cost, extra = {}) => ({
  model: { id, name: id, recommended: 'medium', efforts: [level('medium', ability, cost)] },
  used: false,
  ...extra,
});
const base = model('base', 20, 5, { used: true });
const costly = model('costly', 24, 9, { used: true });
const upgrade = model('upgrade', 22, 6);
const saving = model('saving', 19.5, 4);
const weak = model('weak', 17, 2);
const beaten = model('beaten', 18, 8);
const single = {
  ...base,
  usedEfforts: new Set(['medium']),
  model: { ...base.model, efforts: [level('low', 16, 2), ...base.model.efforts, level('high', 23, 8), level('max', null, 12)] },
};

const nine = Array.from({ length: 9 }, (_, index) => model(String(index), 20 + index, 5 + index, { used: true }));

for (const scenario of [
  { name: 'all subscriptions, with recommendations and unused alternatives', models: [base, costly, upgrade, saving, weak, beaten],
    points: ['base', 'costly', 'upgrade', 'saving', 'weak'], used: ['base', 'costly'], count: 2, anchor: 'base' },
  { name: 'nine used, including an explicitly selected ninth model', models: nine, selected: '8',
    points: nine.map(entry => entry.model.id), used: nine.map(entry => entry.model.id), count: 9, anchor: '8',
    // '7' is the strongest cheaper of the selected ninth: an answer is named before a more used model.
    unnamed: ['6'] },
  { name: 'one used, with named hollow alternatives and a beaten filler', models: [base, upgrade, saving, beaten],
    points: ['base', 'upgrade', 'saving', 'beaten'], used: ['base'], count: 1, anchor: 'base' },
  { name: 'beaten fillers stop at four points', models: [base, upgrade, saving, beaten, model('other beaten', 11, 9)],
    points: ['base', 'upgrade', 'saving', 'beaten'], used: ['base'], count: 1, anchor: 'base' },
  { name: 'subscription with a pair, even when the second model was unused', models: [base, costly, upgrade, saving], ids: ['base', 'upgrade'],
    points: ['base', 'upgrade'], used: ['base'], count: 1, anchor: 'base' },
  { name: 'subscription with a single model unfolds published levels', models: [single, costly], ids: ['base'],
    points: ['base:low', 'base:medium', 'base:high'], used: ['base:medium'], count: 1, anchor: 'base:medium' },
  { name: 'empty range falls back to most recently used in scope', models: [
    model('older', 30, 9, { lastUsedAt: 100 }), model('recent', 19, 4, { lastUsedAt: 200 }), model('outside', 40, 10, { lastUsedAt: 300 }),
  ], ids: ['older', 'recent'], points: ['older', 'recent'], used: [], count: 0, anchor: 'recent' },
  { name: 'empty range with no history falls back to strongest recommendation', models: [saving, upgrade, model('unscored', null, 1)],
    points: ['saving', 'upgrade'], used: [], count: 0, anchor: 'upgrade' },
  { name: 'empty subscription scope', models: [base, costly], ids: [],
    points: [], used: [], count: 0, anchor: undefined },
  { name: 'unscored used model cannot supply a plotted baseline', models: [model('unscored', null, 3, { used: true }), saving],
    points: ['saving'], used: [], count: 1, anchor: 'saving' },
]) {
  test(scenario.name, () => {
    const { points, base: anchor, usedCount } = buildModelsComparison(scenario.models, {
      subscriptionModelIds: scenario.ids && new Set(scenario.ids),
      selectedModelId: scenario.selected,
    });
    const id = point => scenario.ids?.length === 1 ? point.modelId + ':' + point.effort : point.modelId;
    assert.deepEqual(points.map(id), scenario.points);
    assert.deepEqual(points.filter(point => point.used).map(id), scenario.used);
    assert.deepEqual(points.filter(point => !point.named).map(id), scenario.unnamed ?? []);
    assert.equal(usedCount, scenario.count);
    assert.equal(anchor && id(anchor), scenario.anchor);
  });
}

for (const { name, models, verdict, stronger, cheaper } of [
  { name: 'cheapest stronger and strongest cheaper are independent selections', models: [base, costly, upgrade, saving, weak],
    verdict: 'stronger-cost-more', stronger: ['upgrade', 2, 1.2, false], cheaper: ['saving', -0.5, 0.8, true] },
  { name: 'a stronger cheaper option appears in both answers', models: [base, model('both', 22, 3), saving],
    verdict: 'stronger-cost-less', stronger: ['both', 2, 0.6, false], cheaper: ['both', 2, 0.6, false] },
  { name: 'a stronger equal-cost option does not qualify as cheaper', models: [base, model('same', 22, 5)],
    verdict: 'stronger-at-same-cost', stronger: ['same', 2, 1, false], cheaper: null },
  { name: '0.815 inclusive is close and gives no stronger answer', models: [base, model('close', 20.815, 4), weak],
    verdict: 'no-stronger', stronger: null, cheaper: ['close', 20.815 - 20, 0.8, true] },
  { name: 'past 0.815 is stronger', models: [base, model('above', 20.816, 6)],
    verdict: 'stronger-cost-more', stronger: ['above', 20.816 - 20, 1.2, false], cheaper: null },
  { name: 'no model with published ability and cost means no verdict', models: [model('unscored', null, 2)],
    verdict: null, stronger: null, cheaper: null },
]) {
  test(name, () => {
    const result = buildModelsComparison(models);
    const answer = entry => entry && [entry.point.modelId, entry.abilityDelta, entry.costRatio, entry.close];
    assert.equal(result.verdict, verdict);
    assert.deepEqual(Object.keys(result.answers), ['cheapestStronger', 'strongestCheaper', 'fastest']);
    assert.equal(result.answers.fastest, null, 'no published time, no estimate');
    assert.deepEqual(answer(result.answers.cheapestStronger), stronger);
    assert.deepEqual(answer(result.answers.strongestCheaper), cheaper);
  });
}

const timed = (id, ability, cost, time, extra = {}) => ({
  model: { id, name: id, recommended: 'medium', efforts: [level('medium', ability, cost, time)] },
  used: false,
  ...extra,
});
const tentative = (id, ability, cost, extra = {}) => ({
  model: { id, name: id, recommended: 'medium', efforts: [{ ...level('medium', ability, cost, 10), provisional: true }] },
  used: false,
  ...extra,
});
const ids = result => result.points.map(point => point.modelId);
const drawn = (models, options) => ids(buildModelsComparison(models, options));

test('the fastest answer reads published task time, with its ability and price', () => {
  const lit = timed('lit', 20, 5, 100, { used: true });
  const { answers } = buildModelsComparison([lit, timed('quick', 19, 7, 50, { used: true }), timed('slower', 22, 8, 200),
    timed('untimed', 21, 6, null), timed('zero', 21, 6, 0)]);
  const { point, speedRatio, costRatio, abilityDelta } = answers.fastest;
  assert.deepEqual([point.modelId, speedRatio, costRatio, abilityDelta], ['quick', 2, 1.4, -1]);
  assert.equal(answers.cheapestStronger.speedRatio, null, 'the cheapest stronger one publishes no time');
});

test('nothing faster, or no time on the lit model, gives no fastest answer', () => {
  const slower = timed('slower', 22, 6, 200);
  assert.equal(buildModelsComparison([timed('lit', 20, 5, 100, { used: true }), slower]).answers.fastest, null);
  assert.equal(buildModelsComparison([timed('lit', 20, 5, null, { used: true }), slower]).answers.fastest, null);
});

test('unused models: not dominated ones, frontier first, fill the places the used ones leave', () => {
  // The cheap used one answers "strongest cheaper", so no unused model has to be drawn for that row.
  const used = [...Array.from({ length: 5 }, (_, index) => model('used' + index, 20, 5, { used: true })), model('cheap', 17, 4, { used: true })];
  assert.deepEqual(drawn([...used,
    model('same price, close', 20.5, 5), model('off frontier', 24, 9), model('frontier', 25, 8), model('top', 30, 12),
  ]).slice(6), ['frontier', 'top']);
});

test('at the same price a used model within the tie gap beats an unused one', () => {
  assert.deepEqual(drawn([base, costly, upgrade, saving, model('same price, close', 20.5, 5)]),
    ['base', 'costly', 'upgrade', 'saving']);
});

test('selecting an unused model takes no ring place and never moves the rings', () => {
  const used = Array.from({ length: 7 }, (_, index) => model('used' + index, 20, 5, { used: true }));
  const models = [...used, model('ring', 25, 8), model('lit', 15, 9)];
  const rings = [...used.map(entry => entry.model.id), 'ring'];
  assert.deepEqual(drawn(models), rings);
  const lit = buildModelsComparison(models, { selectedModelId: 'lit' });
  assert.deepEqual(ids(lit), [...rings, 'lit']);
  // The ring is an answer about the lit model, so it takes a name and the least used one gives it up.
  assert.deepEqual(lit.points.filter(point => !point.named).map(point => point.modelId), ['used6']);
});

test('names go to used models before unused ones, whatever order they arrive in', () => {
  const used = Array.from({ length: 8 }, (_, index) => model('used' + index, 20, 5, { used: true }));
  const { points } = buildModelsComparison([model('unused', 20, 9), ...used], { showAll: true });
  assert.deepEqual(points.filter(point => !point.named).map(point => point.modelId), ['unused']);
});

test('a model an answer names is named before a used one, and is marked', () => {
  const used = Array.from({ length: 8 }, (_, index) => model('used' + index, 20, 5, { used: true }));
  const { points } = buildModelsComparison([model('stronger', 30, 9), ...used], { showAll: true });
  const stronger = points.find(point => point.modelId === 'stronger');
  assert.deepEqual([stronger.named, stronger.answer], [true, true]);
  assert.equal(points.filter(point => point.named).length, 8);
});

test('where no point qualifies the table takes the nearest one and says so', () => {
  const lit = timed('lit', 20, 5, 100, { used: true });
  const { rows, answers } = buildModelsComparison([lit, timed('weaker', 15, 9, 200)]);
  assert.deepEqual(Object.values(answers), [null, null, null]);
  assert.deepEqual(Object.values(rows).map(row => [row.point.modelId, row.nearest]), [['weaker', true], ['weaker', true], ['weaker', true]]);
});

test('show all models removes the filter and the cap', () => {
  const models = [...nine, model('beaten', 18, 40), model('other', 40, 50)];
  assert.equal(drawn(models).length, 9);
  const all = buildModelsComparison(models, { showAll: true });
  assert.deepEqual(ids(all), models.map(entry => entry.model.id));
  assert.equal(all.points.filter(point => point.named).length, 8);
});

test('a subscription whose roster scores down to one model unfolds its levels', () => {
  const result = buildModelsComparison([single, costly], { subscriptionModelIds: new Set(['base', 'not published']) });
  assert.equal(result.mode, 'levels');
  assert.deepEqual(result.points.map(point => point.effort), ['low', 'medium', 'high']);
});

test('a tentative ability is drawn but never compared with another model', () => {
  const lit = timed('lit', 20, 5, 100, { used: true });
  const beside = buildModelsComparison([lit, tentative('tentative', 30, 3)]);
  assert.deepEqual(ids(beside), ['lit', 'tentative']);
  assert.equal(beside.verdict, null);
  assert.deepEqual(Object.values(beside.answers), [null, null, null]);
  const onIt = buildModelsComparison([lit, tentative('tentative', 30, 3)], { selectedModelId: 'tentative' });
  assert.equal(onIt.verdict, null);
  assert.deepEqual(Object.values(onIt.answers), [null, null, null]);
  assert.equal(buildModelsComparison([tentative('tentative', 30, 3), upgrade]).base.modelId, 'upgrade');
});

const answered = result => Object.values(result.rows).map(row => row.point.modelId);

// #2855: the verdict and the answers speak of every offered model, and what they name is drawn.
test('the answers are chosen from every offered model, also one no ring would show, and are drawn', () => {
  const used = [timed('lit', 20, 5, 100, { used: true }),
    ...['a', 'b', 'c'].map(id => timed(id, 20, 5, 200, { used: true }))];
  const quick = buildModelsComparison([...used, timed('quick', 19, 9, 10)]);
  assert.equal(quick.answers.fastest.point.modelId, 'quick', 'beaten on price and ability, and still the fastest');
  assert.equal(quick.rows.fastest.nearest, false);
  assert.deepEqual(ids(quick), ['lit', 'a', 'b', 'c', 'quick']);
  assert.ok(quick.points.find(point => point.modelId === 'quick').named);
});

test('the cheapest stronger one is not lost to the ring cap', () => {
  const used = Array.from({ length: 5 }, (_, index) => model('used' + index, 20 + index, 5 + index, { used: true }));
  const unused = Array.from({ length: 6 }, (_, index) => model('next' + index, 30 + 5 * index, 10 + index));
  const result = buildModelsComparison([...used, ...unused], { selectedModelId: 'used4' });
  assert.equal(result.answers.cheapestStronger.point.modelId, 'next0');
  assert.ok(ids(result).includes('next0'));
  assert.equal(ids(result).length, 8, 'the answer takes a ring place');
});

test('with eight or more used the answers are drawn all the same, and the verdict counts them', () => {
  const result = buildModelsComparison([...nine, model('stronger', 40, 50)], { selectedModelId: '8' });
  assert.equal(result.verdict, 'stronger-cost-more');
  assert.equal(result.answers.cheapestStronger.point.modelId, 'stronger');
  assert.deepEqual(ids(result).slice(-1), ['stronger']);
});

test('what "show all models" adds is drawn and never changes the verdict or the rows', () => {
  const used = [timed('lit', 20, 5, 100, { used: true }), timed('next', 22, 8, 50)];
  const extras = [timed('retired', 30, 1, 5, { used: true, extra: true }), timed('unoffered', 40, 2, 4, { extra: true })];
  const plain = buildModelsComparison(used);
  for (const entries of [[...used, ...extras], [...extras, ...used]]) {
    const all = buildModelsComparison(entries, { showAll: true });
    assert.equal(all.base.modelId, 'lit');
    assert.equal(all.verdict, plain.verdict);
    assert.deepEqual(answered(all), answered(plain));
    assert.equal(all.points.length, 4);
  }
  // Nothing used and nothing chosen: the strongest offered one is compared from, not the strongest drawn.
  const resting = buildModelsComparison([timed('next', 22, 8, 50), ...extras], { showAll: true });
  assert.equal(resting.base.modelId, 'next');
  // One offered model keeps its levels.
  const levels = buildModelsComparison([single, timed('unoffered', 40, 2, 4, { extra: true })],
    { showAll: true, subscriptionModelIds: new Set(['base', 'unoffered']) });
  assert.equal(levels.mode, 'levels');
  assert.equal(levels.verdict, buildModelsComparison([single], { subscriptionModelIds: new Set(['base']) }).verdict);
  assert.deepEqual(ids(levels), ['base', 'base', 'base', 'unoffered']);
});
