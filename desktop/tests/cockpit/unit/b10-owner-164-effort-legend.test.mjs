// SPDX-License-Identifier: MIT
// b10-owner-164 (minimal, no legends): on the effort comparison screen the readout says "· 推荐" / "· Rec" in star gold when the
// effort it shows is the recommended one; the ★ tick, the ★ key and the readout carry hover titles; the fader card's
// current effort is white (ink.1). No legend line anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {comparison} from '../../../cockpit/study/rocket-r1/mfd-pages/views.js';
import {marksView} from '../../../cockpit/study/rocket-r1/fader-view.js';
import {setLanguage} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';

globalThis.document??={documentElement:{}};
const terra={id:'model0',name:'GPT-6.1 Terra',short:'Terra 6.1',rec:'High',pool:null,
 e:[['Low',42.38,0.073,0.123],['Med',52.6,0.2,0.2],['High',57.6,0.35,0.3],['XHigh',61.1,0.6,0.45],['Max',70.3,1.1,0.8]]};
const view={models:[terra],speedTiers:{},sessionRanking:[],accounts:[],now:0};
const ui={lang:'en',scope:null,fill:{cmp:{w:300,h:60}}};
const plain=h=>h.replace(/<[^>]*>/g,'');
const noTitle=h=>h.replace(/ title="[^"]*"/g,'');
const base=html=>noTitle((()=>{const m=html.match(/<span class="er-r base[^"]*"[^>]*>(.*?)<\/span><\/span><\/span>/);return m?m[0]:html.match(/<span class="er-r base[\s\S]*?<\/span><\/span>/)[0]})());
const idText=html=>plain(base(html).match(/<b class="er-id">(.*?)<\/b>/)[1]);
const css=readFileSync(new URL('../../../cockpit/prototype/prototype-mfd.css',import.meta.url),'utf8');
const fcss=readFileSync(new URL('../../../cockpit/prototype/prototype-faders.css',import.meta.url),'utf8');

test('the readout appends the narrow "Rec" in gold when the shown effort is the recommended one',()=>{
 setLanguage('en');
 const now=comparison(view,ui,{modelId:'model0',current:'High'});
 assert.equal(idText(now),'Now ★High · Rec');
 assert.match(base(now),/<em class="er-g">★High · Rec<\/em>/);
 assert.doesNotMatch(base(now),/Ability/);
 assert.equal(idText(comparison(view,ui,{modelId:'model0',current:'Med',trial:'High'})),'Try ★High · Rec');
 setLanguage('zh-CN');
 const zh=comparison(view,{...ui,lang:'zh-CN'},{modelId:'model0',current:'High'});
 assert.equal(idText(zh),'当前 ★High · 推荐');assert.doesNotMatch(base(zh),/能力/);
 assert.equal(idText(comparison(view,{...ui,lang:'zh-CN'},{modelId:'model0',current:'XHigh',trial:'High'})),'试算 ★High · 推荐');
});

test('not the recommended effort: no suffix and the Ability label stays; unreported current reads the old "推荐 ★High" with a gold star',()=>{
 setLanguage('en');
 const med=comparison(view,ui,{modelId:'model0',current:'Med'});
 assert.equal(idText(med),'Now Med');assert.match(base(med),/Ability/);assert.doesNotMatch(base(med),/er-g/);
 setLanguage('zh-CN');
 const idle=comparison(view,{...ui,lang:'zh-CN'},{modelId:'model0',current:null});
 assert.equal(idText(idle),'推荐 ★High');assert.match(base(idle),/<em class="er-g">★High<\/em>/);
});

test('hover titles: the readout, the ★ key and the ★ tick explain recommended, current and trial effort',()=>{
 setLanguage('en');
 const html=comparison(view,ui,{modelId:'model0',current:'High'});
 assert.match(html,/class="er-r base"[^>]*title="[^"]*Current effort High[^"]*Recommended effort ★High/);
 assert.match(html,/<button type="button" class="lad cur +rec"[^>]*title="Recommended effort ★High: the effort ModelPlan recommends for Terra 6\.1 by ability and cost"/);
 assert.match(comparison(view,ui,{modelId:'model0',current:'Med',trial:'XHigh'}),/class="er-r base try"[^>]*title="Trial XHigh: compared on this Mac only/);
 const tick=marksView({ticks:[0,1],unlisted:false,rec:'High',recK:.5,dots:[],name:'Terra 6.1'});
 assert.match(tick,/<i class="fd-rec"[^>]*title="Recommended effort ★High: /);
 setLanguage('zh-CN');
 const zh=comparison(view,{...ui,lang:'zh-CN'},{modelId:'model0',current:'High'});
 assert.match(zh,/class="lad cur +rec"[^>]*title="推荐档位 ★High：ModelPlan 按能力和成本给 Terra 6\.1 推荐的档位"/);
});

test('no legend line and no popup on the comparison screen; styles: gold suffix, white current effort on the card',()=>{
 setLanguage('en');
 assert.doesNotMatch(comparison(view,ui,{modelId:'model0',current:'High'}),/legend|er-lgd/i);
 assert.match(css,/\.er-g\{[^}]*color:var\(--gold-lcd\)/);
 assert.match(fcss,/\.dk-fad \.cd-cur,[^{]*\{[^}]*color:var\(--lcd-ink\)/);
});
