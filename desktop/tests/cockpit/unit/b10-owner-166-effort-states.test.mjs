// SPDX-License-Identifier: MIT
// b10-owner-166: the effort comparison always shows its baseline, and current == ★ is a reported current, not "unreported".
// Three states on the card, the header, the bars and the share line: reported == ★, reported != ★, not reported.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {comparison} from '../../../cockpit/study/rocket-r1/mfd-pages/views.js';
import {faderModel,cardText,lcdView} from '../../../cockpit/study/rocket-r1/fader-view.js';
import {setLanguage} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';

globalThis.document??={documentElement:{}};
const terra={id:'model0',name:'GPT-6.1 Terra',short:'Terra 6.1',rec:'High',pool:null,
 e:[['Low',42.38,0.073,0.123],['Med',52.6,0.2,0.2],['High',57.6,0.35,0.3],['XHigh',61.1,0.6,0.45],['Max',70.3,1.1,0.8]]};
const view={models:[terra],speedTiers:{},sessionRanking:[],accounts:[],now:0};
const ui={lang:'en',scope:null,fill:{cmp:{w:300,h:60}}};
const plain=h=>h.replace(/<[^>]*>/g,'');
const sw=html=>plain(html.match(/<span class="er-sw">(.*?)<\/span><\/div>/)[1]);
const status=html=>plain(html.match(/<span class="cmp-status[^"]*">(.*?)<\/span>/)[1]);
const shares=html=>[...html.matchAll(/<div class="eg-n"><span class="eg-of">([^<]*)<\/span>(.*?)<\/div>/g)].map(m=>plain(m[1]+' '+m[2]));
const lanes=html=>[...html.matchAll(/<rect class="eg-(cur|try)( ref)?"/g)].map(m=>m[1]+(m[2]??''));
const css=readFileSync(new URL('../../../cockpit/prototype/prototype-mfd.css',import.meta.url),'utf8');
const f={id:'m',name:'GPT-6.1 Terra',short:'Terra 6.1',rec:'High',e:terra.e,current:null,currentFast:false,tier:null,live:true,pinned:false,others:{},accounts:['a'],sessions:[],use:{tokens:5e6,share:.4}};
const card=(cur,previews={})=>{const c=faderModel({faders:[{...f,current:cur}],accounts:[{id:'a',colour:'#6aa8ff'}]},{bank:0,bankSize:3,selModel:null,previews,view:null}).channels[0];return c};

test('reported == ★: header 当前 ★High · 推荐, white bars with the share line, card "★High" (D667: the 当前 tag is dropped when it would clip)',()=>{
 setLanguage('zh-CN');
 const html=comparison(view,{...ui,lang:'zh-CN'},{modelId:'model0',current:'High',trial:'XHigh'});
 assert.equal(sw(html),'当前 ★High · 推荐→试算 XHigh');
 assert.match(html,/<span class="er-now">当前 <em class="er-g">★High · 推荐<\/em><\/span>/);
 assert.deepEqual(lanes(html),['cur','try','cur','try']);
 assert.equal(shares(html).length,2);for(const s of shares(html))assert.match(s,/^占 Max \d+%→\d+%$/);
 assert.doesNotMatch(status(html),/未报告/);
 assert.deepEqual(cardText(card('High').card).slice(-1),['★High']); // D667: "当前 ★High" is 10 cells in a 9-cell slot; the tag goes, the ★ stays whole
 setLanguage('en');
 assert.equal(sw(comparison(view,ui,{modelId:'model0',current:'High',trial:'XHigh'})),'Now ★High · Rec→Try XHigh');
 assert.deepEqual(cardText(card('High').card).slice(-1),['Now ★High']);
});

test('reported != ★: unchanged header and card',()=>{
 setLanguage('en');
 const html=comparison(view,ui,{modelId:'model0',current:'Med',trial:'XHigh'});
 assert.equal(sw(html),'Now Med→Try XHigh');assert.deepEqual(lanes(html),['cur','try','cur','try']);
 for(const s of shares(html))assert.match(s,/^of Max \d+%→\d+%$/);
 assert.deepEqual(cardText(card('Med').card).slice(-1),['Med ★High']);
});

test('not reported: ★ is the gold baseline in the bars, the share line still reads a → b, wording says so',()=>{
 setLanguage('zh-CN');
 const html=comparison(view,{...ui,lang:'zh-CN'},{modelId:'model0',current:null,trial:'XHigh'});
 assert.equal(sw(html),'参考 ★High→试算 XHigh');
 assert.deepEqual(lanes(html),['cur ref','try','cur ref','try']);
 for(const s of shares(html))assert.match(s,/^占 Max \d+%→\d+%$/);
 assert.equal(status(html),'档位未报告 · 按推荐档位对比');
 assert.deepEqual(cardText(card(null).card).slice(-1),['★High']); // D667: "未报告 ★High" was clipped to "★Hig"; the tag goes, the ★ stays whole
 assert.deepEqual(cardText(card(null,{m:'XHigh'}).card).includes('★High'),false); // a trial replaces the line (reads 比 ★High)
 setLanguage('en');
 assert.equal(status(comparison(view,ui,{modelId:'model0',current:null,trial:'XHigh'})),'Effort not reported · compared with ★');
 assert.deepEqual(cardText(card(null).card).slice(-1),['n/a ★High']);
 assert.match(css,/\.eg-cur\.ref\{[^}]*gold-lcd/);assert.match(css,/\.ev-cur\.ref\{[^}]*gold-lcd/);
});

test('the card tells the three states apart with a gold ★ and a tag; none exceeds 9 characters',()=>{
 setLanguage('zh-CN');
 const med=(cur)=>faderModel({faders:[{...f,rec:'Med',current:cur}],accounts:[{id:'a',colour:'#6aa8ff'}]},{bank:0,bankSize:3,selModel:null,previews:{},view:null}).channels[0];
 assert.match(lcdView(med(null)),/cd-tag unrep[^>]*>未报</,'D667: the short tag fits beside ★Med'); assert.match(lcdView(med('Med')),/cd-tag now[^>]*>当前</);
 assert.doesNotMatch(lcdView(card(null)),/cd-tag/,'D667: nothing is cut off beside ★High'); assert.match(lcdView(card(null)),/cd-eff cd-follows/,'an unreported current stays told apart by the gold ★');
 assert.doesNotMatch(lcdView(card('High')),/cd-tag/);
 assert.doesNotMatch(lcdView(card('Med')),/cd-tag/);
});
