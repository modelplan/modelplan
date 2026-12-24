// SPDX-License-Identifier: MIT
// #2702. Invariant: an announced exact moment is shown to the minute in the alerts list, the time strip and the calendar,
// in both languages; an announced time range keeps each surface's rounding; a date-only announcement shows no clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {capture} from '../fixture.mjs';

linkCompiledStudy();
globalThis.document??={documentElement:{}};
const src='../../../cockpit/.tmp/compiled/src/';
const {cautionItems}=await import(src+'caution.js');
const {calendarFromCockpit,effectiveAt}=await import(src+'calendar-data.js');
const {calendarModel}=await import(src+'calendar-model.js');
const {tapeHTML,tapeEventTime}=await import(src+'skins/te/tape.js');
const {quotaEvents}=await import(src+'skins/te/glance.js');
const {hhmm}=await import(src+'calendar-time.js');
const {relativeMoment}=await import('../../../cockpit/shared/runtime/mfd-pages/fmt.js');

// Local times, so the half-hour grid is the reader's own.
const local=(day,h=0,m=0)=>new Date(2026,10,day,h,m).getTime(),NOW=local(16,9,0),iso=t=>new Date(t).toISOString();
const EXACT=local(17,20,42),FROM=local(17,20,0),THROUGH=local(17,21,24); // the range's middle is 20:42 too
function display(schedule,now=NOW){
 const d=capture(),row=d.projection.rows[0];
 d.details.resetEvents=[{version:1,id:'e1',rowId:row.id,provider:'openai',kind:'direct_reset',status:'announced',publishedAt:iso(now-600e3),
  expiresAt:iso(local(25)),schedule,source:{kind:'publication',publicationId:'p'}}];
 return d;
}
const exact={precision:'deadline',from:iso(EXACT),through:iso(EXACT)};
const range={precision:'window',from:iso(FROM),through:iso(THROUGH)};
const dated={precision:'date',from:iso(local(18)),through:iso(local(19))};

const alert=(d,now=NOW)=>cautionItems(d,now,25).find(x=>x.id===JSON.stringify(['reset','e1'])).text;
function strip(d,lang){
 const account=d.projection.rows[0].accounts[0];
 const row={id:'a',row:d.projection.rows[0],account,windows:[],failed:false,consent:false,stale:false,display:{readingUsable:true}};
 const mark=/class="te-tape-announced"[^>]*data-tip="([^"]*)"[\s\S]*?data-tape-event="(\d+)"/.exec(tapeHTML(d,[row],undefined,NOW,'7d',lang,v=>v[lang]));
 const events=quotaEvents({model:{data:d},glance:true},[row],NOW).ordered.filter(e=>e.kind==='announced');
 assert.equal(events.length,1);
 return {tip:mark[1],at:Number(mark[2]),event:events[0]};
}
const official=d=>calendarModel(d,NOW).items.find(x=>x.kind==='official');
const span=d=>calendarFromCockpit(d,NOW).spans.find(x=>x.kind==='announced');

test('an announced exact moment off the half hour shows that minute in all three places',()=>{
 const d=display(exact);
 // Tomorrow is more than a day ahead, so this also holds where the relative form would read "in 1d11h".
 assert.equal(alert(d).en,'synthetic official reset · Tue 20:42 · announced');
 assert.match(alert(d).zh,/周二 20:42/);
 for(const lang of ['en','zh-CN']){
  const s=strip(d,lang);
  assert.equal(s.at,EXACT);assert.equal(s.event.at,EXACT);assert.match(s.tip,/20:42/);
  assert.match(tapeEventTime(lang,s.event.at,NOW,false,s.event.dateOnly).text,/20:42$/);
 }
 assert.equal(hhmm(official(d).at),'20:42');assert.equal(official(d).allDay,false);
 assert.equal(span(d).to,EXACT);
});

test('the alert clock time: no day today, the weekday within a week, else the date',()=>{
 for(const [at,en,zh] of [[local(16,20,42),'· 20:42 ·','· 20:42 ·'],[local(19,20,42),'· Thu 20:42 ·','· 周四 20:42 ·'],[local(24,20,42),'· Nov 24 20:42 ·','· 11月24日 20:42 ·']]){
  const text=alert(display({precision:'deadline',from:iso(at),through:iso(at)}));
  assert.ok(text.en.includes(en),text.en);assert.ok(text.zh.includes(zh),text.zh);
 }
});

// The weekday only 1 to 6 local calendar days ahead, the strip's rule: a week away never reads as this morning.
test('the alert and the time strip name the same day at the edge of a week',()=>{
 for(const [now,at,en,zh] of [[local(4,22),local(11,9),'Nov 11 09:00','11月11日 09:00'],[local(4,9),local(10,23),'Tue 23:00','周二 23:00']]){
  const text=alert(display({precision:'deadline',from:iso(at),through:iso(at)},now),now);
  assert.ok(text.en.includes(`· ${en} ·`),text.en);assert.ok(text.zh.includes(`· ${zh} ·`),text.zh);
  assert.equal(tapeEventTime('en',at,now).text,en);assert.equal(tapeEventTime('zh-CN',at,now).text,zh);
 }
});

test('an announced time range keeps the current rule in all three places',()=>{
 const d=display(range),half=local(17,20,30);
 const nearest=t=>relativeMoment(Math.round(t/18e5)*18e5,{now:NOW,lang:'en'}); // the alerts' own grid (epoch half hours)
 // Alerts: the middle, to the nearest half hour. Strip and plugin span: the middle, down to the half hour. Calendar page: the start.
 for(const [key,lang] of [['en','en'],['zh','zh-CN']]){assert.ok(alert(d)[key].includes(relativeMoment(Math.round(EXACT/18e5)*18e5,{now:NOW,lang})));assert.doesNotMatch(alert(d)[key],/\d:\d\d/);}
 for(const lang of ['en','zh-CN']){const s=strip(d,lang);assert.equal(s.at,half);assert.equal(s.event.at,half);assert.match(s.tip,/20:30/);}
 assert.equal(official(d).at,FROM);
 assert.equal(span(d).to,half);
 // The two roundings stay different: nearest for the alerts, down for the strip.
 const late={precision:'window',from:iso(local(17,20,40)),through:iso(local(17,20,50))};
 assert.ok(alert(display(late)).en.includes(nearest(local(17,20,45))));assert.equal(effectiveAt(late),half);
});

test('an approximate time is not an exact moment, even with equal ends',()=>{
 const d=display({precision:'approximate',from:iso(EXACT),through:iso(EXACT)});
 assert.ok(alert(d).en.includes(relativeMoment(Math.round(EXACT/18e5)*18e5,{now:NOW,lang:'en'})));
 assert.equal(span(d).to,local(17,20,30));
});

test('a date-only announcement shows the date and no clock',()=>{
 const d=display(dated);
 assert.doesNotMatch(alert(d).en,/\d:\d\d/);assert.doesNotMatch(alert(d).zh,/\d:\d\d/);
 for(const [lang,day] of [['en','Wed'],['zh-CN','周三']]){
  const s=strip(d,lang);
  assert.ok(s.tip.includes(day),s.tip);assert.doesNotMatch(s.tip,/\d:\d\d/);
  assert.equal(s.event.dateOnly,true);
  assert.equal(tapeEventTime(lang,s.event.at,NOW,false,true).text,day);
 }
 assert.equal(official(d).allDay,true);assert.equal(official(d).at,local(18));
});
