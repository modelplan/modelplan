// SPDX-License-Identifier: MIT
// D466 (calendar and time system, owner 2026-11-26; extends DOCK-3.7-05 to every cockpit surface):
// - a quota cell shows only its own facts: no announcement, and "已重置 · 等读数" is gone everywhere;
// - a confirmed banked reset shows as the reserve's blue "+1" and the key's solid blue dot, an announcement as a hollow
//   dot; the alert list bullets them with the same dot and gives other rows no bullet;
// - all of it lives on one news clock: 30 min after the first look (the cockpit open), at most 24 h; the page asks the
//   host for a tick at that moment and drops it then (fake clock, no page timers).
// Built page through its normal bridge; synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
const NOW=new Date(2026,10,27,9,24).getTime(),MIN=60_000,H=36e5,iso=t=>new Date(t).toISOString();
async function open(page,data,locale='zh-CN',{hidden,plugins,news,prior,deck=false,visible=true}={}){
 await page.addInitScript(()=>{window.__posts=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.__posts.push(JSON.parse(raw));}}}};});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId+(deck?'&skin=te&form=deck':''));await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell,redBelow:25,...(hidden?{hiddenMembers:hidden}:{})}))).toBe(true);
 expect(await receive(send('visibility',{visible,occluded:false,key:visible}))).toBe(true);
 if(plugins)expect(await receive(send('plugins',{plugins}))).toBe(true);
 if(news)expect(await receive(send('news',{items:news}))).toBe(true);
 if(prior)expect(await receive(send('display',{data:prior}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive};
}
// 12-03 design: the reserve "+1" is drawn only once this Mac has read a larger reserve count after the confirmation than before
// it. This gives `data` the later reading (1 card, read after the confirmation) and returns the earlier display (0 cards, read before).
function withReadings(data){
 const at=new Date(2026,10,27,0,29).getTime();
 const cards=(n,read)=>({state:'complete',count:n,truncated:false,sources:[{source:'saved_login',observedAt:iso(read)}],items:Array.from({length:n},(_,i)=>({id:String(i+1).padStart(64,'0'),expiresAt:iso(NOW+(29+i)*24*H)}))});
 const prior=structuredClone(data);prior.details.resetEvents=[];prior.details.subscriptions[0].resetCards=cards(0,at-2*H);
 data.details.subscriptions[0].resetCards=cards(1,NOW-MIN);
 return prior;
}
// Codex: a banked reset confirmed at 00:29 today, with its event expiry weeks away (the 11-27 screenshots).
function banked(status='confirmed',kind='reset_credit'){
 const data=visualFixture().data,row=data.projection.rows[0];
 const at=new Date(2026,10,27,0,29).getTime();
 data.details.resetEvents=[{version:1,id:'codex-banked-1127',provider:'openai',rowId:row.id,kind,status,publishedAt:iso(at-H),...(status==='confirmed'?{confirmedAt:iso(at)}:{}),expiresAt:iso(at+28*24*H),source:{kind:'publication',publicationId:'0123456789abcdef01234567'}}];
 data.details.subscriptions[0].resetCounts=[{kind:'tokens',count:1,expiresAt:iso(NOW+29*24*H)}];
 // No running session: the next whole minute is then no deadline, so the reported one is the news clock's.
 data.details.sessions=[];
 return data;
}
const key=page=>page.locator('.eng-keys [data-role=scope-key][data-sub]').first(),col=page=>page.locator('[data-role=subscription-column][data-col]').first();

test('D466 a confirmed banked reset: solid key dot, no reserve +1 until this Mac reads the new count, never a cell announcement',async({page})=>{
 await open(page,banked());
 await expect(key(page).locator('.ek-news')).toHaveCount(1);await expect(key(page).locator('.ek-news')).toHaveClass(/\bsolid\b/);
 await expect(col(page).locator('.qrow-r .qrv-plus')).toHaveCount(0);// 12-03: a confirmation alone claims no +1
 await expect(col(page).locator('.qrow-r .qrv-c')).toHaveText('1次');// D474 §3.1: the narrow reserve form (4 columns are narrow)
 // The weekly cell keeps its own reading; no announcement in any cell, no "已重置" anywhere on the page.
 await expect(col(page).locator('[data-role=quota-cell][data-row="second"] .qvalue')).toHaveText('60');
 expect(await page.locator('#cockpit').innerText()).not.toMatch(/已重置|等读数/);
 for(const cell of await page.locator('.qcell .qtxt').all())expect(await cell.getAttribute('data-full')).not.toMatch(/已重置|等读数/);
});
// 12-03: once this Mac has read a larger reserve count after the confirmation, the reserve draws the blue "+1" and the key goes quiet.
test('12-03 a banked reset this Mac has read arrive: reserve +1, the key dot asks no more; the news clock ends the +1',async({page})=>{
 const data=banked();
 const {send,receive}=await open(page,data,'zh-CN',{prior:withReadings(data)});
 await expect(col(page).locator('.qrow-r .qrv-plus')).toHaveText('+1');
 await expect(key(page).locator('.ek-news')).toHaveCount(0);
 await expect(col(page).locator('.qrow-r .qrv-c')).toHaveText('1次');// D474 §3.1: the narrow reserve form (4 columns are narrow)
 await page.locator('[data-role=alert-control]').click();// the look: the +1 is news until 30 min after it
 expect(await receive(send('tick',{nowUnixMs:String(NOW+30*MIN),reason:'deadline'}))).toBe(true);
 await expect(col(page).locator('.qrv-plus')).toHaveCount(0);
 await expect(col(page).locator('.qrow-r .qrv-c')).toHaveText('1次');
});
test('D466 the news clock ends 30 min after the look: dot and alert line go; the page asked for that tick',async({page})=>{
 const {send,receive}=await open(page,banked());
 await page.locator('[data-role=alert-control]').click();
 const line=page.locator('.pg-alerts .mfd-alerts.all li.al-blue');
 await expect(line).toHaveCount(1);await expect(line.locator('i.al-dot.solid')).toHaveCount(1);
 const deadline=await page.evaluate(()=>window.__posts.filter(m=>m.type==='nextDeadline').map(m=>m.deadlineUnixMs));
 expect(deadline.at(-1)).toBe(String(NOW+30*MIN));
 expect(await receive(send('tick',{nowUnixMs:String(NOW+29*MIN),reason:'deadline'}))).toBe(true);
 await expect(key(page).locator('.ek-news')).toHaveCount(1);
 expect(await receive(send('tick',{nowUnixMs:String(NOW+30*MIN),reason:'deadline'}))).toBe(true);
 await expect(key(page).locator('.ek-news')).toHaveCount(0);
 await expect(col(page).locator('.qrv-plus')).toHaveCount(0);
 await expect(col(page).locator('.qrow-r .qrv-c')).toHaveText('1次');// D474 §3.1: the narrow reserve form (4 columns are narrow)
 await expect(page.locator('.pg-alerts .mfd-alerts.all li.al-blue')).toHaveCount(0);
});
test('D466 an announcement is a hollow dot on the key and in the list; other rows carry no bullet',async({page})=>{
 const data=banked('announced','direct_reset');data.projection.rows[1].accounts[0].windows[0].remainingPercent=10;
 await open(page,data);
 await expect(key(page).locator('.ek-news')).toHaveClass(/\bhollow\b/);
 await expect(col(page).locator('.qrv-plus')).toHaveCount(0);
 await page.locator('[data-role=alert-control]').click();
 await expect(page.locator('.pg-alerts li.al-blue i.al-dot.hollow')).toHaveCount(1);
 await expect(page.locator('.pg-alerts li.al-red')).toHaveCount(1);
 await expect(page.locator('.pg-alerts li.al-red i.al-dot')).toHaveCount(0);
 expect(await page.locator('.pg-alerts li.al-red .al-row > i').first().innerText()).toBe('');
});
test('D466 unseen news is capped at 24 h after its start even with the cockpit hidden',async({page})=>{
 const data=banked();const confirmedAt=new Date(2026,10,27,0,29).getTime();
 data.details.resetEvents[0].confirmedAt=iso(NOW-24*H-MIN);// confirmed more than 24 h ago
 await open(page,data);
 await expect(key(page).locator('.ek-news')).toHaveCount(0);await expect(col(page).locator('.qrv-plus')).toHaveCount(0);
 expect(confirmedAt).toBeLessThan(NOW);
});

// macrevb-1290-1: news whose only subscription is hidden is drawn nowhere, so no look is recorded and none is posted to
// the host's shared clock; shown again, the dot appears and its clock starts then.
test('macrevb-1290-1 hidden subscription: no look and no newsLook; shown again, the clock starts then',async({page})=>{
 const data=banked();const ref=data.projection.rows[0].accounts[0].subscriptionRef;
 const {send,receive}=await open(page,data,'zh-CN',{hidden:[ref],news:[]});// a host with the shared clock, no answers yet
 const looks=()=>page.evaluate(()=>window.__posts.filter(m=>m.type==='action'&&m.action==='newsLook'));
 await expect(page.locator('.eng-keys [data-role=scope-key][data-sub]')).toHaveCount(3);
 await expect(page.locator('.ek-news')).toHaveCount(0);
 expect(await looks()).toEqual([]);
 expect(await receive(send('tick',{nowUnixMs:String(NOW+40*MIN),reason:'deadline'}))).toBe(true);
 expect(await looks()).toEqual([]);
 // Shown again at 10:04: the news is drawn, but a repaint is no look (macrev2-1289-1); the user's own input at 10:06 is,
 // so it lasts until 10:36.
 const shown=NOW+40*MIN;await page.clock.setFixedTime(new Date(shown));
 expect(await receive(send('appearance',{...appearance,locale:'zh-CN'}))).toBe(true);
 await expect(key(page).locator('.ek-news.solid')).toHaveCount(1);
 expect(await looks()).toEqual([]);
 const looked=shown+2*MIN;await page.clock.setFixedTime(new Date(looked));
 await page.locator('[data-role=alert-control]').click();
 await expect.poll(async()=>(await looks()).map(m=>m.events)).toEqual([[{id:'codex-banked-1127',status:'confirmed'}]]);
 const last=await page.evaluate(()=>window.__posts.filter(m=>m.type==='nextDeadline').at(-1)?.deadlineUnixMs);
 expect(last).toBe(String(looked+30*MIN));
});
// macrevb-1290-2: one clock lookup per event on every surface. At the look deadline the calendar's all-day line, the key
// dot, the reserve +1 and the alert row all go together; the reserve count stays.
test('macrevb-1290-2 the key dot and alert row retire at the same tick (the 日历 page line: d466-band-calendar)',async({page})=>{
 const {send,receive}=await open(page,banked(),'zh-CN',{plugins:{version:1,entries:[{id:'calendar',enabled:true,pinned:false}],settings:{}}});
 // D466: the calendar is a fixed page, not a plugin column; its news line retires with the same clock in d466-band-calendar.spec.
 await expect(key(page).locator('.ek-news')).toHaveCount(1);await expect(col(page).locator('.qrv-plus')).toHaveCount(0);
 await expect(page.locator('.pg-overview .mfd-alerts li.al-blue')).toHaveCount(1);
 expect(await receive(send('tick',{nowUnixMs:String(NOW+30*MIN),reason:'deadline'}))).toBe(true);
 await expect(key(page).locator('.ek-news')).toHaveCount(0);await expect(col(page).locator('.qrv-plus')).toHaveCount(0);
 await expect(page.locator('.pg-overview .mfd-alerts li.al-blue')).toHaveCount(0);
 await expect(col(page).locator('.qrow-r .qrv-c')).toHaveText('1次');// D474 §3.1: the narrow reserve form (4 columns are narrow)
});
// macrevb-1290-1 round 2: a look is recorded only for news whose mark is rendered in this paint. News of the seventh
// subscription (page two) whose alert line falls outside the overview's four-line budget is drawn nowhere on opening:
// no look, no newsLook. Paging to it, or opening the alert list, records the look at that moment.
function seventh(){
 const data=banked(),rows=data.projection.rows,seed=rows[0];
 for(let i=5;i<=7;i++){const row=structuredClone(seed),ref=String(i).padStart(16,'0');row.id='synthetic-'+i;row.name={en:'Tool '+i,zh:'工具 '+i};row.order=i;
  row.accounts[0].subscriptionRef=ref;row.accounts[0].accountLocator=ref;rows.push(row);
  data.subscriptions.push({subscriptionRef:ref,accounts:[{tool:row.id,account:structuredClone(row.accounts[0])}]});
  data.details.subscriptions.push({...structuredClone(data.details.subscriptions[0]),subscriptionRef:ref,resetCounts:[]});}
 // The announcement belongs to the seventh subscription only; two banked-reset expiry lines (amber, list-only, ranked
 // before news) fill the overview's two lines, so its line is past the budget. (D667: red quota lines are no longer in the
 // overview, so they cannot fill it.)
 data.details.resetEvents[0].rowId='synthetic-7';
 for(const i of [1,2])data.details.subscriptions[i].resetCards={state:'complete',count:1,truncated:false,sources:[],items:[{id:String(i).padStart(64,'0'),expiresAt:iso(NOW+30*H)}]};
 data.details.subscriptions[0].resetCounts=[];
 return data;
}
const looks=page=>page.evaluate(()=>window.__posts.filter(m=>m.type==='action'&&m.action==='newsLook').map(m=>m.events));
for(const via of ['page','alerts'])test(`macrevb-1290-1 news off the shown page and outside the alert budget gets no look until it is drawn (${via})`,async({page})=>{
 await open(page,seventh(),'zh-CN',{news:[]});
 await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','0');
 await expect(page.locator('.ek-news,.qrv-plus,[data-news]')).toHaveCount(0);
 await expect(page.locator('.pg-overview .mfd-alerts .ov-more')).toHaveCount(1);
 expect(await looks(page)).toEqual([]);
 const at=NOW+7*MIN;await page.clock.setFixedTime(new Date(at));
 if(via==='page'){await page.locator('.eng-pk[data-role=subscription-page-key][data-bpage="1"]').click();await expect(page.locator('.eng-keys .ek-news.solid')).toHaveCount(1);}
 else{await page.locator('[data-role=alert-control]').click();await expect(page.locator('.pg-alerts li.al-blue[data-news]')).toHaveCount(1);}
 await expect.poll(()=>looks(page)).toEqual([[{id:'codex-banked-1127',status:'confirmed'}]]);
 const last=await page.evaluate(()=>window.__posts.filter(m=>m.type==='nextDeadline').at(-1)?.deadlineUnixMs);
 expect(last).toBe(String(at+30*MIN));
});
// macrevb-1290-1 (late negotiation): a look drawn before the host's first news message reaches the host once, with the
// original look time, when that first answer still reports the news live.
test('macrevb-1290-1 a look before negotiation is replayed once with its original time',async({page})=>{
 const {send,receive}=await open(page,banked());
 await expect(key(page).locator('.ek-news.solid')).toHaveCount(1);
 expect(await looks(page)).toEqual([]);
 await page.clock.setFixedTime(new Date(NOW+10*MIN));
 expect(await receive(send('news',{items:[{id:'codex-banked-1127',status:'confirmed',untilUnixMs:String(NOW+30*MIN)}]}))).toBe(true);
 const posted=await page.evaluate(()=>window.__posts.filter(m=>m.type==='action'&&m.action==='newsLook').map(m=>m.events));
 expect(posted).toEqual([[{id:'codex-banked-1127',status:'confirmed',atUnixMs:String(NOW)}]]);
 expect(await receive(send('tick',{nowUnixMs:String(NOW+11*MIN),reason:'deadline'}))).toBe(true);
 expect((await looks(page)).length).toBe(1);
});
// macrev2-1289-1 (C6, §3.3): a refresh that delivers news to a cockpit already open is not a look; the user's own
// opening of the alert list is. Through the built page and its normal bridge, with a host that keeps the shared clock.
test('D466 a refresh never looks: news delivered to an open cockpit waits for the user',async({page})=>{
 const plain=banked();plain.details.resetEvents=[];
 const {send,receive}=await open(page,plain,'zh-CN',{news:[]});
 const looks=()=>page.evaluate(()=>window.__posts.filter(m=>m.type==='action'&&m.action==='newsLook').length);
 expect(await receive(send('display',{data:banked()}))).toBe(true);
 await expect(key(page).locator('.ek-news')).toHaveCount(1);
 expect(await looks()).toBe(0);
 await page.locator('[data-role=alert-control]').click();
 await expect.poll(looks).toBe(1);
});

test.describe('TE Deck',()=>{
 const alert=page=>page.locator('[data-role=te-alert]');
 const line=page=>page.locator('[data-role=te-reminder-list] li[data-level=blue]');
 const announcement=()=>banked('announced','direct_reset');
 const deadline=page=>page.evaluate(()=>window.__posts.filter(m=>m.type==='nextDeadline').at(-1)?.deadlineUnixMs);
 const tick=async(page,bridge,at)=>{
  await page.clock.setFixedTime(new Date(at));
  expect(await bridge.receive(bridge.send('tick',{nowUnixMs:String(at),reason:'deadline'}))).toBe(true);
 };

 test('D466 the TE alert line goes 30 min after the look and the page asked for that tick',async({page})=>{
  const bridge=await open(page,announcement(),'en',{deck:true});
  const at=NOW+7*MIN;
  await page.clock.setFixedTime(new Date(at));
  await alert(page).click();
  await expect(line(page)).toBeVisible();
  expect(await deadline(page)).toBe(String(at+30*MIN));
  await tick(page,bridge,at+30*MIN-1);
  await expect(line(page)).toBeVisible();
  await tick(page,bridge,at+30*MIN);
  await expect(line(page)).toHaveCount(0);
 });

 test('D466 a refresh never looks: news delivered to an open cockpit waits for the user',async({page})=>{
  const data=announcement(),plain=structuredClone(data);
  plain.details.resetEvents=[];
  const bridge=await open(page,plain,'en',{deck:true,news:[]});
  expect(await bridge.receive(bridge.send('display',{data}))).toBe(true);
  expect(await looks(page)).toEqual([]);
  await alert(page).press('Enter');
  await expect(line(page)).toBeVisible();
  await tick(page,bridge,NOW+MIN);
  expect(await looks(page)).toEqual([[{id:data.details.resetEvents[0].id,status:'announced'}]]);
 });

 test('D466 unseen news is capped at 24 h after its start even with the cockpit hidden',async({page})=>{
  const data=announcement();
  data.details.resetEvents[0].publishedAt=iso(NOW-24*H+MIN);
  const {send,receive}=await open(page,data,'en',{deck:true,visible:false,news:[]});
  await page.clock.setFixedTime(new Date(NOW+MIN));
  expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
  await alert(page).click();
  await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  expect(await looks(page)).toEqual([]);
 });

 test('D466 closing TE Alerts looks at news delivered while the list was open',async({page})=>{
  const data=announcement(),plain=structuredClone(data);
  plain.details.resetEvents=[];
  const bridge=await open(page,plain,'en',{deck:true,news:[]});
  await alert(page).click();
  await page.clock.setFixedTime(new Date(NOW+MIN));
  expect(await bridge.receive(bridge.send('display',{data}))).toBe(true);
  await expect(line(page)).toBeVisible();
  expect(await looks(page)).toEqual([]);

  const closed=NOW+2*MIN;
  await page.clock.setFixedTime(new Date(closed));
  await alert(page).click();
  await expect(page.locator('[data-role=te-reminder-list]')).toHaveCount(0);
  const posted=[[{id:data.details.resetEvents[0].id,status:'announced'}]];
  expect(await looks(page)).toEqual(posted);
  expect(await deadline(page)).toBe(String(closed+30*MIN));

  await tick(page,bridge,closed+30*MIN);
  await alert(page).click();
  await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  expect(await looks(page)).toEqual(posted);
 });

 test('D466 a hidden TE alert list reports its first look only on return',async({page})=>{
  const data=announcement(),plain=structuredClone(data);
  plain.details.resetEvents=[];
  const {send,receive}=await open(page,plain,'en',{deck:true,news:[]});
  await alert(page).click();
  const visibility=occluded=>receive(send('visibility',{visible:true,occluded,key:!occluded}));
  expect(await visibility(true)).toBe(true);
  expect(await receive(send('display',{data}))).toBe(true);
  expect(await looks(page)).toEqual([]);
  const back=NOW+10*MIN;
  await page.clock.setFixedTime(new Date(back));
  expect(await visibility(false)).toBe(true);
  await expect(line(page)).toBeVisible();
  expect(await looks(page)).toEqual([[{id:data.details.resetEvents[0].id,status:'announced'}]]);
  expect(await deadline(page)).toBe(String(back+30*MIN));
 });

 test('D466 three present hours end unseen TE news across an occlusion, even without key focus',async({page})=>{
  const bridge=await open(page,announcement(),'en',{deck:true});
  const visibility=async(occluded,key)=>expect(await bridge.receive(bridge.send('visibility',{visible:true,occluded,key}))).toBe(true);
  for(let t=NOW+15*MIN;t<=NOW+2*H;t+=15*MIN)await tick(page,bridge,t);
  await visibility(true,false);
  const back=NOW+2*H+10*MIN;
  await page.clock.setFixedTime(new Date(back));
  await visibility(false,false);
  expect(await deadline(page)).toBe(String(back+H));
  for(let t=back+15*MIN;t<=back+H;t+=15*MIN)await tick(page,bridge,t);
  await visibility(false,true);
  await alert(page).click();
  await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
  await expect(line(page)).toHaveCount(0);
 });
});
