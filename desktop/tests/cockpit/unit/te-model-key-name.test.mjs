// SPDX-License-Identifier: MIT
// #2505: a TE model key's accessible name replaces its printed content, so it says the effort and the ★ the key shows.
import assert from 'node:assert/strict';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { paintKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/controls.js');
// The key measures its name on a canvas; without one it prints the short name, which the accessible name ignores.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const button = () => {
  const attributes = new Map();
  return { dataset: {}, disabled: false, title: '', innerHTML: '', textContent: '',
    setAttribute: (name, value) => attributes.set(name, String(value)),
    getAttribute: name => attributes.get(name) ?? null,
    removeAttribute: name => attributes.delete(name) };
};
const key = (name, current, recommended = 'medium', unlisted = false) => ({ unlisted, current,
  model: { id: name, name, recommended, efforts: unlisted ? [] : ['low', 'medium', 'high', 'xhigh', 'max'].map(effort => ({ effort })) } });

function deck(locale, models) {
  const modelButtons = Array.from({ length: 4 }, button);
  const c = { appearance: { locale }, models, modelButtons, subKeys: [], rows: [], range: 'today', modelID: '', more: false,
    legends: new Map(), root: { querySelector: () => ({ style: { setProperty() {} } }) }, buttons: () => [], text: name => name };
  const paint = () => paintKeys(c, undefined, false, [], []);
  paint();
  return { paint, names: () => modelButtons.map(entry => entry.getAttribute('aria-label')), prints: () => modelButtons.map(entry => entry.innerHTML) };
}

test('#2490 model keys measure once more with the loaded font after multiple paints', async t => {
  const fonts = { status: 'loading', ready: Promise.resolve() };
  let measures = 0;
  t.mock.method(document, 'createElement', () => ({ getContext: () => ({
    measureText(text) {
      if (text !== 'DeepSeek V4 Pro') return { width: text.length * 5 };
      measures++;
      return { width: measures <= 2 ? 60 : 45 };
    },
  }) }));
  const originalStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => 'sans-serif' });
  document.fonts = fonts;
  t.after(() => {
    delete document.fonts;
    globalThis.getComputedStyle = originalStyle;
  });
  const { paint, prints } = deck('en', [key('DeepSeek V4 Pro', 'high')]);
  paint();
  assert.match(prints()[0], /<span>DeepSeek<\/span>/);
  assert.match(prints()[0], /<span>V4 Pro<\/span>/);
  // WebKit can still report loading when the ready callback runs.
  await fonts.ready;
  await Promise.resolve();
  assert.equal(measures, 3);
  assert.match(prints()[0], /<span>DeepSeek V4 Pro<\/span>/);
});

const words = {
  en: { tiers: ['Low', 'Medium', 'High', 'XHigh', 'Max'], star: 'Recommended', unlisted: ' · Unlisted' },
  'zh-CN': { tiers: ['低', '中', '高', '超高', '最高'], star: '推荐档', unlisted: ' · 未收录' },
};

for (const [locale, { tiers, star, unlisted }] of Object.entries(words)) {
  test(`#2505 a model key says its current effort and the recommendation it shows (${locale})`, () => {
    const { names, prints } = deck(locale, [key('Alpha', 'high'), key('Beta', 'medium'), key('Gamma', null, 'xhigh')]);
    assert.deepEqual(names().slice(0, 3), [`Alpha · ${tiers[2]}`, `Beta · ${tiers[1]} · ${star}`, `Gamma · ${tiers[3]} · ${star}`]);
    // The same three keys print H, ★M and ★XH.
    assert.deepEqual(prints().slice(0, 3).map(html => html.match(/<b>(.*?)<\/b>/)[1]),
      ['H', '<i class="star">★</i>M', '<i class="star">★</i>XH']);
  });

  test(`#2505 a model key's name follows its effort (${locale})`, () => {
    const entry = key('Alpha', 'low');
    const { paint, names } = deck(locale, [entry]);
    assert.equal(names()[0], `Alpha · ${tiers[0]}`);
    entry.current = 'medium';
    paint();
    assert.equal(names()[0], `Alpha · ${tiers[1]} · ${star}`);
    entry.current = 'max';
    paint();
    assert.equal(names()[0], `Alpha · ${tiers[4]}`);
  });

  test(`#2505 keys that show no effort gain nothing (${locale})`, () => {
    // No current and no published recommendation; an effort the key prints as —; an unlisted model, whose key prints the marker.
    const { names } = deck(locale, [key('Alpha', null, ''), key('Beta', 'minimal'), key('Aurora', 'high', '', true)]);
    // The fourth key, More, is disabled with three models and keeps its own name.
    assert.deepEqual(names(), ['Alpha', 'Beta', 'Aurora' + unlisted, 'moreModels']);
  });

  test(`#2505 blank keys and the More key keep their names (${locale})`, () => {
    const models = locale === 'en' ? 'Models' : '模型';
    assert.deepEqual(deck(locale, [key('Alpha', null, '')]).names(), ['Alpha', `${models} 2`, `${models} 3`, 'moreModels']);
    assert.equal(deck(locale, ['A', 'B', 'C', 'D'].map(name => key(name, 'high'))).names()[3], null);
  });
}
