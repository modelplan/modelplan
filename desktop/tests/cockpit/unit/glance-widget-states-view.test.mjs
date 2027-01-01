// SPDX-License-Identifier: MIT
// #3020: the Chinese view of the Glance and widget states is generated from the tables and may not fall behind them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { TABLES, readMovements, readTable, renderView } from '../../shared/states/glance-widget-view.mjs';

for (const table of TABLES) {
  const rows = () => readTable(table);
  const view = () => readFileSync(table.viewURL, 'utf8');

  test(`${table.name}: each state of the table has its own id`, () => {
    assert.ok(rows().length > 0, `${table.name}.json holds no state`);
    assert.equal(new Set(rows().map(row => row.id)).size, rows().length);
  });

  test(`${table.name}: the Chinese view is what the table generates`, () => {
    assert.equal(view(), renderView(table, rows()),
      `${table.name}.zh.md is stale: run node desktop/tests/shared/states/glance-widget-view.mjs`);
  });

  test(`${table.name}: a changed table makes the view stale`, () => {
    const changed = rows();
    changed[0] = { ...changed[0], zh: changed[0].zh + '；改过' };
    assert.notEqual(view(), renderView(table, changed));
  });

  test(`${table.name}: a field the view would leave out is an error`, () => {
    assert.throws(() => renderView(table, [{ ...rows()[0], added: 'x' }]), /added/);
  });
}

// ---- movements ----
const repository = new URL('../../../../', import.meta.url);
const APPROVED = { 'glance-open': 200, 'glance-close': 140, 'card-open': 160, 'card-change-cell': 140, 'card-close': 110,
  'key-press': 58, row: 160, expand: 240, shrink: 220 };

test('movements: the approved values are in the table', () => {
  const byId = new Map(readMovements().map(row => [row.id, row.ms]));
  for (const [id, ms] of Object.entries(APPROVED)) assert.equal(byId.get(id), ms, id);
  assert.equal(byId.size, readMovements().length, 'each movement has its own id');
});

test('movements: each row names a test that exists, or says why it cannot', () => {
  for (const row of readMovements()) {
    if (row.test === null) {
      // Nothing to test or repair until a source says what moves.
      assert.equal(row.from, null, `${row.id}: a movement that is described needs a test`);
      assert.equal(row.repair, null, row.id);
      assert.ok(row.open_question, `${row.id}: a row without a test needs its question`);
      continue;
    }
    const [path, name] = row.test.split(' :: ');
    const source = readFileSync(new URL(path, repository), 'utf8');
    if (row.id === 'key-press') {
      assert.ok(source.includes(`function ${name}(`));
      continue;
    }
    assert.ok(source.includes(`func ${name}(`), `${row.id}: ${row.test}`);
    if (row.repair) assert.match(row.repair, /#\d+/, `${row.id}: an expected failure names an issue`);
    // #2636 repairs the Swift tests before the separate state-table update. Require both
    // directions to reach the table assertion directly, without an expected failure.
    if (row.repair === '#2636' && ['glance-open', 'glance-close'].includes(row.id)) {
      const opening = row.id === 'glance-open';
      assert.ok(source.includes(`func ${name}() throws { try glance("${row.id}", opening: ${opening}) }`), row.id);
      const helper = source.slice(source.indexOf('private func glance('), source.indexOf('func testGlanceOpens('));
      assert.match(helper, /XCTAssertEqual\(TEGlanceMotion\.duration\(opening: opening, from: from, reduceMotion: false\), row\.seconds,\s*accuracy: 1e-9, id\)/);
      assert.doesNotMatch(helper, /XCTExpectFailure/);
    } else if (row.id === 'card-close' && row.repair === 'follow-up of #3020 (Reduce Motion)') {
      // #4458 lands the Swift repair before the table-only update, as for Glance above.
      const close = source.slice(source.indexOf('func testCardCloses('), source.indexOf('private func shadowFollows('));
      assert.match(close, /MovementRow\.named\("card-close"\)/);
      assert.match(close, /XCTAssertEqual\(closing\.duration, row\.seconds,/);
      assert.match(close, /for place in \[CardMovementPlace\.right, \.left, \.floating\]/);
      assert.match(close, /widget\(reduceMotion: true, place: place\)/);
      assert.match(close, /XCTAssertEqual\(parts\.count, 1,/);
      assert.match(close, /XCTAssertEqual\(fade\.keyPath, "opacity"\)/);
      assert.match(close, /XCTAssertEqual\(fade\.duration, row\.reducedSeconds,/);
      assert.doesNotMatch(close, /XCTExpectFailure/);
    } else if (row.repair) assert.ok(source.includes(`"${row.id}"`) && source.includes('XCTExpectFailure'),
      `${row.id}: ${path} marks no expected failure for it`);
  }
});

test('movements: a changed movement makes its view stale, and an unknown field is an error', () => {
  for (const table of TABLES) {
    const movements = readMovements().map(row => ({ ...row, ms: row.ms === null ? null : row.ms + 1 }));
    assert.notEqual(readFileSync(table.viewURL, 'utf8'), renderView(table, readTable(table), movements));
    assert.throws(() => renderView(table, readTable(table), [{ ...readMovements()[0], surface: table.surfaces[0], added: 'x' }]), /added/);
  }
});

test('#4342: the Usage key repair follows the native travel model', function keyPress() {
  const row = readMovements().find(row => row.id === 'key-press');
  const animator = readFileSync(new URL('desktop/native/ModelPlanTEShell/Sources/ModelPlanTEShell/TEShellAnimator.swift', repository), 'utf8');
  const travel = new URL('desktop/official-visuals/te-shell/Sources/ModelPlanTEShellVisuals/TEKeyTravel.swift', repository);
  const model = existsSync(travel) ? readFileSync(travel, 'utf8') : '';
  const usageUsesTravel = model.includes('pilot = "key-page-usage"') &&
    animator.includes('id == TEKeyTravel.pilot') && animator.includes('TEKeyTravel.downMs');
  assert.equal(row.reduce_motion_ms, 0);
  if (usageUsesTravel) {
    assert.equal(Number(model.match(/downMs = ([\d.]+)/)[1]), row.ms);
    // The repair mark can be cleared in a later table-only change.
    assert.ok(row.repair === '#4342' || row.repair === null);
  } else {
    assert.equal(row.repair, '#4342', 'the Usage key still needs the native repair');
  }
});
