// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {swiftFindings,tableFindings} from '../check-i18n-pairs.mjs';

const dirWith=text=>{const d=mkdtempSync(join(tmpdir(),'i18n-'));mkdirSync(join(d,'S'));writeFileSync(join(d,'S/A.swift'),text);return d;};

test('a Chinese-only Swift literal is flagged, a pair or ternary is not',()=>{
 assert.equal(swiftFindings(dirWith('let a = "仅中文"\n')).length,1);
 assert.deepEqual(swiftFindings(dirWith('let a = t("Not connected", "未连接")\n')),[]);
 assert.deepEqual(swiftFindings(dirWith('let a = chinese ? "未知" : "unknown"\n')),[]);
 assert.deepEqual(swiftFindings(dirWith('let a = "仅中文" // "English in a comment"\n')).length,1);
});
test('the cockpit tables and the Swift tree have no unpaired Chinese outside the baseline',async()=>{
 assert.deepEqual(await tableFindings(),[]);
});

test('disposable cutover canary fails on merge_group', () => {
  assert.notEqual(process.env.GITHUB_EVENT_NAME, 'merge_group', 'Intentional queue failure for the disposable #2357 canary');
});
