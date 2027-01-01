// SPDX-License-Identifier: MIT
// #2518: the strip keeps the lane and the reset markers of a retained reading, marked as retained.
// #2837: so does a failed read that still shows a value; with no value the lane says it cannot read.
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {sampleWithDetails} from '../fixture.mjs';
import {withQuotaDisplay} from '../quota-display-fixture.mjs';

linkCompiledStudy();
const {quotaCells,quotaRows}=await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const {tapeHTML}=await import('../../../cockpit/.tmp/compiled/src/skins/te/tape.js');
const {quotaEvents}=await import('../../../cockpit/.tmp/compiled/src/skins/te/quota-events.js');
const {deckModel}=await import('../../../cockpit/.tmp/compiled/src/deck-model.js');
const {conclusions}=await import('../quota-page-fixture.mjs');
const {teCopy}=await import('../../../cockpit/.tmp/compiled/src/strings/te/common.js');

const now=Date.parse('2026-11-04T12:00:00Z');
const at=minutes=>new Date(now+minutes*60_000).toISOString();
const sessionReset=now+2*3_600_000,weeklyReset=now+3*86_400_000;

// One Codex subscription with a 5-hour and a weekly window, both read at `observed` minutes from now.
function reading(observed,change=()=>{}){
 const data=sampleWithDetails();
 const row=data.projection.rows[0],account=row.accounts[0],seed=account.windows[0];
 data.projection.rows=[row];
 row.state='fresh';row.expiresAt=null;
 Object.assign(account,{observedAt:at(observed),freshUntil:at(60),valueState:'current'});
 account.windows=[['five','session',18_000,'5 hours',50,sessionReset],['week','weekly',604_800,'Week',90,weeklyReset]]
  .map(([id,role,durationSeconds,name,remainingPercent,reset])=>({...seed,id,role,durationSeconds,label:{en:name,zh:name},
   remainingPercent,resetsAt:new Date(reset).toISOString(),current:true,validUntil:at(60),displayUntil:null}));
 data.details.resetEvents=[];
 change(data,row,account);
 return data;
}

// A direct reset announced for 24 hours from now.
const announced=row=>({id:'announced',rowId:row.id,kind:'direct_reset',status:'announced',planIds:null,
 schedule:{precision:'deadline',from:at(24*60),through:at(24*60)},expiresAt:at(48*60),source:{links:[]}});

const left=reset=>+((reset-now)/(7*86_400_000)*100).toFixed(3);

// The strip as the Deck draws it: the markup of each lane's track.
function deck(data,range='7d',selected=false,locale='en'){
 const rows=quotaRows(withQuotaDisplay(data),now);
 return tapeHTML(data,rows,selected?rows[0]:undefined,now,range,locale,name=>name.en)
  .split('class="te-tape-track">').slice(1).map(lane=>lane.split('</div>')[0]);
}
const classes=track=>[...track.matchAll(/class="te-tape-([a-z-]+)"/g)].map(([,kind])=>kind);
const pins=track=>[...track.matchAll(/class="te-tape-retained-reset" data-tip="[^"]*" data-tape-left="([\d.]+)%"/g)].map(([,at])=>+at);

test('#3030 Deck lanes name each plan only when its provider has multiple lanes', () => {
  const data = reading(-5);
  const [base] = quotaRows(withQuotaDisplay(data), now);
  const provider = { id: 'example', name: { en: 'Example', zh: '示例' } };
  const member = (id, en, zh) => ({
    ...base, id, row: provider,
    account: { ...base.account, subscriptionRef: id, plan: { id, name: { en, zh } } },
  });
  const twins = [member('plus', 'Plus', '进阶'), member('pro', 'Pro', '专业')];
  for (const [locale, key, names] of [['en', 'en', ['Example Plus', 'Example Pro']], ['zh-CN', 'zh', ['示例 进阶', '示例 专业']]]) {
    const labels = rows => {
      const html = tapeHTML(data, rows, undefined, now, '7d', locale, name => name[key]);
      return html.split('data-role="tape-lane"').slice(1).map(lane =>
        lane.split('<div class="te-tape-track"')[0].replace(/^[^>]*>|<[^>]+>/g, '').trim());
    };
    assert.deepEqual(labels(twins), names);
    assert.deepEqual(labels([twins[0]]), [provider.name[key]]);
    assert.deepEqual(labels([...twins, base]), [...names, base.row.name[key]]);
  }
});

test('#3030 Deck plan tags stay apart beside unrelated plans and never split a bracket or a Chinese name', () => {
  const data = reading(-5);
  const [base] = quotaRows(withQuotaDisplay(data), now);
  const provider = { id: 'example', name: { en: 'Example', zh: '示例' } };
  const tags = plans => {
    const rows = plans.map((name, index) => ({
      ...base, id: String(index), row: provider,
      account: { ...base.account, subscriptionRef: String(index), plan: { id: String(index), ...name && { name: { en: name, zh: name } } } },
    }));
    const html = tapeHTML(data, rows, undefined, now, '7d', 'zh-CN', name => name.zh);
    return html.split('data-role="tape-lane"').slice(1).map(lane =>
      lane.split('<div class="te-tape-track"')[0].replace(/^[^>]*>|<[^>]+>/g, '').trim().slice('示例'.length).trim());
  };
  for (const [plans, expected] of [
    [['GLM Coding Pro', 'GLM Coding Max', null], ['Pro', 'Max', '']],
    [['Google AI Pro', 'Google AI Ultra', 'Free'], ['Pro', 'Ultra', 'Free']],
    // Two subscriptions on one plan keep its short tag and show their physical keys.
    [['Google AI Pro', 'Google AI Pro'], ['Pro 1', 'Pro 2']],
    [['GLM Coding Max', 'GLM Coding Max'], ['Max 1', 'Max 2']],
    // Two different plans never share a tag.
    [['Google AI Pro', 'Google AI Ultra', 'Pro'], ['Google AI Pro', 'Ultra', 'Pro']],
    [['Coding Pro', 'Coding Max', 'Token Pro', 'Token Max'], ['Coding Pro', 'Coding Max', 'Token Pro', 'Token Max']],
    // A cut never falls inside a bracket or a Chinese name.
    [['Cursor Pro (Standard)', 'Cursor Pro (Composer Fast)'], ['(Standard)', '(Composer Fast)']],
    [['GLM Coding Lite （新客 ¥118） 忙时', 'GLM Coding Lite （老客 ¥49） 忙时'], ['（新客 ¥118） 忙时', '（老客 ¥49） 忙时']],
    [['个人版', '个人套餐'], ['个人版', '个人套餐']],
    [['阿里云百炼 个人版', '阿里云百炼 团队版'], ['个人版', '团队版']],
  ]) assert.deepEqual(tags(plans), expected, plans.join(' / '));
});

test('TS-15 a stale reading keeps its lane and reset markers, none of them current',()=>{
 const data=reading(-25);
 const [track,...rest]=deck(data);
 assert.equal(rest.length,0);
 assert.deepEqual(classes(track),['retained','retained-reset','retained-reset']);
 assert.deepEqual(pins(track),[left(sessionReset),left(weeklyReset)]);
 // The same reading stays out of the event list.
 assert.deepEqual(quotaEvents({model:{data}},quotaRows(withQuotaDisplay(data),now),now).ordered,[]);
});

test('each window lane of a selected stale subscription keeps its own reset marker',()=>{
 const drawn=deck(reading(-25),'7d',true);
 assert.deepEqual(drawn.map(classes),[['retained','retained-reset'],['retained','retained-reset']]);
 assert.deepEqual(drawn.map(pins),[[left(sessionReset)],[left(weeklyReset)]]);
});

test('selected-subscription lanes: a kept window beside a current one is retained',()=>{
 const data=reading(-1,(value,row,account)=>{
  account.windows[0].current=false;
  account.windows[0].remainingPercent=95;
 });
 const [kept,current]=deck(data,'7d',true).map(classes);
 assert.deepEqual(kept,['retained','retained-reset']);
 assert.ok(current.includes('available'),current.join());
 assert.ok(!current.some(kind=>kind.startsWith('retained')),current.join());
});

// A failed read after `observed`: the engine still shows the value read then.
const failedRead=(change=()=>{})=>reading(-25,(value,row,account)=>{
 account.valueState='retained';account.lastFailure={code:'network',at:at(-1)};
 change(value,row,account);
});

// Until #2837 this case expected an empty lane. That was the defect: the same row still showed the value the lane dropped.
test('a failed read with a last value keeps the retained lanes and their reset markers',()=>{
 const data=failedRead();
 const [track,...rest]=deck(data);
 assert.equal(rest.length,0);
 assert.deepEqual(classes(track),['retained','retained-reset','retained-reset']);
 assert.deepEqual(pins(track),[left(sessionReset),left(weeklyReset)]);
 assert.deepEqual(deck(data,'7d',true).map(classes),[['retained','retained-reset'],['retained','retained-reset']]);
 // A failed read still forecasts nothing: the event list stays empty.
 assert.deepEqual(quotaEvents({model:{data}},quotaRows(withQuotaDisplay(data),now),now).ordered,[]);
});

test('a failed read with a last value keeps the retained Deck lane on every range',()=>{
 for(const range of ['today','7d','30d']){
  const [track,...rest]=deck(failedRead(),range);
  assert.equal(rest.length,0);
  // Today's strip reaches the session reset only; the weekly one is three days out.
  assert.deepEqual(classes(track),range==='today'?['retained','retained-reset']:['retained','retained-reset','retained-reset'],range);
 }
});

test('a failed lane keeps the announced reset',()=>{
 const data=failedRead((value,row)=>{value.details.resetEvents=[announced(row)];});
 assert.deepEqual(classes(deck(data)[0]),['retained','retained-reset','retained-reset','announced']);
 const account=data.projection.rows[0].accounts[0];
 data.details.resetEvents[0].arrivals=[{subscriptionRef:account.subscriptionRef,state:'arrived',arrivedAt:at(-10)}];
 assert.deepEqual(classes(deck(data)[0]),['retained','retained-reset','retained-reset']);
});

test('#3493 an arrival removes only the matching announcement from the strip and navigation',()=>{
 const data=reading(-5,(value,row,first)=>{
  const second={...structuredClone(first),subscriptionRef:'00000000000000cc'};
  row.accounts.push(second);
  value.subscriptions.push({subscriptionRef:second.subscriptionRef,accounts:[{tool:row.id,account:second}]});
  value.details.resetEvents=[{...announced(row),arrivals:[{subscriptionRef:first.subscriptionRef,state:'arrived',arrivedAt:at(-10)}]}];
 });
 const rows=quotaRows(withQuotaDisplay(data),now);
 const events=()=>quotaEvents({model:{data}},rows,now).ordered.filter(x=>x.kind==='announced');
 const projected=()=>{
  const model=deckModel(data,now);
  const c={model,rows,scope:'all',appearance:{locale:'en'},models:[],range:'7d',tapeOffset:0,
   local:name=>name.en,text:key=>teCopy.en[key]};
  return conclusions(c,undefined,rows,now,false);
 };
 const marks=()=>projected().match(/data-act="tape-note"/g)?.length??0;
 assert.deepEqual(events().map(x=>x.row.id),[rows[1].id]);
 assert.deepEqual(deck(data).map(track=>classes(track).includes('announced')),[false,true]);
 assert.equal(marks(),1);
 const event=data.details.resetEvents[0];
 event.schedule={precision:'date',from:at(48*60),through:at(48*60)};
 assert.deepEqual(events().map(x=>[x.row.id,x.dateOnly]),[[rows[1].id,true]]);
 event.arrivals[0].state='cannot_tell';
 assert.deepEqual(events().map(x=>x.row.id),rows.map(row=>row.id));
 assert.deepEqual(deck(data).map(track=>classes(track).includes('announced')),[true,true]);
 assert.equal(marks(),2);
});

test('a key refused after an earlier reading, with no last value: the lane says it cannot read, and draws nothing else',()=>{
 const data=failedRead((value,row,account)=>{
  Object.assign(account,{route:'unknown',valueState:'none',windows:[],observedAt:null});
  value.details.resetEvents=[announced(row)];
 });
 for(const [locale,word] of [['en','Can&#39;t read'],['zh-CN','读不到']]){
  for(const range of ['today','7d','30d']){
   const [track,...rest]=deck(data,range,false,locale);
   assert.equal(rest.length,0);
   assert.deepEqual(classes(track),['unread'],locale+' '+range);
   assert.ok(track.endsWith('>'+word+'</span>'),track);
  }
 }
});

test('a kept value past its display deadline is no last value: that window lane says it cannot read',()=>{
 const data=failedRead((value,row,account)=>{account.windows[0].displayUntil=at(-1);});
 assert.deepEqual(deck(data,'7d',true).map(classes),[['unread'],['retained','retained-reset']]);
});

test('a failed pay-as-you-go read keeps the band of its last balance, without reset markers',()=>{
 const api=balance=>failedRead((value,row,account)=>Object.assign(account,
  {kind:'api',windows:[],credits:balance===null?null:{balance,unit:'money',currency:'USD'},
  // With no balance left only a cause the user must act on keeps the place (D943).
  ...(balance===null?{lastFailure:{code:'http_401',at:at(-1)}}:{})}));
 assert.deepEqual(classes(deck(api(12))[0]),['retained']);
 assert.deepEqual(classes(deck(api(null))[0]),['unread']);
});

// Review of #2877: thirty days draws one lane for a subscription whose windows are all shorter than a day.
test('a selected failed subscription with only a 5-hour window keeps its 30-day lane, and says it cannot read with no value',()=>{
 const fiveOnly=(change=()=>{})=>failedRead((value,row,account)=>{account.windows.length=1;change(account);});
 for(const locale of ['en','zh-CN']){
  assert.deepEqual(deck(fiveOnly(),'30d',true,locale).map(classes),[['retained']],locale);
  assert.deepEqual(deck(fiveOnly(account=>{account.windows[0].displayUntil=at(-1);}),'30d',true,locale).map(classes),[['unread']],locale);
 }
 // The shorter ranges keep the window's own lane, with its reset.
 for(const range of ['today','7d'])assert.deepEqual(deck(fiveOnly(),range,true).map(classes),[['retained','retained-reset']],range);
});

// Review of #2877: with only model-scoped windows the All row shows no value, so its lane agrees when it says it cannot read.
test('the All lane of a failed subscription with only model-scoped windows agrees with its row',()=>{
 const data=failedRead((value,row,account)=>{for(const window of account.windows)Object.assign(window,{poolKey:'models',modelScope:{kind:'models',models:['model-a']}});});
 const [row]=quotaRows(withQuotaDisplay(data),now);
 assert.deepEqual(quotaCells(row).fields,[undefined,undefined]);
 assert.deepEqual(deck(data).map(classes),[['unread']]);
 // Selected, each model's window has its own lane and keeps the value read.
 assert.deepEqual(deck(data,'7d',true).map(classes),[['retained','retained-reset'],['retained','retained-reset']]);
});

test('D926: with several subscriptions a retained lane gains no 5-hour mark a current lane would not have',()=>{
 const two=observed=>reading(observed,(value,row)=>{
  const other=structuredClone(row);
  other.id='other';
  other.accounts[0].subscriptionRef='other';
  value.projection.rows.push(other);
 });
 const resets=track=>classes(track).filter(kind=>kind.endsWith('reset'));
 // Going stale turns each reset mark into a retained one and adds none.
 const current=deck(two(-1)).map(resets),kept=deck(two(-25)).map(resets);
 assert.equal(current.length,2);
 assert.ok(current.every(marks=>marks.length&&marks.every(kind=>kind==='reset')),JSON.stringify(current));
 assert.deepEqual(kept,current.map(marks=>marks.map(()=>'retained-reset')));
});
