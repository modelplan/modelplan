// SPDX-License-Identifier: MIT
// b11-owner-14: the 24 h strip puts every mark (peak, reset, run-out) on one axis that starts at "now" at the top, so a peak that
// is live now starts at the strip's top edge. The strip has no now line; a white notch is a reset, never "now".
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

async function strip(page,spec) {
 const {data}=visualFixture();
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 await receive(send('load',{appearance:{...appearance,locale:'zh-CN'},shell,redBelow:25}));
 await receive(send('visibility',{visible:true,occluded:false,key:true}));
 await receive(send('display',{data}));
 return page.evaluate(async spec=>{
  const {paintStrip}=await import('/src/calendar-page.js');
  const H=3600e3,d=new Date();d.setHours(spec.hour,spec.minute,0,0);const now=d.getTime(),day=new Date(now);day.setHours(0,0,0,0);
  const items=[];for(let k=-1;k<3;k++){const s=day.getTime()+k*24*H+14*H;items.push({kind:'peak',sub:0,at:s,end:s+4*H,allDay:false,projected:false,tentative:false});}
  items.push({kind:'reset5h',sub:0,at:now+205*60e3,end:null,allDay:false,projected:false});
  const model={now,subs:[{key:'z',name:{en:'ZCode',zh:'ZCode'},colour:'#4fd1b8',rules:true}],items};
  const col=document.querySelector('.ec');const hit=paintStrip(col,model,0,'zh-CN');
  const bar=hit.querySelector('.ec-strip-bar').getBoundingClientRect();
  const box=e=>{const r=e.getBoundingClientRect();return {top:(r.top-bar.top)/bar.height,bottom:(r.bottom-bar.top)/bar.height};};
  return {inPeak:hit.classList.contains('in-peak'),peaks:[...hit.querySelectorAll('.st-peak')].map(box),resets:[...hit.querySelectorAll('.st-reset')].map(box)};
 },spec);
}
test('D474 a peak that is live now starts at the strip top and ends at its real end; a reset sits where its time says',async({page})=>{
 const r=await strip(page,{hour:16,minute:6});
 expect(r.peaks.length).toBe(2);
 const live=r.peaks[0];
 expect(live.top).toBeCloseTo(0,2);
 expect(live.bottom).toBeCloseTo(114/1440,2);        // 16:06 to 18:00
 expect(r.peaks[1].top).toBeCloseTo((21*60+54)/1440,2); // tomorrow 14:00, clipped at 24 h
 expect(r.peaks[1].bottom).toBeCloseTo(1,2);
 expect(r.resets[0].top).toBeCloseTo(205/1440,2);    // between the two peaks, outside both
});
test('D474 in peak now the strip says so: the rail is tinted and the live block is solid',async({page})=>{
 const live=await strip(page,{hour:16,minute:6});expect(live.inPeak).toBe(true);
 const off=await strip(page,{hour:10,minute:0});expect(off.inPeak).toBe(false);
});
