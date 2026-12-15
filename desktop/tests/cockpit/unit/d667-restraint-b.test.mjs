// SPDX-License-Identifier: MIT
// D667 (owner 2026-12-09) cockpit restraint pass, part B: flat screens, two corner radii, flat keys, the hover-only display
// bar without a second time range, and a session strip as tall as what runs (the rest goes to the big screen).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const proto=name=>read(`../../../cockpit/prototype/prototype-${name}.css`);
const css=read('../../../cockpit/web/cockpit.css'),r5=proto('cockpit-r5'),theme=proto('theme'),engine=proto('engine'),mfd=proto('mfd'),faders=proto('faders');
const deck=read('../../../cockpit/src/skins/rocket/prototype-deck.ts'),view=read('../../../cockpit/src/skins/rocket/view.ts');
const all=[css,r5,theme,engine,mfd,faders].join('\n');

test('D667 every screen is one flat black glass: no vignette, glare, lip, inner shadow or scan dots',()=>{
 assert.match(theme,/--lcd-glass:#03060a;/,'one flat glass colour');
 assert.match(r5,/--bezel:0 0 #0000;/,'the screen bezel draws nothing');
 for(const sel of ['.eng-lcd::after','.mfd-screen::after','.dk-fad .fd-strip::after','.ck-tape::after','.dk-fad .fd-strip::before'])
  assert.ok(!all.includes(sel+'{content:""'),`no ${sel} glare or eave`);
 assert.match(css,/\.ck-tape\{display:block;padding:3px 12px;background:var\(--lcd-glass\);box-shadow:none\}/,'the session strip has no green tint and no well');
 assert.doesNotMatch(faders,/fd-ch\.sel \.fd-strip\{[^}]*0 0 8px/,'a selected fader card has no glow');
});

test('D667 two corner radii: hardware (keys, frames, tab well, bars) and screen',()=>{
 assert.match(r5,/--r-hw:5px;--bz-r:4px;/);
 for(const [src,rule] of [[r5,/\.key\{[^}]*border-radius:var\(--r-hw\)/],[engine,/\.ck-eng \.ek\{[^}]*border-radius:var\(--r-hw\)/],[mfd,/\.pk\{[^}]*border-radius:var\(--r-hw\)/],
  [mfd,/\.mfd-pk\{gap:1px;padding:1px;border-radius:var\(--r-hw\)/],[mfd,/\.ok\{[^}]*border-radius:var\(--r-hw\)/],[faders,/\.ck-deck::after\{[^}]*border-radius:var\(--r-hw\)/],[faders,/\.dk-fad::after\{[^}]*border-radius:var\(--r-hw\)/]])
  assert.match(src,rule);
 assert.doesNotMatch(faders,/border-radius:2px 2px 5px 5px/,'no stray 2 px cut on the lever tier');
 assert.doesNotMatch(mfd,/\.mfd-pk>:first-child\{border-radius:4px 0 0 4px\}/,'no per-end cuts on the tab row');
});

test('D667 page tabs and subscription keys are flat keys in the strip keys family: no gradient, no glow, no corner numbers',()=>{
 for(const [src,sel] of [[mfd,'.pk'],[mfd,'.pk.on'],[engine,'.ck-eng .ek'],[engine,'.ck-eng .ek.on'],[mfd,'.ok']]){
  const rule=src.match(new RegExp(sel.replace(/[.]/g,'\\.')+'\\{[^}]*\\}'))?.[0]??'';
  assert.ok(rule,sel+' exists');assert.doesNotMatch(rule,/gradient/,sel+' has no gradient');assert.doesNotMatch(rule,/translateY/,sel+' does not sink');
 }
 assert.match(engine,/\.ck-eng \.ek \.ki\{display:none\}/,'no corner numbers');
 assert.doesNotMatch(engine,/\.ek(-all)?\.on \.bl\{[^}]*box-shadow/,'the lit brand line has no glow');
 assert.doesNotMatch(mfd,/\.pk\.on \.pk-led\{[^}]*box-shadow/,'the tab LED has no glow');
});

test('D667 the display bar floats over the big screen only on hover or focus, and never repeats the time range',()=>{
 assert.match(mfd,/\.mfd-ok\{position:absolute;[^}]*opacity:0[;}]/);
 assert.match(mfd,/\.dk-mfd:hover \.mfd-ok,#cockpit\[data-kbd-nav\] \.dk-mfd:focus-within \.mfd-ok\{opacity:1\}/,'pointer on the screen, or keyboard navigation inside it');
 assert.match(css,/\.mfd-ok \.ok\.off\{display:none\}\.mfd-ok\[hidden\]\{display:none\}/);
 assert.doesNotMatch(all,/\.mfd-ok[^{,]*:has\(|\.dk-mfd[^{,]*:has\(/,'no :has() on the bar (WebKit restyled the faders on unload and loaded the lever art as a refused ping)');
 assert.match(deck,/const empty=!footer\.querySelector\('button'\);if\(footer\.hidden!==empty\)footer\.hidden=empty;/);
 assert.match(css,/#cockpit \.dk-mfd\{[^}]*grid-template-rows:var\(--row-h,18px\) minmax\(0,1fr\);/,'the screen takes the old key row');
 assert.match(deck,/if\(!item\|\|item\.id==='range'\|\|item\.id==='models'\)/,'the page range key (and the 模型 page\'s own 列表 | 图) is not drawn');
 assert.match(mfd,/\.dk-mfd \.mfd-page:is\(\.pg-where,\.pg-sub,\.pg-compare\)\{padding-bottom:26px\}/,'a page with a bar keeps its bottom line free');
 assert.match(css,/\.dk-mfd:not\(:hover\) \.mfd-page \.eng-upd:not\(\[data-failing="true"\]\) :is\(\.eng-upd-sep,\.eng-upd-r\)\{opacity:0\}/,'refresh shows with the bar; retry always');
 assert.match(css,/#cockpit\[data-kbd-nav\] \.dk-mfd:focus-within \.mfd-page \.eng-upd :is\(\.eng-upd-sep,\.eng-upd-r\)\{opacity:1\}/);
});

test('D667 keys: 1–5 open the five views, ⌥0–⌥9 pick a subscription, [ and ] step the range, V switches bars and grid, ⇧[ ⇧] page the faders',()=>{
 assert.match(view,/if\(!event\.altKey\)\{if\(!\/\^\[1-5\]\$\/\.test\(event\.key\)\)return;[^\n]*deck\.openPage\(Number\(event\.key\)-1\)/);
 assert.match(view,/\/\^Digit\(\[0-9\]\)\$\/\.exec\(event\.code\)[^\n]*memberAt\?\.\(Number\(digit\)\)/,'⌥ + digit picks a subscription');
 assert.match(view,/key==='\['\?-1:key==='\]'\?1:0/);
 assert.match(deck,/e\.key\.toLowerCase\(\)!=='v'/);
 assert.match(deck,/!e\.shiftKey\|\|\(e\.code!=='BracketLeft'&&e\.code!=='BracketRight'\)/);
});

test('D667 the session strip is one line with nothing running, a row per running session up to three, then one overflow line',async()=>{
 const {tapeLineCount,TAPE_ROWS}=await import('../../../cockpit/.tmp/compiled/src/skins/rocket/prototype-layout.js');
 assert.equal(TAPE_ROWS,3);
 assert.deepEqual([0,1,2,3,4,9].map(tapeLineCount),[1,1,2,3,4,4]);
});

test('D667 the height the strip does not use goes to the console row; the two keep their sum so the hull never moves',async()=>{
 const {cockpitLayout,tapeHeight}=await import('../../../cockpit/.tmp/compiled/src/skins/rocket/prototype-layout.js');
 // The console row is sized from the reading before the big screen draws, so no size-driven redraw follows a reading.
 assert.match(view,/applyLayout\(tapeLinesFor\(shown\)\);deck\.render\(shown,at\);tape\.render\(/);
 assert.deepEqual(cockpitLayout(890),{h:890,console:257,tapeLines:5,tapeH:94,eng:226},'the old fixed layout is the default');
 for(const lines of [1,2,3,4,5]){const l=cockpitLayout(890,lines);
  assert.equal(l.tapeH,tapeHeight(lines));assert.equal(l.console+l.tapeH,257+94,`${lines} lines keep the sum`);assert.equal(l.eng,226);}
 assert.equal(cockpitLayout(890,1).console,257+94-30,'one line frees 64 px for the big screen');
});
