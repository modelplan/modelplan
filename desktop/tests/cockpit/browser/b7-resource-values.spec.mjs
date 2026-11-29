// SPDX-License-Identifier: MIT
// b7-owner-2 (owner 11-28): the resource card's CPU, memory and disk values were far too small to read; D465 says the five
// rows share the remaining height. Built page through its normal bridge, synthetic readings: at the default cockpit size every
// value is >= 16 px, nothing is clipped or overlapping, and the rows reach the bottom of the card.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,sample,shell,excludePortholeFlicker} from '../fixture.mjs';
test.beforeEach(async({page})=>excludePortholeFlicker(page));
const GB=1024**3,T0=Date.UTC(2026,10,19,12);
const reading=(t,o={})=>{const s={t,cpuUser:30,cpuSystem:5,load:2.4,memTotal:32*GB,memApp:27*GB,memWired:3*GB,memCompressed:1.4*GB,memCached:2*GB,memFree:1*GB,swapUsed:0.8*GB,pressure:'warn',diskTotal:494*GB,diskFree:72*GB,netIn:139_000,netOut:41_000,...o};
 for(const k of Object.keys(s))if(k.startsWith('mem')||k.startsWith('disk')||k==='swapUsed')s[k]=Math.round(s[k]);return s;};

for(const locale of ['en','zh-CN'])test(`b7-owner-2 resource values are readable at the default size and nothing is clipped (${locale})`,async({page})=>{
 await page.clock.setFixedTime(new Date('2026-11-19T12:00:00Z'));
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('plugins',{plugins:{version:1,entries:[{id:'calendar',enabled:false,pinned:false}],settings:{}}}))).toBe(true);
 const data=sample();data.projection.rows=data.projection.rows.slice(0,2);
 expect(await receive(send('display',{data}))).toBe(true);
 const samples=[0,1,2,3,4].map(i=>reading(T0+i*5000,{cpuUser:30+i*2,memApp:(26+i*0.2)*GB,diskFree:(72-i*0.1)*GB}));
 expect(await receive(send('pluginData',{id:'resources',data:{samples}}))).toBe(true);
 const col=page.locator('.eng-cols .pl-col[data-plugin="resources"]');
 await expect(col.locator('.pl-radar')).toHaveCount(1);await page.waitForTimeout(250);
 const m=await page.evaluate(()=>{
  const c=document.querySelector('.pl-col[data-plugin="resources"]'),area=c.querySelector('.pl-draw').getBoundingClientRect();
  const texts=[...c.querySelectorAll('.pl-radar text')].map(t=>({t:t.textContent,r:t.getBoundingClientRect()}));
  const nums=['cpu','memory','disk'].map(a=>{const n=c.querySelector(`[data-row="${a}"] [data-num]`);return {a,px:n.getBoundingClientRect().height,fs:parseFloat(n.getAttribute('font-size'))};});
  const overlaps=[];for(let i=0;i<texts.length;i++)for(let j=i+1;j<texts.length;j++){const a=texts[i].r,b=texts[j].r;
   if(a.left<b.right-.5&&b.left<a.right-.5&&a.top+a.height*.16<b.bottom-b.height*.16-.5&&b.top+b.height*.16<a.bottom-a.height*.16-.5)overlaps.push(texts[i].t+' / '+texts[j].t);}
  const last=c.querySelector('[data-row="pressure"]').getBoundingClientRect();
  return {nums,overlaps,outside:texts.filter(x=>x.r.left<area.left-.5||x.r.right>area.right+.5||x.r.top<area.top-.5||x.r.bottom>area.bottom+.5).map(x=>x.t),gap:area.bottom-last.bottom,height:area.height,w:area.width};
 });
 for(const n of m.nums)expect(n.fs,`${n.a} value font (${m.height.toFixed(0)} px tall card)`).toBeGreaterThanOrEqual(16);
 expect(m.outside,'every text inside the card').toEqual([]);
 expect(m.overlaps,'no text runs into another').toEqual([]);
 expect(m.gap,'the rows reach the bottom of the card, no dead space').toBeLessThanOrEqual(m.height*0.2);
});
