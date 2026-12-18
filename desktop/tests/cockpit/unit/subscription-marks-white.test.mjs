// SPDX-License-Identifier: MIT
// b8-owner-10/11 (owner 2026-11-30), rule: every subscription key shows the vendor's white mark (its alpha only, filled
// white; dark ink by day as the white marks already were), never the vendor's colours; a vendor without a mark shows a
// white monogram in the same box, never a blank. The native card follows the same rule (SubscriptionMarksAreWhiteTests).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const root=new URL('../../../cockpit/',import.meta.url);
const css=readFileSync(new URL('web/cockpit.css',root),'utf8');
const engine=readFileSync(new URL('src/skins/rocket/prototype-engine.ts',root),'utf8');

test('every subscription key shows the vendor\'s white mark or a white monogram',async()=>{
 // Every key mark image, whatever its file, is drawn as white coverage at night and as the white marks' dark ink by day.
 assert.ok(css.includes('.ck-eng .ek .ek-identity img.lamp{filter:brightness(0) invert(1)}'),'key marks are white');
 assert.ok(css.includes(':root[data-theme="day"] .ck-eng .ek .ek-identity img.lamp{filter:brightness(0) opacity(.78)}'),'day keeps the white marks\' ink');
 // Nothing later in the stylesheet gives a key mark its colours back.
 const white='.ck-eng .ek .ek-identity img.lamp{filter:brightness(0) invert(1)}',after=css.slice(css.indexOf(white)+white.length);
 assert.doesNotMatch(after.replace(/:root\[data-theme="day"\] \.ck-eng \.ek \.ek-identity img\.lamp\{filter:brightness\(0\) opacity\(\.78\)\}/,''),/\.lamp[^{]*\{[^}]*filter:/);
 // A vendor without a mark gets a monogram in the mark's box, white, never a dropped placeholder.
 assert.match(css,/\.ck-eng \.ek \.ek-identity \.lamp\.mono\{[^}]*width:16px;height:16px;color:#fff/);
 assert.ok(engine.includes('<span class="lamp mono" aria-hidden="true"></span>'));
 assert.doesNotMatch(engine,/replaceAll\('<img class="lamp" src="assets\/brands\/\.\.\/\.\.\/neutral\.png" alt="">',''\)/);
 const {keyMonogram}=await import('../../../cockpit/.tmp/compiled/src/key-monogram.js');
 assert.deepEqual(['Grok Build','Gemini CLI','Antigravity · 2','智谱清言','  ','droid'].map(keyMonogram),['Gr','Ge','An','智谱','?','Dr']);
});
