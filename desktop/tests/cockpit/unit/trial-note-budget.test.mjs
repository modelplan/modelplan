// SPDX-License-Identifier: MIT
// CKP-FAD-18 (glm-877-1): the effort screen's footer lines (the session stays on its effort while a trial is shown) stay inside their length class in both languages.
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkBudgets} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';

test('CKP-FAD-18 the effort screen strings fit their length budgets', () => {
  assert.deepEqual(checkBudgets().filter(o => /^mfd\.er[A-Z]/.test(o.key)), []);
});
