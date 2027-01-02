// SPDX-License-Identifier: MIT
// #4306: the Deck's half of the one test over every surface's figures. The engine's half (the text command, the status
// line, the Glance and the widget) is cli/internal/surfaces/surface_figures_test.go and the native half is
// SurfaceFiguresTests.swift. All three read one list of engine readings and hold their surfaces to its facts; the rows
// here are the ones the Go test wrote from those readings.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

globalThis.document = { documentElement: {}, timeline: { currentTime: 0 }, createElement: () => ({ getContext: () => null }) };
linkCompiledStudy();
const compiled = '../../../cockpit/.tmp/compiled/src/';
const { quotaRows } = await import(compiled + 'skins/te/quota.js');
const { quotaRowsHTML } = await import('../quota-page-fixture.mjs');
const { teCopy } = await import(compiled + 'strings/te/common.js');

const read = name => JSON.parse(readFileSync(new URL('../../shared/' + name, import.meta.url), 'utf8'));
const input = read('surface-figures.json'), written = read('surface-figures.generated.json');
const now = Date.parse(input.now);

const words = {
  en: { usedUp: 'Used', basis: 'used', left: 'left', overage: /PAYG|Overage|pay as you go/i, old: /Last read/, noReading: 'No current reading' },
  'zh-CN': { usedUp: '用完', basis: '已用', left: '剩', overage: /按量/, old: /上次/, noReading: '没有当前读数' },
};

/** The Quota page's list and the opened row of its one subscription, as the Deck writes them. */
function deck(entry, locale, showUsed) {
  const data = { projection: entry.projection, subscriptions: [], calculatedOn: input.now.slice(0, 10),
    details: { forecasts: [], resetEvents: [], peaks: [], subscriptions: [] } };
  const rows = quotaRows(data, now);
  assert.equal(rows.length, 1, entry.id);
  const page = { model: { data, now }, appearance: { locale }, glance: false, rows, range: '7d', models: [], tapeOffset: 0, page: 0,
    showUsed, local: text => text[locale === 'en' ? 'en' : 'zh'], text: key => teCopy[locale][key],
    shortTime: at => new Date(at).toISOString().slice(11, 16), since: minutes => `${Math.round(minutes / 60)}h` };
  return { list: quotaRowsHTML(page, undefined, rows, now, true), opened: quotaRowsHTML({ ...page, scope: rows[0].id }, rows[0], rows, now, true) };
}

const plain = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const figures = html => [...html.matchAll(/data-role="reading-number">([^<]*)<sup>([^<]*)<\/sup>/g)]
  .map(([, number, unit]) => ({ number, unit }));
/** The balance the list writes in the wallet cell, and the one the opened row writes. */
const balance = {
  list: html => /class="te-value te-payg-value"><span class="te-reading-clip"><b>([^<]*)<\/b>/.exec(html)?.[1],
  opened: html => /data-role="quota-home-balance"[\s\S]*?<b>([^<]*)<\/b><\/span>/.exec(html.slice(html.indexOf('te-payg-value') - 200))?.[1],
};

/** Compares one printed string with the case, honouring a marked difference of this surface. It is strict: the surface must
 *  print exactly what the mark says, and once it is right the test fails until the mark is deleted. */
function held(entry, surface, language, want, printed) {
  const mark = entry.differs?.find(mark => mark.surface === surface && mark.money?.[language]);
  if (!mark) return assert.equal(printed, want, `${entry.id}: ${surface}, ${language}`);
  assert.notEqual(printed, want, `${entry.id}: ${surface} now prints ${want}: ${mark.issue} is repaired, delete its differs entry`);
  assert.equal(printed, mark.money[language], `${entry.id}: ${surface}, ${language}, marked by ${mark.issue}`);
}

test('every case of the list has rows from the Go test', () => {
  assert.deepEqual(written.cases.map(entry => entry.id), input.cases.map(entry => entry.id),
    'run go test ./internal/surfaces -run TestEverySurface -update-surface-figures in cli/');
});

for (const [index, entry] of input.cases.entries()) {
  const { expect } = entry;
  test(`#4306 ${entry.id}: the Deck prints the figures of the case`, () => {
    for (const locale of ['en', 'zh-CN']) {
      const language = locale === 'en' ? 'en' : 'zh', said = words[locale];
      for (const showUsed of [false, true]) {
        const views = deck(written.cases[index], locale, showUsed);
        for (const [view, html] of Object.entries(views)) {
          const where = `${entry.id}: Deck ${view}, ${locale}, ${showUsed ? 'used' : 'left'}`;
          const printed = figures(html), text = plain(html);
          if (expect.money) {
            assert.equal(printed.length, 0, where);
            assert.doesNotMatch(text, /\d%/, where);
            held(entry, `deck-${view}`, language, expect.money, balance[view](html));
            continue;
          }
          if (expect.state === 'reset_passed') {
            assert.equal(printed.length, 0, where);
            assert.doesNotMatch(text, /\d%/, where);
            continue;
          }
          // One figure: a window without one stays without one.
          assert.equal(printed.length, 1, `${where}: ${text}`);
          const [{ number, unit }] = printed, want = showUsed ? expect.used : expect.left;
          if (number === said.usedUp) {
            assert.deepEqual([expect.state, showUsed, unit], ['used_up', false, ''], where);
          } else {
            assert.deepEqual([number, unit], [want, '%'], where);
            const basis = [...html.matchAll(/<span class="te-used-percent">([^<]*)<\/span>/g)].map(match => match[1].trim());
            const expected = showUsed ? [said.basis] : view === 'opened' ? [said.left] : [];
            assert.deepEqual(basis, expected, `${where}: the basis`);
          }
          // Left of a used-up quota is written as a word, never as 0 %.
          if (expect.state === 'used_up' && !showUsed) assert.equal(number, said.usedUp, where);
          assert.equal(said.overage.test(text), expect.state === 'overage', `${where}: paid use in "${text}"`);
          assert.equal(/class="te-(?:reading|home-single te-home-window-scroll) stale/.test(html), expect.state === 'old',
            `${where}: an old reading is greyed`);
          if (view === 'list') assert.equal(said.old.test(text), expect.state === 'old', `${where}: its time in "${text}"`);
          if (expect.missing && view === 'opened') assert.ok(text.includes(said.noReading), `${where}: ${text}`);
        }
      }
    }
  });
}
