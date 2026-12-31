// SPDX-License-Identifier: MIT
// Surface rules that were approved without a test (#2850).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fallbackLadder } from '../te-comparison-fixture.mjs';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

globalThis.document = { documentElement: {}, timeline: { currentTime: 0 }, createElement: () => ({ getContext: () => null }) };
linkCompiledStudy();
const compiled = '../../../cockpit/.tmp/compiled/src/';
const { conclusions } = await import(compiled + 'skins/te/pages/quota.js');
const { modelKeys } = await import(compiled + 'skins/te/quota.js');
const { teCopy } = await import(compiled + 'strings/te/common.js');
const { teModelWords } = await import(compiled + 'strings/te/models.js');

const root = new URL('../../../../', import.meta.url);
const source = path => readFileSync(new URL(path, root), 'utf8');

// Every way the panel words an end: a run-out, a used-up quota, a reset, or a countdown.
const endTime = /run(s)?[ -]?out|used up|resets?\b|\bin \d+\s?[dhm]\b|\d{1,2}:\d{2}|用完|耗尽|恢复|重置|\d+\s?(天|时|分)后/i;

test('#2850 the small knob predicts no end time: no run-out text while it turns', () => {
  const now = Date.parse('2026-12-13T12:00:00Z');
  const level = (effort, ability, cost, time) => ({ effort, label: effort, ability, cost, time, star: effort === 'medium' });
  const model = { id: 'm', name: 'Model', developerId: 'openai', recommended: 'medium',
    efforts: [level('low', 30, 1, 20), level('medium', 40, 2, 30), level('high', 46, 3, 45)] };
  const details = { publication: { publicationId: 'p', models: [model] }, publishedModels: [],
    subscriptions: [{ subscriptionRef: 'sub1', reportedModels: ['m'] }],
    effortComparisons: { publicationId: 'p', ladders: [], fallbackLadders: [fallbackLadder(model)],
      today: [{ scope: 'all', models: [], otherModels: 0 }], recent7d: [], recent30d: [], truncated: false } };
  const scoped = [{ id: 'sub1', row: { id: 'codex' }, account: { subscriptionRef: 'sub1', plan: { id: 'plus' } } }];
  const [key] = modelKeys({ projection: { rows: [] }, subscriptions: [{ subscriptionRef: 'sub1' }], details }, scoped, 'today', now, true, true, true);
  // The selected subscription has a trusted early run-out: the panel writes it, the knob's screen must not.
  const window = { wire: { id: 'wk', role: 'weekly', durationSeconds: 604_800, label: { en: 'Week', zh: '周' }, poolKey: 'main', modelScope: null },
    remaining: 12, reset: now + 5 * 86_400_000, runOut: now + 3_600_000, full: false, pace: null };
  const selected = { id: 'sub1', row: { id: 'codex', name: { en: 'Codex', zh: 'Codex' } }, account: scoped[0].account, windows: [window],
    failed: false, consent: false, stale: false, observed: now,
    display: { state: 'runs_out', readingUsable: true, available: true, payAsYouGo: false, order: '', cells: [{}, {}], windows: [] } };
  for (const locale of ['en', 'zh-CN']) {
    for (const effort of key.ladder.efforts.filter(effort => effort !== key.base)) {
      const panel = { appearance: { locale }, models: [key], modelID: key.model.id, preview: effort, holdingDial: false,
        text: name => teCopy[locale][name], local: text => text[locale === 'zh-CN' ? 'zh' : 'en'] };
      const screen = conclusions(panel, selected, [selected], now, false);
      assert.match(screen, /class="te-comparison"/, 'turning the knob shows the comparison');
      assert.doesNotMatch(screen.replace(/<[^>]*>/g, ' '), endTime, `${locale} ${effort}`);
    }
    // The knob's own words, its hint included.
    const words = teModelWords[locale];
    assert.doesNotMatch(JSON.stringify([words.knobHint, words.compareOnly, words.compareHint, words.previewDisplay]), endTime, locale);
  }
});

// Words that judge how firm a ranking is. "Stable" alone is the release channel and is not one of them.
const rankingStability = /stabilit|unstable|稳定|不稳|\brank\w*\b[^\n]{0,40}\b(stable|chang|shift|vary|varie)|\b(stable|uncertain)\b[^\n]{0,20}\brank|排名[^\n]{0,12}(稳|变|接近)/i;

test('#2850 no TE string speaks of ranking stability', () => {
  for (const claim of ['Ranking is stable', 'stability: low', 'Ranks may change', 'unstable order', '排名稳定', '排名可能变化'])
    assert.match(claim, rankingStability, 'the check catches ' + claim);
  const folders = ['desktop/cockpit/src/strings/te/', 'desktop/cockpit/src/skins/te/', 'desktop/cockpit/src/skins/te/pages/',
    'desktop/cockpit/src/skins/te/overlays/', 'cli/internal/surfaces/', 'desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/',
    'desktop/native/ModelPlanDock/Native/', 'desktop/native/ModelPlanDock/Logic/'];
  const te = path => /\/(strings|skins)\/te\/.*\.ts$|\/surfaces\/(?!.*_test).*\.go$|\/(TE|NativeDeck)[^/]*\.swift$/.test(path);
  const files = folders.flatMap(folder => readdirSync(new URL(folder, root)).map(name => folder + name)).filter(te);
  for (const expected of ['desktop/cockpit/src/strings/te/models.ts', 'cli/internal/surfaces/words.go',
    'desktop/native/ModelPlanDock/Native/TEWidgetFace.swift']) assert.ok(files.includes(expected), expected + ' is scanned');
  const found = files.flatMap(path => source(path).replace(/\/\*[\s\S]*?\*\//g, '').split('\n')
    .map(line => line.replace(/(^|\s)\/\/.*$/, ''))
    .flatMap(line => line.match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`[^`]*`/g) ?? [])
    .filter(text => rankingStability.test(text)).map(text => `${path}: ${text}`));
  assert.deepEqual(found, []);
});

// Recovery time rounds up everywhere (#2850): the engine rounds it (surfaces.compact) and the widget writes that value.
test('#4206 the Reminders list ends only where its opening batch is read or dropped', () => {
  const folders = ['desktop/cockpit/src/skins/te/', 'desktop/cockpit/src/skins/te/pages/'];
  const ends = folders.flatMap(folder => readdirSync(new URL(folder, root)).filter(name => name.endsWith('.ts'))
    .flatMap(name => [...source(folder + name).matchAll(/\.alerts\s*=[^=;\n]*(?:=\s*)?false\b/g)].map(() => name)));
  assert.deepEqual(ends, ['input.ts', 'input.ts'], 'close it with closeAlerts, a clear with dropAlerts');
});

test('#2850 the widget formats no recovery time of its own', () => {
  const shell = source('desktop/native/ModelPlanDock/Native/TEWidgetFace.swift');
  const app = 'desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/';
  const tile = source(app + 'TEWidgetTileFace.swift'), layout = source(app + 'TEWidgetTileLayout.swift');
  // The overage caption is a recovery time too.
  for (const face of [shell, tile, layout]) assert.doesNotMatch(face, /TEWidgetTime|TEWidgetOverage|resetsAt|recoveryAt|restoresAt/);
  assert.match(tile, /row\.reset/);
});

// One drawing for small, medium and large (#3272): where a tile differs by size is in one table.
test('#3272 only the table of measures decides anything by the size of a tile', () => {
  const app = 'desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/';
  const drawing = source(app + 'TEWidgetTileFace.swift');
  assert.doesNotMatch(drawing, /\.(small|medium|large)\b|\bside\s*[<>=]|scaleBy|\b(48|56|64)\b/);
  const shell = source('desktop/native/ModelPlanDock/Native/TEWidgetFace.swift');
  assert.doesNotMatch(shell, /\bside\s*[<>=]|scaleBy|\bwidth\s*(<=|>)\s*(48|56)\b/);
});
