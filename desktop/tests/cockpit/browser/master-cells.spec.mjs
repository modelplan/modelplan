// SPDX-License-Identifier: MIT
// D474 master spec (round 5), #1290, on the built page through its normal bridge, synthetic data only:
// - decision 1 / C26 (§3.2): two lines per quota cell, wide (3 columns) and narrow (6 columns), zh and en; line 1 is the
//   reset in ink-3 and never coloured; line 2 the estimate in amber only when it runs out first, else nothing (D522).
// - used up: line 2 已用完 in red. §3.4: 失败·2h keeps the numbers; a kept reading whose reset passed lapses to -- 读不到.
// - C33: a cell names its extra window only under the 额外 heading.
// - decision 3 (C13, C45): with the host's `seen` set, a never-read subscription has no column and keeps its grey line.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';
import {join} from 'node:path';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
const NOW=Date.parse('2026-11-27T12:00:00Z'),iso=minutes=>new Date(NOW+minutes*60000).toISOString();
async function open(page,data,locale='zh-CN',before=[],finish){
 await page.addInitScript(()=>{window.sent=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.sent.push(JSON.parse(raw));}}}};});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 const settings=finish?{skin:finish==='silver'?'grey':'graphite',shell:{...shell,range:'today'}}:{shell};
 expect(await receive(send('load',{appearance:{...appearance,locale,theme:finish==='silver'?'day':'night'},...settings,redBelow:25}))).toBe(true);
 for(const [type,fields] of before)expect(await receive(send(type,fields))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive};
}
// n subscriptions cloned from the visual fixture's first one; every reading current; 5h resets in 4d14h... per case.
function fixture(n){
 const data=visualFixture().data,seed=data.projection.rows[0],detail=data.details.subscriptions[0];
 data.projection.rows=[];data.subscriptions=[];data.details.subscriptions=[];data.details.forecasts=[];data.details.resetEvents=[];
 for(let i=0;i<n;i++){
  const row=structuredClone(seed),ref=(i+1).toString(16).padStart(16,'0'),a=row.accounts[0];
  row.id=`synthetic-${i+1}`;row.name={en:`Sub ${i+1}`,zh:`订阅${i+1}`};
  Object.assign(a,{subscriptionRef:ref,accountLocator:ref,valueState:'current',observedAt:iso(-3),lastFailure:null});a.plan.name=null;
  a.windows=a.windows.slice(0,2);
  Object.assign(a.windows[0],{current:true,validUntil:iso(600),resetsAt:iso(189),remainingPercent:90});
  Object.assign(a.windows[1],{current:true,validUntil:iso(600),resetsAt:iso(6600),remainingPercent:53});
  data.projection.rows.push(row);data.subscriptions.push({subscriptionRef:ref,accounts:[{tool:row.id,account:structuredClone(a)}]});
  data.details.subscriptions.push({...structuredClone(detail),subscriptionRef:ref,today:[{...detail.today[0],source:row.id}]});
 }
 const account=i=>data.projection.rows[i].accounts[0];
 const forecast=(i,j,minutes)=>data.details.forecasts.push({source:data.projection.rows[i].id,subscriptionRef:account(i).subscriptionRef,windowId:account(i).windows[j].id,runsOutAt:minutes===null?null:iso(minutes),pace:minutes===null?'on_track':'tight',basis:'recent-rate',observedAt:iso(-2)});
 const sync=()=>{for(const [i,s] of data.subscriptions.entries())s.accounts[0].account=structuredClone(account(i));};
 return {data,account,forecast,sync};
}
const cell=(page,i,row)=>page.locator('[data-role=subscription-column][data-col]').nth(i).locator(`[data-role=quota-cell][data-row="${row}"]`);
const colour=(locator,css)=>locator.evaluate((e,css)=>{const p=document.createElement('i');p.style.color=css;e.parentElement.append(p);const r=[getComputedStyle(e).color,getComputedStyle(p).color];p.remove();return r;},css);

for(const [locale,cols,l1,est,lasts] of [
 ['zh-CN',3,'4d14h 后重置','预计 2d16h 后用完',''],['zh-CN',6,'4d14h后','2d16h用完',''],
 ['en',3,'resets in 4d14h','est. out in 2d16h',''],['en',6,'in 4d14h','out 2d16h','']])
 test(`decision 1: two lines per cell, ${cols} columns (${locale})`,async({page})=>{
  const {data,forecast,sync}=fixture(cols);
  forecast(0,1,3840);forecast(0,0,null);sync();// weekly runs out in 2d16h, before its 4d14h reset; 5h lasts
  await open(page,data,locale);
  await expect(page.locator('.eng-lcd')).toHaveClass(new RegExp(`cls-${cols<=3?'wide':'narrow'}`));
  const weekly=cell(page,0,'second');
  await expect(weekly.locator('.ql1')).toHaveText(l1);await expect(weekly.locator('.ql2')).toHaveText(est);
  // D667: the cell that runs out before its reset is the red one; its "预计 … 后用完" words are the amber warning.
  await expect(weekly.locator('.ql2')).toHaveClass(/\bwarn\b/);await expect(weekly).toHaveClass(/\blv-low\b/);
  const [ink,muted]=await colour(weekly.locator('.ql1'),'var(--lcd-ink-2)');expect(ink,'the reset line is never coloured').toBe(muted);
  const [amber,mid]=await colour(weekly.locator('.ql2'),'var(--st-mid)');expect(amber,'D667: the run-out estimate is amber text').toBe(mid);
  const five=cell(page,0,'first');
  await expect(five.locator('.ql2')).toHaveCount(0);// D522: a window that lasts to its reset has an empty line 2
  expect(await page.locator('[data-role=quota-panel]').innerText()).not.toMatch(/够用|lasts/);
  await expect(five).toHaveClass(/\blv-ok\b/);
  // No forecast: no line 2 at all; nothing is ever cut with an ellipsis or says 约.
  await expect(cell(page,1,'first').locator('.ql2')).toHaveCount(0);
  expect(await page.locator('[data-role=quota-panel]').innerText()).not.toMatch(/…/);
 });

for(const [locale,back,fail,unread] of [['zh-CN',/后恢复$/,'读数过期·2h','读不到'],['en',/^back /,'Stale·2h','no reading']])
 test(`used up, 失败·2h and the lapse rule (${locale})`,async({page})=>{
  const {data,account,sync}=fixture(3);
  account(0).windows[0].remainingPercent=0;
  Object.assign(account(1),{valueState:'retained',observedAt:iso(-120),lastFailure:{at:iso(-5),code:'network'}});
  Object.assign(account(2),{valueState:'retained',observedAt:iso(-400),lastFailure:{at:iso(-5),code:'network'}});account(2).windows[0].resetsAt=iso(-10);
  sync();await open(page,data,locale);
  await expect(cell(page,0,'first').locator('.qvalue')).toHaveText('0');
  // D667: used up is grey and says when it comes back on line 1; no red line 2.
  await expect(cell(page,0,'first').locator('.ql1')).toHaveText(back);await expect(cell(page,0,'first').locator('.ql2')).toHaveCount(0);await expect(cell(page,0,'first')).toHaveClass(/\blv-grey\b/);
  await expect(cell(page,1,'first').locator('.qvalue')).toHaveText('90');await expect(cell(page,1,'first').locator('.ql1')).toHaveText(fail);
  await expect(cell(page,2,'first').locator('.qvalue')).toHaveText('--');await expect(cell(page,2,'first').locator('.ql1')).toHaveText(unread);
  await expect(cell(page,2,'second').locator('.qvalue'),'only the lapsed window').toHaveText('53');
  await expect(page.locator('[data-role=subscription-column][data-col]')).toHaveCount(3);
 });

test('C33: names only under the 额外 heading; the hover names the period',async({page})=>{
 const {data,account,sync}=fixture(2);
 const extra=(i,label,limitKey,role,resetMin)=>{const dur=role==='monthly'?2592000:604800,pool=limitKey==='mcp'?'main':limitKey;const w={...structuredClone(account(i).windows[0]),id:`${role}:${dur}:${limitKey}:${pool}`,role,durationSeconds:dur,limitKey,poolKey:pool,label:{en:label,zh:label},remainingPercent:64,resetsAt:iso(resetMin)};if(limitKey==='mcp')delete w.modelScope;else w.modelScope={models:['opus']};account(i).windows.push(w);};
 extra(0,'MCP','mcp','monthly',21540);extra(1,'Opus','opus','weekly',3480);sync();
 await open(page,data);
 await expect(page.locator('.eng-labels .lb-other')).toHaveText('额外');
 await expect(cell(page,0,'other').locator('.ql1')).toHaveText('MCP 14d23h 后重置');
 await expect(cell(page,0,'other')).toHaveAttribute('data-hc',/MCP · 每月额度/);
});

test('decision 3: with the host seen set a never-read subscription has no column; its grey line stays',async({page})=>{
 const {data,account,sync}=fixture(3);
 Object.assign(account(2),{valueState:'none',observedAt:null,windows:[],lastFailure:{at:iso(-1),code:'not_signed_in'}});sync();
 const seen=[account(0).subscriptionRef,account(1).subscriptionRef];
 const {send,receive}=await open(page,data,'en',[['seen',{ids:seen}]]);
 await expect(page.locator('[data-role=subscription-column][data-col]')).toHaveCount(2);
 await page.locator('[data-role=alert-control]').click();
 await expect(page.locator('.pg-alerts .mfd-alerts.all li.al-grey')).toHaveText(/Sub 3 no reading · not signed in/);
 // D943: a signed-out tool stays out also when it was read before on this Mac.
 expect(await receive(send('seen',{ids:[...seen,account(2).subscriptionRef]}))).toBe(true);
 await expect(page.locator('[data-role=subscription-column][data-col]')).toHaveCount(2);
 // Read before and needing the user (the engine's placeholder): the column stays with -- 读不到.
 Object.assign(account(2),{route:'unknown',lastFailure:{at:iso(-1),code:'login_expired'}});sync();
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(page.locator('[data-role=subscription-column][data-col]')).toHaveCount(3);
 await expect(cell(page,2,'first').locator('.qvalue')).toHaveText('--');
});

// macrevb-1290-6, through the page bridge: seen state, a privacy clear (`clear`), then the same member unread in the next
// display before any fresh seen state: no column. Fresh seen state then brings it back.
test('macrevb-1290-6 a privacy clear drops the seen set before the next display',async({page})=>{
 const {data,account,sync}=fixture(3);
 // A first read still running: here only the seen set decides the column (D943 gives a failed read without a value none).
 Object.assign(account(2),{valueState:'none',observedAt:null,windows:[],lastFailure:null});sync();
 const all=[0,1,2].map(i=>account(i).subscriptionRef);
 const {send,receive}=await open(page,data,'en',[['seen',{ids:all}]]);
 await expect(page.locator('[data-role=subscription-column][data-col]')).toHaveCount(3);
 expect(await receive(send('clear',{viewRevision:'4'}))).toBe(true);
 expect(await receive(send('display',{viewRevision:'4',data}))).toBe(true);
 await expect(page.locator('[data-role=subscription-column][data-col]')).toHaveCount(2);
 expect(await receive(send('seen',{viewRevision:'4',ids:all}))).toBe(true);
 await expect(page.locator('[data-role=subscription-column][data-col]')).toHaveCount(3);
});

// A regular rollover keeps the dot and list row until the engine reports arrival for this subscription.
test('macrevb-1290-7 a direct reset retires on the engine answer for the account',async({page})=>{
 const {data,account,sync}=fixture(2);
 const row=data.projection.rows[0],week=account(0).windows[1];
 const confirmedAt=NOW-10*60000,cycle=start=>{Object.assign(week,{durationSeconds:604800,resetsAt:new Date(start+7*864e5).toISOString()});sync();};
 data.details.resetEvents=[{version:1,id:'direct-1127',provider:'openai',rowId:row.id,kind:'direct_reset',status:'confirmed',publishedAt:new Date(confirmedAt-36e5).toISOString(),confirmedAt:new Date(confirmedAt).toISOString(),expiresAt:iso(7*1440),source:{kind:'publication',publicationId:'0123456789abcdef01234567'}}];
 cycle(confirmedAt-4*60000);
 const event=data.details.resetEvents[0],subscriptionRef=account(0).subscriptionRef;
 event.arrivals=[{subscriptionRef,state:'not_arrived'}];
 const {send,receive}=await open(page,data,'en');
 const dot=page.locator('.eng-keys [data-role=scope-key][data-sub]').first().locator('.ek-news');
 await expect(dot).toHaveCount(1);
 await expect(page.locator('.pg-overview .mfd-alerts li.al-blue')).toHaveCount(1);
 cycle(confirmedAt+60000);
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(dot).toHaveCount(1);
 await expect(page.locator('.pg-overview .mfd-alerts li.al-blue')).toHaveCount(1);
 event.arrivals=[{subscriptionRef,state:'arrived',arrivedAt:new Date(confirmedAt+60000).toISOString()}];
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(dot).toHaveCount(0);
 await expect(page.locator('.pg-overview .mfd-alerts li.al-blue')).toHaveCount(0);
});

for(const finish of ['silver','black'])for(const locale of ['en','zh-CN'])
 for(const state of ['not-arrived','cannot-tell','arrived','two-accounts','two-accounts-same-plan'])
 test(`#3956 ${state}, ${finish}, ${locale}`,async({page})=>{
  const samePlan=state==='two-accounts-same-plan',two=state==='two-accounts'||samePlan,arrived=state==='arrived';
  const {data,account}=fixture(two?2:1);
  const row=data.projection.rows[0],first=account(0);
  row.name={en:'Codex',zh:'Codex'};
  if(two){
   const peer=account(1);
   first.plan.name=samePlan?{en:'Pro 200',zh:'Pro 200'}:{en:'Alpha',zh:'甲'};
   peer.plan.name=samePlan?first.plan.name:{en:'Beta',zh:'乙'};
   row.accounts.push(peer);
   data.projection.rows.pop();
  }
  data.subscriptions=row.accounts.map(a=>({subscriptionRef:a.subscriptionRef,accounts:[{tool:row.id,account:structuredClone(a)}]}));
  data.details.subscriptions=[];
  const answer=(a,state)=>({subscriptionRef:a.subscriptionRef,state,...(state==='arrived'?{arrivedAt:iso(-10)}:{})});
  data.details.resetEvents=[{version:1,id:'reset-capture',rowId:row.id,provider:'openai',kind:'direct_reset',
   status:arrived?'announced':'confirmed',publishedAt:iso(-30),...(arrived?{}:{confirmedAt:iso(-20)}),expiresAt:iso(1440),
   arrivals:[answer(first,arrived||two?'arrived':state==='cannot-tell'?'cannot_tell':'not_arrived'),...(two?[answer(row.accounts[1],'not_arrived')]:[])],
   source:{kind:'publication',publicationId:'0123456789abcdef01234567'}}];
  await open(page,data,locale,[],finish);
  const dots=page.locator('.eng-keys .ek-news'),alerts=page.locator('.pg-overview .mfd-alerts li.al-blue');
  await expect(dots).toHaveCount(arrived?0:1);
  await expect(alerts).toHaveCount(arrived?0:1);
  if(two)await expect(alerts).toContainText(samePlan?'Pro 200 2':locale==='en'?'Beta':'乙');
  const directory=process.env.MODELPLAN_ROCKET_RESET_CAPTURE_OUT;
  const suffix=finish+'-'+(locale==='en'?'en-US':locale)+'.png';
  if(directory&&(state==='not-arrived'||arrived))await page.screenshot({path:join(directory,'3956-rocket-reset-news','band-'+state+'-'+suffix)});
  await page.locator('.mfd-pk [data-mfd="page:calendar"]').click();
  const calendar=page.locator('.pg-calendar .cal-page');
  await expect(calendar).toHaveAttribute('data-view','today');
  const chips=calendar.locator('.ag-chip.official'),news=calendar.locator('.cal-news');
  await expect(chips).toHaveCount(two?2:1);
  await expect(news).toHaveCount(arrived?0:1);
  if(arrived||two)await expect(chips.filter({hasText:locale==='en'?'Reset':'已重置'})).toHaveClass(/past/);
  if(samePlan){
   await expect(chips.filter({hasText:'Pro 200 1'})).toHaveClass(/past/);
   await expect(chips.filter({hasText:'Pro 200 2'})).toHaveClass(/news/);
   await expect(news).toContainText('Pro 200 2');
   const dot=await news.locator('.al-dot').boundingBox();
   const sentence=await news.locator('span').boundingBox();
   expect(dot.x+dot.width).toBeLessThanOrEqual(sentence.x);
   expect(dot.width).toBeGreaterThanOrEqual(8);
   // Match the hosted calendar capture, including the all-day lane and its two complete chips.
   const sizes=await calendar.locator('.cal-news, .ag-ad, .ag-chip.official').evaluateAll(elements=>elements.map(e=>({
    element:e.className,width:e.clientWidth,scrollWidth:e.scrollWidth,height:e.clientHeight,scrollHeight:e.scrollHeight,
   })));
   for(const size of sizes){
    expect(size.scrollWidth,JSON.stringify(size)).toBeLessThanOrEqual(size.width);
    expect(size.scrollHeight,JSON.stringify(size)).toBeLessThanOrEqual(size.height);
   }
  }
  if(!arrived){
   await expect(news).toContainText(locale==='en'?(state==='cannot-tell'?'Reset status unknown':'Reset not seen yet'):(state==='cannot-tell'?'本账号重置情况未知':'本账号尚未见重置'));
   const fit=await news.locator('span').evaluate(e=>{
    const row=e.parentElement.getBoundingClientRect(),text=e.getBoundingClientRect();
    return {width:text.width,available:row.right-text.left,height:text.height,lineHeight:parseFloat(getComputedStyle(e).lineHeight)};
   });
   expect(fit.width,JSON.stringify(fit)).toBeLessThanOrEqual(fit.available+.5);
   expect(fit.height,JSON.stringify(fit)).toBeLessThanOrEqual(fit.lineHeight+1);
  }
  if(directory)await page.screenshot({path:join(directory,'3956-rocket-reset-news','calendar-today-'+state+'-'+suffix)});
 });

// D504: weekly window resetting within 12 h with 25 % or more left and no run-out forecast: line 2 is the teal hint, on that
// window only (the 5h cell keeps its own line); a forecast before the reset or under 25 % left brings the old lines back.
for(const [locale,cols,hint] of [['zh-CN',3,'临近重置，余量充足'],['zh-CN',6,'余量足'],['en',3,'Resets soon · plenty left'],['en',6,'plenty']])
 test(`D504 plenty-left hint on the weekly cell, ${cols} columns (${locale})`,async({page})=>{
  const {data,account,forecast,sync}=fixture(cols);
  Object.assign(account(0).windows[1],{resetsAt:iso(11*60+59),remainingPercent:53});
  forecast(0,0,null);forecast(0,1,null);sync();
  await open(page,data,locale);
  const weekly=cell(page,0,'second').locator('.ql2');
  await expect(weekly).toHaveAttribute('data-full',hint);await expect(weekly).toHaveClass(/\bplenty\b/);
  const [ink,teal]=await colour(weekly,'var(--st-ok)');expect(ink,'cockpit teal, never red, amber or blue').toBe(teal);
  await expect(cell(page,0,'first').locator('.ql2'),'the 5h window never gets the hint (D522: its line 2 is empty)').toHaveCount(0);
  // Outside the rule the hint is gone: reset after 12 h, then under 25 % left.
  for(const patch of [{resetsAt:iso(12*60+1),remainingPercent:53},{resetsAt:iso(300),remainingPercent:24.9}]){
   const again=fixture(cols);Object.assign(again.account(0).windows[1],patch);again.forecast(0,0,null);again.forecast(0,1,null);again.sync();
   await open(page,again.data,locale);
   await expect(cell(page,0,'second').locator('.ql2'),'D522: outside the rule line 2 is empty').toHaveCount(0);
  }
 });
