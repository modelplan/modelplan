// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const cockpit = new URL('../../../cockpit/', import.meta.url);
const ts = createRequire(new URL('package.json', cockpit))('typescript');
const src = new URL('.tmp/compiled/src/', cockpit);
const { deckModel } = await import(new URL('deck-model.js', src));
const { teCopy, teCountdown } = await import(new URL('strings/te/common.js', src));
const { teQuotaWords } = await import(new URL('strings/te/quota.js', src));
const { renderQuota } = await import(new URL('skins/te/pages/quota.js', src));
const { previewConclusion } = await import(new URL('display/quota-preview.js', src));
const table = JSON.parse(readFileSync(new URL('../../../../cli/internal/rows/testdata/quota-display.json', import.meta.url)));
const now = Date.parse(table.now);
const example = name => structuredClone(table.cases.find(entry => entry.name === name));
const account = ({ account, display }, subscriptionRef, plan) => ({
  ...account, subscriptionRef, quotaDisplay: display, plan: { id: plan, name: { en: plan, zh: plan } },
});
const tool = (entry, accounts) => ({ ...entry.row, name: { en: 'Vendor', zh: '厂商' }, surfaces: ['dock'], accounts });
const deck = (...rows) => deckModel({ projection: { rows },
  subscriptions: rows.flatMap(row => row.accounts.map(({ subscriptionRef }) => ({ subscriptionRef }))) }, now);

function page(model, scope = 'all', locale = 'en', range = 'today', offset = 0) {
  const { rows, selected } = model.quota(false, scope);
  const input = {
    appearance: { locale }, rows, models: [], modelID: '', scope, page: 0, screenPage: 0, range,
    detected: [], managedSubscriptions: false, showUsed: false, tapeOffset: 0, tapeReadingAt: null,
    tapeHome: null, tapeDrag: null, gap: null, preview: null, holdingDial: false, note: null,
    local: text => text[locale === 'en' ? 'en' : 'zh'], text: key => teCopy[locale][key],
    shortTime: at => new Date(at).toISOString().slice(11, 16), since: minutes => teCountdown(locale, minutes),
  };
  const projected = model.quotaPage(input, { now: model.now, selected, visible: rows.slice(offset, offset + 4),
    firstRun: false, focusedTool: false, detectionList: false }, () => ({ span: 86_400_000 }));
  // Only the comparison overlay takes the live skin. Every quota view here draws from the projection alone.
  const drawn = renderQuota(null, projected);
  return { projected, drawn };
}

test('Consent off withholds the account and its numbers, including on the selected page', () => {
  const waiting = example('consent over normal');
  const model = deck(tool(waiting, [account(waiting, 'waiting', 'Private')]));
  const { projected, drawn } = page(model, 'waiting');
  assert.equal(projected.rows[0].kind, 'consent');
  assert.equal(projected.conclusion.kind, 'consent');
  assert.match(drawn.top, /data-act="consent-review:codex"/);
  assert.doesNotMatch(drawn.top + drawn.lower, /Private|data-reading-value|data-remaining|quota-tape/);
});

test('Two subscriptions of one vendor keep their own cell, plan and clock even when one is stale', () => {
  const fresh = example('a current account beside an old one stays fresh');
  const old = example('an old reading counts as available for an hour');
  const model = deck(tool(fresh, [account(fresh, 'first', 'Pro'), account(old, 'second', 'Plus')]));
  const { projected, drawn } = page(model);
  assert.deepEqual(projected.rows.map(row => [row.id, row.stale, row.cells[0].current]), [
    ['first', false, 60], ['second', true, undefined],
  ]);
  assert.equal(drawn.top.match(/data-reading-value=/g).length, 2);
  assert.match(drawn.top, /data-reading="second:s"[^>]*data-remaining="60"/);
  assert.match(page(model, 'second').drawn.top, /data-scope="second"/);
  assert.match(page(model, 'first').projected.plan, /Pro/);
  const after = page(model.at(Date.parse(old.display[2].from)));
  assert.deepEqual(after.projected.rows.map(row => row.cells[0]), [undefined, undefined]);
  assert.deepEqual(after.projected.rows.map(row => row.cells[1].remaining), [70, 70]);
});

test('#3956 a repeated key on a later page uses the whole membership for rows and lanes', () => {
  const fresh = example('the cells hold the short and the long window');
  const members = Array.from({ length: 6 }, (_, index) => account(fresh, String(index), 'Pro 200'));
  const model = deck(tool(fresh, members));
  for (const locale of ['en', 'zh-CN']) {
    const { projected, drawn } = page(model, 'all', locale, '7d', 4);
    const name = locale === 'en' ? 'Vendor' : '厂商';
    assert.deepEqual(projected.rows.map(row => row.name), [name + ' 1', name + ' 2']);
    const [lane] = projected.conclusion.strip.tracks;
    assert.equal(lane.label, name + ' Pro 200 1');
    assert.ok(drawn.top.includes(name + ' 1'));
    assert.ok(drawn.lower.includes(lane.label));
    assert.equal(lane.tag, '200 1');
    assert.ok(drawn.lower.includes('> 200 1</span>'));
  }
});

test('A kept timeout has a cause and grey figures, a subscription without information has neither a number nor a forecast', () => {
  const kept = example("a ZCode key's reading kept through a timeout reads as old");
  const noReading = example('no reading');
  const model = deck(tool(kept, [account(kept, 'kept', 'Pro')]), tool(noReading, [account(noReading, 'empty', 'Plus')]));
  const { projected, drawn } = page(model, 'kept');
  assert.equal(projected.conclusion.kind, 'failure');
  assert.match(drawn.top, /data-remaining="60"/);
  assert.doesNotMatch(drawn.top, /data-reading-value=/);
  assert.match(drawn.lower, /data-act="retry"/);
  const empty = page(model, 'empty');
  assert.deepEqual(empty.projected.rows[0].detail.windows, []);
  assert.doesNotMatch(empty.drawn.top + empty.drawn.lower, /data-remaining|data-reading-value|deck-run-out/);
});

test('An unknown return has a label and no guessed countdown in either language', () => {
  const entry = example('run-out without a reset is not trusted');
  const model = deck(tool(entry, [account(entry, 'one', 'Pro')]));
  for (const locale of ['en', 'zh-CN']) {
    const { projected, drawn } = page(model, 'one', locale);
    const value = projected.rows[0].detail.windows[1].reading;
    assert.equal(value.detail.kind, 'unknown');
    assert.equal(value.detail.text, teQuotaWords[locale].unknownReset);
    assert.equal(value.needle, undefined);
    assert.ok(drawn.top.includes(value.detail.text));
  }
});

test('Token usage stays off Quota on both sides of midnight', () => {
  const entry = example('the cells hold the short and the long window');
  const row = tool(entry, [account(entry, 'one', 'Pro')]);
  const day = new Date(2026, 11, 15, 23, 59, 59);
  const data = { calculatedOn: '2026-12-15', projection: { rows: [row] }, subscriptions: [{ subscriptionRef: 'one' }],
    history: { coverage: 'local-history', subscriptions: [{ subscriptionRef: 'one', sources: [], usage: {
      today: { state: 'measured', unit: 'total', tokens: 200 },
      recent7d: { state: 'measured', unit: 'total', tokens: 400 },
    } }] } };
  const model = deckModel(data, +day);
  for (const current of [model, model.at(day.setHours(24, 0, 0, 0))]) {
    const { drawn } = page(current, 'one');
    assert.doesNotMatch(drawn.top, /quota-home-single-usage|data-act="page1"|>200<|>400</);
  }
});

test('The number of quota derivations in the skin is zero', () => {
  const files = ['pages/quota.ts', 'pages/quota-lines.ts', 'pages/quota-tape.ts', 'quota-home-usage.ts', 'quota-events.ts', 'tape.ts'];
  const violations = [];
  for (const file of files) {
    const source = readFileSync(new URL('src/skins/te/' + file, cockpit), 'utf8');
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    function visit(node) {
      if (ts.isIdentifier(node) && !ts.isExportSpecifier(node.parent) && /^(QuotaRow|QuotaWindow|WireAccount|WireRow|WireWindow|Date|Intl|projectedRemaining|planWide|quotaCells|columnCells|gapCoverage|gapStart|tapeConclusion|keptAfterFailure|expiredRows|sameLocalDay|homeUsage|quotaPace|readingCurrent|monthlyQuota|sharedKeySuffix|resetAlertName|summaryReadersOff|summarySentence|overviewSlots|detailWindows|quotaEvents|tapeFacts|lastReadFailed|readingOffset|countdownOffset)$/.test(node.text)) {
        violations.push(file + ' ' + node.text);
      }
      if (ts.isPropertyAccessExpression(node) && /^(account|wire|display|consent|failed|valueState|quotaDisplay|observed|runOut|tapeOffset|shortTime|since|text|local)$/.test(node.name.text) &&
          !node.expression.getText().endsWith('.style') && (node.name.text !== 'text' || node.expression.getText() === 'c')) violations.push(file + ' ' + node.getText());
      if (ts.isStringLiteral(node) && /strings\/te\//.test(node.text)) violations.push(file + ' ' + node.text);
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  assert.deepEqual(violations, []);
});

test('#4205: one engine verdict survives range changes, and a preview changes only the forecast', () => {
  const entry = example('the cells hold the short and the long window');
  const source = account(entry, 'one', 'Pro');
  const windowId = source.quotaDisplay[0].windows[0].id;
  const forecast = { state: 'runs_out', windowId, span: { count: 18, unit: 'hours' } };
  source.quotaDisplay[0].conclusion = forecast;
  source.quotaDisplay[0].windows[0].conclusion = { state: 'lasts', windowId };
  source.quotaConclusionPreview = [{ from: new Date(now + 1000).toISOString(),
    conclusion: { state: 'cannot_tell', reason: 'too_few_readings' } }];
  const model = deck(tool(entry, [source]));
  for (const range of ['today', '7d', '30d']) {
    const all = page(model, 'all', 'en', range).projected;
    assert.equal(all.labels.verdict, 'Will it last?');
    assert.equal(all.rows[0].verdict.text, 'May run out');
    assert.equal(page(model, 'one', 'en', range).projected.rows[0].detail.windows[0].note, 'Should last until the reset');
  }
  const { rows, selected } = model.quota(false, 'one');
  assert.equal(previewConclusion(selected, now + 999).state, 'runs_out');
  assert.equal(previewConclusion(rows[0], now + 1000).state, 'cannot_tell');
});
