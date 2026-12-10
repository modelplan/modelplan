// SPDX-License-Identifier: MIT
import { defineConfig } from '../../cockpit/node_modules/@playwright/test/index.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { origin } from './port.mjs';
const { browserSpecs } = JSON.parse(readFileSync(new URL('./rocket-frozen.json', import.meta.url), 'utf8'));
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
  use:{baseURL:origin,headless:true},
  webServer:{command:`node ${fileURLToPath(new URL('./serve.mjs',import.meta.url))}`,url:origin,reuseExistingServer:false},
});
