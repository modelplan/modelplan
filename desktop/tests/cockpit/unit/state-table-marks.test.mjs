// SPDX-License-Identifier: MIT
// #3052: `code_differs` in a state table says that the app does not show the row as written. The state specs put the app
// into every row and hold it to the row's words; what the app does not do yet is a strict expected failure there. So the
// key and the expected failure go together, and this suite, which runs on every pull request, fails either one alone:
//   - a mark on a row the app meets in every check is false;
//   - a row with an expected failure and no key has lost its mark in silence.
// A change that repairs a difference deletes both. That the app now meets the row, and that an expected failure still
// fails, is the spec's own proof: u11-cockpit runs it whenever the app, the specs or the tables change.
// A table may have no mark at all, or a mark on every row: both pass here (#4249).
// Playwright only lists the tests here, so no browser starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const TABLES = new URL('../../shared/states/', import.meta.url);
const readTable = name => JSON.parse(readFileSync(new URL(`${name}.json`, TABLES), 'utf8'));
// The title of each spec's tests: the row, and whether it is an expected failure.
const ROW = /^state (\S+) \((?:en|zh-CN)\)/;
const FAILS = /^state \S+ \((?:en|zh-CN)\), differs: /;
// `view` writes the table's reading view, where it has one.
const SPECS = {
  quota: { file: 'quota-states.spec.mjs', view: 'quota-view.mjs' },
  where: { file: 'where-states.spec.mjs' },
  usage: { file: 'usage-states.spec.mjs' },
  models: { file: 'models-states.spec.mjs' },
  alerts: { file: 'alerts-states.spec.mjs' },
  presses: { file: 'te-presses.spec.mjs' },
};
// Native surfaces have no Deck browser spec. The Settings and first-run rows have their own checks below.
// Glance marks written against the web page, which is gone (#2176), stay until a native check judges their row.
const NOT_JUDGED = ['glance', 'widget', 'about', 'settings', 'first-run', 'icons'];

/** The marked rows with no expected failure, the marked rows that no check covers, and the rows with an expected failure
 *  and no key. A null says nothing, so it is no false mark; its key still has to stay while the row differs. */
function falseMarks(rows, titles) {
  const covered = new Set(), failing = new Set();
  for (const title of titles) {
    const id = ROW.exec(title)?.[1];
    if (!id) continue;
    covered.add(id);
    if (FAILS.test(title)) failing.add(id);
  }
  const marked = rows.filter(({ code_differs: mark }) => mark !== undefined && mark !== null).map(({ id }) => id);
  return { met: marked.filter(id => covered.has(id) && !failing.has(id)), unchecked: marked.filter(id => !covered.has(id)),
    silent: rows.filter(row => failing.has(row.id) && !Object.hasOwn(row, 'code_differs')).map(({ id }) => id) };
}

/** What the rule says about one row. The two tests of the sides ask only about their own row, so a fault in a committed
 *  table turns the table's own test red, with its repair, and not these as well. */
const about = (rows, titles, id) => Object.entries(falseMarks(rows, titles)).filter(([, ids]) => ids.includes(id)).map(([key]) => key);
const fails = (titles, id) => titles.some(title => ROW.exec(title)?.[1] === id && FAILS.test(title));

let listed;
function titles(file) {
  if (!listed) {
    listed = new Map();
    const cockpit = fileURLToPath(new URL('../../../cockpit/', import.meta.url));
    const out = execFileSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--config', '../tests/cockpit/playwright.config.mjs',
      '--list', '--reporter=json', ...Object.values(SPECS).map(spec => spec.file.replaceAll('.', '\\.'))],
    { cwd: cockpit, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
    const visit = suite => {
      for (const spec of suite.specs ?? []) listed.set(spec.file, [...listed.get(spec.file) ?? [], spec.title]);
      for (const child of suite.suites ?? []) visit(child);
    };
    visit(JSON.parse(out));
  }
  return listed.get(file) ?? [];
}

for (const [name, spec] of Object.entries(SPECS)) {
  test(`#3052: every code_differs mark of the ${name} table is a difference the app shows`, () => {
    const { met, unchecked, silent } = falseMarks(readTable(name), titles(spec.file));
    assert.deepEqual(met, [], `${name}.json: the app meets every check of these rows, so their code_differs mark is false. `
      + `Delete the key (never set it to null)${spec.view ? ` and run node desktop/tests/shared/states/${spec.view}` : ''}. `
      + `If the app does differ, add the check that shows it to desktop/tests/cockpit/browser/${spec.file}, as an expected failure`);
    assert.deepEqual(unchecked, [], `${name}.json: no check in ${spec.file} covers these marked rows. Add the row's check there, `
      + 'as an expected failure where the app differs, or delete the mark');
    assert.deepEqual(silent, [], `${name}.json: ${spec.file} expects the app to differ on these rows, but they carry no code_differs key. `
      + 'Put the key back; or, if the app now shows the row, remove the expected failure from the spec in this same change');
  });

  // A repaired difference: the spec holds no expected failure for the row any more.
  test(`#3052: ${name}: a repaired row is red while it keeps its mark, and green once the key is deleted`, () => {
    let rows = readTable(name), all = titles(spec.file);
    let right = rows.find(row => !Object.hasOwn(row, 'code_differs') && !fails(all, row.id));
    // Every row may still wait for its change: then the repaired row is made up, with its passing test.
    if (!right) [right, rows, all] = [{ id: 'repaired-row' }, [...rows, { id: 'repaired-row' }], [...all, 'state repaired-row (en)']];
    const kept = rows.map(row => row.id === right.id ? { ...row, code_differs: 'Code writes other words.' } : row);
    assert.deepEqual(about(kept, all, right.id), ['met']);
    assert.deepEqual(about(rows, all, right.id), []);
    assert.deepEqual(about([...rows, { id: 'new-row', code_differs: 'Code differs.' }], all, 'new-row'), ['unchecked']);
  });

  // A silent deletion: the key is gone and the spec still expects the difference.
  test(`#3052: ${name}: a key deleted while the spec still expects the difference is red`, () => {
    let rows = readTable(name), all = titles(spec.file);
    let differs = rows.find(row => row.code_differs && fails(all, row.id));
    // A table may have no mark: then the pending row is made up, with its expected failure.
    if (!differs) {
      differs = { id: 'pending-row', code_differs: 'Code differs.' };
      [rows, all] = [[...rows, differs], [...all, 'state pending-row (en), differs: the words']];
    }
    const { code_differs: _mark, ...bare } = differs;
    const deleted = rows.map(row => row.id === differs.id ? bare : row);
    assert.deepEqual(about(rows, all, differs.id), []);
    assert.deepEqual(about(deleted, all, differs.id), ['silent']);
  });
}

test('#4250: every press runs in the browser or the native suite', () => {
  const rows = readTable('presses');
  const ids = rows.map(row => row.id);
  assert.ok(ids.length);
  assert.equal(new Set(ids).size, ids.length, 'each press needs its own row number');
  const browser = titles(SPECS.presses.file).flatMap(title => ROW.exec(title)?.[1] ?? []);
  // The Swift test iterates Press.allCases and unwraps the corresponding row before running it.
  const source = readFileSync(new URL('../../../native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/PressTableTests.swift',
    import.meta.url), 'utf8');
  const cases = source.match(/enum Press: String, CaseIterable\s*\{\s*case ([^\n]+)/);
  assert.ok(cases, 'read the native press cases');
  const native = cases[1].split(',').map(id => id.trim());
  const covered = new Set([...browser, ...native]);
  assert.deepEqual(ids.filter(id => !covered.has(id)), [], 'add a browser or native test for each uncovered press');
  assert.deepEqual([...covered].filter(id => !ids.includes(id)), [], 'the test names a missing press');
  for (const row of rows) {
    assert.match(row.id, /^P\d+$/);
    assert.ok(row.from && row.press && row.to && Array.isArray(row.back), row.id);
    if (Object.hasOwn(row, 'code_differs')) assert.ok(row.code_differs?.trim(), row.id);
  }
});

test('#4250: state actions cite existing press rows', () => {
  const ids = new Set(readTable('presses').map(row => row.id));
  for (const name of ['where', 'models', 'alerts', 'quota', 'glance', 'widget']) {
    for (const row of readTable(name)) {
      for (const id of row.action?.match(/\bP\d+\b/g) ?? []) {
        assert.ok(ids.has(id), `${name} ${row.id} cites missing press ${id}`);
      }
    }
  }
});

test('#3052: a table with no mark passes, and so does one whose rows all wait', () => {
  const nothing = { met: [], unchecked: [], silent: [] };
  const built = [{ id: 'first' }, { id: 'second' }];
  assert.deepEqual(falseMarks(built, ['state first (en)', 'state second (zh-CN)']), nothing);
  const pending = built.map(row => ({ ...row, code_differs: 'Code differs.' }));
  assert.deepEqual(falseMarks(pending, ['state first (en), differs: a', 'state second (zh-CN), differs: b']), nothing);
});

test('#3169: each mark names its repair issue, including legacy null marks', () => {
  for (const file of readdirSync(TABLES).filter(name => name.endsWith('.json'))) {
    for (const row of readTable(file.slice(0, -5))) {
      const label = `${file} ${row.id}`;
      if (Object.hasOwn(row, 'code_differs')) {
        assert.match(row.repair, /^#[1-9]\d*$/, `${label}: name the open repair issue as #n`);
      } else if (file !== 'movements.json') {
        assert.ok(!Object.hasOwn(row, 'repair'), `${label}: remove repair with code_differs`);
      }
    }
  }
});

test('#3052: every table with marks is judged here or named as not judged', () => {
  const tables = readdirSync(TABLES).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5));
  const marked = tables.filter(name => readTable(name).some(row => Object.hasOwn(row, 'code_differs')));
  assert.deepEqual(marked.filter(name => !Object.hasOwn(SPECS, name) && !NOT_JUDGED.includes(name)), []);
  assert.deepEqual(NOT_JUDGED.filter(name => !marked.includes(name)), [], 'a table with no mark left is not named here');
  assert.deepEqual(Object.keys(SPECS).filter(name => !tables.includes(name)), []);
});

test('Settings and first run carry the same plugin notes and only the offer adds the key', () => {
  const about = readTable('about');
  const settings = readTable('settings');
  const first = readTable('first-run');
  for (const rows of [about, settings, first]) {
    assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
    for (const row of rows) {
      assert.ok(row.source && row.en && row.zh, row.id);
      if (row.code_differs) assert.match(row.code_differs, /\[differs: (?:engine|native)\]$/);
    }
  }
  for (const name of ['codex', 'claude-code']) {
    const note = settings.find(row => row.id === 'plugin-' + name);
    const offer = first.find(row => row.id === 'offer-' + name);
    assert.equal(offer.en, note.en + '; Install');
    assert.equal(offer.zh, note.zh + '；安装');
  }
  const terminal = about.find(row => row.id === 'about-older-cli');
  const folder = about.find(row => row.id === 'about-older-cli-folder');
  for (const lang of ['en', 'zh']) {
    assert.ok(terminal[lang].endsWith(' · modelplan update'));
    assert.ok(folder[lang].endsWith(' · {folder}/modelplan update'));
  }
});

test('#4132: the macOS icon names the graphite master and the C2 geometry', () => {
  const [icon] = readTable('icons');
  assert.equal(icon.id, 'macos-graphite-c2');
  assert.match(icon.visible_facts, /C2.*1565263aa.*0351d2a735b7091d52f0ca56809603a6383a6a44358918383b256793889f654f/);
  assert.equal(icon.zh, '');
  assert.equal(icon.en, '');
  assert.match(icon.code_differs, /\[differs: native\]$/);
});

test('#4573: all three surfaces keep the same confirmation without a clock', () => {
  for (const name of ['quota', 'glance', 'widget']) {
    const id = (name === 'widget' ? 'card-' : '') + 'confirmed-reset-no-time';
    const row = readTable(name).find(row => row.id === id);
    assert.equal(row.zh, '额外重置（已确认）');
    assert.equal(row.en, 'extra reset (confirmed)');
    assert.ok(row.code_differs);
    if (name !== 'quota') assert.deepEqual(row.scene, []);
  }
});

test('#4291: the saved key cause and recovery agree across surfaces', () => {
  for (const lang of ['en', 'zh']) {
    const split = lang === 'en' ? '; ' : '；';
    const [line, step] = readTable('quota').find(row => row.id === 'saved-key-waits')[lang].split(split);
    const [cause, lastRead] = line.split(' · ');
    assert.match(lastRead, /12\/18/);
    const glance = readTable('glance').find(row => row.id === 'saved-key-waits');
    const card = readTable('widget').find(row => row.id === 'card-saved-key-waits');
    assert.equal(glance[lang].split(split)[0], cause);
    assert.deepEqual(card[lang].split(split).filter((_, i) => i !== 1), [cause, step]);
  }
});
