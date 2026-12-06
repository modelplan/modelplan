// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';
import {decodeRgba} from '../png-alpha.mjs';

// b8-owner-39/40/41 (owner 2026-12-01, S3 groove seam): the header plate art paints a deep groove at header y 31-32.3, a bevel pair
// above it and white bars in its lower lip. The plate now stops at y 27, the face band of the same art continues to y 33 and a
// single 2 pt groove closes the plate at y 33-35. The keys moved up 1 pt (a whole device pixel at 2x and 3x) so the gaps above
// the keys and below them to the groove are equal. Nothing changes size: the cockpit stays 905 pt and the header 26 pt.
const COCKPIT_H=905,HEAD_H=26;
async function open(page,{theme,profile,lit}){
 await page.setViewportSize({width:636,height:951});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,theme,reduceMotion:true},shell:{...shell,profile}}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:visualFixture().data}))).toBe(true);
 if(lit)await page.evaluate(()=>document.querySelector('.ck-head .caution').classList.add('lit','red'));
 await page.waitForTimeout(300);
}
const lum=(row,x)=>{const i=x*4;return (row[i]+row[i+1]+row[i+2])/3;};
const shot=async page=>decodeRgba(await page.screenshot({omitBackground:true}));

for(const dsf of [2,3])for(const theme of ['night','day'])for(const profile of ['open','closed'])
test.describe(`${theme} ${profile} @${dsf}x`,()=>{
 test.use({deviceScaleFactor:dsf});
 test('no line in the plate band, one 2 pt groove at the plate bottom, equal gaps, unchanged heights',async({page})=>{
  await open(page,{theme,profile});
  const head=await page.locator('.ck-head').boundingBox(),cockpit=await page.locator('#cockpit').boundingBox();
  expect(head.height).toBe(HEAD_H);
  if(profile==='open')expect(cockpit.height).toBe(COCKPIT_H);
  const img=await shot(page);
  // Columns with no control or glow: the wordmark gap, the gap before the date keys and the right margin (header x + 24 = page x).
  for(const hx of [172,346,584]){
   const x=Math.round((head.x+hx)*dsf),y=pt=>Math.round((head.y+pt)*dsf);
   // Face band: no bevel or groove ripple between y 22 and 32.9 (the art's own face moves by 1-3 levels per row).
   let worst=0;for(let r=y(22);r<y(32.9)-1;r++)worst=Math.max(worst,Math.abs(lum(img.rows[r+1],x)-lum(img.rows[r],x)));
   expect(worst,`largest row step in the plate band at header x ${hx}`).toBeLessThanOrEqual(6);
   // The groove: 2 pt of one flat tone, different from the face above it.
   const g0=lum(img.rows[y(33.1)],x),g1=lum(img.rows[y(34.9)-1],x),face=lum(img.rows[y(32.5)],x);
   expect(Math.abs(g0-g1)).toBeLessThanOrEqual(1);expect(Math.abs(g0-face)).toBeGreaterThan(8);
   if(theme==='night')expect(g0).toBeLessThanOrEqual(6);
   expect(g0,'the groove is recessed: darker than the face in both themes').toBeLessThan(face-8);
  }
  // Gaps (night, open or closed): plate top rim to the settings key's top edge = settings key's bottom edge to the groove.
  const key=await page.locator('[data-settings]').boundingBox();
  if(dsf===2||profile==='open')expect(key.y*dsf,'the key sits on a whole device pixel').toBeCloseTo(Math.round(key.y*dsf),6);
  if(theme==='night'){
   const x=Math.round((key.x+key.width/2)*dsf);let rim=-1,groove=-1;
   const y0=Math.round((head.y-10)*dsf);
   // open: the plate's bright top rim.
   if(profile==='open'){for(let r=y0;r<y0+10*dsf;r++)if(lum(img.rows[r],x)>90){rim=r;break;}}
   // closed: main's closed cap (efb7f5dde, 6c9af5193) now runs on into the plate with no lighter row, so the plate top is the geometry the CSS comment states, the cap's bottom edge at header y -8.
   else rim=Math.round((head.y-8)*dsf);
   for(let r=Math.round((head.y+29)*dsf);r<Math.round((head.y+36)*dsf);r++)if(lum(img.rows[r],x)<=6){groove=r;break;}
   const top=key.y-rim/dsf,bottom=groove/dsf-(key.y+key.height);
   expect(rim,'plate rim found').toBeGreaterThan(0);expect(groove,'groove found').toBeGreaterThan(0);
   console.log(`GAPS ${profile} ${dsf}x top ${top.toFixed(3)} bottom ${bottom.toFixed(3)}`);
   expect(Math.abs(top-bottom),'gap above vs below the keys (pt)').toBeLessThanOrEqual(0.15);
  }
 });
 test('the ALERT glow is not cut by its clip on any side',async({page})=>{
  await open(page,{theme,profile,lit:true});
  const lamp=await page.locator('.ck-head .caution').boundingBox(),head=await page.locator('.ck-head').boundingBox();
  const img=await shot(page);
  const step=(ax,ay,bx,by)=>{const a=img.rows[ay],b=img.rows[bx===undefined?ay:by];const ia=ax*4,ib=(bx===undefined?ax:bx)*4;return Math.max(...[0,1,2].map(c=>Math.abs(a[ia+c]-img.rows[by===undefined?ay:by][ib+c])));};
  const midY=Math.round((lamp.y+lamp.height/2)*dsf),midX=Math.round((lamp.x+lamp.width/2)*dsf);
  const L=Math.round((lamp.x-24)*dsf),R=Math.round((lamp.x+lamp.width+14)*dsf),B=0;
  // A pixel step across each clip edge is what a cut glow looks like; a faded glow has none.
  expect(step(L-1,midY,L+1,midY),'left edge').toBeLessThanOrEqual(4);
  // The right side stops 10 pt short of the glow's own end so it does not run onto the porthole switch: a faint, intended step.
  expect(step(R-1,midY,R+1,midY),'right edge').toBeLessThanOrEqual(12);
  // Over the groove and below the plate the glow carries on (the old clip cut it flat at y 35).
  const red=pt=>{const r=img.rows[Math.round(pt*dsf)],i=midX*4;return r[i]-r[i+2];};
  console.log('RED '+[34,36,37].map(p=>red(head.y+p)).join(','));
  expect(red(head.y+36.5),'glow below the plate').toBeGreaterThan(6);
  const clip=await page.locator('.ck-head .ck-lamp').evaluate(e=>getComputedStyle(e).clipPath);
  expect(clip.replace(/\s+/g,'')).toBe('inset(-6px-14px-18px-24px)');
 });
});

test.describe('left end of the deck ledge (D434)',()=>{
 test.use({deviceScaleFactor:2});
 test('the fader column carries the mirrored frame edge, like the big screen on the right',async({page})=>{
  await open(page,{theme:'night',profile:'open'});
  const r=await page.evaluate(()=>{const d=document.querySelector('.ck-deck').getBoundingClientRect(),s=getComputedStyle(document.querySelector('.dk-fad .fd-scale'),'::after'),m=getComputedStyle(document.querySelector('.ck-deck'),'::after');return {deck:d.left,w:s.width,left:s.left,radius:s.borderTopLeftRadius,bg:s.backgroundColor,right:m.backgroundColor,content:s.content};});
  expect(r.content).toBe('""');expect(r.radius).toBe('5px');expect(r.bg).toBe(r.right);expect(r.w).toBe('6px');expect(r.left).toBe('-6px');
 });
});
