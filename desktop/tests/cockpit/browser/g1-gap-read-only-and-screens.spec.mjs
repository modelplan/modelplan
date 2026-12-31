// SPDX-License-Identifier: MIT
// v1 gate G1, batch 4: requirement IDs that had no test on main (CKP-SHELL-21, CKP-MFD-25, CKP-ENT-02, THM-2.4-04,
// THM-10-02, COL-2.1-15). The built page through its normal bridge, synthetic data only. Nothing here adds a
// test hook to the product: traps are installed on the page's own globals before it loads, and every reading is
// taken from computed style or from the messages the page posts to the native bridge.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

const model=(id,developerId)=>({id,name:'Synthetic '+id,developerId,recommended:'medium',efforts:[{effort:'low',label:'Low',star:false,ability:30,cost:1,time:null},{effort:'medium',label:'Med',star:true,ability:40,cost:2,time:null}]});
// One normal-entry client with published models and a live session.
function fixture(vendors){
 const data=visualFixture().data;
 if(vendors)data.projection.rows.forEach((row,i)=>{row.vendorKey=vendors[i]??null;});
 const publication=[model('used','openai'),model('lineup-1','openai'),model('lineup-2','anthropic')];
 data.details.publication={contractVersion:1,publicationId:'0123456789abcdef01234567',publishedAt:'2026-10-24T12:00:00Z',source:'client',truncated:true,models:publication};
 data.details.publishedModels=publication;
 data.details.sessions=[{sessionRef:'00000000000000a1',source:'codex',subscriptionRef:null,model:'used',effort:'medium',projectLabel:null,lastObservedAt:new Date().toISOString(),state:'running',rate:null}];
 return data;
}
// The page loads with the native bridge stubbed by a recorder, and with every way of leaving the page trapped.
async function open(page,{data=fixture(),theme='night',tier='tall',height=890}={}){
 await page.setViewportSize({width:636,height});
 await page.addInitScript(()=>{
  const log={posts:[],net:[],gl:[]};Object.defineProperty(window,'__probe',{value:log});
  window.webkit={messageHandlers:{cockpit:{postMessage(m){log.posts.push(String(m));}}}};
  const trap=(owner,name)=>{if(!owner||!(name in owner))return;const own=owner[name];owner[name]=function(...a){log.net.push(name+' '+String(a[0]));return own.apply(this,a);};};
  trap(window,'fetch');trap(XMLHttpRequest.prototype,'open');trap(navigator,'sendBeacon');
  for(const name of ['WebSocket','EventSource']){const Own=window[name];if(Own)window[name]=function(...a){log.net.push(name+' '+String(a[0]));return new Own(...a);};}
  const context=HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext=function(kind,...rest){if(/webgl|webgpu|bitmaprenderer/i.test(String(kind)))log.gl.push(String(kind));return context.call(this,kind,...rest);};
  if(window.OffscreenCanvas){const off=OffscreenCanvas.prototype.getContext;OffscreenCanvas.prototype.getContext=function(kind,...rest){if(/webgl|webgpu/i.test(String(kind)))log.gl.push('offscreen '+String(kind));return off.call(this,kind,...rest);};}
 });
 await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,theme},shell:{...shell,tier},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive};
}
const probe=page=>page.evaluate(()=>({posts:[...window.__probe.posts].map(p=>JSON.parse(p)),net:[...window.__probe.net],gl:[...window.__probe.gl]}));

// CKP-SHELL-21: every try control is read-only and local. Pressing them sends nothing but the bridge's own
// message types, makes no request, and never carries a model, effort, credential or path to native.
test('CKP-SHELL-21 every try control stays local: zero requests and only whitelisted bridge messages',async({page})=>{
 const requests=[];page.on('request',r=>requests.push(r.url()));
 await open(page);await page.waitForLoadState('networkidle');
 const loaded=requests.length,before=(await probe(page)).posts.length;
 // Block everything that is not the page itself from now on: a try control that reached for the network would fail loudly.
 await page.route('**/*',route=>route.abort());
 await page.locator('[data-role=te-page-key]').last().click();
 const keys=page.locator('[data-role=te-model-key]:enabled');
 expect(await keys.count()).toBeGreaterThan(0);
 for(const key of await keys.all())await key.click();
 for(const key of await page.locator('[data-role=te-page-key]').all())await key.click();
 const after=await probe(page);
 expect(requests.length,'requests after load').toBe(loaded);
 expect(after.net,'fetch/XHR/beacon/WebSocket/EventSource calls').toEqual([]);
 const types=new Set(after.posts.map(m=>m.type));
 for(const type of types)expect(['ready','rendered','nextDeadline','cleared','action'],`bridge message ${type}`).toContain(type);
 const sent=after.posts.slice(before).filter(m=>m.type==='action');
 // TE sends no effort or model mutation. Its own controls can move the local tape or the effort detent.
 for(const m of sent)expect(['deckDetent','deckTape','rangeSelect']).toContain(m.action);
 for(const m of after.posts)expect(JSON.stringify(m),'no model, effort, credential or path leaves the page').not.toMatch(/"(model|effort|setModel|setEffort|token|credential|password|apiKey|path|file)"\s*:/i);
});

// CKP-MFD-25: the Models page chart fits inside the TE screen.
const NOW=new Date(2026,10,4,12).getTime();
const localDay=back=>{const d=new Date(2026,10,4-back);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const sums=out=>({inputTokens:null,outputTokens:out,cacheReadTokens:null,cacheWriteTokens:null,cacheHitRatio:null,generationTps:null,observedRequests:1,eligibleRequests:1});
const ranking={measure:'observed-output-tokens',attribution:'unattributed',recent7d:{entities:0,totalObservedOutputTokens:0,top:[]},recent30d:{entities:0,totalObservedOutputTokens:0,top:[]}};
function withHistory(){
 const data=fixture(),ref=data.projection.rows[0].accounts[0].subscriptionRef;
 data.history={version:1,sources:['local-history'],coverage:'local-history',recordingSince:null,dailyFrom:localDay(39),
  subscriptions:[{subscriptionRef:ref,sources:[{source:'codex',bindingBasis:'source-wide-current-binding',recent7d:sums(1),recent30d:sums(1)}]}],
  models:ranking,tools:ranking,daily:[[0,200],[1,1000],[3,4000],[5,9000],[8,20000],[39,1500]].map(([back,n])=>({at:localDay(back),source:'codex',origin:'live',observedOutputTokens:n})),hourly:[{at:new Date(2026,10,4,9).toISOString(),source:'codex',origin:'live',observedOutputTokens:500}],projects:{recent7d:[],recent30d:[]},cycles:[]};
 return data;
}
for(const [tier,height] of [['tall',890]]){
 test(`CKP-MFD-25 a click inside a page reaches its module and the charts take the measured screen at ${tier}`,async({page})=>{
  await page.clock.setFixedTime(new Date(NOW));
  await open(page,{data:withHistory(),tier,height});
  await page.locator('[data-role=te-page-key]').last().click();
  const screen=page.locator('[data-role=te-screen]');
  const chart=screen.locator('svg:visible').first();
  await expect(chart).toBeVisible();
  const box=await chart.boundingBox(),area=await screen.boundingBox();
  expect(box.width).toBeLessThanOrEqual(area.width);
  expect(box.height).toBeLessThanOrEqual(area.height);
 });
}

// CKP-ENT-02 opening and context checks run in te-g1-page.spec.mjs.
// Colour maths on computed paint (THM-2.4-04, THM-10-02). Computed colours come back as rgb()/rgba()/color(srgb).
const channel=v=>{v/=255;return v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4;};
const luminance=([r,g,b])=>0.2126*channel(r)+0.7152*channel(g)+0.0722*channel(b);
const contrast=(a,b)=>{const [hi,lo]=[luminance(a),luminance(b)].sort((x,y)=>y-x);return (hi+0.05)/(lo+0.05);};
// The colours a surface paints: every colour stop of its gradient and its solid fill.
const surfaceColours=(page,selector)=>page.locator(selector).first().evaluate(e=>{
 const canvas=document.createElement('canvas').getContext('2d',{willReadFrequently:true});canvas.canvas.width=canvas.canvas.height=1;
 const rgb=value=>{canvas.clearRect(0,0,1,1);canvas.fillStyle='#000';canvas.fillStyle=value;canvas.fillRect(0,0,1,1);return [...canvas.getImageData(0,0,1,1).data];};
 const s=getComputedStyle(e),found=[];
 if(s.backgroundColor&&rgb(s.backgroundColor)[3]>200)found.push(rgb(s.backgroundColor).slice(0,3));
 for(const stop of s.backgroundImage.match(/rgba?\([^)]*\)/g)??[]){const c=rgb(stop);if(c[3]>200)found.push(c.slice(0,3));}
 return found;
});
const inkOf=(page,selector)=>page.locator(selector).first().evaluate(e=>{
 const canvas=document.createElement('canvas').getContext('2d',{willReadFrequently:true});canvas.canvas.width=canvas.canvas.height=1;
 canvas.fillStyle=getComputedStyle(e).color;canvas.fillRect(0,0,1,1);return [...canvas.getImageData(0,0,1,1).data].slice(0,3);
});

// THM-2.4-04: LCD windows stay dark in the day theme, while the metal around them goes light.
for(const theme of ['night','day'])test(`THM-2.4-04 the LCD windows stay dark in the ${theme} theme`,async({page})=>{
 await open(page,{theme});
 for(const selector of ['.te-top','.te-lower']){
  const colours=await surfaceColours(page,selector);expect(colours.length,selector+' paints something').toBeGreaterThan(0);
  for(const colour of colours)expect(luminance(colour),`${selector} ${colour} is dark in ${theme}`).toBeLessThan(0.05);
 }
});

// THM-10-02: active text has sufficient contrast against the key and LCD surfaces.
for(const theme of ['night','day'])test(`THM-10-02 subscription and LCD text contrast in ${theme}`,async({page})=>{
 const data=visualFixture().data;data.details={...data.details,sessions:[],resetEvents:[]};
 [75,40,20,75].forEach((value,i)=>{for(const w of data.projection.rows[i].accounts[0].windows)w.remainingPercent=value;});
 // D474 decision 2 (C9): a bar is amber only when its estimate runs out before the reset, so the 40 % reading gets one.
 {const now=Date.now(),iso=m=>new Date(now+m*60000).toISOString(),row=data.projection.rows[1],a=row.accounts[0];
  Object.assign(a.windows[0],{current:true,validUntil:iso(600),resetsAt:iso(300)});
  data.details.forecasts=[{source:row.id,subscriptionRef:a.subscriptionRef,windowId:a.windows[0].id,runsOutAt:iso(40),pace:'tight',basis:'recent-rate',observedAt:iso(-2)}];}
 for(const [i,group] of data.subscriptions.entries())group.accounts[0].account.windows=structuredClone(data.projection.rows[i].accounts[0].windows);
 await open(page,{data,theme});
 for(const [text,surface] of [['.te-sub b','.te-sub'],['.te-screen-title','.te-top']]){
  const ink=await inkOf(page,text),behind=await surfaceColours(page,surface);expect(behind.length).toBeGreaterThan(0);
  for(const colour of behind)expect(contrast(ink,colour),`${text} on ${surface} ${theme}`).toBeGreaterThanOrEqual(4.5);
 }
});

// TE carries the maker identity on the key as a monochrome mark.
test('COL-2.1-15 Cursor, Copilot and OpenCode keys show their own marks',async({page})=>{
 await open(page,{data:fixture(['cursor','copilot','opencode','glm'])});
 const marks=page.locator('.te-sub .te-vendor > img');
 await expect(marks.nth(0)).toHaveAttribute('src',/cursor.svg$/);
 await expect(marks.nth(1)).toHaveAttribute('src',/copilot.svg$/);
 await expect(marks.nth(2)).toHaveAttribute('src',/opencode.svg$/);
});
