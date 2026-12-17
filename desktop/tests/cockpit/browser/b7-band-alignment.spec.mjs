// SPDX-License-Identifier: MIT
// Build-7 owner reports b7-owner-6 and b7-owner-2: every row of the engine band card lines up with its label in the
// left label column (5h, weekly, extra, today, reserve), also when a cell is empty ("no usage today"), in both languages;
// the reserve line's numbers use value ink and its labels stay quiet. Built page through its normal bridge, synthetic data.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

const NOW=Date.parse('2026-11-18T12:00:00Z'),H=3600000,iso=ms=>new Date(ms).toISOString().replace('.000Z','Z');
function band(){
 const data=visualFixture().data,rows=data.projection.rows;
 data.projection.rows=rows.slice(0,2);data.subscriptions=data.subscriptions.slice(0,2);data.details.subscriptions=data.details.subscriptions.slice(0,2);
 data.details.sessions=[];
 const [a,b]=data.details.subscriptions;
 a.today=[{source:rows[0].id,observedOutputTokens:5.6e6,generationTps:56,bindingBasis:'source-wide-current-binding'}];
 b.today=[];// the second column has no usage today
 for(const s of [a,b]){
  s.credits={balance:1865,observedAt:iso(NOW-180000)};
  s.resetCounts=[{kind:'tokens',count:3,expiresAt:iso(NOW+30*H)}];
  s.resetCards={state:'complete',count:3,truncated:false,sources:[],items:[1,2,3].map(i=>({id:String(i).padStart(64,'0'),expiresAt:iso(NOW+(i===1?30:100)*H)}))};
 }
 return data;
}
async function open(page,locale,data=band()){
 await page.clock.setFixedTime(new Date(NOW));
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell:{...shell,range:'today'},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
}
/** Per column: the vertical centre of each row element against the centre of its label. */
const offsets=page=>page.evaluate(()=>{
 const mid=e=>{const r=e.getBoundingClientRect();return r.top+r.height/2;},out=[];
 // The visible content of a row: the union of its text and meter boxes (the row's own box when it has none).
 const ink=e=>{const g=document.createRange();g.selectNodeContents(e);const rs=[...g.getClientRects()].filter(r=>r.height>0);
  if(!rs.length)return mid(e);const t=Math.min(...rs.map(r=>r.top)),b=Math.max(...rs.map(r=>r.bottom));return (t+b)/2;};
 const labels={};for(const l of document.querySelectorAll('.eng-labels .lb'))labels[[...l.classList].find(c=>/^lb-/.test(c)&&c!=='lb')]=mid(l);
 document.querySelectorAll('[data-role=subscription-column][data-col]').forEach((col,i)=>{
  const rows=[...col.querySelectorAll(':scope > .qcell')].map(c=>['lb-'+c.dataset.row,c]);
  for(const [k,sel] of [['lb-t','.qrow-t'],['lb-r','.qrow-r']]){const e=col.querySelector(':scope > '+sel);if(e)rows.push([k,e]);}
  for(const [k,e] of rows)out.push({col:i,row:k,d:+(mid(e)-labels[k]).toFixed(2),ink:+(ink(e)-labels[k]).toFixed(2),has:k in labels,empty:!!e.querySelector('.qq')||e.classList.contains('none')});
 });
 return {out,labels:Object.keys(labels)};
});
for(const locale of ['en','zh-CN'])test(`b7-owner-6 band rows line up with their labels, empty and filled (${locale})`,async({page})=>{
 await open(page,locale);
 const {out,labels}=await offsets(page);
 expect(labels,'a label for every row').toEqual(expect.arrayContaining(['lb-t','lb-r']));
 expect(out.some(o=>o.row==='lb-t'&&o.empty),'one column has an empty today cell').toBe(true);
 expect(out.filter(o=>o.row==='lb-t').length).toBe(2);expect(out.filter(o=>o.row==='lb-r').length).toBe(2);

 for(const o of out){
  expect(Math.abs(o.d),`col ${o.col} ${o.row}: the row's centre is ${o.d}px off its label`).toBeLessThanOrEqual(1);
  // What the eye sees: the text or meter inside the row, not only its box (a top-aligned "no usage today" misses here).
  expect(Math.abs(o.ink),`col ${o.col} ${o.row}: the row's content is ${o.ink}px off its label`).toBeLessThanOrEqual(1.5);
 }
});
for(const locale of ['en','zh-CN'])test(`b7-owner-6 reserve numbers use value ink, labels stay quiet, the 48 h expiry takes the notice hint ink (${locale})`,async({page})=>{
 await open(page,locale);
 await expect(page.locator('[data-role=subscription-column][data-col] .qrv-c .qrv-n').first(),'the count is marked as a number').toBeVisible();
 const ink=await page.evaluate(()=>{const col=document.querySelector('[data-role=subscription-column][data-col]'),c=e=>getComputedStyle(e).color,
  probe=v=>{const p=document.createElement('i');p.style.color=v;col.append(p);const r=c(p);p.remove();return r;};
  return {value:probe('var(--lcd-ink)'),muted:probe('var(--lcd-muted)'),notice:probe('var(--hint-notice)'),
   cards:c(col.querySelector('.qrv-c b.qrv-n')),points:c(col.querySelector('.qrv-p b.qrv-n')),cardsWord:c(col.querySelector('.qrv-c')),expiry:c(col.querySelector('.qrv-x'))};});
 expect(ink.cards,'reset count number').toBe(ink.value);expect(ink.points,'credits number').toBe(ink.value);
 expect(ink.cardsWord,'the label stays quiet').toBe(ink.muted);expect(ink.expiry,'the expiry rule takes the notice hint').toBe(ink.notice);
});
