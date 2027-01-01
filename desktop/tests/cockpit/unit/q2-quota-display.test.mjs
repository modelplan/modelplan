// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {assertChartOrder} from '../chart-order.mjs';
import {USER_MUST_ACT,quotaTimeline,withQuotaDisplay} from '../quota-display-fixture.mjs';

linkCompiledStudy();
const {conforms}=await import('../../../cockpit/.tmp/compiled/src/schema.js');
const {definitions}=await import('../../../cockpit/.tmp/compiled/generated/wire.js');
const {displayedWindow,quotaCells,quotaDeadline,quotaRows}=await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const {availableAt} = await import('../../../cockpit/.tmp/compiled/src/display/quota-preview.js');
const {quotaPace,quotaRowsHTML,value}=await import('../quota-page-fixture.mjs');
const {firstRunHTML,pendingTools}=await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/consent.js');
const {deckModel}=await import('../../../cockpit/.tmp/compiled/src/deck-model.js');
const {teConsentWords}=await import('../../../cockpit/.tmp/compiled/src/strings/te/consent.js');
const {teCopy}=await import('../../../cockpit/.tmp/compiled/src/strings/te/common.js');
const {quotaEvents}=await import('../../../cockpit/.tmp/compiled/src/skins/te/quota-events.js');

const read=path=>JSON.parse(readFileSync(new URL('../../../../'+path,import.meta.url),'utf8'));
const table=read('cli/internal/rows/testdata/quota-display.json'),now=Date.parse(table.now);
// The helper does not write Go's availability sentences (the table holds them); every other fact of the object it must match.
const instants=timeline=>timeline.map(({from,windows,availabilityNotice:_,...rest})=>({...rest,from:from?Date.parse(from):null,
 windows:windows.map(({runsOutAt,...w})=>({...w,runsOutAt:runsOutAt?Date.parse(runsOutAt):null}))}));

test('Q2: the test helper gives every reading of the Go table the object Go gave it',()=>{
 assert.ok(table.cases.length>=40);
 for(const c of table.cases)assert.deepEqual(instants(quotaTimeline(c.row,c.account,c.forecasts,now)),instants(c.display),c.name);
});

// One subscription per case, drawn from Go's own object.
const rowOf=(c,at=now)=>{
 const data={projection:{rows:[{...c.row,name:{en:c.name,zh:c.name},surfaces:['dock'],accounts:[{...c.account,quotaDisplay:c.display}]}]},subscriptions:[]};
 return quotaRows(data,at)[0];
};

test('D943: the helper knows which codes need the user, as Go does',()=>{
 const text=path=>readFileSync(new URL('../../../../cli/internal/rows/'+path,import.meta.url),'utf8');
 const values=new Map([...text('enums.go').matchAll(/^\t(Code\w+)\s+Code = "(\w+)"/gm)].map(([,name,value])=>[name,value]));
 const mustAct=[...text('mapping.go').matchAll(/^\t(Code\w+):\s+\{State: \w+, Class: ClassUserMustAct,/gm)].map(([,name])=>values.get(name));
 assert.ok(mustAct.length>5);
 assert.deepEqual([...USER_MUST_ACT].sort(),mustAct.sort());
});

test('Q2: the page draws the verdict of the moment and nothing else',()=>{
 for(const c of table.cases){
  for(const [index,entry] of c.display.entries()){
   const row=rowOf(c,index?Date.parse(entry.from):now);
   // D943: a kept reading that runs out after a failed read leaves with its place.
   if(entry.state==='none'&&c.account.lastFailure){assert.equal(row,undefined,c.name);continue;}
   assert.ok(row,c.name);
   assert.equal(row.consent,entry.state==='consent',c.name);
   assert.equal(row.failed,entry.state==='failed',c.name);
   assert.equal(row.stale,['failed','stale'].includes(entry.state),c.name);
   assert.equal(displayedWindow(row)?.wire.id,entry.state==='consent'?undefined:entry.limitingWindowId,c.name);
   for(const w of row.windows){
    const shown=entry.windows.find(x=>x.id===w.wire.id);
    assert.equal(w.remaining!==null,!!shown,c.name);
    assert.equal(w.runOut,shown?.runsOutAt?Date.parse(shown.runsOutAt):null,c.name);
   }
   if(index)assert.equal(rowOf(c,Date.parse(entry.from)-1).display,c.display[index-1],c.name+': a millisecond earlier');
  }
 }
});

test('Q2: the display verdict gates the running lamp',()=>{
 const base=table.cases.find(c=>c.name==='normal over normal');
 const subscriptionRef='lamp-member';
 const activity={bindingVerified:true,subscriptionRef,phase:'running',recordAt:new Date(now).toISOString(),
  expiresAt:new Date(now+60_000).toISOString()};
 const account={...base.account,subscriptionRef,activity:[activity]};
 const row={...base.row,consent:'allowed'};
 assert.equal(rowOf({...base,row,account}).workingUntil,now+60_000);
 for(const state of ['consent','failed','stale','none']){
  const verdict={...base.display[0],state};
  assert.equal(rowOf({...base,row,account,display:[verdict]}).workingUntil,null,state);
 }
});

test('Q2: a Claude child keeps the lamp lit after the parent ages out',()=>{
 const base=table.cases.find(c=>c.name==='normal over normal');
 const subscriptionRef='lamp-member';
 const activity={bindingVerified:true,subscriptionRef,phase:'model',recordAt:new Date(now-12*60_000).toISOString(),
  subagentAt:new Date(now-9*60_000).toISOString(),expiresAt:new Date(now+60_000).toISOString()};
 const account={...base.account,subscriptionRef,activity:[activity]};
 const row={...base.row,id:'claude',consent:'allowed'};
 assert.equal(rowOf({...base,row,account}).workingUntil,now+60_000);
});

test('Q2: the page wakes at the next verdict',()=>{
 const c=table.cases.find(x=>x.name==='runs_out over runs_out'),next=c.display.find(entry=>entry.from);
 assert.ok(quotaDeadline([rowOf(c)],now)<=Date.parse(next.from));
});

test('Q2: the overview keeps two cells, the short one first',()=>{
 const c=table.cases.find(x=>x.name==='the cells hold the short and the long window'),{fields,tightest}=quotaCells(rowOf(c));
 assertChartOrder(fields.map((w,pos)=>({id:w.wire.role,pos})),['session','weekly'],'quota cells');
 assert.equal(tightest.wire.role,'session');
});

test('Q2: the overview draws no cells without a quota verdict',()=>{
 const c=table.cases.find(x=>x.name==='the cells hold the short and the long window');
 const row=rowOf({...c,display:undefined});
 const {fields,tightest}=quotaCells(row);
 assert.deepEqual(fields,[undefined,undefined]);
 assert.equal(tightest,undefined);
 assert.equal(displayedWindow(row),undefined);
 assert.equal(row.display.readingUsable,false);
 assert.equal(row.display.available,false);
});

test('Q2: a row without an account offers consent review from its verdict',()=>{
 const c=table.cases.find(x=>x.name==='the cells hold the short and the long window');
 const row={...c.row,state:'needs_consent',consent:'unset',surfaces:[],accounts:[],quotaDisplay:[{...c.display[0],state:'consent',windows:[],cells:[{},{}]}]};
 const [entry]=quotaRows({projection:{rows:[row]},subscriptions:[]},now);
 assert.equal(entry?.id,'consent:'+row.id);
 assert.equal(entry.consent,true);
 assert.deepEqual(entry.windows,[]);
});

const surface = rows => ({
 appearance: {locale: 'en'}, local: text => text.en, text: key => key,
 since: String, tapeOffset: 0, page: 0, rows,
});

test('#4486: the consent banner uses the location or consent evidence for each tool', () => {
 const base = table.cases[0].row;
 const pending = {...base,state:'needs_consent',consent:'unset',surfaces:[],accounts:[]};
 const delivery = withQuotaDisplay({projection:{rows:[pending]},subscriptions:[]});
 const rows = quotaRows(delivery,now);
 const tool = {id:pending.id,name:pending.name.en,detected:true};
 for (const locale of ['en','zh-CN']) {
  const words = teConsentWords[locale], common = teCopy[locale];
  const c = {...surface([]),appearance:{locale},local:text=>text[locale],text:key=>common[key],detected:[tool]};
  const first = () => firstRunHTML(c,true,pendingTools(c));
  // CR-4503a: one phrase fills the row's text. Neither stands in the small secondary style.
  const waiting = locale === 'en' ? 'Waiting for consent' : '等你同意';
  const alone = `<span>${waiting}</span></div>`;
  const unknown = `<span><span title="${words.unknownSource}">${words.unknownSourceShort}</span></span></div>`;
  const check = expected => {
   for (const teTour of [false,true]) {
    c.appearance = {locale,teTour};
    assert.ok(first().includes(expected), `${locale} tour=${teTour}: ${first()}`);
   }
   c.appearance = {locale};
  };
  check(unknown);
  assert.ok(!first().includes(waiting));
  c.rows = rows;
  check(alone);
  assert.ok(!first().includes(words.unknownSourceShort));
  const banner = () => quotaRowsHTML(c,undefined,rows,now,true);
  assert.ok(banner().includes(common.consentHint));
  assert.ok(!banner().includes(words.unknownSourceShort));
  // The app's Deck manages its subscriptions, which keeps the consent row out of its list. The engine still reports it.
  c.model = deckModel(delivery,now);
  c.rows = c.model.quota(true,'all').rows;
  assert.equal(c.rows.length,0);
  check(alone);
  c.detected = [{...tool,quotaLocations:['runtime']}];
  assert.ok(first().includes(words.runtimeSource));
  assert.ok(quotaRowsHTML(c,undefined,rows,now,true).includes(words.runtimeSource));
 }
});

test('Q2: a stale window in a fresh account is kept visibly without current-reading attributes or pace', () => {
 const base = table.cases.find(c => c.name === 'the cells hold the short and the long window');
 const weekly = base.account.windows.find(window => window.role === 'weekly');
 const account = {...base.account, windows: base.account.windows.map(window => window === weekly
  ? {...window, current: false, validUntil: new Date(now - 1).toISOString(), remainingPercent: 90}
  : window)};
 const verdict = {...base.display[0], windows: base.display[0].windows.map(window => window.id === weekly.id
  ? {...window, state: 'stale'} : window)};
 const row = rowOf({...base, account, display: [verdict]});
 const window = row.windows.find(candidate => candidate.wire.id === weekly.id);
 const c = surface([row]);
 assert.equal(row.stale, false);
 assert.match(value(c, window, row, now, false, true), /te-muted/);
 assert.doesNotMatch(value(c, window, row, now, false, true), /data-reading-value/);
 assert.equal(quotaPace(c, window, row, now), '');
 assert.match(value(c, displayedWindow(row), row, now, false, true), /data-reading-value/);
});

test('Q2: the weekly forecast stands even when the session window is held', () => {
 const base = table.cases.find(c => c.name === 'the cells hold the short and the long window');
 const short = base.account.windows.find(window => window.role === 'session');
 const weekly = base.account.windows.find(window => window.role === 'weekly');
 const account = {...base.account, windows: base.account.windows.map(window => window === weekly
  ? {...window, label: {en: 'Weekly', zh: '每周'}} : window)};
 const runOut = new Date(now + 5 * 60_000).toISOString();
 const verdict = {...base.display[0], state: 'runs_out', limitingWindowId: short.id,
  windows: base.display[0].windows.map(window => window.id === weekly.id
   ? {...window, state: 'runs_out', runsOutAt: runOut} : window)};
 const row = rowOf({...base, account, display: [verdict]});
 const forecast = quotaEvents(surface([row]), [row], now).runOuts[0];
 assert.equal(displayedWindow(row)?.wire.id, short.id);
 assert.equal(forecast?.window.wire.id, weekly.id);
 assert.equal(forecast.at, Date.parse(runOut));
});

test('Q2: mixed window verdicts keep stale quota out of the current reading and pace', () => {
 const base = table.cases.find(c => c.name === 'the cells hold the short and the long window');
 const weekly = base.account.windows.find(window => window.role === 'weekly');
 const verdict = {...base.display[0], windows: base.display[0].windows.map(window => window.id === weekly.id
  ? {...window, state: 'stale'} : window)};
 const row = rowOf({...base, display: [verdict]});
 const window = row.windows.find(candidate => candidate.wire.id === weekly.id);
 const c = surface([row]);
 assert.equal(row.stale, false);
 assert.match(value(c, window, row, now, false, true), /te-secondary/);
 assert.doesNotMatch(value(c, window, row, now, false, true), /data-reading-value/);
 assert.equal(quotaPace(c, window, row, now), '');
 assert.match(value(c, displayedWindow(row), row, now, false, true), /data-reading-value/);
});

test('Q2: the available list follows the engine order, billed per use last',()=>{
 const names=['an empty wallet is used up','a wallet is available and billed per use','an overage window at 0 % is billed per use','runs_out over runs_out','normal over normal'];
 const rows=names.map(name=>rowOf(table.cases.find(x=>x.name===name)));
 const list=availableAt(rows,now,null).map((row,pos)=>({id:row.row.name.en,pos}));
 assertChartOrder(list,names.slice(1).reverse(),'available subscriptions');
});

test('Q2: without the object neither values nor conclusions are drawn',()=>{
 const c=table.cases.find(x=>x.name==='runs_out over runs_out'),row=rowOf({...c,display:undefined});
 assert.deepEqual(row.windows.map(w=>[w.remaining,w.runOut]),[[null,null],[null,null]]);
 assert.equal(row.display.available,false);
 assert.equal(displayedWindow(row),undefined);
});

// Local costs are not a verdict: adding the object changes no other fact of the delivery.
test('Q2: the object leaves the independent cost fixture as it was',()=>{
 const cost=read('testdata/cost-fixture/independent-cost.json'),data={projection:{rows:[]},subscriptions:[],history:{cost}};
 assert.deepEqual(withQuotaDisplay(data),data);
});

test('Q2: the Go capture conforms to the generated web schema; null is refused',()=>{
 const projection=read('schema/app-cli/captures/rows-quota-display.json').result.data.projection,ref={$ref:'#/$defs/RowsProjection'};
 assert.equal(conforms(projection,ref,definitions),true);
 const bad=structuredClone(projection);bad.rows.find(row=>row.accounts.length).accounts[0].quotaDisplay=null;
 assert.equal(conforms(bad,ref,definitions),false);
});
