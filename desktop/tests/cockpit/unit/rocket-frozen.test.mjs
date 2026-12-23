// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import config from '../playwright.config.mjs';
import { SCENES } from '../../../../scripts/merge-gates/visual.mjs';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const cockpit = fileURLToPath(new URL('../../../cockpit/', import.meta.url));

function list(cwd, project, baseRef) {
  const env = { ...process.env };
  if (baseRef === undefined) delete env.ROCKET_FROZEN_BASE_REF;
  else env.ROCKET_FROZEN_BASE_REF = baseRef;
  const report = execFileSync(process.execPath, [
    'node_modules/@playwright/test/cli.js', 'test', '--config', '../tests/cockpit/playwright.config.mjs',
    '--list', '--reporter=json', '--project=' + project,
    // The report grows with every spec and passes the 1 MB default buffer.
  ], { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(report).suites.map(suite => suite.file).sort();
}

test('D700: U11 runs behaviour by default, with a separate opt-in rocket project', () => {
  assert.deepEqual(config.projects.map(project => project.name), ['behaviour', 'rocket']);
  const cockpit = read('../../../cockpit/package.json');
  assert.match(cockpit.scripts['test:webkit'], /--project=behaviour\b/);
  assert.match(cockpit.scripts['test:rocket'], /--project=rocket\b/);
});

test('D700: the two Playwright projects cover every browser spec exactly once', () => {
  const frozen = read('../rocket-frozen.json');
  const rocket = list(cockpit, 'rocket', 'HEAD');
  const behaviour = list(cockpit, 'behaviour', 'HEAD');
  assert.deepEqual(rocket, [...frozen.browserSpecs].sort());
  assert.ok(behaviour.includes('cockpit.spec.mjs'));
  assert.ok(behaviour.includes('click-walk.spec.mjs'));
  assert.ok(behaviour.includes('privacy-clear-1291.spec.mjs'));
  const files = readdirSync(new URL('../browser/', import.meta.url)).filter(file => file.endsWith('.spec.mjs'));
  assert.deepEqual([...rocket, ...behaviour].sort(), files.sort());
  assert.deepEqual(frozen.gates.d489.scenes, SCENES);
});

test('D709: a PR cannot reclassify its own required WebKit spec', t => {
  const root = mkdtempSync(join(tmpdir(), 'webkit-frozen-base-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const work = join(root, 'desktop/cockpit');
  const fixture = join(root, 'desktop/tests/cockpit');
  mkdirSync(work, { recursive: true });
  mkdirSync(join(fixture, 'browser'), { recursive: true });
  symlinkSync(join(cockpit, 'node_modules'), join(work, 'node_modules'), 'dir');
  for (const file of ['playwright.config.mjs', 'port.mjs']) {
    copyFileSync(new URL('../' + file, import.meta.url), join(fixture, file));
  }
  const required = 'required.spec.mjs';
  const frozen = 'rocket.spec.mjs';
  for (const spec of [required, frozen]) {
    writeFileSync(join(fixture, 'browser', spec), `import { test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';\ntest('discovery', () => {});\n`);
  }
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args,
  ], { cwd: root, encoding: 'utf8' });
  const manifest = join(fixture, 'rocket-frozen.json');
  const commit = (browserSpecs, message) => {
    writeFileSync(manifest, JSON.stringify({ browserSpecs }));
    git('add', manifest);
    git('commit', '-qm', message);
  };
  git('init', '-q', '-b', 'main');
  commit([frozen], 'trusted base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  commit([required], 'PR changes the checkout manifest');

  assert.deepEqual(list(work, 'behaviour'), [required]);
  assert.deepEqual(list(work, 'rocket'), [frozen]);
  assert.deepEqual(list(work, 'behaviour', 'missing-base'), [required, frozen]);
});
