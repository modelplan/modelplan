// SPDX-License-Identifier: MIT
// b8-owner-35 (D519): after the lamp is pressed the list marks the pressed alert in its own colour (a red alert is not boxed
// in amber) and the lamp keeps no focus ring from a pointer press.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const css=read('../../../cockpit/web/cockpit.css'),view=read('../../../cockpit/src/skins/rocket/view.ts');
test('b8-owner-35 the marked alert row is amber only for an amber alert; red alerts are red',()=>{
 const mark=css.match(/#cockpit \.mfd-alerts li\.al-mark\{[^}]*\}/)?.[0]??'';
 assert.ok(mark,'the mark rule exists');
 assert.doesNotMatch(mark,/255,\s*200,\s*80/,'the base mark is not amber');
 assert.match(css,/li\.al-mark\.al-red\{[^}]*255,95,95/,'a red alert row is tinted red');
 assert.match(css,/li\.al-mark\.al-amber\{[^}]*255,200,80/,'an amber alert row stays amber');
 const flash=css.match(/@keyframes cockpit-alert-row-flash\{[^\n]*\}/)?.[0]??'';
 assert.doesNotMatch(flash,/255,\s*200,\s*80/,'the one-shot flash is not hard-wired amber');
});
test('b8-owner-35 a pointer press on the lamp leaves no focus on it',()=>{
 const click=view.match(/caution\.onclick=e=>\{[^\n]*/)?.[0]??'';
 assert.match(click,/e\.detail>0\)caution\.blur\(\)/);
});
