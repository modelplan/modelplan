// SPDX-License-Identifier: MIT
// #3052: `code_differs` in a state table says that the app does not show the row as written. The state specs put the app
// into every row and hold it to the row's words; what the app does not do yet is a strict expected failure there. So the
// key and the expected failure go together, and this suite, which runs on every pull request, fails either one alone:
//   - a mark on a row the app meets in every check is false;
//   - a row with an expected failure and no key has lost its mark in silence.
// A change that repairs a difference deletes both. That the app now meets the row, and that an expected failure still
// fails, is the spec's own proof: u11-cockpit runs it whenever the app, the specs or the tables change.
// Playwright only lists the tests here, so no browser starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const TABLES = new URL('../../shared/states/', import.meta.url);
const readTable = name => JSON.parse(readFileSync(new URL(`${name}.json`, TABLES), 'utf8'));
// The title of each spec's tests: the row, and whether it is an expected failure.
const SPECS = {
  quota: { file: 'quota-states.spec.mjs', view: 'quota-view.mjs', row: /^state (\S+) \((?:en|zh-CN)\)/, fails: /^state \S+ \((?:en|zh-CN)\), differs: / },
  glance: { file: 'te-glance-states.spec.mjs', view: 'glance-widget-view.mjs', row: /^(\S+) · (?:en|zh-CN)(?: · |$)/, fails: / · expected failure: / },
};
// The widget's checks are native tests, which Linux cannot run: its marks are not judged here.
const NOT_JUDGED = ['widget'];

/** The marked rows with no expected failure, the marked rows that no check covers, and the rows with an expected failure
 *  and no key. A null says nothing, so it is no false mark; its key still has to stay while the row differs. */
function falseMarks(rows, titles, { row, fails }) {
  const covered = new Set(), failing = new Set();
  for (const title of titles) {
    const id = row.exec(title)?.[1];
    if (!id) continue;
    covered.add(id);
    if (fails.test(title)) failing.add(id);
  }
  const marked = rows.filter(({ code_differs: mark }) => mark !== undefined && mark !== null).map(({ id }) => id);
  return { met: marked.filter(id => covered.has(id) && !failing.has(id)), unchecked: marked.filter(id => !covered.has(id)),
    silent: rows.filter(row => failing.has(row.id) && !Object.hasOwn(row, 'code_differs')).map(({ id }) => id) };
}

/** What the rule says about one row. The two tests of the sides ask only about their own row, so a fault in a committed
 *  table turns the table's own test red, with its repair, and not these as well. */
const about = (rows, titles, spec, id) => Object.entries(falseMarks(rows, titles, spec)).filter(([, ids]) => ids.includes(id)).map(([key]) => key);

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
    const { met, unchecked, silent } = falseMarks(readTable(name), titles(spec.file), spec);
    assert.deepEqual(met, [], `${name}.json: the app meets every check of these rows, so their code_differs mark is false. `
      + `Delete the key (never set it to null) and run node desktop/tests/shared/states/${spec.view}. `
      + `If the app does differ, add the check that shows it to desktop/tests/cockpit/browser/${spec.file}, as an expected failure`);
    assert.deepEqual(unchecked, [], `${name}.json: no check in ${spec.file} covers these marked rows. Add the row's check there, `
      + 'as an expected failure where the app differs, or delete the mark');
    assert.deepEqual(silent, [], `${name}.json: ${spec.file} expects the app to differ on these rows, but they carry no code_differs key. `
      + 'Put the key back; or, if the app now shows the row, remove the expected failure from the spec in this same change');
  });

  // A repaired difference: the spec holds no expected failure for the row any more.
  test(`#3052: ${name}: a repaired row is red while it keeps its mark, and green once the key is deleted`, () => {
    const rows = readTable(name), all = titles(spec.file);
    const right = rows.find(row => !Object.hasOwn(row, 'code_differs') && !all.some(title => spec.row.exec(title)?.[1] === row.id && spec.fails.test(title)));
    const kept = rows.map(row => row === right ? { ...row, code_differs: 'Code writes other words.' } : row);
    assert.deepEqual(about(kept, all, spec, right.id), ['met']);
    assert.deepEqual(about(rows, all, spec, right.id), []);
    assert.deepEqual(about([...rows, { id: 'new-row', code_differs: 'Code differs.' }], all, spec, 'new-row'), ['unchecked']);
  });

  // A silent deletion: the key is gone and the spec still expects the difference.
  test(`#3052: ${name}: a key deleted while the spec still expects the difference is red`, () => {
    const rows = readTable(name), all = titles(spec.file);
    const differs = rows.find(row => row.code_differs && all.some(title => spec.row.exec(title)?.[1] === row.id && spec.fails.test(title)));
    const { code_differs: _mark, ...bare } = differs;
    const deleted = rows.map(row => row === differs ? bare : row);
    assert.deepEqual(about(rows, all, spec, differs.id), []);
    assert.deepEqual(about(deleted, all, spec, differs.id), ['silent']);
  });
}

test('#3052: every table with marks is judged here or named as not judged', () => {
  const marked = readdirSync(TABLES).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5))
    .filter(name => readTable(name).some(row => Object.hasOwn(row, 'code_differs')));
  assert.deepEqual(marked.sort(), [...Object.keys(SPECS), ...NOT_JUDGED].sort());
});
