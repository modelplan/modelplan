// SPDX-License-Identifier: MIT
// D667 (owner 2026-12-09): the lamp is lit (amber, with the unread count) only while cautions are unread; the first press
// opens the list on the big screen, the second press reads them and the lamp goes dark until a new caution arrives.
// G3-56 / CKP-STRIP-06: a new caution blinks three times (or until pressed), then stays lit; pressing acknowledges it. Only a red
// escalation or a true recurrence (the condition cleared on a real reading and came back) blinks again. Changing
// numbers, a refresh, a close/reopen, a pending read or an app restart never re-blink. Built page, synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
function zeroData(){
 const data=visualFixture().data;data.details=null;data.projection.rows=data.projection.rows.slice(0,1);
 const account=data.projection.rows[0].accounts[0];for(const w of account.windows)w.remainingPercent=75;
 return {data,account,windows:account.windows};
}
async function open(page,data,acked){
 await page.addInitScript(()=>{window.posted=[];window.webkit={messageHandlers:{cockpit:{postMessage(m){window.posted.push(m);}}}};});
 await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell,redBelow:25,...(acked?{ackedCautions:acked}:{})}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive,lamp:page.locator('[data-role=alert-control]')};
}
const flash=/\bflash\b/;
// D667: press = the list opens on the big screen (nothing read yet); press again = read, the lamp goes dark.
async function pressed(page,lamp){await page.getByRole('button',{name:'Plans',exact:true}).click();await lamp.click();await expect(page.locator('.pg-alerts .mfd-alerts.all.ack')).toBeVisible();await expect(lamp).toHaveClass(/\blit\b/);await lamp.click();await expect(page.locator('.pg-alerts .mfd-alerts.all.ack')).toHaveCount(0);await expect(lamp).not.toHaveClass(flash);await expect(lamp).not.toHaveClass(/\blit\b/);}

test('G3-56 a pressed 0% caution stays steady through refreshes with the same state',async({page})=>{
 const {data,windows}=zeroData(),{send,receive,lamp}=await open(page,(()=>{return data;})());
 windows[0].remainingPercent=0;expect(await receive(send('display',{data}))).toBe(true);
 await expect(lamp).toHaveClass(flash);await pressed(page,lamp);
 // A refresh that moves the reset time, or the number, is the same caution.
 windows[0].resetsAt=new Date(Date.parse(windows[0].resetsAt??'2026-11-04T17:00:00Z')+60000).toISOString().replace('.000Z','Z');
 for(const pct of [0,0,3,0]){windows[0].remainingPercent=pct;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).not.toHaveClass(flash);await expect(lamp).not.toHaveClass(/\blit\b/,'D667: read stays dark');}
});

test('G3-56 a pending read between two 0% readings is not a clear',async({page})=>{
 const {data,account,windows}=zeroData(),{send,receive,lamp}=await open(page,data);
 windows[0].remainingPercent=0;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).toHaveClass(flash);await pressed(page,lamp);
 account.valueState='retained';expect(await receive(send('display',{data}))).toBe(true);
 account.valueState='current';expect(await receive(send('display',{data}))).toBe(true);
 await expect(lamp).not.toHaveClass(flash);await expect(lamp).not.toHaveClass(/\blit\b/);// D667: read stays dark
});

test('G3-56 a pressed caution stays steady after the cockpit closes and reopens',async({page})=>{
 const {data,windows}=zeroData(),{send,receive,lamp}=await open(page,data);
 windows[0].remainingPercent=0;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).toHaveClass(flash);await pressed(page,lamp);
 expect(await receive(send('shell',{...shell,profile:'closed'}))).toBe(true);
 expect(await receive(send('shell',shell))).toBe(true);expect(await receive(send('display',{data}))).toBe(true);
 await expect(lamp).not.toHaveClass(flash);
});

// The page reports each acknowledgement to the host (action cautionAck), which keeps it in the app's preferences and
// returns it in the next load. The page's own web view keeps nothing.
const posted=page=>page.evaluate(()=>window.posted.map(m=>typeof m==='string'?JSON.parse(m):m).filter(m=>m.type==='action'&&m.action==='cautionAck').map(m=>m.ids));
test('G3-56 a pressed caution is reported to the host and stays steady after an app restart',async({page})=>{
 const {data,windows}=zeroData();windows[0].remainingPercent=0;
 let o=await open(page,data);await expect(o.lamp).toHaveClass(flash);await pressed(page,o.lamp);
 const reports=await posted(page);expect(reports).toHaveLength(1);expect(reports[0]).toHaveLength(1);
 const ids=reports[0];
 // Restart: a fresh page whose load carries what the host remembered.
 o=await open(page,data,ids);await expect(o.lamp).not.toHaveClass(/\blit\b/);await expect(o.lamp).not.toHaveClass(flash);// D667: read before the restart, dark after it
 expect(await posted(page)).toEqual([]);
 // Without the host's memory the same page blinks again, so the memory is what keeps it steady.
 o=await open(page,data);await expect(o.lamp).toHaveClass(flash);
});

test('G3-56 a recurrence is reported so the host forgets the cleared caution',async({page})=>{
 const {data,windows}=zeroData();windows[0].remainingPercent=0;
 const {send,receive,lamp}=await open(page,data);await expect(lamp).toHaveClass(flash);await pressed(page,lamp);
 for(const w of windows)w.remainingPercent=75;expect(await receive(send('display',{data}))).toBe(true);
 expect((await posted(page)).at(-1)).toEqual([]);
});

test('G3-56 a real clear and return blinks again, and so does a second window going red',async({page})=>{
 const {data,windows}=zeroData(),{send,receive,lamp}=await open(page,data);
 windows[0].remainingPercent=0;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).toHaveClass(flash);await pressed(page,lamp);
 windows[1].remainingPercent=10;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).toHaveClass(flash);await pressed(page,lamp);
 for(const w of windows)w.remainingPercent=75;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).not.toHaveClass(/\b(lit|flash)\b/);
 windows[0].remainingPercent=0;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).toHaveClass(flash);
});

test('G3-56 pressing the lamp flashes the newest acknowledged caution row once, steady under Reduce Motion',async({page})=>{
 const {data,windows}=zeroData(),{send,receive,lamp}=await open(page,data);
 windows[0].remainingPercent=0;expect(await receive(send('display',{data}))).toBe(true);
 windows[1].remainingPercent=10;expect(await receive(send('display',{data}))).toBe(true);
 await page.getByRole('button',{name:'Plans',exact:true}).click();await lamp.click();
 const marked=page.locator('.pg-alerts .mfd-alerts li.al-mark');await expect(marked).toHaveCount(1);
 await expect(marked).toHaveClass(/\bal-flash\b/);
 const animation=await marked.evaluate(e=>{const s=getComputedStyle(e);return {name:s.animationName,count:s.animationIterationCount};});
 expect(animation.name).toBe('cockpit-alert-row-flash');expect(animation.count).toBe('1');// D667: the marked row is a neutral highlight
 await expect(lamp).toHaveCSS('outline-style','none');
 await expect(marked.locator('.al-l1')).toHaveCSS('color','rgb(233, 237, 240)');// D667: the list is read in the neutral ink
 // It is the row of the caution that arrived last (the second window), and a refresh does not replay the flash.
 await expect(marked).toContainText('10%');
 expect(await receive(send('display',{data}))).toBe(true);await expect(marked).toHaveCount(1);await expect(marked).not.toHaveClass(/\bal-flash\b/);
 await page.keyboard.press('Escape');
 expect(await receive(send('appearance',{...appearance,reduceMotion:true}))).toBe(true);
 await lamp.click();await expect(marked).toHaveCount(1);
 expect(await marked.evaluate(e=>getComputedStyle(e).animationName)).toBe('none');
 expect(await marked.evaluate(e=>getComputedStyle(e).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
});

test('G3-56 a pressed amber caution that escalates to red blinks again',async({page})=>{
 const iso=minutes=>new Date(Date.parse('2026-11-04T12:00:00Z')+minutes*60000).toISOString();
 const data=visualFixture().data,row=data.projection.rows[0],account=row.accounts[0],w=account.windows[0];
 for(const r of data.projection.rows)for(const a of r.accounts)for(const x of a.windows)if(x.remainingPercent!==null)x.remainingPercent=90;
 w.remainingPercent=60;w.resetsAt=iso(300);
 data.details.forecasts=[{source:row.id,subscriptionRef:account.subscriptionRef,windowId:w.id,runsOutAt:iso(40),pace:'tight',basis:'recent-rate',observedAt:iso(-2),}];
 const {send,receive,lamp}=await open(page,data);
 await expect(lamp).toHaveClass(/\bamber\b/);await expect(lamp).toHaveClass(flash);await pressed(page,lamp);
 // The same amber caution with other numbers stays steady.
 w.remainingPercent=55;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).not.toHaveClass(flash);
 // Crossing the red line is an escalation: a different severity, so it blinks.
 w.remainingPercent=20;expect(await receive(send('display',{data}))).toBe(true);
 await expect(lamp).toHaveClass(/\bamber\b/);await expect(lamp).not.toHaveClass(/\bred\b/);await expect(lamp).toHaveClass(flash);// D667: never the red lamp
});

// G3-106: the amber forecast comes and goes with the recent usage rate. An idle spell (no run-out for a while) while the
// window is still read is not a clear: the pressed caution stays steady when the forecast returns, on the same page and
// on the next entry, with other numbers. Only the window's next cycle blinks it again.
test('G3-106 a pressed amber caution stays steady through a paused forecast and the next entry',async({page})=>{
 const iso=minutes=>new Date(Date.parse('2026-11-04T12:00:00Z')+minutes*60000).toISOString();
 const data=visualFixture().data,row=data.projection.rows[0],account=row.accounts[0],w=account.windows.find(x=>x.role==='weekly');
 for(const r of data.projection.rows)for(const a of r.accounts)for(const x of a.windows)if(x.remainingPercent!==null)x.remainingPercent=90;
 const set=(remaining,resetMin,runOutMin)=>{w.remainingPercent=remaining;w.resetsAt=iso(resetMin);
  data.details.forecasts=[{source:row.id,subscriptionRef:account.subscriptionRef,windowId:w.id,runsOutAt:runOutMin===null?null:iso(runOutMin),
   pace:runOutMin===null?'on_track':'tight',basis:runOutMin===null?'none':'recent-rate',observedAt:iso(-2)}];return data;};
 const reset=5*1440+120;set(60,reset,2*1440);
 let o=await open(page,data);await expect(o.lamp).toHaveClass(/\bamber\b/);await expect(o.lamp).toHaveClass(flash);await pressed(page,o.lamp);
 // Idle: no run-out for a while, the window still read. Then the forecast returns with another ETA and percent.
 set(59,reset,null);expect(await o.receive(o.send('display',{data}))).toBe(true);await expect(o.lamp).not.toHaveClass(/\blit\b/);
 set(57,reset+1,1440);expect(await o.receive(o.send('display',{data}))).toBe(true);
 await expect(o.lamp).not.toHaveClass(/\blit\b/);await expect(o.lamp).not.toHaveClass(flash);// D667: read, so dark
 // Next entry: a new page from what the host kept, the forecast paused and back again.
 const ids=(await posted(page)).at(-1);expect(ids).toHaveLength(1);
 set(57,reset,null);o=await open(page,data,ids);
 set(56,reset,1200);expect(await o.receive(o.send('display',{data}))).toBe(true);
 await expect(o.lamp).not.toHaveClass(/\blit\b/);await expect(o.lamp).not.toHaveClass(flash);// D667: read, so dark
 // The window's next cycle is a recurrence.
 set(100,reset+7*1440,null);expect(await o.receive(o.send('display',{data}))).toBe(true);
 set(50,reset+7*1440,3*1440);expect(await o.receive(o.send('display',{data}))).toBe(true);await expect(o.lamp).toHaveClass(flash);
});

test('G3-56 a fallback member (no verified subscription reference) is reported to the host, which keeps it for the session only',async({page})=>{
 const {data,windows}=zeroData();windows[0].remainingPercent=0;
 // No verified subscription: the member is keyed row#route, which names a different account after a restart.
 data.subscriptions=[];for(const a of data.projection.rows[0].accounts)a.subscriptionRef=null;
 let o=await open(page,data);await expect(o.lamp).toHaveClass(flash);await pressed(page,o.lamp);
 // G3-135: the page reports it (the page is rebuilt on every open); the host writes only verified references to disk.
 const id=JSON.stringify([data.projection.rows[0].id+'#'+data.projection.rows[0].accounts[0].route,windows[0].id,'red']);
 expect((await posted(page)).at(-1)).toEqual([id]);
 // This session: a refresh stays steady.
 expect(await o.receive(o.send('display',{data}))).toBe(true);await expect(o.lamp).not.toHaveClass(flash);
 // The next open, restored from the host's session memory, is steady too.
 o=await open(page,data,[id]);await expect(o.lamp).not.toHaveClass(flash);
});

// glm-766-2: a store/consent barrier (a clear that adopts another epoch or generation) makes the page forget what was
// acknowledged before it; a session-only clear keeps it.
test('G3-56 an epoch change forgets the acknowledged cautions, so the old store never comes back',async({page})=>{
 const {data,windows}=zeroData();windows[0].remainingPercent=0;
 const {send,receive,lamp}=await open(page,data);await expect(lamp).toHaveClass(flash);await pressed(page,lamp);
 const before=(await posted(page)).length;expect(before).toBe(1);
 const next={storeEpoch:'epoch-y',generation:'42'};
 expect(await receive(send('clear',{...next,viewRevision:'4'}))).toBe(true);
 expect(await receive(send('display',{...next,viewRevision:'4',data}))).toBe(true);
 // The same caution in the new store is new again, and pressing reports only what was pressed after the barrier.
 await expect(lamp).toHaveClass(flash);await pressed(page,lamp);// D667: a blink alone reports nothing; the read does
 for(const w of windows)w.remainingPercent=75;expect(await receive(send('display',{...next,viewRevision:'4',data}))).toBe(true);
 await expect(lamp).not.toHaveClass(/\blit\b/);
 // Reports after the barrier: the new blink (one id), then the clear (empty). Nothing from the old store.
 const after=(await posted(page)).slice(before);expect(after.length).toBeGreaterThan(0);expect(after[0]).toHaveLength(1);expect(after.at(-1)).toEqual([]);
});

test('G3-56 a generation change alone also forgets them',async({page})=>{
 const {data,windows}=zeroData();windows[0].remainingPercent=0;
 const {send,receive,lamp}=await open(page,data);await pressed(page,lamp);
 expect(await receive(send('clear',{generation:'42',viewRevision:'4'}))).toBe(true);
 expect(await receive(send('display',{generation:'42',viewRevision:'4',data}))).toBe(true);
 await expect(lamp).toHaveClass(flash);
});

test('G3-56 a clear that only changes the session keeps the acknowledged cautions',async({page})=>{
 const {data,windows}=zeroData();windows[0].remainingPercent=0;
 const {send,receive,lamp}=await open(page,data);await expect(lamp).toHaveClass(flash);await pressed(page,lamp);
 const sid='11111111-1111-4111-8111-111111111111';
 expect(await receive(send('clear',{sessionId:sid,viewRevision:'4'}))).toBe(true);
 expect(await receive(send('display',{sessionId:sid,viewRevision:'4',data}))).toBe(true);
 await expect(lamp).not.toHaveClass(/\blit\b/);await expect(lamp).not.toHaveClass(flash);// D667: still read, so dark
});

// glm-766-4: ids are bounded in UTF-8 bytes, like the host.
test('G3-56 an id over 200 UTF-8 bytes is never persisted or accepted',async({page})=>{
 const {data}=zeroData();const {send,receive}=await open(page,data);
 const wide=JSON.stringify(['a'.repeat(16),'窗'.repeat(70),'red']);// 70 UTF-16 units, 210+ bytes
 expect(wide.length).toBeLessThan(200);
 expect(await page.evaluate(ids=>window.modelPlanCockpit.receive(ids),send('load',{appearance,shell,redBelow:25,ackedCautions:[wide]}))).toBe(false);
});

// Review 11-18 (S3): activation must judge cautions at the current time, not at the last render. A caution whose
// reset passed while the page was inactive is gone; nobody saw it, so it must not be marked seen (or blink).
test('G3-135 a caution that expired while the page was inactive is not marked seen on activation',async({page})=>{
 const {data,windows}=zeroData();windows[0].remainingPercent=0;windows[0].validUntil='2026-11-04T17:00:00Z';
 const {send,receive,lamp}=await open(page,data);await expect(lamp).toHaveClass(flash);
 // Fresh page, host remembers nothing: go inactive, show the caution unseen, then let it expire.
 await page.reload();await page.waitForFunction(()=>!!window.modelPlanCockpit);
 expect(await receive(send('load',{appearance,shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:false,occluded:true,key:false}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 await page.evaluate(()=>{window.posted=[];});
 await page.clock.setFixedTime(new Date('2026-11-04T18:00:00Z'));
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 await expect(lamp).not.toHaveClass(flash);
 expect(await posted(page)).toEqual([]);
});
