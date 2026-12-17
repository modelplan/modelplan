// SPDX-License-Identifier: MIT
// Fable rules 12-01 (D516, STANDARD 5): no cockpit text under 10 px, and the contrast of the tokens the rules name.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const root=new URL('../../../cockpit/',import.meta.url);
const SHEETS=['web/cockpit.css','prototype/prototype-mfd.css','prototype/prototype-engine.css','prototype/prototype-faders.css','prototype/prototype-rocket.css'];
// Registry-exempt (STANDARD 5.1): number corner badges.
const EXEMPT=[/\.ck-eng \.ek \.ki\{/,/\.dk-aux b\{/];

export function smallText(css){
 const found=[];
 css.split('\n').forEach((line,i)=>{
  if(EXEMPT.some(r=>r.test(line)))return;
  for(const m of line.matchAll(/font(?:-size)?\s*:\s*([^;}]*)/g)){
   const size=m[1].match(/(?<![\w.#-])(\d*\.?\d+)px/);
   if(size&&Number(size[1])<10)found.push(`${i+1}: ${Number(size[1])}px ${line.trim().slice(0,80)}`);
  }
 });
 return found;
}
test('the lint finds a 9px declaration and ignores the exempt badge rules',()=>{
 assert.equal(smallText('.a{font:700 9px/11px x}').length,1);
 assert.equal(smallText('.a{font-size:9.5px}').length,1);
 assert.equal(smallText('.a{font:10px/9px x}').length,0);
 assert.equal(smallText('.ck-eng .ek .ki{font-size:8px;left:3px}').length,0);
});
for(const sheet of SHEETS)test(`${sheet}: no text under 10px`,()=>{
 assert.deepEqual(smallText(readFileSync(new URL(sheet,root),'utf8')),[]);
});

const lum=hex=>{const c=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=.03928?v/12.92:((v+.055)/1.055)**2.4);return .2126*c[0]+.7152*c[1]+.0722*c[2];};
const ratio=(a,b)=>{const [x,y]=[lum(a),lum(b)].sort((p,q)=>q-p);return (x+.05)/(y+.05);};
const theme=readFileSync(new URL('prototype/prototype-theme.css',root),'utf8');
const tokensCss=readFileSync(new URL('prototype/prototype-tokens.css',root),'utf8');
const token=name=>(tokensCss+theme).match(new RegExp('--'+name+':(#[0-9a-f]{6})'))?.[1];
test('B1 the option-key text token reads 4.5:1 on both metal keys',()=>{
 for(const key of ['#202124','#2c2e31'])assert.ok(ratio(token('ink-key'),key)>=4.5,key);
 assert.match(readFileSync(new URL('prototype/prototype-mfd.css',root),'utf8'),/\.ok-l b\{[^}]*color:var\(--ink-key\)/);
});
test('B3 the countdown uses ink.2, not the muted label colour',()=>{
 assert.ok(ratio(token('lcd-ink-2'),'#05080f')>=7);
 // the day block must not redefine the LCD ink (the glass stays dark by day)
 assert.ok(!/data-theme="day"\][^}]*--lcd-ink-2/.test(theme));
 assert.match(readFileSync(new URL('web/cockpit.css',root),'utf8'),/\.ck-eng \.qlines \.ql1,\.ck-eng \.qlines \.ql1\.warn,\.ck-eng \.qlines \.ql1\.crit\{color:var\(--lcd-ink-2\)\}/);
});
test('B4 the resource plugin tick labels are at least 3:1 on the plugin glass',()=>{
 const src=readFileSync(new URL('src/resource-plugin.ts',root),'utf8');
 const named=src.match(/TICK=UI_TOKEN\.(\w+)/)?.[1];
 const tick=named?readFileSync(new URL('src/ui-tokens.ts',root),'utf8').match(new RegExp(named+":'(#[0-9a-f]{6})'"))[1]:src.match(/TICK='(#[0-9a-f]{6})'/)[1];
 assert.ok(ratio(tick,'#04070c')>=4.5,tick);
});
