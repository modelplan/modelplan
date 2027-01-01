// SPDX-License-Identifier: MIT
// What the Deck's strip and event list do with a subscription at its limit: when it is back, and which lane it draws.
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {sampleWithDetails} from '../fixture.mjs';
import {withQuotaDisplay} from '../quota-display-fixture.mjs';
import {edgeClock, teEdgeFixture} from '../te-edge-fixture.mjs';

linkCompiledStudy();
const {quotaRows}=await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const {tapeHTML,tapeSpan}=await import('../../../cockpit/.tmp/compiled/src/skins/te/tape.js');
const {resetAlertName}=await import('../../../cockpit/.tmp/compiled/src/display/member-labels.js');
const {quotaEvents}=await import('../../../cockpit/.tmp/compiled/src/skins/te/quota-events.js');

test('#3956 reset alerts distinguish the same key on different pages in both languages',()=>{
 const rows=Array.from({length:5},(_,index)=>({
  id:String(index),row:{id:'codex',name:{en:'Codex',zh:'Codex'}},
  account:{plan:{name:{en:'Pro 200',zh:'Pro 200'}}}
 }));
 const names=language=>['0','4'].map(id=>resetAlertName(rows,id,language));
 assert.deepEqual(names('en'),['Codex Pro 200 1 (page 1)','Codex Pro 200 1 (page 2)']);
 assert.deepEqual(names('zh-CN'),['Codex Pro 200 1（第 1 页）','Codex Pro 200 1（第 2 页）']);
 assert.equal(resetAlertName(rows,'1','en'),'Codex Pro 200 2');
});

const now=Date.parse('2026-11-04T12:00:00Z');
const at=minutes=>new Date(now+minutes*60_000).toISOString();

// One subscription with a 5-hour and a weekly window, read a minute ago.
function reading(five,week){
 const data=sampleWithDetails();
 const row=data.projection.rows[0],account=row.accounts[0],seed=account.windows[0];
 data.projection.rows=[row];
 row.state='fresh';row.expiresAt=null;
 Object.assign(account,{observedAt:at(-1),freshUntil:at(60),valueState:'current'});
 account.windows=[['five','session',18_000,'5 hours',five],['week','weekly',604_800,'Week',week]]
  .map(([id,role,durationSeconds,name,fields])=>({...seed,id,role,durationSeconds,label:{en:name,zh:name},
   current:true,full:false,validUntil:at(60),displayUntil:null,...fields}));
 data.details.resetEvents=[];
 data.details.forecasts=[];
 return data;
}
const forecast=(data,windowId,runsOutAt)=>{
 const row=data.projection.rows[0],account=row.accounts[0];
 data.details.forecasts=[{source:row.id,subscriptionRef:account.subscriptionRef,windowId,runsOutAt,pace:'tight',basis:'recent-rate',observedAt:account.observedAt}];
};
const back=data=>quotaEvents({model:{data}},quotaRows(withQuotaDisplay(data),now),now).ordered.filter(event=>event.kind==='restore').map(event=>event.at);

test('D757: a subscription is back only when all its used-up windows are',()=>{
 const used=reset=>({remainingPercent:0,resetsAt:reset});
 assert.deepEqual(back(reading(used(at(60)),used(at(180)))),[Date.parse(at(180))]);
 assert.deepEqual(back(reading(used(at(60)),used(null))),[]);
});

test('the return follows overlapping hard-limit forecasts and keeps gaps',()=>{
 const data=reading({remainingPercent:0,resetsAt:at(60)},{remainingPercent:40,resetsAt:at(180)});
 for(const [runsOut,expected] of [[at(30),at(180)],[at(60),at(180)],[at(90),at(60)]]){
  forecast(data,'week',runsOut);
  assert.deepEqual(back(data),[Date.parse(expected)],runsOut);
 }
 data.projection.rows[0].accounts[0].windows[1].resetsAt=null;
 assert.deepEqual(back(data),[Date.parse(at(60))]);
 // D26 §7.4 (P2-28): a run-out with no known reset is not trusted, so it cannot keep the subscription blocked.
 forecast(data,'week',at(30));
 assert.deepEqual(back(data),[Date.parse(at(60))]);
});

const lane=data=>tapeHTML(data,quotaRows(withQuotaDisplay(data),now),undefined,now,'7d','en',name=>name.en).split('class="te-tape-track">')[1].split('</div>')[0];

test('a lane at its limit stays usable on overage',()=>{
 const html=lane(reading({remainingPercent:0,full:true,resetsAt:at(60)},{remainingPercent:40,resetsAt:at(3*24*60)}));
 assert.match(html,/class="te-tape-metered"/);
 assert.doesNotMatch(html,/class="te-tape-empty-rail"/);
});

test('an exhausted hard limit wins over an overage-enabled window',()=>{
 const html=lane(reading({remainingPercent:0,full:true,resetsAt:at(60)},{remainingPercent:0,resetsAt:at(3*24*60)}));
 assert.match(html,/class="te-tape-empty-rail"/);
 assert.match(html,/class="te-tape-available"/);
});

const monthBands = data => {
 const html = tapeHTML(data, quotaRows(withQuotaDisplay(data), now), undefined, now, '30d', 'en', name => name.en);
 return [...html.matchAll(/<rect class="te-tape-(\w+)" x="([\d.]+)"/g)].map(([, kind, x]) => [kind, Number(x)]);
};

test('#3829: a hard stop masks paid use until it clears, then the announced reset ends paid use', () => {
 const data = reading({remainingPercent: 0, resetsAt: at(360)}, {remainingPercent: 0, full: true, resetsAt: at(5 * 1440)});
 assert.deepEqual(monthBands(data), [['unavailable', 0.5], ['metered', 2.8], ['available', 56.3]]);
 const reset = at(2 * 1440);
 data.details.resetEvents = [{
  rowId: data.projection.rows[0].id, status: 'announced', kind: 'direct_reset', expiresAt: at(6 * 1440),
  schedule: {from: reset, through: reset, precision: 'deadline'}, source: {kind: 'publication'},
 }];
 assert.deepEqual(monthBands(data), [['unavailable', 0.5], ['metered', 2.8], ['available', 22.5]]);
 data.projection.rows[0].accounts[0].windows[1].role = 'monthly';
 assert.deepEqual(monthBands(data), [['unavailable', 0.5], ['metered', 2.8], ['available', 22.5]]);
});

test('#3829: a wallet with a balance stays metered for all 30 days', () => {
 const data = reading({}, {});
 const account = data.projection.rows[0].accounts[0];
 Object.assign(account, {kind: 'api', windows: [], credits: {
  unit: 'money', currency: 'USD', balance: 10, observedAt: at(-1), displayUntil: at(60),
 }});
 assert.deepEqual(monthBands(data), [['metered', 0]]);
});

test('#3857: the capture fixtures draw the monthly split, hard stop and unconfirmed deadline', () => {
 const clock = Date.parse(edgeClock);
 const strip = (name, single) => {
  const data = teEdgeFixture('30d-' + name);
  const rows = quotaRows(data, clock);
  return tapeHTML(data, rows, single ? rows[0] : undefined, clock, '30d', 'en', text => text.en,
   undefined, { span: tapeSpan('30d'), strip: true });
 };
 for (const single of [false, true]) {
  for (const [name, kind] of [['overage-paid', 'metered'], ['overage-off', 'unavailable']]) {
   const html = strip(name, single);
   assert.match(html, new RegExp('te-tape-' + kind + '" x="'));
   assert.match(html, /te-tape-available" x="56.3"/);
   assert.match(html, /te-tape-reset" x1="56.3"/);
   assert.equal(html.match(/class="te-month-track"/g).length, single ? 1 : 2);
  }
 }
 const stop = strip('hard-stop-then-paid', false);
 assert.match(stop, /te-tape-unavailable" x="0.5"/);
 assert.match(stop, /te-tape-metered" x="2.8"/);
 assert.match(stop, /te-tape-available" x="56.3"/);
 const announced = strip('announced-monthly', true);
 assert.equal(announced.match(/te-tape-announced" data-confirmed="false"/g).length, 2);
 const [week, month] = announced.match(/<button [^>]*class="te-tape-announced"[^>]*>/g);
 assert.doesNotMatch(week, /data-below/);
 assert.match(month, /data-below/);
 for (const mark of [week, month]) assert.match(mark, /data-tape-left="6\.667%"/);
 assert.match(announced, /te-tape-available" x="22.5"/);
 assert.doesNotMatch(announced, /te-tape-reset" x1="56.3"/);
});
