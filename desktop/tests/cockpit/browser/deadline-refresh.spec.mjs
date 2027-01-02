// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {readFileSync} from 'node:fs';
import {commands,pageId,appearance,shell,sample,withoutDeadlines} from '../fixture.mjs';
// Both resets precede the fixture's ten-minute quota staleness boundary.
const start='2026-10-29T12:00:00Z',at='2026-10-29T12:02:00Z',week='2026-10-29T12:09:00Z';
function dataFor(details=false){
 const data=sample(),projection=JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/rows-model-scope.json',import.meta.url)));delete projection.consentGeneration;data.projection=projection;
 // This legacy replay rewrites reset and validity times on a fixed clock.
 withoutDeadlines(data);
 const row=projection.rows[0],a=row.accounts[0],w=a.windows[0];delete w.modelScope;row.expiresAt=at;a.valueState='current';a.lastFailure=null;a.observedAt=start;a.freshUntil=week;
 a.windows=[{...w,id:'session:18000:main:main',role:'session',durationSeconds:18000,label:{en:'5 hours',zh:'5 小时'},remainingPercent:0,current:true,observedAt:start,resetsAt:at,validUntil:at},{...w,id:'weekly:604800:main:main',role:'weekly',durationSeconds:604800,label:{en:'Weekly',zh:'每周'},remainingPercent:80,current:true,observedAt:start,resetsAt:week,validUntil:week}];
 if(details)data.details={version:1,sources:['quota-thresholds'],subscriptions:[],sessions:[],sessionCoverage:'unavailable',resetEvents:[],alerts:[{source:row.id,subscriptionRef:a.subscriptionRef,windowId:a.windows[0].id,severity:'critical',remainingPercent:0}]};return data;
}
async function open(page,data){
 await page.addInitScript(()=>{window.__messages=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.__messages.push(JSON.parse(raw));}}}};});
 await page.clock.setFixedTime(new Date(start));await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit?.receive(raw)??false,raw),tick=(time,reason='deadline',extra={})=>receive(send('tick',{nowUnixMs:String(Date.parse(time)),reason,...extra}));
 expect(await receive(send('load',{appearance,shell}))).toBe(true);expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);expect(await receive(send('display',{data}))).toBe(true);return {send,receive,tick};
}
async function check(page,expired){
 const first=page.locator('.te-quota-home-row').first();
 await expect(first).toContainText('80%');
 // All gives the time alone. Only the session's countdown expires at this tick.
 const session=first.locator('[data-reading$=":session:18000:main:main"]');
 const weekly=first.locator('[data-reading$=":weekly:604800:main:main"]');
 const countdown=/\bin \d|\d.*后/;
 await expect(session).toHaveCount(1);
 await expect(weekly).toContainText('80%');
 await expect(weekly).toContainText(countdown);
 if(expired)await expect(session).not.toContainText(countdown);
 else await expect(session).toContainText(countdown);
}
async function reports(page){return page.evaluate(()=>window.__messages.filter(m=>m.type==='nextDeadline'));}
for(const details of [false,true])test(`native tick withdraws elapsed reset countdown (${details?'details':'no details'})`,async({page})=>{
 const {tick}=await open(page,dataFor(details));await check(page,false);expect((await reports(page)).at(-1).deadlineUnixMs).toBe(String(Date.parse(at)));
 expect(await tick('2026-10-29T12:01:59.999Z')).toBe(true);await check(page,false);
 expect(await tick(at)).toBe(true);await check(page,true);expect((await reports(page)).at(-1).deadlineUnixMs).toBe(String(Date.parse(week)));
 expect(await tick('2026-10-29T12:02:01Z')).toBe(true);await check(page,true);
});
test('reset event has its own deadline and tick',async({page})=>{
 const data=dataFor(true),a=data.projection.rows[0].accounts[0];a.windows[0].remainingPercent=80;a.windows[0].validUntil=week;a.windows[0].resetsAt=week;data.projection.rows[0].expiresAt=week;data.details.alerts=[];data.details.resetEvents=[{version:1,id:'synthetic-reset',provider:'openai',rowId:data.projection.rows[0].id,status:'announced',publishedAt:start,expiresAt:at,source:{kind:'publication',publicationId:'0123456789abcdef01234567'}}];
 const {tick}=await open(page,data);
 expect((await reports(page)).at(-1).deadlineUnixMs).toBe(String(Date.parse(at)));
 expect(await tick(at)).toBe(true);
 expect((await reports(page)).at(-1).deadlineUnixMs).toBe(String(Date.parse(week)));
});
test('replacement, stale context, hidden and show tick preserve current data',async({page})=>{
 const data=dataFor(),{send,receive,tick}=await open(page,data);data.projection.rows[0].accounts[0].windows[0].resetsAt=week;data.projection.rows[0].accounts[0].windows[0].validUntil=week;data.projection.rows[0].expiresAt=week;expect(await receive(send('display',{data}))).toBe(true);expect((await reports(page)).at(-1).deadlineUnixMs).toBe(String(Date.parse(week)));
 expect(await tick(at,'deadline',{generation:'40'})).toBe(false);expect(await tick(at)).toBe(true);await check(page,false);
 expect(await receive(send('visibility',{visible:false,occluded:false,key:false}))).toBe(true);const n=(await reports(page)).length;expect(await tick(week)).toBe(false);expect((await reports(page)).length).toBe(n);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect((await reports(page)).at(-1).deadlineUnixMs).toBe(String(Date.parse(week)));
 await check(page,false);
 expect(await tick(week,'show')).toBe(true);
 await expect(page.locator('.te-quota-home-row').first()).not.toContainText(/\bin \d|\d.*后/);
 // The Deck also schedules the tape's next time boundary.
 expect(Number((await reports(page)).at(-1).deadlineUnixMs)).toBeGreaterThan(Date.parse(week));
});
// The clear and unload deadline barriers run in deadline-clear.spec.mjs.
test('expiry tick preserves the selected range and keyboard focus',async({page})=>{
 const {tick}=await open(page,dataFor(true));
 const key=page.locator('[data-role=te-range-key][aria-pressed=true]');
 await key.focus();
 expect(await tick(at)).toBe(true);
 await expect(key).toBeFocused();
 await expect(key).toHaveText('7d');
});
test('document hidden blocks ticks and show resumes only on native event',async({page})=>{
 const {tick}=await open(page,dataFor());await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
 const n=(await reports(page)).length;expect(await tick(at)).toBe(false);expect((await reports(page)).length).toBe(n);
 await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});
 await check(page,false);
 expect(await tick(at,'show')).toBe(true);await check(page,true);
});
test('the current quota page remains selected through a tick',async({page})=>{
 const {tick}=await open(page,dataFor());
 const tape=page.locator('[data-role=quota-tape]');
 await tape.focus();
 expect(await tick(at)).toBe(true);
 await expect(tape).toHaveAttribute('data-range','7d');
 await expect(tape).toBeFocused();
});
for(const attached of [true,false])test(`visible non-key ${attached?'attached':'detached'} cockpit processes expiry without enabling actions`,async({page})=>{
 const {send,receive,tick}=await open(page,dataFor());
 expect(await receive(send('shell',{...shell,attached}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:false}))).toBe(true);
 const initial=(await reports(page)).length;expect(await receive(send('display',{data:dataFor()}))).toBe(true);expect((await reports(page)).length).toBe(initial+1);
 await page.locator('[data-role=te-subscription]').first().press('Enter');
 expect(await page.evaluate(()=>window.__messages.filter(m=>m.type==='action'))).toEqual([]);
 await check(page,false);
 expect(await tick(at)).toBe(true);
 await check(page,true);
});
test('appearance at quota expiry reports its request and preserves live peer',async({page})=>{
 const {send,receive}=await open(page,dataFor());await check(page,false);const previous=(await reports(page)).at(-1);
 await page.clock.setFixedTime(new Date(at));const appearance=JSON.parse(send('appearance',{theme:'night',locale:'zh-CN',reduceMotion:true,reduceTransparency:false,showProjectNames:true}));expect(await receive(JSON.stringify(appearance))).toBe(true);
 const report=(await reports(page)).at(-1);expect(report.requestId).toBe(appearance.requestId);expect(BigInt(report.sequence)).toBeGreaterThan(BigInt(previous.sequence));expect(report.deadlineUnixMs).toBe(String(Date.parse(week)));await check(page,true);
});
test('appearance at reset expiry reports the next authoritative deadline',async({page})=>{
 const data=dataFor(true),a=data.projection.rows[0].accounts[0];a.windows[0].remainingPercent=80;a.windows[0].validUntil=week;a.windows[0].resetsAt=week;data.projection.rows[0].expiresAt=week;data.details.alerts=[];data.details.resetEvents=[{version:1,id:'synthetic-reset',provider:'openai',rowId:data.projection.rows[0].id,status:'announced',publishedAt:start,expiresAt:at,source:{kind:'publication',publicationId:'0123456789abcdef01234567'}}];
 const {send,receive}=await open(page,data);
 expect((await reports(page)).at(-1).deadlineUnixMs).toBe(String(Date.parse(at)));
 await page.clock.setFixedTime(new Date(at));
 const request=JSON.parse(send('appearance',{...appearance,locale:'zh-CN'}));
 expect(await receive(JSON.stringify(request))).toBe(true);
 const report=(await reports(page)).at(-1);
 expect(report.requestId).toBe(request.requestId);
 expect(report.deadlineUnixMs).toBe(String(Date.parse(week)));
});
test('appearance at expiry preserves the current page',async({page})=>{
 const {send,receive}=await open(page,dataFor());
 const key=page.locator('[data-role=te-page-key]').first();
 await key.focus();
 await page.clock.setFixedTime(new Date(at));
 expect(await receive(send('appearance',{...appearance,theme:'night',reduceMotion:true}))).toBe(true);
 await expect(key).toBeFocused();
 await expect(page.locator('[data-role=quota-tape]')).toBeVisible();
});
for(const [from,to] of [['en','zh-CN'],['zh-CN','en']])test('switching from '+from+' to '+to+' preserves focus on the selected range',async({page})=>{
 const {send,receive}=await open(page,dataFor());
 expect(await receive(send('appearance',{...appearance,locale:from}))).toBe(true);
 const key=page.locator('[data-role=te-range-key][aria-pressed=true]');
 await key.focus();
 expect(await receive(send('appearance',{...appearance,locale:to}))).toBe(true);
 await expect(key).toBeFocused();
 await expect(key).toHaveText(to==='en'?'7d':'7天');
});
test('display update preserves focus outside the subscription slots',async({page})=>{
 const data=dataFor(),{send,receive}=await open(page,data);
 const key=page.locator('[data-role=te-close]');
 await key.focus();
 expect(await receive(send('display',{data:twoVerified()}))).toBe(true);
 await expect(key).toBeFocused();
});
test('display update retains the selected range when the member list changes',async({page})=>{
 const {send,receive}=await open(page,twoVerified());
 const key=page.locator('[data-role=te-range-key]').first();
 await key.press('Enter');
 await expect(key).toHaveAttribute('aria-pressed','true');
 expect(await receive(send('display',{data:dataFor()}))).toBe(true);
 await expect(key).toHaveAttribute('aria-pressed','true');
 await expect(key).toBeFocused();
});
test('display update preserves focus on the All control',async({page})=>{
 const {send,receive}=await open(page,dataFor());
 const key=page.locator('[data-role=te-all]');
 await key.focus();
 expect(await receive(send('display',{data:twoVerified()}))).toBe(true);
 await expect(key).toBeFocused();
});
test('removing the member leaves no stale quota target',async({page})=>{
 const data=dataFor(),{send,receive}=await open(page,data);
 const key=page.locator('[data-role=te-subscription]').first();
 await key.focus();await expect(key).toBeFocused();
 data.projection.rows=[];data.subscriptions=[];
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(page.locator('.te-reading')).toHaveCount(0);
 expect(await page.evaluate(()=>window.__messages.filter(m=>m.type==='action'&&m.action==='scopeSelect'))).toEqual([]);
});
function twoVerified(){
 const data=dataFor(),row=data.projection.rows[0],a=row.accounts[0],b=structuredClone(a),ref='fedcba9876543210';b.subscriptionRef=ref;b.plan.name={en:'Plan B',zh:'方案 B'};
 for(const account of [a,b]){const w=account.windows[0];w.role='monthly';w.durationSeconds=2592000;w.id='monthly:2592000:main:main';w.label={en:'Monthly',zh:'每月'};}
 row.accounts.push(b);const sub=structuredClone(data.subscriptions[0]);sub.subscriptionRef=ref;data.subscriptions.push(sub);return data;
}
test('display update keeps a real keyboard target on the Deck',async({page})=>{
 const data=dataFor(),{send,receive}=await open(page,data);
 const key=page.locator('[data-role=te-page-key]').first();
 await key.focus();
 data.projection.rows[0].accounts[0].windows[1].remainingPercent=75;
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(key).toBeFocused();
});
test('a sibling addition cannot silently change the active scope',async({page})=>{
 const {send,receive}=await open(page,dataFor());
 expect(await receive(send('display',{data:twoVerified()}))).toBe(true);
 await expect(page.locator('[data-role=te-all]')).toHaveAttribute('aria-pressed','true');
});
test('pointer release after removing a member cannot activate its disabled slot',async({page})=>{
 const {send,receive}=await open(page,twoVerified()),target=page.locator('[data-role=te-subscription]').nth(1);
 await expect(target).toBeEnabled();
 await target.hover();await page.mouse.down();
 expect(await receive(send('display',{data:dataFor()}))).toBe(true);
 await expect(target).toBeDisabled();
 await page.mouse.up();
 expect(await page.evaluate(()=>window.__messages.filter(m=>m.type==='action'&&m.action==='scopeSelect'))).toEqual([]);
});
test('display replacement does not steal external focus',async({page})=>{
 const {send,receive}=await open(page,dataFor());
 await page.evaluate(()=>{const button=document.createElement('button');button.id='outside';document.body.append(button);button.focus();});
 expect(await receive(send('display',{data:twoVerified()}))).toBe(true);
 await expect(page.locator('#outside')).toBeFocused();
});
test('reordered unverified accounts cannot issue a scope action',async({page})=>{
 const data=twoVerified();
 const accounts=data.projection.rows[0].accounts;
 for(const account of accounts)account.subscriptionRef=null;
 const {send,receive}=await open(page,data);
 accounts.reverse();
 expect(await receive(send('display',{data}))).toBe(true);
 expect(await page.evaluate(()=>window.__messages.filter(m=>m.type==='action'&&m.action==='scopeSelect'))).toEqual([]);
});
for(const gate of ['hidden','non-key','clear'])test(`pointer release after ${gate} does not activate a stale target`,async({page})=>{
 const data=twoVerified(),{send,receive}=await open(page,data),target=page.locator('[data-role=te-subscription]').first(),box=await target.boundingBox();expect(box).not.toBeNull();
 await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
 if(gate==='clear')expect(await receive(send('clear',{generation:'42',viewRevision:'4'}))).toBe(true);else expect(await receive(send('visibility',{visible:gate==='non-key',occluded:false,key:false}))).toBe(true);
 await page.mouse.up();expect(await page.evaluate(()=>window.__messages.filter(m=>m.type==='action'&&m.action==='scopeSelect'))).toEqual([]);
});
test('keyboard focus returns after a pointer selection and a display update',async({page})=>{
 const data=dataFor(),{send,receive}=await open(page,data);
 const all=page.locator('[data-role=te-all]');
 await all.click();
 data.projection.rows[0].accounts[0].windows[1].remainingPercent=70;
 expect(await receive(send('display',{data}))).toBe(true);
 await all.focus();
 await page.keyboard.press('Tab');
 await expect(page.locator('[data-role=te-subscription]').first()).toBeFocused();
});
test('irrelevant window changes do not remove tape focus',async({page})=>{
 const data=dataFor(),{send,receive}=await open(page,data);
 const tape=page.locator('[data-role=quota-tape]');await tape.focus();
 data.projection.rows[0].accounts[0].windows[1].remainingPercent=70;
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(tape).toBeFocused();
});
// TE exposes the subscription key and the availability tape, not individual focusable quota cells.
test('the TE tape keeps focus when the same member reorders its quota windows',async({page})=>{
 const data=dataFor(),{send,receive}=await open(page,data);
 const tape=page.locator('[data-role=quota-tape]');await tape.focus();
 data.projection.rows[0].accounts[0].windows.reverse();
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(tape).toBeFocused();
 await check(page,false);
});
test('a change to the live quota cannot activate a subscription or another window',async({page})=>{
 const data=dataFor(),{send,receive}=await open(page,data);
 const key=page.locator('[data-role=te-subscription]').first();await key.focus();
 data.projection.rows[0].accounts[0].windows[0].remainingPercent=20;
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(key).toBeFocused();
 await expect(page.locator('[data-role=te-all]')).toHaveAttribute('aria-pressed','true');
 expect(await page.evaluate(()=>window.__messages.filter(m=>m.type==='action'))).toEqual([]);
});
test('hidden and cleared quota focus cannot be revived by an old display',async({page})=>{
 const data=dataFor(),{send,receive}=await open(page,data);
 const tape=page.locator('[data-role=quota-tape]');
 await tape.focus();await expect(tape).toBeFocused();
 const old=send('display',{data});
 expect(await receive(send('visibility',{visible:false,occluded:false,key:false}))).toBe(true);
 expect(await receive(send('clear',{generation:'42',viewRevision:'4'}))).toBe(true);
 expect(await receive(old)).toBe(false);
 await expect(tape).toHaveCount(0);
});
for(const matchingLabel of [true,false])test('TE keeps one scope target for sibling quotas, matching labels: '+matchingLabel,async({page})=>{
 const data=dataFor(),{send,receive}=await open(page,data);
 const windows=data.projection.rows[0].accounts[0].windows;
 const key=page.locator('[data-role=te-subscription]').first();await key.focus();
 const sibling=structuredClone(windows[1]);sibling.id+=':2';
 if(!matchingLabel)sibling.label={en:'Extra',zh:'额外'};
 windows.push(sibling);
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(key).toBeFocused();
 await expect(page.locator('[data-role=te-subscription]:enabled')).toHaveCount(1);
 windows.pop();
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(key).toBeFocused();
});
test('appearance and shell cannot steal external focus or revive cleared state',async({page})=>{
 const {send,receive}=await open(page,dataFor());
 await page.evaluate(()=>{const button=document.createElement('button');button.id='outside';document.body.append(button);button.focus();});
 const outside=page.locator('#outside');
 expect(await receive(send('appearance',{...appearance,locale:'zh-CN'}))).toBe(true);
 expect(await receive(send('shell',shell))).toBe(true);
 await expect(outside).toBeFocused();
 expect(await receive(send('clear',{generation:'42',viewRevision:'4'}))).toBe(true);
 await expect(outside).toBeFocused();
 await expect(page.locator('.te-reading')).toHaveCount(0);
});
