// SPDX-License-Identifier: MIT
// D514 (owner 2026-11-30): the run-out estimate is said once per surface, one form per role, one colour.
// The words live in cockpit/shared/runtime/strings/run-out-words.js (native: ModelPlanDock RunOutWording.swift); both are held to
// tests/shared/run-out-wording.json. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {setLanguage,tables} from '../../../cockpit/shared/runtime/i18n.js';
import '../../../cockpit/shared/runtime/strings/mfd.js';
import {alertSentence} from '../../../cockpit/shared/runtime/alert-sentence.js';
import {RUN_OUT_TONE,RUN_OUT_TEXT_COLOUR,RUN_OUT,runOutRelative,runOutClock} from '../../../cockpit/shared/runtime/strings/run-out-words.js';

globalThis.document??={documentElement:{}};
const fixture=JSON.parse(readFileSync(new URL('../../shared/run-out-wording.json',import.meta.url),'utf8'));
test('D514 the relative form (weekly row, alert sentence): long, short and narrow, zh and en',()=>{
 for(const c of fixture.relative)for(const form of ['relative','short','narrow']){
  assert.equal(runOutRelative(c.duration,'en',form),c.en[form],c.duration+' en '+form);
  assert.equal(runOutRelative(c.duration,'zh',form),c.zh[form],c.duration+' zh '+form);
 }
});

test('D514 the clock form (接下来, the calendar): a time of day, zh and en',()=>{
 for(const c of fixture.clock){
  assert.equal(runOutClock(c.stamp.en,'en'),c.en);
  assert.equal(runOutClock(c.stamp.zh,'zh'),c.zh);
 }
 assert.equal(runOutClock('明天 09:00','zh'),'明天 09:00 预计用完');
});

test('D514 one colour: the tone is the red status ink, the same as the native critical tone; red text under 18 px is #ff5f5f (D519)',()=>{
 assert.equal(RUN_OUT_TONE,'crit');
 assert.equal(RUN_OUT_TEXT_COLOUR,fixture.textColour);assert.equal(RUN_OUT_TEXT_COLOUR,'#ff5f5f');
 const css=readFileSync(new URL('../../../cockpit/web/tokens.css',import.meta.url),'utf8');
 assert.match(css,/--st-crit-text:#ff5f5f/);assert.match(css,/--st-low:#ef4444/,'bars, rings and the lamp keep #ef4444');
 assert.equal(fixture.tone,'critical');
});

test('D514 the tables and the alert sentence take the words from the one formatter',()=>{
 for(const [lang,key] of [['en','en'],['zh-CN','zh']]){
  for(const k of ['alert.out'])assert.equal(tables[lang][k],runOutRelative('{t}',key),k+' '+lang);
  assert.equal(tables[lang]['alert.outShort'],runOutRelative('{t}',key,'short'));
  assert.equal(runOutRelative('{t}',key,'short'),runOutRelative('{t}',key),'the single-line form is the relative form');
 }
 const s=alertSentence({kind:'quota',subscription:{en:'Codex',zh:'Codex'},window:{en:'Weekly',zh:'每周'},remaining:14,runOutMinutes:1235,resetMinutes:2460});
 assert.equal(s.text.zh,'Codex 每周 14% · 预计 20h35 后用完 · 1d17h 后重置');
 assert.equal(s.text.en,'Codex Weekly 14% · est. out in 20h35 · resets in 1d17h');
});



test('D522 guard: no card source still carries the lasts words',()=>{
 for(const f of ['native/ModelPlanSettings/Sources/ModelPlanSettings/WidgetCardText.swift','native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/CommunityUnboundDockRows.swift','native/ModelPlanDock/Logic/DockCardContent.swift'])
  assert.doesNotMatch(readFileSync(new URL('../../../'+f,import.meta.url),'utf8').replace(/\/\/[^\n]*/g,''),/够用到重置|lasts to reset|lastsToReset/,f);
});

// D519 guard: the approximate marker is for cost only; no run-out string, table or fixture may use it.
test('D519 guard: no run-out wording uses the approximate marker',()=>{
 const strings=[...Object.values(RUN_OUT).flatMap(o=>Object.values(o)),...fixture.relative.flatMap(c=>[...Object.values(c.en),...Object.values(c.zh)]),...fixture.clock.flatMap(c=>[c.en,c.zh])];
 for(const s of strings)assert.doesNotMatch(s,/约|≈|~/,s);
 for(const lang of ['en','zh-CN'])for(const k of ['alert.out','alert.outShort'])assert.doesNotMatch(tables[lang][k],/约|≈|~/,k);
 for(const f of ['native/ModelPlanDock/Logic/RunOutWording.swift','native/ModelPlanInstruments/Sources/ModelPlanInstruments/EngineRunOutWording.swift'])assert.doesNotMatch(readFileSync(new URL('../../../'+f,import.meta.url),'utf8').replace(/\/\/[^\n]*/g,''),/约|≈|~/,f);
});

// Guard: the older word 预估 (and the approximate English "out in ~") must not come back in any source or test string.
test('D514 guard: no source string still says 预估 (e.g. 预估用完) or "out in ~"',()=>{
 const word='预'+'估',oldEn='out in '+'~';
 const files=execFileSync('git',['ls-files','--cached','--others','--exclude-standard','desktop','clients','docs','README.md','README.zh-CN.md','CHANGELOG.md'],{cwd:new URL('../../../../',import.meta.url),encoding:'utf8'}).split('\n')
  .filter(f=>f&&!/\.(png|jpg|jpeg|gif|webp|ico|icns|woff2?|ttf|otf|pdf|zip|gz|wasm|svg|mp4|mov|lock)$/i.test(f)&&!/(^|\/)package-lock\.json$/.test(f));
 const hits=[];
 for(const f of files){let s;try{s=readFileSync(new URL('../../../../'+f,import.meta.url),'utf8');}catch{continue;}
  if(f.endsWith('d514-run-out.test.mjs'))continue;
  if(s.includes(word)||s.includes(oldEn))hits.push(f);}
 assert.deepEqual(hits,[],'the run-out estimate is worded by run-out-words.js / RunOutWording.swift only');
});
