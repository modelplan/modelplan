// SPDX-License-Identifier: MIT
// D667 (b11-owner-21): inconsistencies a blind reviewer found in the owner's real screenshots. Pure study model and view; synthetic data only.
// Invariants: (1) the third quota row has one name on every page; (2) one window sits in one row (the cockpit files the window the
// wire calls weekly under 每周 whatever else is on the page); (3) a card never prints one figure twice; (4) a card line is never
// wider than its slot, it is shortened instead; (5) the reserve line is measured in browser/d667-quota-row-labels.spec.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {engineModel} from '../../../cockpit/study/rocket-r1/engine-model.js';
import {engineView} from '../../../cockpit/study/rocket-r1/engine-view.js';
import {faderModel,cardText,effortLine,fitsCells,lcdView,CARD_LINE} from '../../../cockpit/study/rocket-r1/fader-view.js';
import {setLanguage} from '../../../cockpit/study/rocket-r1/i18n.js';

globalThis.document??={documentElement:{}};
const NOW=Date.UTC(2026,11,9,22,34);
const win=(kind,remaining,resetIn,more={})=>({kind,remaining,resetIn,resetAt:null,resetText:null,elapsed:null,trend:null,runOutMin:null,durationMinutes:null,...more});
const account=(id,windows,more={})=>({id,name:id,short:id,alias:id,colour:'#888888',logo:'x.svg',state:'ok',support:'quota-only',todayTokens:null,windows,extras:[],forecast:null,...more});
const view=(accounts,lang)=>{setLanguage(lang);return engineView(engineModel({accounts,alerts:[],now:NOW},{few:'c3',page:0,scope:null,tint:true,pctMode:'left',redAt:25,ack:null,lang,now:NOW}),{changed:new Set(),lang,now:NOW});};
const headings=html=>[...html.matchAll(/<span class="lb lb-(first|second|other)">([^<]*)</g)].map(m=>m[2]);

const mcp={...win('month',100,21540),name:'MCP',named:true,period:'month',label:'MCP'};
const opus={...win('week',64,3000),name:'Opus',named:true,period:'week',label:'Opus'};
for(const lang of ['zh-CN','en'])test(`D667 (1) the third row heading is the same word with one MCP column, with MCP plus Opus, and with none (${lang})`,()=>{
 const zcode=account('zcode',[win('5h',53,80),win('week',56,6000)],{extras:[mcp]}),claude=account('claude',[win('5h',70,80)],{extras:[opus]}),codex=account('codex',[win('week',0,25*60)]);
 const word=lang==='en'?'Extra':'额外';
 for(const accounts of [[zcode],[zcode,codex],[zcode,claude],[codex,claude],[claude]])assert.equal(headings(view(accounts,lang))[2],word);
 // the cell still says which window it is
 assert.match(view([zcode],lang),/data-kind="extra" data-tag="MCP/);
});

test('D667 (2) the window the wire calls weekly is filed under 每周 in every combination of columns',()=>{
 // The Go wire gives the used-up Codex weekly window pool "main" again (cli/internal/quota b11_owner_12); here the table side.
 const codex=account('codex',[win('week',0,25*60,{durationMinutes:10080})]);
 for(const others of [[],[account('zcode',[win('5h',53,80),win('week',56,6000)],{extras:[mcp]})]]){
  const m=engineModel({accounts:[codex,...others],alerts:[],now:NOW},{few:'c3',page:0,scope:null,tint:true,pctMode:'left',redAt:25,ack:null,lang:'zh-CN',now:NOW});
  assert.equal(m.cols[0].cells.second.value,0);assert.equal(m.cols[0].cells.other,null);assert.equal(m.cols[0].cells.first,null);
 }
});

const f={id:'glm',name:'GLM-5.4',short:'GLM-5.4',rec:'High',e:[['Low',30,.1,10],['Med',34,.2,20],['High',38,.3,30],['XHigh',40,.5,40],['Max',41,.9,60]],current:null,currentFast:false,tier:null,live:true,pinned:false,others:{},accounts:['a'],sessions:[]};
const card=(o={})=>faderModel({faders:[{...f,...o}],accounts:[{id:'a',colour:'#0096ae'}]},{bank:0,bankSize:3,selModel:null,previews:{},view:null}).channels[0];

for(const lang of ['zh-CN','en'])test(`D667 (4a) an unpriced card does not print its token count twice (${lang})`,()=>{
 setLanguage(lang);
 const c=card({use:{tokens:406e6,share:.33}});
 assert.equal(c.card.big,'406M');
 const lines=cardText(c.card).join('|');
 assert.equal(lines.split('406M').length-1,1,'the figure appears once on the card: '+lines);
 assert.deepEqual(c.card.use,['33%']);
 assert.match(lcdView(c),/<b class="cd-tok share">33%<\/b>/);
 // the accessible name keeps both
 assert.match(c.card.useFull.join(' '),/406M 33%/);
 // a priced card still reads cost and share
 assert.deepEqual(card({use:{tokens:406e6,share:.33,cost:20}}).card.use,['≈$20','33%']);
});

const LADDER=['Low','Med','High','XHigh','Max'];
test('D667 (4b) the effort line is never wider than 9 cells (a Chinese character counts two), it is shortened instead of cut',()=>{
 const wide=s=>[...s].reduce((n,c)=>n+(c.codePointAt(0)>=0x2e80&&c.codePointAt(0)<=0xa4cf?2:1),0);
 for(const lang of ['zh-CN','en']){
  setLanguage(lang);
  for(const rec of LADDER)for(const cur of [null,...LADDER]){
   const c=card({rec,current:cur,use:{tokens:5e6,share:.4}});
   const line=cardText(c.card).at(-1);
   assert.ok(wide(line)<=CARD_LINE,`${lang} rec ${rec} cur ${cur}: "${line}" is ${wide(line)} cells`);
   assert.ok(line.includes('★'+rec)||cur&&cur!==rec,`${lang}: the ★ is whole: ${line}`);
  }
 }
 setLanguage('zh-CN');
 assert.deepEqual(effortLine(null,'High'),{cur:'',rec:'High',kind:'unrep',tag:''},'未报告 ★High was drawn as 未报告 ★Hig');
 assert.deepEqual(effortLine(null,'Med'),{cur:'',rec:'Med',kind:'unrep',tag:'未报'});
 assert.deepEqual(effortLine('High','High'),{cur:'',rec:'High',kind:'now',tag:''});
 assert.deepEqual(effortLine('Med','Med'),{cur:'',rec:'Med',kind:'now',tag:'当前'});
 assert.equal(fitsCells('未报告 ★High'),false);assert.equal(fitsCells('当前 ★Med'),true);
});

// ghglm-1653-2: the trial's reference line ("当前 ★High") is measured in cells too; ★ and the name stay whole, the tag goes first.
test('D667 (4c) the trial reference line is never wider than 9 cells (ladder x current x ★ x language)',()=>{
 const wide=s=>[...s].reduce((n,c)=>n+(c.codePointAt(0)>=0x2e80&&c.codePointAt(0)<=0xa4cf?2:1),0);
 for(const lang of ['zh-CN','en']){
  setLanguage(lang);
  for(const rec of LADDER)for(const cur of LADDER){
   const ch=faderModel({faders:[{...f,rec,current:cur,use:{tokens:5e6,share:.4}}],accounts:[{id:'a',colour:'#0096ae'}]},{bank:0,bankSize:3,selModel:null,previews:{glm:cur==='Max'?'Low':'Max'},view:null}).channels[0];
   const line=ch.card.nowLine;
   assert.ok(wide(line)<=CARD_LINE,`${lang} rec ${rec} cur ${cur}: "${line}" is ${wide(line)} cells`);
   assert.ok(line.includes(cur),`${lang}: the effort name is whole: ${line}`);
   if(cur===rec&&wide(`★${cur}`)<=CARD_LINE)assert.ok(line.includes('★'),`${lang}: the ★ is kept: ${line}`);
  }
 }
});
