// SPDX-License-Identifier: MIT
// Build-7 owner reports on the data pages (todo b7-owner-3, 4, 5, 11j, 11k): the Overview's tokens are the headline and ≈$ is
// small (D464/D474); the dot grid draws a day without hourly data from the daily totals as a day band; the 订阅 page leads its
// usage block with the total tokens; 去向 merges duplicate "no project" buckets, never lists identical "Untitled session" rows
// and says what 全部 holds that a scoped view does not; the merged unreadable line names its subscriptions.
process.env.TZ='America/Los_Angeles';
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {overview,heatCells,alertList} from '../../../cockpit/study/rocket-r1/mfd-pages/overview.js';
import {usageBlock,creditsBlock} from '../../../cockpit/study/rocket-r1/mfd-pages/plans.js';
import {where} from '../../../cockpit/study/rocket-r1/mfd-pages/where.js';
import {overviewBuckets,assertAscending} from '../chart-order.mjs';
import {setLanguage} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';
import '../../../cockpit/study/rocket-r1/strings/where-usage.js';

globalThis.document??={documentElement:{}};
setLanguage('en');
const compiled=new URL('../../../cockpit/.tmp/compiled/',import.meta.url);
linkCompiledStudy();
const {usageView}=await import('../../../cockpit/.tmp/compiled/src/skins/rocket/prototype-history.js');

const HOUR=36e5,now=new Date(2026,10,4,12,30).getTime(),top=new Date(2026,10,4,12).getTime();
const A={id:'A',short:'Pro',name:'Pro',colour:'#6aa8ff',vendor:'openai',state:'ok',todayTokens:100};
const days=tail=>{const v=Array(182).fill(null);tail.forEach((x,i)=>{v[182-tail.length+i]=x;});return v;};

// ---- b7-owner-5: tokens are the headline, ≈$ is small --------------------------------------------------------------
const dailyOf=(tail,more={})=>({accountId:A.id,values:days(tail),imported:[],coverageStart:0,...more});
const costData={now,accounts:[A],alerts:[],daily:[dailyOf([10,0,0,0,0,0,0])],
 cost:{daily:[{...dailyOf([100,50,50,0,0,0,183],{priced:days([1000,500,500,0,0,0,1830]),unpriced:days([0,0,0,0,0,0,167])})}],hourly:[]}};
test('b7-owner-5 the Overview totals row: tokens large, ≈$ small beside it',()=>{
 const html=overview.render(costData,{lang:'en',days:7,stack:true,scope:null,fill:{ov:{w:260,h:110}}});
 const total=/<b class="ov-total">([^<]*)</.exec(html)?.[1];
 assert.ok(total&&!total.includes('≈$')&&/\d/.test(total),`headline is tokens, got ${total}`);
 assert.match(html,/<span class="ov-usd">≈\$383</);
 assert.doesNotMatch(html,/class="ov-tok"/);
});

// A05: with admitted token history and no cost section (a publication without prices) the All tab still plots its tokens;
// the bars are the recorded daily tokens, in order, and no ≈$ is invented in the hover.
test('A05 the All overview plots admitted token history when the cost section is absent',()=>{
 const tail=[3000,1000,0,0,0,0,2000];
 const d={now,accounts:[A],alerts:[],daily:[dailyOf(tail)],cost:null};
 const html=overview.render(d,{lang:'en',days:7,stack:true,scope:null,fill:{ov:{w:260,h:110}}});
 assert.match(html,/<b class="ov-total">6k</,'the headline still counts the tokens');
 assert.match(html,/class="ov-chart"[^>]*data-unit="tokens"/,'the token chart is drawn');
 assert.doesNotMatch(html,/ov-noprice/);
 const totals=[...html.matchAll(/data-total="([^"]*)"/g)].map(m=>Number(m[1]));
 assert.deepEqual(totals,tail,'one bucket per day, in day order, holding the recorded tokens');
 assertAscending(overviewBuckets(html).map(b=>b.x),'A05 day buckets run oldest to newest');
 assert.doesNotMatch(html.slice(html.indexOf('<svg')),/≈\$/,'no price, no ≈$ in the hover');
});

// ---- b7-owner-5: day bands in the dot grid ------------------------------------------------------------------------
const instants=Array.from({length:48},(_,i)=>top-(47-i)*HOUR);
const hourlyData=daily=>({now,accounts:[A],alerts:[],daily,hourly:[],
 hourlyLong:[{accountId:A.id,instants,values:instants.map(()=>7)}]});
const gridUi=days=>({lang:'en',days,stack:true,chart:'grid',scope:null,fill:{ov:{w:300,h:110}}});
test('b7-owner-5 a day without hourly rows is drawn from the daily total as a day band; hourly cells stay where they exist',()=>{
 // Seven days of daily tokens; hourly rows only for the last 48 hours (Nov 2 13:00 on).
 const d=hourlyData([dailyOf([60,60,60,60,60,60,60])]);
 const g=heatCells(d,gridUi(7));
 const byDay=Array.from({length:7},(_,c)=>g.cells.filter(x=>x.col===c));
 for(let c=0;c<4;c++){assert.ok(byDay[c].every(x=>x.recorded&&x.band),`day ${c} is a band`);}
 for(const c of [4,5,6])assert.ok(byDay[c].some(x=>x.recorded&&!x.band),`day ${c} keeps its hourly cells`);
 assert.ok(g.cells.filter(x=>x.col>=4).every(x=>!x.band),'hourly days are never bands');
 const html=overview.render(d,gridUi(7));
 // b8-owner-5: the same small cells as an hourly day (six per day, one row each), never one tall bar.
 const nh=[...html.matchAll(/<rect class="hm nohour s\d" x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"/g)].map(m=>m.slice(1).map(Number));
 assert.equal(nh.length,4*6,'six cells per daily-only day');
 assert.equal(new Set(nh.map(r=>r[1])).size,6,'one row per four-hour band');
 const hr=html.match(/<rect class="hm s\d [^"]*" x="\d+" y="\d+" width="\d+" height="(\d+)"/);
 assert.ok(nh.every(r=>r[3]===nh[0][3]&&(!hr||Number(hr[1])===r[3])),'same cell height as the hourly cells');
 assert.doesNotMatch(html,/<rect class="hm band/);
 assert.match(html,/data-tip="[^"]*Oct 29[^"]*60/,'the band says its day and its daily total');
});
test('b7-owner-5 the cost series fills days the token series misses, so no day is empty while the bars have data',()=>{
 const d={...hourlyData([dailyOf(Array(7).fill(null))]),cost:{daily:[dailyOf([5,5,5,5,5,5,5],{priced:days([100,100,100,100,100,100,100]),unpriced:days(Array(7).fill(0))})],hourly:[]}};
 const g=heatCells(d,gridUi(7));
 for(let c=0;c<7;c++)assert.ok(g.cells.some(x=>x.col===c&&x.recorded),`day ${c} is not empty`);
});
test('b7-owner-5 a daily total scales against the hourly cells it sits beside (average per band)',()=>{
 const d=hourlyData([dailyOf([60,60,60,60,60,60,60])]);
 const g=heatCells(d,gridUi(7));
 const band=g.cells.find(x=>x.col===0&&x.band),hourly=g.cells.find(x=>x.col===6&&x.recorded);
 assert.equal(band.total,10,'60 tokens over six bands');
 assert.ok(band.step>=1&&hourly.step>=1&&band.step<=4);
});

// ---- b7-owner-11j: the merged unreadable line names its subscriptions and opens Settings ---------------------------
test('b7-owner-11j the merged "N not read" line opens Settings and names the subscriptions',()=>{
 const grey=['Codex','Claude','GLM','Kimi','Grok'].map(name=>({level:'grey',kind:'unreadable',text:`${name} not readable`,settings:true,name}));
 const html=alertList({alerts:grey},{max:4});
 assert.match(html,/5 subscriptions not read/);
 assert.match(html,/<li[^>]*data-settings=""/,'the line is the settings target');
 assert.match(html,/data-tip="[^"]*Codex[^"]*Claude[^"]*GLM[^"]*Kimi[^"]*Grok/s,'its hover names all five');
 // A single unreadable row opens Settings as well.
 assert.match(alertList({alerts:[grey[0]]},{max:4}),/<li[^>]*data-settings=""/);
 // A row that is not a settings row does not.
 assert.doesNotMatch(alertList({alerts:[{level:'red',text:'r'}]},{max:4}),/data-settings/);
});

// ---- b7-owner-4: total tokens on the 订阅 page ------------------------------------------------------------------------
const sums=(i,o,cr,cw)=>({inputTokens:i,observedOutputTokens:o,cacheReadTokens:cr,cacheWriteTokens:cw});
const acct=s=>({usageStats:{recent7d:{sums:s,metrics:{generationTps:{status:'ok',value:45}}},recent30d:{sums:s,metrics:{}}}});
test('b7-owner-4 the usage block leads with the total tokens: input + output + cache read + cache write',()=>{
 const html=usageBlock(acct(sums(1_900_000,328_000,171_000_000,0)),{range:'7d',lang:'en'});
 assert.match(html,/<span class="stat-total"><b>173M<\/b><small>token<\/small><\/span>/);
 assert.ok(html.indexOf('stat-total')<html.indexOf('Input'),'the total comes first');
 // An unreported kind makes the total unknown, never a partial sum written as the total.
 assert.match(usageBlock(acct(sums(1,2,null,0)),{range:'7d',lang:'en'}),/<span class="stat-total"><b>--<\/b><\/span>/);
});
test('b7-owner-4 the unclear "30 d --" credits line is gone without a value and clearly labelled with one',()=>{
 const credits={balance:100,readAt:now,limit:null,used:0,resetsAt:null,drawing:false,daily30:Array(30).fill(2)};
 const html=creditsBlock({credits},{now,lang:'en'});
 assert.doesNotMatch(html,/<em>30 d/,'no bare "30 d N"');
 assert.match(html,/Credits used in 30 d 60/);
 setLanguage('zh-CN');
 assert.match(creditsBlock({credits},{now,lang:'zh-CN'}),/30天消耗点数 60/);
 setLanguage('en');
});

// ---- b7-owner-3 / 11k: 去向 ---------------------------------------------------------------------------------------------
const tokens=(total,extra={})=>({total,input:total/2,output:total/4,cacheRead:total/8,cacheWrite:total/8,complete:true,...extra});
const project=(ref,label,kind,total,share,more={})=>({ref,kind,label,sessions:1,sources:['codex'],subscriptionRefs:['aaaaaaaaaaaaaaaa'],firstObservedAt:'2026-11-20T10:00:00Z',lastObservedAt:'2026-11-26T19:00:00Z',running:false,tokens:tokens(total),share,costUsd:null,costState:'unpriced',model:'gpt-x',modelApprox:false,effort:'high',...more});
const session=(ref,title,projectRef,total,share,more={})=>({sessionRef:ref,source:'codex',subscriptionRef:'aaaaaaaaaaaaaaaa',projectRef,projectKind:'repo',projectLabel:'alpha',projectState:'named',title,firstObservedAt:'2026-11-26T10:00:00Z',lastObservedAt:'2026-11-26T19:00:00Z',running:false,tokens:tokens(total),share,costUsd:null,costState:'unpriced',model:'gpt-x',modelApprox:false,effort:'high',...more});
const other=(count,total,share)=>({count,tokens:tokens(total),share,costUsd:null,costState:'unpriced'});
const wnow=Date.parse('2026-11-26T20:00:00Z');
const ids=new Map([['aaaaaaaaaaaaaaaa','acc-a'],['bbbbbbbbbbbbbbbb','acc-b']]);
const wdata=w=>({now:wnow,usage:usageView({measure:'total-tokens',today:w,recent7d:w,recent30d:w},ids),accounts:[{id:'acc-a',colour:'#111',short:'Codex'},{id:'acc-b',colour:'#222',short:'Other'}],models:[{id:'gpt-x',short:'GPT X'}],sessionRanking:[],projectRanking:{recent7d:[],recent30d:[]}});
const wui=(more={})=>({range:'7d',where:'proj',project:null,scope:null,now:wnow,lang:'en',...more});
const win=(more={})=>({tokens:tokens(10000),costUsd:null,costState:'unpriced',projectCount:5,sessionCount:4,
 projects:[
  project('p0',null,'none',6000,.6,{subscriptionRefs:['aaaaaaaaaaaaaaaa']}),
  project('p1','default','repo',400,.04,{subscriptionRefs:['bbbbbbbbbbbbbbbb']}),
  project('unattributed',null,'none',700,.07,{subscriptionRefs:['bbbbbbbbbbbbbbbb']}),
  project('p3','alpha','repo',900,.09,{subscriptionRefs:['aaaaaaaaaaaaaaaa']})],
 sessions:[
  session('1111111111111111',null,'p3',500,.05,{firstObservedAt:'2026-11-26T09:05:00Z'}),
  session('2222222222222222',null,'p3',400,.04,{firstObservedAt:'2026-11-26T11:40:00Z'}),
  session('3333333333333333','Fix the tape','p3',300,.03),
  session('4444444444444444',null,'unattributed',200,.02,{projectKind:'none',projectState:'none',projectLabel:null,subscriptionRef:'bbbbbbbbbbbbbbbb'})],
 otherProjects:other(0,0,0),otherSessions:other(0,0,0),
 backgroundReview:{runs:2,tokens:tokens(2000),share:.2,costUsd:null,costState:'unpriced',model:'gpt-5.6-luna',modelApprox:true,lastObservedAt:'2026-11-26T18:00:00Z'},...more});
const names=html=>[...html.matchAll(/<span class="wd-n">(.*?)<\/span><span class="wu-t">([^<]*)</g)].map(m=>[m[1].replace(/<small.*?<\/small>/g,'').replace(/<[^>]+>/g,'').replace(/\s+\d+ runs?$/,''),m[2]]);

test('b7-owner-11k two "No project" buckets are one row: tokens added, "default" and unnamed stay their own rows',()=>{
 const r=names(where.render(wdata(win()),wui()));
 assert.equal(r.filter(x=>x[0]==='No project').length,1,JSON.stringify(r));
 assert.deepEqual(r.find(x=>x[0]==='No project'),['No project','7k']);
 assert.ok(r.some(x=>x[0]==='default'),'a tool-supplied name is not folded into the bucket');
 assert.match(where.render(wdata(win()),wui()),/5 projects|4 projects/);
});
test('b7-owner-11k the merged bucket opens the sessions of every project it holds',()=>{
 const html=where.render(wdata(win()),wui({where:'time',project:'p0'}));
 assert.match(html,/data-session="4444444444444444"/,'the unattributed session belongs to the merged bucket');
});
test('b7-owner-3 a session without a title reads tool, project and start time, never identical "Untitled session" rows',()=>{
 const html=where.render(wdata(win()),wui({where:'time'}));
 assert.doesNotMatch(html,/Untitled session/);
 const rows=[...html.matchAll(/data-session="(\d+)"[^>]*>.*?<span class="wd-n"><span class="wu-l1">(?:<b[^>]*>[^<]*<\/b>)?([^<]*)</g)].map(m=>[m[1],m[2]]);
 const label=ref=>rows.find(x=>x[0]===ref)[1];
 assert.match(label('1111111111111111'),/^Codex · \d\d:\d\d$/,'b8-owner-64: the project is on line 2 only');
 assert.match(html,/data-session="1111111111111111"[\s\S]*?<small class="wu-meta">alpha · /);
 assert.notEqual(label('1111111111111111'),label('2222222222222222'),'different starts, different names');
 assert.equal(label('3333333333333333'),'Fix the tape','a real title wins');
});
test('b7-owner-3/11k a scoped view says what 全部 holds that it does not: other subscriptions and Auto Review',()=>{
 const html=where.render(wdata(win()),wui({scope:'acc-a'}));
 assert.match(html,/class="wu-cut wu-scope"[^>]*>All also holds[^<]*Auto Review: 2 rows · 2k tokens/);
 assert.match(where.render(wdata(win()),wui({scope:'acc-a',where:'time'})),/class="wu-cut wu-scope"/);
 // Everything is the subscription's own: nothing to explain.
 const same=win({projects:win().projects.filter(p=>p.subscriptionRefs[0]==='aaaaaaaaaaaaaaaa'),backgroundReview:null,projectCount:2});
 assert.doesNotMatch(where.render(wdata(same),wui({scope:'acc-a'})),/wu-scope/);
 assert.doesNotMatch(where.render(wdata(win()),wui()),/wu-scope/,'All itself has nothing to explain');
});
