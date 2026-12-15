// SPDX-License-Identifier: MIT
// D843: the native control scenario runner (ModelPlanTEShell Controls) replays the fidelity harness's own scenario list.
// Its JSON copy must equal desktop/tests/cockpit/fidelity/scenarios.mjs, so both sides run the same steps and time points.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OUT, exportScenarios } from '../../../native/ModelPlanTEShell/tools/export-fidelity-scenarios.mjs';

test('D843: the native scenario copy equals the fidelity harness scenario list', () => {
  assert.equal(readFileSync(OUT, 'utf8'), exportScenarios(),
    'run node desktop/native/ModelPlanTEShell/tools/export-fidelity-scenarios.mjs');
});

test('D843: every scenario operation is one the native runner replays or reports as the time band', () => {
  const { scenarios } = JSON.parse(exportScenarios());
  const band = new Set(['tapeDown', 'tapeTo']);
  const known = new Set(['trace', 'down', 'up', 'click', 'cancel', 'moveBy', 'advance', ...band]);
  for (const s of scenarios) for (const step of s.steps) assert.ok(known.has(step.op), s.id + ': the native runner has no operation ' + step.op);
});
