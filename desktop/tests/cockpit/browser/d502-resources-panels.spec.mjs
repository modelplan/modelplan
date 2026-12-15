// SPDX-License-Identifier: MIT
// D502 (owner 11-30, option A): each Resources panel (CPU, memory, disk, network) reads icon + name (11.5 pt white bold) + reading on line 1,
// detail + peak/average on line 2, with a taller chart; the D413 four-grid and the bottom 10 min | 1 h keys stay. Synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,sample,shell,excludePortholeFlicker} from '../fixture.mjs';
test.beforeEach(async({page})=>excludePortholeFlicker(page));

const GB=1024**3,MIN=60_000,T0=Math.ceil(Date.UTC(2026,10,19,12)/MIN)*MIN;
const reading=(t,o={})=>{const s={t,cpuUser:19,cpuSystem:3,load:2.4,memTotal:32*GB,memApp:9.2*GB,memWired:4.5*GB,memCompressed:1.4*GB,memCached:12.8*GB,memFree:4.1*GB,swapUsed:0,pressure:'normal',diskTotal:494*GB,diskFree:120*GB,netIn:1_200_000,netOut:86_000,...o};
 for(const k of Object.keys(s))if(k.startsWith('mem')||k.startsWith('disk')||k==='swapUsed')s[k]=Math.round(s[k]);return s;};
const ALL_ON={version:1,entries:[{id:'calendar',enabled:true,pinned:false},{id:'resources',enabled:true,pinned:false},{id:'placeholder',enabled:true,pinned:false}],settings:{}};
async function open(page,{locale='zh-CN',counters=false}={}){
 await page.clock.setFixedTime(new Date('2026-11-19T12:00:00Z'));
 await page.addInitScript(counters=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};
  if(!counters)return;window.__calls={raf:0,interval:0,timeout:0};
  const raf=window.requestAnimationFrame.bind(window),si=window.setInterval.bind(window),st=window.setTimeout.bind(window);
  window.requestAnimationFrame=f=>{window.__calls.raf++;return raf(f);};window.setInterval=(f,ms,...a)=>{window.__calls.interval++;return si(f,ms,...a);};window.setTimeout=(f,ms,...a)=>{window.__calls.timeout++;return st(f,ms,...a);};},counters);
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 const data=sample();data.projection.rows=data.projection.rows.slice(0,2);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('plugins',{plugins:ALL_ON}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 const push=(samples,minutes)=>receive(send('pluginData',{id:'resources',data:minutes?{samples,minutes}:{samples}}));
 // A placed plugin opens from its key; one without a column (no free slot) from the host, as the widget card does.
 const show=async id=>{const key=page.locator(`.eng-keys .pl-key[data-plugin="${id}"]`);if(await key.count())await key.click();else expect(await receive(send('pluginScreen',{id}))).toBe(true);};
 return {send,receive,push,show};
}
const keyWidths=page=>page.evaluate(()=>[...document.querySelectorAll('[data-role=screen] .mfd-pk > .pk, [data-role=screen] .mfd-pk > .pk-seg')].filter(e=>!e.hidden&&e.getClientRects().length).map(e=>Math.round(e.getBoundingClientRect().width*100)/100));
const seg=page=>page.locator('[data-role=screen] .mfd-pk .pk-seg');


test('D502 each panel: icon, name 11.5 bold white and the reading share a line; detail and peak/average the next; the chart is taller',async({page})=>{
 await page.setViewportSize({width:636,height:951});
 const {push,show}=await open(page,{locale:'zh-CN'});
 const samples=Array.from({length:30},(_,i)=>reading(T0+i*5000,{cpuUser:15+(i%7)*3,netIn:40_000+(i%5)*9000}));
 expect(await push(samples)).toBe(true);await show('resources');
 const grid=page.locator('.mfd-screen .pl-screen[data-plugin="resources"] .pl-grid');await expect(grid).toBeVisible();
 await expect(grid.locator('[data-card]')).toHaveCount(4);
 const rows=await grid.evaluate(svg=>[...svg.querySelectorAll('[data-card]')].map(c=>{const r=s=>c.querySelector(s).getBoundingClientRect(),b=[...c.querySelectorAll('[data-bearing]')][0].getBoundingClientRect();
  const name=c.querySelector('[data-name]');return {card:c.dataset.card,size:getComputedStyle(name).fontSize,weight:getComputedStyle(name).fontWeight,fill:name.getAttribute('fill'),
   icon:r('[data-icon]').width>5,line1:Math.abs(r('[data-name]').top+r('[data-name]').height/2-(r('[data-value]').top+r('[data-value]').height/2))<8,
   line2:Math.abs(r('[data-detail]').bottom-r('[data-pv]').bottom)<3&&r('[data-detail]').top>r('[data-name]').bottom-3,chart:b.height,below:b.top>=r('[data-detail]').bottom-1};}));
 for(const r of rows){expect(r.icon,r.card).toBe(true);expect(r.size,r.card).not.toBe('');expect(r.fill).toBe('#ffffff');expect(Number(r.weight)).toBeGreaterThanOrEqual(700);expect(r.line1,r.card).toBe(true);expect(r.line2,r.card).toBe(true);expect(r.below,r.card).toBe(true);expect(r.chart,r.card).toBeGreaterThan(30);}
 await expect(page.locator('[data-role=screen] .mfd-pk .pk-seg')).toBeVisible();
 await page.locator('.mfd-screen').screenshot({path:process.env.D502_SHOT??test.info().outputPath('d502-resources.png')});
});
