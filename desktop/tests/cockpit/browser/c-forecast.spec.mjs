// SPDX-License-Identifier: MIT
// Forecast consumer (owner D38, CKP-STRIP-05) on the built page through its normal bridge, with synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

const NOW=Date.parse('2026-11-04T12:00:00Z'),iso=minutes=>new Date(NOW+minutes*60000).toISOString();
async function open(page,data,locale='en') {
 await page.addInitScript(()=>{window.posted=[];window.webkit={messageHandlers:{cockpit:{postMessage(m){window.posted.push(m);}}}};});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive};
}
const lastDeadline=page=>page.evaluate(()=>window.posted.map(m=>typeof m==='string'?JSON.parse(m):m).filter(m=>m.type==='nextDeadline').at(-1)?.deadlineUnixMs);
// One member at 60% left with a reset in 5 h; every other window is left comfortably above the line.
function fixture(forecast={}) {
 const data=visualFixture().data,row=data.projection.rows[0],account=row.accounts[0],w=account.windows[0];
 for(const r of data.projection.rows)for(const a of r.accounts)for(const x of a.windows)if(x.remainingPercent!==null)x.remainingPercent=90;
 w.remainingPercent=60;w.resetsAt=iso(300);
 data.details.forecasts=[{source:row.id,subscriptionRef:account.subscriptionRef,windowId:w.id,runsOutAt:iso(40),pace:'tight',basis:'recent-rate',observedAt:iso(-2),...forecast}];
 return {data,row,account,w};
}
const lamp=page=>page.locator('[data-role=alert-control]');

test('D38 a forecast run-out lights the amber lamp and the shared run-out sentence (ALR-50)',async({page})=>{
 const {data,row,w}=fixture();
 await open(page,data);
 await expect(lamp(page)).toHaveClass(/\bamber\b/);await expect(lamp(page)).not.toHaveClass(/\bred\b/);
 await lamp(page).click();
 await expect(page.getByText(`${row.name.en} ${w.label.en} 60% · est. out in 40m · resets in 5h00`)).toBeVisible();
});

// D519, re-graded by D667: in the alert list only the run-out segment has a colour, amber; the reset segment is neutral.
test('D667 the alert list paints the run-out segment amber, the reset segment neutral, and the lamp stays amber',async({page})=>{
 const {data}=fixture();
 await open(page,data);
 await expect(lamp(page)).toHaveClass(/\bamber\b/);
 await lamp(page).click();
 const out=page.locator('.mfd-alerts .al-out').first(),reset=page.locator('.mfd-alerts .al-reset').first();
 await expect(out).toHaveText('est. out in 40m');await expect(out).toHaveCSS('color','rgb(234, 193, 123)');
 await expect(reset).toHaveText('resets in 5h00');
 const [muted,ink]=await reset.evaluate(e=>{const p=document.createElement('i');p.style.color='var(--lcd-muted)';e.parentElement.append(p);const r=[getComputedStyle(e).color,getComputedStyle(p).color];p.remove();return r;});
 expect(muted,'the reset segment stays neutral').toBe(ink);
 await expect(lamp(page)).toHaveClass(/\bamber\b/);
});

test('D38 the Chinese row reads 预计 40m 后用完 (D474 §3.2) and uses the same rule (ALR-50)',async({page})=>{
 const {data,row,w}=fixture();
 await open(page,data,'zh-CN');
 await expect(lamp(page)).toHaveClass(/\bamber\b/);
 await lamp(page).click();
 await expect(page.getByText(`${row.name.zh} ${w.label.zh} 60% · 预计 40m 后用完 · 5h00 后重置`)).toBeVisible();
});

test('D38 the engine cell and the Subscription page name the run-out',async({page})=>{
 await open(page,fixture().data);
 // D474: line 2 of the cell carries the estimate (wide "est. out in 40m", narrow "out 40m").
 await expect(page.locator('.qcell .ql2').filter({hasText:/^(est\. out in |out )40m$/}).first()).toBeVisible();
 await page.keyboard.press('Alt+1');
 await page.getByRole('button',{name:'Plans',exact:true}).click();
 await expect(page.locator('.sp-w em.warn').first()).toHaveText('est. out in 40m');// D667: amber
});

for(const [name,forecast] of [['no run-out in the forecast',{runsOutAt:null,basis:'none',pace:'on_track'}],['a run-out already passed',{runsOutAt:iso(-1)}],['a run-out after the reset',{runsOutAt:iso(301)}]])
 test(`D38 ${name} creates no amber`,async({page})=>{
  await open(page,fixture(forecast).data);
  await expect(lamp(page)).not.toHaveClass(/\bamber\b/);
  await expect(page.locator('.qcell .ql2.warn, .qcell .ql2.crit')).toHaveCount(0);
 });

test('D38 an older engine without forecasts creates no amber',async({page})=>{
 const {data}=fixture();delete data.details.forecasts;
 await open(page,data);
 await expect(lamp(page)).not.toHaveClass(/\bamber\b/);
});

test('D667 at or below the red line the lamp is still the amber lamp; the cell that runs out is the red one',async({page})=>{
 const {data,w}=fixture();w.remainingPercent=20;
 await open(page,data);
 await expect(lamp(page)).toHaveClass(/\bamber\b/);await expect(lamp(page)).not.toHaveClass(/\bred\b/);await expect(page.locator('.qcell.lv-low')).toHaveCount(1);
});

test('D38 a retained reading never forecasts',async({page})=>{
 const {data,account}=fixture();account.valueState='retained';
 await open(page,data);
 await expect(lamp(page)).not.toHaveClass(/\bamber\b/);
});

// macrev2-631-1: a passed run-out needs a repaint at that moment, not at the next reading.
test('D38 the page asks for a tick at the run-out, and the amber clears there with no new reading',async({page})=>{
 const {data,w}=fixture({runsOutAt:iso(20)});w.validUntil=iso(60);
 // D277: a listed session adds a minute tick for the strip's elapsed time; this check is about the run-out alone.
 data.details.sessions=[];
 const {send,receive}=await open(page,data);
 await expect(lamp(page)).toHaveClass(/\bamber\b/);
 expect(await lastDeadline(page)).toBe(String(NOW+20*60000));
 await page.clock.setFixedTime(new Date(NOW+20*60000));
 expect(await receive(send('tick',{nowUnixMs:String(NOW+20*60000),reason:'deadline'}))).toBe(true);
 await expect(lamp(page)).not.toHaveClass(/\bamber\b/);
 await expect(page.locator('.qcell .ql2.warn, .qcell .ql2.crit')).toHaveCount(0);
 expect(Number(await lastDeadline(page))).toBeGreaterThan(NOW+20*60000);
});
