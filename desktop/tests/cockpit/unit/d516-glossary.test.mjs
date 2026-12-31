// SPDX-License-Identifier: MIT
// The shared copy check lives in scripts/tests/desktop-surface-copy.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync} from 'node:fs';
import {tables} from '../../../cockpit/shared/runtime/i18n.js';

globalThis.document??={documentElement:{}};
{
 const dir=new URL('../../../cockpit/shared/runtime/strings/',import.meta.url);
 for(const f of readdirSync(dir).filter(f=>f.endsWith('.js')))await import(new URL(f,dir));
}

test('D516 glossary: calendar plugin names the weekly and 5h windows (C1, C7)',()=>{
 const z=tables['zh-CN'];
 assert.equal(z['plugin.calWeeklyLong'],'每周额度重置');assert.equal(z['plugin.calWin5'],'5小时');
});
test('D516 glossary: one alert pattern (C5): the short reset words are the reset words',()=>{
 assert.equal(tables['zh-CN']['alert.resetsShort'],tables['zh-CN']['alert.resets']);
 assert.equal(tables.en['alert.resetsShort'],tables.en['alert.resets']);
});

// macrevc-1400-5: the overview section holds notices; "Alert" stays the lamp / severity word.
test('D516 review: native overview names its list Notices, not Alerts',async()=>{
 const {readFileSync}=await import('node:fs');
 const src=readFileSync(new URL('../../../native/ModelPlanInstruments/Sources/ModelPlanInstruments/NeutralOverviewRecipe.swift',import.meta.url),'utf8').split('\n').filter(l=>!/^\s*\/\//.test(l)).join('\n');
 assert.doesNotMatch(src,/"Alerts"|\) alerts ›|"Alert"/);
 assert.match(src,/"Notices"/);assert.match(src,/\) notices ›/);assert.match(src,/"提醒"/);
 // the guard must still allow the lamp wording
 assert.doesNotMatch('Alert on',/"Alerts"|\) alerts ›/);
});
