// SPDX-License-Identifier: MIT
// Exports the fidelity harness's scenario list (desktop/tests/cockpit/fidelity/scenarios.mjs, #1798) as JSON for the native
// control scenario runner (Controls/TEControlScenarioRunner.swift, D843): the XCTest replays the same steps and time points.
//   node desktop/native/ModelPlanTEShell/tools/export-fidelity-scenarios.mjs          write fidelity/scenarios.json
//   node desktop/native/ModelPlanTEShell/tools/export-fidelity-scenarios.mjs --check  fail when it is out of date
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { FRAME_TIMES, SCENARIOS } from '../../../tests/cockpit/fidelity/scenarios.mjs';

export const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../fidelity/scenarios.json');

export function exportScenarios() {
  return JSON.stringify({ frameTimes: FRAME_TIMES, scenarios: SCENARIOS }, null, 2) + '\n';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = exportScenarios();
  if (process.argv.includes('--check')) {
    if (readFileSync(OUT, 'utf8') !== text) { console.error('fidelity/scenarios.json is out of date: run node ' + process.argv[1]); process.exit(1); }
    console.log('fidelity/scenarios.json up to date');
  } else {
    writeFileSync(OUT, text);
    console.log('wrote ' + OUT);
  }
}
