// SPDX-License-Identifier: MIT
// #3052: `code_differs` in a state table says that the app does not show the row as written. The state specs put the app
// into every row and hold it to the row's words; what the app does not do yet is a strict expected failure there. So a mark
// is true only while the row has such a failure:
//   - a mark on a row the app meets in every check is false, and fails here (this suite runs on every pull request);
//   - an expected failure that the app meets after all fails in the spec itself, which u11-cockpit runs whenever the app,
//     the specs or the tables change.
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

/** The marked rows with no expected failure, and the marked rows that no check covers. A null is no mark. */
function falseMarks(rows, titles, { row, fails }) {
  const covered = new Set(), failing = new Set();
  for (const title of titles) {
    const id = row.exec(title)?.[1];
    if (!id) continue;
    covered.add(id);
    if (fails.test(title)) failing.add(id);
  }
  const marked = rows.filter(({ code_differs: mark }) => mark !== undefined && mark !== null).map(({ id }) => id);
  return { met: marked.filter(id => covered.has(id) && !failing.has(id)), unchecked: marked.filter(id => !covered.has(id)) };
}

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
    const { met, unchecked } = falseMarks(readTable(name), titles(spec.file), spec);
    assert.deepEqual(met, [], `${name}.json: the app meets every check of these rows, so their code_differs mark is false. `
      + `Delete the key (never set it to null) and run node desktop/tests/shared/states/${spec.view}. `
      + `If the app does differ, add the check that shows it to desktop/tests/cockpit/browser/${spec.file}, as an expected failure`);
    assert.deepEqual(unchecked, [], `${name}.json: no check in ${spec.file} covers these marked rows. Add the row's check there, `
      + 'as an expected failure where the app differs, or delete the mark');
  });

  test(`#3052: a mark put on a row of the ${name} table that the app meets is false`, () => {
    const rows = readTable(name), all = titles(spec.file);
    const right = rows.find(({ id, code_differs: mark }) => !mark && !all.some(title => spec.row.exec(title)?.[1] === id && spec.fails.test(title)));
    const marked = rows.map(row => row === right ? { ...row, code_differs: 'Code writes other words.' } : row);
    assert.deepEqual(falseMarks(marked, all, spec), { met: [right.id], unchecked: [] });
    // The same row is true again once the spec holds the difference.
    const failing = { quota: `state ${right.id} (en), differs: the words`, glance: `${right.id} · en · the words · expected failure: #1` }[name];
    assert.deepEqual(falseMarks(marked, [...all, failing], spec), { met: [], unchecked: [] });
    assert.deepEqual(falseMarks([...rows, { id: 'new-row', code_differs: 'Code differs.' }], all, spec), { met: [], unchecked: ['new-row'] });
  });
}

test('#3052: every table with marks is judged here or named as not judged', () => {
  const marked = readdirSync(TABLES).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5))
    .filter(name => readTable(name).some(row => Object.hasOwn(row, 'code_differs')));
  assert.deepEqual(marked.sort(), [...Object.keys(SPECS), ...NOT_JUDGED].sort());
});
