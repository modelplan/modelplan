// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import config from '../playwright.config.mjs';
import { SCENES } from '../../../../scripts/merge-gates/visual.mjs';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

test('D700: U11 runs behaviour by default, with a separate opt-in rocket project', () => {
  assert.deepEqual(config.projects.map(project => project.name), ['behaviour', 'rocket']);
  const cockpit = read('../../../cockpit/package.json');
  assert.match(cockpit.scripts['test:webkit'], /--project=behaviour\b/);
  assert.match(cockpit.scripts['test:rocket'], /--project=rocket\b/);
});

test('D700: the two Playwright projects cover every browser spec exactly once', () => {
  const frozen = read('../rocket-frozen.json');
  const cwd = fileURLToPath(new URL('../../../cockpit/', import.meta.url));
  const list = project => {
    const report = execFileSync(process.execPath, [
      'node_modules/@playwright/test/cli.js', 'test', '--config', '../tests/cockpit/playwright.config.mjs',
      '--list', '--reporter=json', '--project=' + project,
    ], { cwd, encoding: 'utf8' });
    return JSON.parse(report).suites.map(suite => suite.file).sort();
  };
  const rocket = list('rocket');
  const behaviour = list('behaviour');
  assert.deepEqual(rocket, [...frozen.browserSpecs].sort());
  assert.ok(behaviour.includes('cockpit.spec.mjs'));
  assert.ok(behaviour.includes('click-walk.spec.mjs'));
  assert.ok(behaviour.includes('privacy-clear-1291.spec.mjs'));
  const files = readdirSync(new URL('../browser/', import.meta.url)).filter(file => file.endsWith('.spec.mjs'));
  assert.deepEqual([...rocket, ...behaviour].sort(), files.sort());
  assert.deepEqual(frozen.gates.d489.scenes, SCENES);
});
