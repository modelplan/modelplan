// SPDX-License-Identifier: MIT
// D516 + D519 glossary guard (ui-standard-1130 STANDARD.md section 1, Fable rules C1 C4 C5 C7 E6): no source string of the cockpit
// tables may use a banned variant of a glossary term. Every registered string and every TE table string (zh and en) is scanned,
// comments are not.
// Known open items are listed in OPEN with the reason, so the list only ever shrinks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync} from 'node:fs';
import {tables} from '../../../cockpit/shared/runtime/i18n.js';

globalThis.document??={documentElement:{}};
for(const path of ['../../../cockpit/shared/runtime/strings/','../../../cockpit/study/rocket-r1/strings/']){
 const dir=new URL(path,import.meta.url);
 for(const f of readdirSync(dir).filter(f=>f.endsWith('.js')))await import(new URL(f,dir));
}

// [name, language, pattern]: the glossary's "forbidden variants" column.
const BANNED=[
 ['5h window: one name (C1)','zh',/5 小时|5时|五小时/],['5h window: one name (C1)','en',/5-hour|five-hour/],
 ['weekly window (C7)','zh',/(?<!每)周额度|(?<!每)周重置/],
 ['extra window is 额外 / Extra','zh',/其他限额|专项|其·周/],
 ['one reset phrase','zh',/\d[dhm]后重置|重置于|重置未知|重置 ?[?？]/],['one reset phrase','en',/\bresets \d|\breset \?|\bresets [{]t[}]/],
 ['run-out is 预计, 约 only for cost','zh',new RegExp('预'+'估|约 ?\\{t\\}|约用完')],['run-out is 预计','en',/out ~|runs out \(forecast\)/],
 ['alert lamp is 告警 (#5)','zh',/注意灯|告警激活|主告警|(?<![无没有])注意(?!力)/],['alert lamp is Alert (#5)','en',/Master caution|Alert active/],
 ['notice list is 提醒 / Notices','en',/\bAlerts ·|No alerts\b/],
 ['今天 / 7天 / 30天 (#6)','zh',/今日|7日|30日|\d日用量/],['7d / 30d (#6)','en',/^(7|30) days$|-day usage/],
 ['tokens','zh',/令牌|共 \{n\} token/],['cost words','zh',/花费|估算费用 ?[:：]?$/],
 ['subscription vs plan','zh',/方案|计划/],['account is 账号','zh',/账户/],
 ['banked resets (#9)','zh',/重置卡|重置次数|可用重置|可用 \{n\} 次/],['banked resets (#9)','en',/reset card|(?<!anked )resets available/],
 ['credits','zh',/积分/],['session states','zh',/在跑/],['session speed','zh',/会话速率/],
 ['updated / stale (#11)','zh',/上次读数|最近读数|读数已过期|暂无当前读数/],['updated / stale (#11)','en',/Last reading|Last known reading|Reading expired/],
 ['empty states: 还没有 / 没有 / 无数据 only (E6, #10)','zh',/暂无|无读数|读取失败|读取暂不可用|读数不可用|无用量记录|无记录|无高峰/],
 ['empty states (E6)','en',/Data unavailable|\bNo read\b|\bFail·|\bFailed\b|Session data unavailable/],
 ['unknown cell is —','zh',/^未知$/],['unknown cell is —','en',/^(unknown|\?)$/],
 ['official news verbs (#25)','zh',/预告|已预告|官方[^·]*预计/],['tentative peak (#24)','zh',/未确认|现在闲时|回到闲时/],
 ['settings link (#21)','zh',/打开设置 ›|打开 设置|在设置检查/],
 ['porthole','zh',/悬窗/],
 ['D641 Tour','zh',/新手引导|引导|向导|教程/],['D641 Tour','en',/\bonboarding tour\b|\bwalkthrough\b|\btutorial\b/i],
 ['D638 Quota Gauges','zh',/额度挂件|(?<!额度)挂件/],['D638 Quota Gauges','en',/Quota Widget/],
 ['D638 Launch button','zh',/点火/],['D638 Launch button','en',/\b[Ii]gnition\b|ignite/],
 ['D638 Attach to menu bar / Float as window','zh',/挂在菜单栏下|放回|分离|解绑/],['D638 Attach to menu bar / Float as window','en',/\bPut back\b|\bDetach\b/],
 ['D638 Model Map','zh',/发射场/],['D638 Model Map','en',/launch field|3D field/i],
 ['D638 Effort sliders','zh',/(?<!档位)推杆(?!帽)/],['D638 Effort sliders','en',/\b[Ff]aders?\b/],
 ['D638 Porthole in English','en',/\bWindow shutter\b|the Window\b/],['recommended has no space (C4)','any',/★ (Low|Med|High|XHigh|Max)\b|★ \{(e|rec)\}/],
 ['keychain (#20)','zh',/需要允许读取钥匙串|钥匙串许可被拒绝|钥匙串被拒绝/],
 ['bank (no spaces form)','zh',/第\d+组/],
];
// Known open items (term kept on purpose, with the reason).
const OPEN=new Set([
 'mfd.pSub:en', // the "Plans" key legend is a V1-FINAL 14 width decision; the glossary says Subscription
 'te/common.teCopy.fiveHours:zh', // compact column header beside 周; the Glance window column (D695) prints the same 5时
 // The key cap prints 7d / 30d; the long form is its accessible name, which the Mac walkthrough selects by.
 'te/common.teRangeNames.7d:en','te/common.teRangeNames.30d:en',
 'te/quota.teTapeWords.sevenDays:en', // a word inside "No known changes in the next 7 days"
 'te/quota.teQuotaWords.unknownAfterLabel:en', // "mo · unknown", the approved line after the month's prefix (#2733)
 'te/consent.teConsentWords.neverHint:zh', // 令牌 is the sign-in credential here, not a usage token count
 'te/quota.teGlanceConclusion.forecast:zh','te/quota.teGlanceConclusion.forecast:en', // the D759 run-out sentence
 'te/quota.teGlanceConclusion.reset:en', // {t} stands for a clock time here: the "resets {at}" form
]);
// Approved forms of the TE Alerts rows (#2068, ruled on #2072): part of the glossary, not open items. Each allows one exact
// string in one row; any other banned variant there, and the same words anywhere else, still fail. The Chinese run-out,
// {window}额约 {time} 用完, needs no entry.
const APPROVED=[
 // Not "{window} {time} est. run-out": "weekly Fri 17:30" reads as every Friday.
 ['te/reminders.teReminderWords.runOut','en','{window} runs out ~{time}'],
 // The window has the name of the 5时 column heading on the same screen (5时额) ...
 ['te/reminders.teReminderWords.windows.5 小时','zh','5时'],
 // ... and "5h used up" reads as five hours used.
 ['te/reminders.teReminderWords.windows.5 hours','en','5-hour'],
];
const approved=(key,short,s)=>APPROVED.some(([k,l,form])=>k===key&&l===short&&form===s);
const banned=(key,short,s)=>OPEN.has(key+':'+short)||approved(key,short,s)?[]:
 BANNED.filter(([,l,rx])=>(l===short||l==='any')&&rx.test(s)).map(([name])=>name+' | '+key+' ('+short+') | '+s);
const LANGS=[['zh-CN','zh'],['en','en']];
test('D516 glossary: no registered cockpit string uses a banned variant',()=>{
 const hits=[];
 for(const [lang,short] of LANGS)for(const [key,v] of Object.entries(tables[lang])){
  const values=typeof v==='object'&&v!==null?Object.values(v):[v];
  for(const s of values)if(typeof s==='string')hits.push(...banned(key,short,s));
 }
 assert.deepEqual(hits,[]);
});

// CKP-09 (#2512): the TE skin keeps its words in cockpit/src/strings/te/, outside the registered tables. Every source file there
// is read from the tsc output (npm test compiles first). A word builder inside a table is called with a stand-in that prints as
// {t} and also serves as the date of the month-day builders. Exported functions that take a locale are not tables.
const stand=Object.assign(new Date(2026,0,2),{toString:()=>'{t}'});
function* words(value,path){
 if(typeof value==='string')yield [path,value];
 else if(typeof value==='function')for(const last of [stand,false])yield* words(value(stand,last),path);
 else for(const [k,v] of Object.entries(value))yield* words(v,path+'.'+k);
}
test('CKP-09 D516 glossary: no TE table string uses a banned variant',async()=>{
 const files=readdirSync(new URL('../../../cockpit/src/strings/te/',import.meta.url)).filter(f=>f.endsWith('.ts'));
 assert.ok(files.includes('where.ts')&&files.includes('usage.ts'));
 const hits=new Set(),used=new Set();
 for(const file of files){
  const base=file.slice(0,-3);
  const module=await import(new URL('../../../cockpit/.tmp/compiled/src/strings/te/'+base+'.js',import.meta.url));
  for(const [name,value] of Object.entries(module)){
   if(typeof value==='function')continue;
   // The keyboard help list is [keys, en, zh] rows; every other table is keyed by language.
   const table=Array.isArray(value)?{en:value.map(row=>row[1]),'zh-CN':value.map(row=>row[2])}:value;
   for(const [lang,short] of LANGS){
    assert.ok(table[lang],file+': '+name+' has no '+lang+' words');
    for(const [key,s] of words(table[lang],'te/'+base+'.'+name)){
     if(approved(key,short,s))used.add(key);
     for(const hit of banned(key,short,s))hits.add(hit);
    }
   }
  }
 }
 assert.deepEqual([...hits],[]);
 assert.deepEqual(APPROVED.map(([key])=>key).filter(key=>!used.has(key)),[],'each approved form is the one its row says');
});
test('D516 glossary: an approved Alerts form covers that exact string in that row and nothing else',()=>{
 for(const [key,short,form] of APPROVED){
  assert.deepEqual(banned(key,short,form),[],key);
  assert.equal(banned('te/quota.anotherRow',short,form).length,1,'another row: '+form);
 }
 for(const [key,short,variant] of [
  ['te/reminders.teReminderWords.runOut','en','{window} out ~{time}'],
  ['te/reminders.teReminderWords.windows.5 小时','zh','5 小时'],
  ['te/reminders.teReminderWords.windows.5 hours','en','five-hour'],
 ])assert.equal(banned(key,short,variant).length,1,'another variant: '+variant);
});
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

// The native string tables hold the same words (Swift is checked in Mac CI; this guard reads the sources only).
test('D516 glossary: native sources use none of the retired variants',async()=>{
 const {execFileSync}=await import('node:child_process');const {readFileSync}=await import('node:fs');
 const root=new URL('../../../native/',import.meta.url);
 const files=execFileSync('git',['ls-files','*.swift'],{cwd:root,encoding:'utf8'}).split('\n').filter(f=>f&&!/(^|\/)(Tests|LogicChecks|InstrumentProof|ContractChecks)\//.test(f));
 const BAN=[/暂无/,/今日/,/\d日用量/,/个在跑/,/"5 小时/,/悬窗/,/额度挂件/,/点火[钮键]/,/发射场/,/注意灯/,/-day usage/,/"预告|预告 /,/重置次数 "|"重置次数/,/\{t\}后重置|\\\(t\)后重置/];
 const hits=[];
 for(const f of files){const s=readFileSync(new URL(f,root),'utf8');
  s.split('\n').forEach((line,i)=>{if(/^\s*(\/\/|\*)/.test(line))return;const code=line.replace(/\s\/\/ .*$/,'');for(const rx of BAN)if(rx.test(code))hits.push(f+':'+(i+1)+' '+rx);});}
 assert.deepEqual(hits,[]);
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
