// SPDX-License-Identifier: MIT
// D863: the product audit's fast subset in the PR's WebKit shard (silver, Chinese, the scenarios that carry the consent, read-failure and
// unknown-reset rules). Every state of every scenario is asserted against the invariants in tests/cockpit/audit/invariants.mjs; a violation
// listed in audit/known-bugs.json is expected and the full matrix (audit/run.mjs --full, nightly) judges whether it still reproduces.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { fileURLToPath } from 'node:url';
import { FAST, auditScenario, brandFilesOf } from '../audit/matrix.mjs';
import { classify } from '../audit/known.mjs';

const official = fileURLToPath(new URL('../../../cockpit/.tmp/official', import.meta.url));

for (const scenario of FAST.scenarios) {
  test('TE audit: ' + scenario + ' keeps every invariant on every page', async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const { states, violations } = await auditScenario(browser, baseURL, scenario, 'silver', 'zh', FAST, brandFilesOf(official));
    expect(states.length).toBeGreaterThan(4);
    const { unexpected } = classify(violations, new Set([scenario]));
    expect(unexpected.map(v => v.invariant + ' ' + v.view.kind + ':p' + v.view.page + ' ' + v.view.scope + ': ' + v.detail)).toEqual([]);
  });
}
