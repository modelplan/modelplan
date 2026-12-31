// SPDX-License-Identifier: MIT
// D466 / DOCK-3.7-05 (owner D166, extended to every cockpit surface): one news clock per announcement and status. It ends
// 30 min after the first look, after 3 present hours, or 24 h after its start, whichever comes first; it moves only on
// renders and ticks (no timers) and names its next change as a deadline.
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {capture} from '../fixture.mjs';

const out=new URL('../../../cockpit/.tmp/compiled/',import.meta.url);
linkCompiledStudy();
globalThis.document??={documentElement:{}};
const {createNewsClock,newsClock,NEWS_LOOK_MS,NEWS_CAP_MS,NEWS_PRESENT_MS}=await import('../../../cockpit/.tmp/compiled/src/news-clock.js');
const {cautionItems}=await import('../../../cockpit/.tmp/compiled/src/caution.js');
const {newsIdentity,NEWS_DUE_LEAD_MS}=await import('../../../cockpit/.tmp/compiled/src/news-clock.js');

const T0=Date.parse('2026-11-27T00:29:00Z'),MIN=60_000,H=3_600_000,iso=t=>new Date(t).toISOString();
const confirmed={id:'codex-credit',status:'confirmed',publishedAt:iso(T0-2*H),confirmedAt:iso(T0),expiresAt:iso(T0+30*24*H)};
const announced={id:'glm-reset',status:'announced',publishedAt:iso(T0),expiresAt:iso(T0+7*24*H)};

test('unseen news lives until 24 h after its start, never past the event expiry',()=>{
 const c=createNewsClock();
 c.observe([confirmed],T0+MIN,false);
 assert.equal(c.isNews(confirmed,T0+23*H),true);
 assert.equal(c.isNews(confirmed,T0+NEWS_CAP_MS),false);
 const short={...announced,expiresAt:iso(T0+2*H)};
 assert.equal(c.isNews(short,T0+2*H),false);
 assert.equal(c.nextChange([confirmed],T0+MIN),T0+NEWS_CAP_MS);
});
test('the first look ends it 30 minutes later, and the deadline says when',()=>{
 const c=createNewsClock();
 c.observe([confirmed],T0+9*H,true);// the owner opens the cockpit at 09:00
 assert.equal(c.isNews(confirmed,T0+9*H+29*MIN),true);
 assert.equal(c.nextChange([confirmed],T0+9*H+MIN),T0+9*H+NEWS_LOOK_MS);
 c.observe([confirmed],T0+9*H+NEWS_LOOK_MS,true);
 assert.equal(c.isNews(confirmed,T0+9*H+NEWS_LOOK_MS),false);
 assert.equal(c.nextChange([confirmed],T0+9*H+NEWS_LOOK_MS),null);
});
test('a confirmation starts a fresh clock: the announcement having been seen does not hide it',()=>{
 const c=createNewsClock(),ann={...confirmed,status:'announced',confirmedAt:undefined,publishedAt:iso(T0-2*H)};
 c.observe([ann],T0-2*H,true);
 assert.equal(c.isNews(ann,T0-H),false);
 assert.equal(c.isNews(confirmed,T0+MIN),true);
});
test('shown but not looked at: 3 present hours end it; a long gap (sleep) is not present time',()=>{
 const c=createNewsClock(),e={...announced};
 c.observe([e],T0,true,false);
 for(let t=T0+5*MIN;t<=T0+2*H;t+=5*MIN)c.observe([e],t,true,false);// 2 present hours
 c.present(false,T0+2*H);
 c.observe([e],T0+8*H,true,false);// back after 6 hours asleep: not counted
 assert.equal(c.isNews(e,T0+8*H),true);
 assert.equal(c.nextChange([e],T0+8*H),T0+8*H+NEWS_PRESENT_MS-2*H);
 for(let t=T0+8*H+5*MIN;t<=T0+9*H;t+=5*MIN)c.observe([e],t,true,false);
 assert.equal(c.isNews(e,T0+9*H),false,'3 present hours reached');
});
test('the alert list reads the page clock: a confirmed banked reset leaves the list 30 min after a look',()=>{
 newsClock.reset();
 const d=capture(),row=d.projection.rows[0];
 d.details.resetEvents=[{version:1,id:'c1',rowId:row.id,provider:'openai',kind:'reset_credit',status:'confirmed',publishedAt:iso(T0-H),confirmedAt:iso(T0),expiresAt:iso(T0+30*24*H),source:{kind:'publication',publicationId:'p'}}];
 const blue=now=>cautionItems(d,now,25).filter(x=>x.id.includes('reset'));
 assert.equal(blue(T0+MIN).length,1);
 assert.equal(blue(T0+MIN)[0].dot,'solid');
 newsClock.observe(d.details.resetEvents,T0+2*H,true);
 assert.equal(blue(T0+2*H+29*MIN).length,1);
 assert.equal(blue(T0+2*H+30*MIN).length,0);
 newsClock.reset();
});
test('a host with the shared clock (#1289) decides: its newsUntil wins, and first looks are reported to it',()=>{
 const c=createNewsClock(),looks=[];c.onLook(e=>looks.push(...e));
 c.observe([confirmed],T0+MIN,true);
 assert.deepEqual(looks,[{id:'codex-credit',status:'confirmed'}]);
 c.observe([confirmed],T0+2*MIN,true);assert.equal(looks.length,1,'a look is reported once');
 c.host([{id:'codex-credit',status:'confirmed',until:T0+10*MIN}]);// the widget was looked at earlier
 assert.equal(c.isNews(confirmed,T0+9*MIN),true);assert.equal(c.isNews(confirmed,T0+10*MIN),false);
 assert.equal(c.nextChange([confirmed],T0+5*MIN),T0+10*MIN);
 c.host([{id:'codex-credit',status:'confirmed',until:null}]);assert.equal(c.isNews(confirmed,T0+5*MIN),false);
 assert.equal(c.isNews(announced,T0+5*MIN),true,'an event the host did not answer keeps the page rule');
});
// macrevb-1290-3: a gap between two present refreshes is presence only when it is at most 15 minutes (the app's
// DockNewsClock rule). A sleep with no visibility change counts nothing, not a capped 10 minutes.
test('macrevb-1290-3 a long gap with no visibility change adds no present time: live at 170 present minutes, gone at 180',()=>{
 const c=createNewsClock(),e={...announced};
 c.observe([e],T0,true,false);
 for(let t=T0+5*MIN;t<=T0+165*MIN;t+=5*MIN)c.observe([e],t,true,false);// 165 present minutes
 const wake=T0+165*MIN+6*H;// asleep 6 h; the page saw no visibility change
 c.observe([e],wake,true,false);
 c.observe([e],wake+5*MIN,true,false);// 170 genuinely present minutes
 assert.equal(c.isNews(e,wake+5*MIN),true);
 assert.equal(c.nextChange([e],wake+5*MIN),wake+15*MIN);
 c.observe([e],wake+10*MIN,true,false);assert.equal(c.isNews(e,wake+10*MIN),true);
 c.observe([e],wake+15*MIN,true,false);assert.equal(c.isNews(e,wake+15*MIN),false,'180 present minutes');
 // A 15-minute step still counts in full.
 const d=createNewsClock();d.observe([e],T0,true,false);d.observe([e],T0+15*MIN,true,false);
 assert.equal(d.nextChange([e],T0+15*MIN),T0+15*MIN+NEWS_PRESENT_MS-15*MIN);
});
// macrevb-1290-1: an announcement the cockpit does not draw (its only subscription hidden) gets no look.
test('macrevb-1290-1 drawnNews keeps only announcements of shown subscriptions',async()=>{
 const {drawnNews}=await import('../../../cockpit/.tmp/compiled/src/news-clock.js');
 const {setHiddenMembers}=await import('../../../cockpit/.tmp/compiled/src/members.js');
 const d=capture(),row=d.projection.rows[0],ref=row.accounts[0].subscriptionRef;
 d.details.resetEvents=[{version:1,id:'h1',rowId:row.id,provider:'openai',status:'announced',publishedAt:iso(T0),expiresAt:iso(T0+7*24*H),source:{kind:'publication',publicationId:'p'}},
  {version:1,id:'x1',rowId:'not-mine',provider:'x',status:'announced',publishedAt:iso(T0),expiresAt:iso(T0+7*24*H),source:{kind:'publication',publicationId:'p'}}];
 assert.deepEqual(drawnNews(d).map(e=>e.id),['h1']);
 row.accounts=row.accounts.slice(0,1);assert.ok(ref);
 setHiddenMembers([ref]);
 try{assert.deepEqual(drawnNews(d).map(e=>e.id),[],'its only subscription is hidden');}finally{setHiddenMembers([]);}
 assert.deepEqual(drawnNews(d).map(e=>e.id),['h1'],'shown again');
});
// macrevb-1290-1 round 2: what the surfaces mark is what the clock may treat as looked at.
test('macrevb-1290-1 marks: observe reports a first look; renderedMarks reads only laid-out marks; alert rows carry the mark',async()=>{
 const {newsMark,renderedMarks}=await import('../../../cockpit/.tmp/compiled/src/news-clock.js');
 const c=createNewsClock();
 assert.equal(c.observe([confirmed],T0+MIN,true),true);assert.equal(c.observe([confirmed],T0+2*MIN,true),false);
 assert.equal(newsMark({id:'a b#c',status:'confirmed'}),'a%20b%23c#confirmed');
 const el=(news,rects)=>({isConnected:true,dataset:{news},getClientRects:()=>({length:rects}),closest:()=>null});
 const root={querySelectorAll:()=>[el('x#confirmed y#announced',1),el('z#confirmed',0)]};
 assert.deepEqual([...renderedMarks(root)],['x#confirmed','y#announced']);
 newsClock.reset();
 const d=capture(),row=d.projection.rows[0];
 d.details.resetEvents=[{version:1,id:'m1',rowId:row.id,provider:'openai',status:'announced',publishedAt:iso(T0),expiresAt:iso(T0+7*24*H),source:{kind:'publication',publicationId:'p'}}];
 assert.equal(cautionItems(d,T0+MIN,25).find(x=>x.id.includes('reset')).news,'m1#announced');
});

// D474 §5.1: retirements beyond the clock. An undated announcement that is never confirmed retires 48 h after
// publication; a confirmed direct reset clears on the engine's arrival answer; a banked one never does.
const {newsRetired,newsLive,NEWS_UNDATED_RETIRE_MS}=await import('../../../cockpit/.tmp/compiled/src/news-clock.js');
function withWeekly(cycleStart,kind){
 const data=capture(),row=data.projection.rows[0],a=row.accounts[0];
 a.valueState='current';
 a.windows=[{...a.windows[0],id:'week',role:'weekly',durationSeconds:604800,current:true,remainingPercent:100,validUntil:iso(T0+10*H),resetsAt:iso(cycleStart+7*24*H)}];
 data.subscriptions=[{subscriptionRef:a.subscriptionRef,accounts:[{tool:row.id,account:structuredClone(a)}]}];
 const e={id:'direct',status:'confirmed',kind,rowId:row.id,publishedAt:iso(T0-H),confirmedAt:iso(T0),expiresAt:iso(T0+7*24*H),provider:'x',source:'official',version:1};
 return {data,e};
}
test('D474 an undated announcement that is never confirmed retires 48 h after publication',()=>{
 const data=capture(),e={...announced,rowId:data.projection.rows[0].id};
 assert.equal(NEWS_UNDATED_RETIRE_MS,48*H);
 assert.equal(newsRetired(e,data,T0+47*H),false);
 assert.equal(newsRetired(e,data,T0+48*H),true);
 assert.equal(newsRetired({...e,schedule:{from:iso(T0+72*H),through:iso(T0+73*H),precision:'minute'}},data,T0+60*H),false,'a dated one stays for its time');
 assert.equal(newsLive(e,data,T0+49*H),false);
});
test('D474 a confirmed direct reset clears on arrival; a banked reset does not',()=>{
 const restarted=withWeekly(T0+10*MIN,'direct_reset');
 const arrival={subscriptionRef:restarted.data.subscriptions[0].subscriptionRef,state:'arrived',arrivedAt:iso(T0+10*MIN)};
 restarted.e.arrivals=[arrival];
 assert.equal(newsRetired(restarted.e,restarted.data,T0+20*MIN),true,'the engine reports arrival');
 const before=withWeekly(T0-3*24*H,'direct_reset');
 assert.equal(newsRetired(before.e,before.data,T0+20*MIN),false,'not restarted yet');
 const banked=withWeekly(T0+10*MIN,'reset_credit');
 banked.e.arrivals=[arrival];
 assert.equal(newsRetired(banked.e,banked.data,T0+20*MIN),false,'a banked reset never clears this way');
});
test('macrevb-1290-7 a cycle change alone never retires the news',()=>{
 for(const start of [T0-4*MIN,T0-61_000,T0-60_000,T0,T0+MIN]){
  const x=withWeekly(start,'direct_reset');
  assert.equal(newsRetired(x.e,x.data,T0+20*MIN),false,`cycle start ${(start-T0)/1000}s from the confirmation`);
 }
});
// Keep the shared window cases as inputs, varying the engine answer independently of the cycle.
const {readFileSync}=await import('node:fs');
const shared=JSON.parse(readFileSync(new URL('../../shared/direct-reset-restart.json',import.meta.url),'utf8'));
test('macrev2-1289-4 the shared restart fixture: only the engine answer retires a direct reset',()=>{
 const confirmed=Date.parse(shared.confirmedAt),now=Date.parse(shared.now);
 assert.ok(shared.cases.length>=8);
 for(const c of shared.cases){
  const data=capture(),row=data.projection.rows[0],a=row.accounts[0];
  a.valueState='current';
  a.windows=c.windows.map((w,i)=>({...a.windows[0],id:'w'+i,role:w.durationSeconds<=18000?'session':'weekly',durationSeconds:w.durationSeconds,
   current:true,remainingPercent:100,observedAt:iso(now),validUntil:iso(now+10*H),resetsAt:iso(confirmed+(w.cycleStartOffsetSeconds+w.durationSeconds)*1000)}));
  data.subscriptions=[{subscriptionRef:a.subscriptionRef,accounts:[{tool:row.id,account:structuredClone(a)}]}];
  const e={id:'shared',status:'confirmed',kind:c.kind,rowId:row.id,publishedAt:iso(confirmed-MIN),confirmedAt:iso(confirmed),expiresAt:iso(confirmed+24*H),provider:'x',source:'official',version:1};
  assert.equal(newsRetired(e,data,now),false,c.name);
  e.arrivals=[{subscriptionRef:a.subscriptionRef,state:'not_arrived'}];
  assert.equal(newsRetired(e,data,now),false,c.name);
  e.arrivals=[{subscriptionRef:a.subscriptionRef,state:'arrived',arrivedAt:iso(now)}];
  assert.equal(newsRetired(e,data,now),c.kind==='direct_reset',c.name);
 }
});

test('#3956 a regular rollover after confirmation keeps the alert for the card’s not_arrived account',()=>{
 // D3494ResetArrivalTests.testARegularResetNearAnAnnouncementIsNotAnArrival
 const {data,e}=withWeekly(T0+30*MIN,'direct_reset'),account=data.projection.rows[0].accounts[0];
 data.details.resetEvents=[e];
 e.arrivals=[{subscriptionRef:account.subscriptionRef,state:'not_arrived'}];
 const alerts=()=>cautionItems(data,T0+H,25).filter(x=>x.topic==='news');
 assert.equal(newsLive(e,data,T0+H),true);
 assert.equal(alerts().length,1);
 for(const answer of [undefined,[{subscriptionRef:'other',state:'arrived',arrivedAt:iso(T0+MIN)}],
  [{subscriptionRef:account.subscriptionRef,state:'cannot_tell'}],[{subscriptionRef:account.subscriptionRef,state:'unknown'}]]){
  e.arrivals=answer;
  assert.equal(alerts().length,1);
 }
});

test('#3956 arrival for one subscription leaves the other subscription’s news live',async()=>{
 const {cockpitMembers}=await import('../../../cockpit/.tmp/compiled/src/members.js');
 const {drawnNews}=await import('../../../cockpit/.tmp/compiled/src/news-clock.js');
 const {data,e}=withWeekly(T0+MIN,'direct_reset'),row=data.projection.rows[0],first=row.accounts[0];
 const second={...first,subscriptionRef:'second'};
 row.accounts.push(second);
 data.subscriptions.push({subscriptionRef:second.subscriptionRef,accounts:[{tool:row.id,account:second}]});
 e.arrivals=[{subscriptionRef:first.subscriptionRef,state:'arrived',arrivedAt:iso(T0+MIN)},
  {subscriptionRef:second.subscriptionRef,state:'not_arrived'}];
 data.details.resetEvents=[e];
 const now=T0+20*MIN,[a,b]=cockpitMembers(data);
 assert.equal(newsLive(e,data,now,a),false);
 assert.equal(newsLive(e,data,now,b),true);
 assert.deepEqual(drawnNews(data,now),[e]);
 assert.equal(cautionItems(data,now,25).find(x=>x.topic==='news').member,b.key);
 e.status='announced';
 e.schedule={from:iso(now+H),through:iso(now+H),precision:'deadline'};
 assert.equal(newsLive(e,data,now,a),false,'an arrived announcement has no key dot');
 assert.equal(newsLive(e,data,now,b),true,'the other account still has news');
 assert.deepEqual(cautionItems(data,now,25).filter(x=>x.topic==='news').map(x=>x.member),[b.key]);
 e.arrivals.pop();
 assert.equal(newsLive(e,data,now,b),true,'a missing answer keeps the announcement');
 assert.equal(newsRetired(e,data,now),false);
 e.arrivals.push({subscriptionRef:second.subscriptionRef,state:'arrived',arrivedAt:iso(now)});
 assert.equal(newsRetired(e,data,now),true,'all matching accounts have arrived');
 assert.equal(cautionItems(data,now,25).some(x=>x.topic==='news'),false);
 row.accounts.pop();
 assert.deepEqual(drawnNews(data,now),[]);
 assert.equal(cautionItems(data,now,25).some(x=>x.topic==='news'),false);
 data.subscriptions.length=0;
 assert.equal(newsRetired(e,data,now),false,'a fallback row key cannot use an unverified arrival');
 assert.deepEqual(drawnNews(data,now),[e]);
});

// b8-owner-65 (2026-12-02): AIhot's post of 12:44 +08:00 announced a Codex reset "before 12-03 16:00 +08:00". The owner
// had the cockpit calendar open with it (a look), so its publication clock ended within the hour, and the widget never
// had a dot for the reset itself. The due phase is a second clock that starts 24 h before the scheduled time.
test('an announced reset with a schedule is news again in the 24 h before its time',()=>{
 const published=Date.parse('2026-12-02T04:44:12Z'),deadline=Date.parse('2026-12-03T08:00:00Z');
 const ann={id:'reset-2127987172976529572-2-1',status:'announced',publishedAt:iso(published),expiresAt:iso(deadline+24*H),
  schedule:{precision:'deadline',from:iso(deadline),through:iso(deadline)}};
 const c=createNewsClock(),looks=[];c.onLook((items)=>looks.push(...items));
 c.observe([ann],published+20*MIN,true);// the cockpit calendar draws it: a look
 assert.deepEqual(looks,[{id:ann.id,status:'announced'}]);
 assert.equal(c.isNews(ann,published+20*MIN+NEWS_LOOK_MS),false);
 const due=deadline-NEWS_DUE_LEAD_MS;
 assert.equal(newsIdentity(ann,due-MIN).id,ann.id);
 assert.deepEqual(newsIdentity(ann,due),{id:ann.id+'~due',start:due});
 assert.equal(c.isNews(ann,due),true,'the due phase is a fresh clock');
 assert.equal(c.nextChange([ann],due+MIN),deadline,'it ends at the scheduled time at the latest');
 c.observe([ann],due+MIN,true);
 assert.deepEqual(looks.at(-1),{id:ann.id+'~due',status:'announced'},'the host records the due look under its own id');
 assert.equal(c.isNews(ann,due+MIN+NEWS_LOOK_MS),false,'a look still ends it 30 minutes later');
 assert.equal(c.isNews(ann,deadline),false);
});
test('an announcement published inside the lead, or a confirmation, has no due phase',()=>{
 const published=Date.parse('2026-12-02T10:00:00Z'),deadline=Date.parse('2026-12-03T08:00:00Z');
 const ann={id:'late',status:'announced',publishedAt:iso(published),expiresAt:iso(deadline+24*H),schedule:{precision:'deadline',from:iso(deadline),through:iso(deadline)}};
 assert.deepEqual(newsIdentity(ann,published+H),{id:'late',start:published});
 const conf={...ann,status:'confirmed',confirmedAt:iso(published+2*H)};
 assert.deepEqual(newsIdentity(conf,published+3*H),{id:'late',start:published+2*H});
});
test('the host answers the due phase under its clock id',()=>{
 const published=Date.parse('2026-12-02T04:44:12Z'),deadline=Date.parse('2026-12-03T08:00:00Z'),due=deadline-NEWS_DUE_LEAD_MS;
 const ann={id:'x',status:'announced',publishedAt:iso(published),expiresAt:iso(deadline+24*H),schedule:{precision:'deadline',from:iso(deadline),through:iso(deadline)}};
 const c=createNewsClock();
 c.host([{id:'x',status:'announced',until:null},{id:'x~due',status:'announced',until:due+H}]);
 assert.equal(c.isNews(ann,due-MIN),false);
 assert.equal(c.isNews(ann,due+MIN),true);
 assert.equal(c.isNews(ann,due+H),false);
});

// Reset lifecycle (design-audit-1202 LIFECYCLE.md): a dated announcement whose window has passed is "awaiting
// confirmation"; that record stays 24 h past the window's end and then retires, the same bound the widget card uses.
test('D466 D537: a dated announcement past its window is awaiting confirmation and retires 24 h after the window ends',async()=>{
 const mod=await import('../../../cockpit/.tmp/compiled/src/news-clock.js');
 assert.equal(mod.NEWS_PENDING_RETIRE_MS,24*H);
 const data=capture(),e={...announced,rowId:data.projection.rows[0].id,expiresAt:iso(T0+30*24*H),schedule:{from:iso(T0+72*H),through:iso(T0+73*H),precision:'minute'}};
 assert.equal(mod.newsRetired(e,data,T0+73*H+23*H),false,'still awaiting confirmation');
 assert.equal(mod.newsRetired(e,data,T0+73*H+24*H),true,'the pending record has run out');
 assert.equal(mod.newsRetired({...e,status:'confirmed',confirmedAt:iso(T0+80*H)},data,T0+100*H),false,'a confirmation is not bound by the pending cap');
});

test('D537: an announcement ends its dot at its scheduled time, early or late in its publication lead',async()=>{
 const mod=await import('../../../cockpit/.tmp/compiled/src/news-clock.js');
 for(const lead of [2*H,72*H]){
  const through=T0+lead,e={...announced,publishedAt:iso(T0),expiresAt:iso(T0+30*24*H),schedule:{from:iso(through),through:iso(through),precision:'exact'}};
  const c=mod.createNewsClock();c.observe([e],T0+MIN,false);
  assert.equal(c.isNews(e,through-1),true,'live just before the deadline, lead '+lead/H+' h');
  assert.equal(c.isNews(e,through),false,'no dot at the deadline, lead '+lead/H+' h');
 }
});

test('D466 D537: the day/week calendar drops a pending announcement at the same cap as the card, confirmed ones keep their expiry',async()=>{
 const {calendarModel}=await import('../../../cockpit/.tmp/compiled/src/calendar-model.js');
 const data=capture(),rowId=data.projection.rows[0].id;
 const official=(ev,now)=>{data.details.resetEvents=[ev];return calendarModel(data,now).items.filter(x=>x.kind==='official').length;};
 const dated={...announced,id:'dated',rowId,expiresAt:iso(T0+30*24*H),schedule:{from:iso(T0+72*H),through:iso(T0+73*H),precision:'exact'}};
 assert.equal(official(dated,T0+97*H-1),1);assert.equal(official(dated,T0+97*H),0);
 const undated={...announced,id:'undated',rowId,expiresAt:iso(T0+30*24*H)};
 assert.equal(official(undated,T0+48*H-1),1);assert.equal(official(undated,T0+48*H),0);
 const confirmedEv={...undated,id:'conf',status:'confirmed',confirmedAt:iso(T0+H)};
 assert.equal(official(confirmedEv,T0+60*H),1,'a confirmation follows its own expiry');
});
