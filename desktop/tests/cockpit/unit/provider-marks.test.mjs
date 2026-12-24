// SPDX-License-Identifier: MIT
// #2987: the Deck keys and the Glance rows and time strip printed "Gr" for Grok Build while the widget showed its mark.
// Every provider the descriptor declares, under every name a row may carry, has its mark on every cockpit surface, and
// the bundle ships the file. Letters are for a name no provider declares. The widget, Settings and first run are walked
// by ProviderMarkSurfacesTests (Swift).
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';

linkCompiledStudy();
const {providerCatalogue} = await import('../../../cockpit/.tmp/compiled/generated/providers.js');
const {providerMarkFile, engineMarkFile} = await import('../../../cockpit/.tmp/compiled/src/provider-marks.js');
const {brand, brandLegend} = await import('../../../cockpit/.tmp/compiled/src/skins/te/brand.js');
const {brandID} = await import('../../../cockpit/.tmp/compiled/src/skins/te/page.js');

const desktop = new URL('../../../', import.meta.url);
const read = path => readFileSync(new URL(path, desktop), 'utf8');

// Every name a row may carry: the tool id, its aliases and the engine's vendor key.
const providers = providerCatalogue.providers.map(p => ({...p, names: [...new Set([p.id, p.brandKey, ...p.aliases].filter(Boolean))]}));
// What the official build puts under assets/brands/, by bundle name.
const shipped = (() => {
  const table = /Object\.entries\(\{('openai-white\.svg':[^}]*)\}\)\)await cp\(resolve\(marks,source\)/.exec(read('cockpit/build.mjs'));
  assert.ok(table, 'build.mjs copy table');
  return new Map([...table[1].matchAll(/'([^']+)':'([^']+)'/g)].map(([, name, source]) => [name, source]));
})();
const assertShipped = (file, what) => {
  assert.ok(shipped.has(file), `${what}: ${file} is not in the bundle`);
  assert.ok(existsSync(new URL('third-party/dock-resources/Resources/Marks/' + shipped.get(file), desktop)), `${what}: source of ${file}`);
};

test('every provider has its mark on the Deck keys, the Glance rows and time strip and the second skin', () => {
  // The native Deck draws the legend's artwork name; its loader adds the white variant and the file type.
  const variants = /let names = \[([^\]]*)\]\n\s*let file = "assets\/brands\/"/.exec(
    read('native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/NativeDeckMount.swift'));
  assert.ok(variants, 'native Deck mark names');
  const native = Object.fromEntries([...variants[1].matchAll(/"([^"]+)": "([^"]+)"/g)].map(([, id, file]) => [id, file]));
  for (const provider of providers) for (const name of provider.names) {
    const file = providerMarkFile(name);
    assert.ok(file, `${name}: no mark`);
    assertShipped(file, name);
    assertShipped(engineMarkFile(name), name + ' (second skin)');
    // The web Deck key and every Glance row, time strip and page row.
    assert.ok(brand(name, provider.en).includes(`src="assets/brands/${file}"`), `${name}: the web shell prints letters`);
    const legend = brandLegend(name, provider.en);
    assert.equal(legend.detail, undefined, `${name}: the native Deck prints letters`);
    const art = native[legend.icon] ?? legend.icon;
    assert.ok(['.svg', '.png'].some(type => shipped.has(art + type)), `${name}: the native Deck has no ${art}`);
    // A row names its mark by vendor key, else by tool id (the engine sends no vendor key for most tools).
    for (const vendorKey of [provider.brandKey || null, null])
      assert.ok(providerMarkFile(brandID({row: {vendorKey, id: provider.id}})), `${provider.id}: row without a mark`);
  }
});

test('only a name no provider declares prints letters', () => {
  for (const name of ['acme', 'declared:Work%20Bench', 'constructor', '']) {
    assert.equal(providerMarkFile(name), undefined, name);
    assert.equal(engineMarkFile(name), undefined, name);
    assert.deepEqual(brandLegend(name, 'Work Bench'), {detail: 'Wo'});
    assert.ok(!brand(name, 'Work Bench').includes('<img'));
  }
});

test('no cockpit source keeps its own list of provider marks', () => {
  for (const file of ['skins/te/brand.ts', 'skins/rocket/prototype-engine.ts', 'skins/rocket/prototype-deck.ts'])
    assert.doesNotMatch(read('cockpit/src/' + file), /(openai|claude|kimi|glm|cursor)\s*:\s*'[a-z-]+\.(svg|png)'/, file);
});
