// SPDX-License-Identifier: MIT
import { defineConfig } from '../../cockpit/node_modules/@playwright/test/index.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { origin } from './port.mjs';

// D709: a PR's new exclusions take effect only when they reach main. An unreadable ref keeps every spec required.
const base = process.env.ROCKET_FROZEN_BASE_REF || 'refs/remotes/origin/main';
const frozen = spawnSync('git', ['show', '--end-of-options', `${base}:desktop/tests/cockpit/rocket-frozen.json`], {
  cwd: new URL('../../../', import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
});
const browserSpecs = frozen.status === 0 ? JSON.parse(frozen.stdout).browserSpecs ?? [] : [];
const rocketSpecs = browserSpecs.map(spec => `**/${spec}`);
const webkit = { browserName: 'webkit', viewport: { width: 636, height: 890 }, deviceScaleFactor: 1 };

export default defineConfig({
  testDir:fileURLToPath(new URL('./browser',import.meta.url)),
  outputDir:fileURLToPath(new URL('../../cockpit/.tmp/test-results',import.meta.url)),
  snapshotPathTemplate:fileURLToPath(new URL('../../official-visuals/cockpit-baselines/{projectName}/{arg}{ext}',import.meta.url)),
  fullyParallel:false,workers:1,retries:process.env.CI?1:0,timeout:30000,
  projects: [
    { name: 'behaviour', testIgnore: rocketSpecs, use: webkit },
    { name: 'rocket', testMatch: rocketSpecs, use: webkit },
  ],
  // #3033: in CI the first failure of a test keeps its trace (actions, console, network, errors); a passing run keeps none.
  // No DOM snapshots or screencast: recording them on every test would add time to specs that judge it.
  use:{baseURL:origin,headless:true,trace:process.env.CI?{mode:'retain-on-first-failure',snapshots:false,screenshots:false}:'off'},
  webServer:{command:`node ${fileURLToPath(new URL('./serve.mjs',import.meta.url))}`,url:origin,reuseExistingServer:false},
});
