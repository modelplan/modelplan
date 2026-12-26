// SPDX-License-Identifier: MIT
// The shared copy check lives in scripts/tests/desktop-surface-copy.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync} from 'node:fs';
import {tables} from '../../../cockpit/shared/runtime/i18n.js';

globalThis.document??={documentElement:{}};
for(const path of ['../../../cockpit/shared/runtime/strings/','../../../cockpit/study/rocket-r1/strings/']){
 const dir=new URL(path,import.meta.url);
 for(const f of readdirSync(dir).filter(f=>f.endsWith('.js')))await import(new URL(f,dir));
}

test('D638 the renamed user-visible names are the ones the cockpit tables use',()=>{
 const z=tables['zh-CN'],e=tables.en;
 assert.match(z['host.helpTitle'],/档位推杆/);assert.match(e['host.helpTitle'],/Effort slider/);
 assert.equal(z['host.detachAria'],'独立窗口');assert.equal(e['host.detachAria'],'Float as window');
 assert.equal(z['host.attach'],'贴在菜单栏');assert.equal(e['host.attach'],'Attach to menu bar');
 assert.match(z['host.portBig'],/模型舰队/);assert.match(e['host.portBig'],/Model Fleet/);
});
test('D516 glossary: calendar, plugins and engine name the weekly and 5h windows the same way (C1, C7)',()=>{
 const z=tables['zh-CN'];
 assert.equal(z['cal.resetWeek'],'每周额度重置');assert.equal(z['plugin.calWeeklyLong'],'每周额度重置');
 assert.equal(z['cal.reset5h'],'5小时额度重置');assert.equal(z['plugin.calWin5'],'5小时');assert.equal(z['eng.row5h'],'5小时');
});
test('D516 glossary: one alert pattern (C5): the calendar run-out words are the run-out forecast words',()=>{
 assert.equal(tables['zh-CN']['cal.runOut'],'预计用完');
 assert.match(tables['zh-CN']['cal.legend'],/琥珀虚线 = 预计用完/);// D667
 assert.equal(tables['zh-CN']['alert.resetsShort'],tables['zh-CN']['alert.resets']);
 assert.equal(tables.en['alert.resetsShort'],tables.en['alert.resets']);
});

// macrevc-1400-2 / macrev2-1397-6 (D516/D519): the legend says "red dash". Two roles: status dashes and the legend use --st-low;
// small red TEXT (run-out labels) uses --hint-alert. Neither may be amber.
const calDecls=async sels=>{
 const {readFileSync}=await import('node:fs');
 const css=readFileSync(new URL('../../../cockpit/web/cockpit.css',import.meta.url),'utf8');
 return sels.map(sel=>{const lines=css.split('\n').filter(l=>l.includes(sel));assert.ok(lines.length,sel);return lines.map(l=>{const body=l.slice(l.indexOf(sel));return [sel,body.slice(0,body.indexOf('}')+1)];});}).flat();
};
// D667 (owner 2026-12-09) supersedes the red run-out: "预计用完" is the amber warning, so its dashes, legend and words are amber.
test('D667 calendar run-out dashes and legend use --st-mid (amber), never red',async()=>{
 for(const [sel,decl] of await calDecls(['.cal-page .lg-run{','.cal-page .ag-run::before','.cal-page .w7-run::before','.cal-page .mo-dash{'])){assert.match(decl,/var\(--st-mid\)/,sel+' must be amber (D667)');assert.doesNotMatch(decl,/--st-low/,sel+' must not be red');}
});
test('D667 calendar run-out text is amber (--st-mid), not the red text token',async()=>{
 for(const [sel,decl] of await calDecls(['.cal-page .ag-run span','.cal-page .w7-run span','.cal-page .mo-m.runout'])){assert.match(decl,/var\(--st-mid\)/,sel+' must be amber (D667)');assert.doesNotMatch(decl,/--st-low|--hint-alert/,sel+' must not be red');}
});
test('D667 legend wording: the run-out dash is amber',()=>{
 for(const lang of ['zh-CN','en'])assert.match(tables[lang]['cal.legend'],lang==='en'?/amber dash/:/琥珀虚线/);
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
