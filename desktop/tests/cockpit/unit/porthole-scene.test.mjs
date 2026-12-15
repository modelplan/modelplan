// SPDX-License-Identifier: MIT
// D644 live porthole scene (design porthole-3d-1208 sections 3.2-3.4): which models fly, in what order, which rocket each
// flies, where it stands, the "+n" and unscored counts, and the name-chip layout.
import test from 'node:test';
import assert from 'node:assert/strict';
import {portholeScene,sceneSource,sceneEffort,vehicleTable,fieldBand,fieldPlacer,shapeForModel,PORTHOLE_ONE_LIMIT,PORTHOLE_ALL_LIMIT,FIELD} from '../../../cockpit/.tmp/compiled/src/skins/rocket/porthole-scene.js';
import {layoutPlates,tightName,CHIP_H,FULL_COUNT} from '../../../cockpit/.tmp/compiled/src/skins/rocket/porthole-plates.js';
import {fieldBand as componentBand} from '../../../official-visuals/runtime/field-scene/launch-field.js';
import {sampleWithDetails} from '../fixture.mjs';

const star=(ability,cost,time=20)=>[{effort:'low',label:'Low',ability:ability-6,cost:cost/3,time},{effort:'high',label:'High',star:true,ability,cost,time}];
const model=(id,ability,cost,developerId='openai',efforts=star(ability,cost))=>({id,name:'Synthetic '+id,developerId,recommended:'high',efforts});
const source=(published,reached,extra={})=>({published,reached,unpublished:[],hud:[],scope:'sub-1',...extra});

test('one subscription flies every scored model it carries, best score first, at most 8, the rest counted as +n',()=>{
 const published=Array.from({length:11},(_,i)=>model('m'+i,40+i,.1+i/10));
 const s=portholeScene(source(published,published.map(m=>m.id)));
 assert.equal(s.rockets.length,PORTHOLE_ONE_LIMIT);assert.equal(s.more,3);
 assert.deepEqual(s.rockets.map(r=>r.id),['m10','m9','m8','m7','m6','m5','m4','m3']);
 assert.equal(s.rocketPt,32,'7-8 rockets fly at 32 pt');
});
test('"All" flies the top five across subscriptions, each model once',()=>{
 const published=Array.from({length:9},(_,i)=>model('m'+i,50+i,.2));
 const s=portholeScene(source(published,[...published.map(m=>m.id),'m8','m7'],{scope:'all'}));
 assert.equal(s.rockets.length,PORTHOLE_ALL_LIMIT);assert.equal(s.more,4);assert.equal(new Set(s.rockets.map(r=>r.id)).size,5);
 assert.equal(s.rocketPt,36);
});
test('D637 unscored models never fly; they are counted for the HUD line, unpublished session models too',()=>{
 const published=[model('a',60,.3),model('b',55,.2,'openai',[{effort:'high',label:'High',star:true,ability:null,cost:.2}]),model('c',50,.1,'openai',[{effort:'high',label:'High',ability:50,cost:null}])];
 const s=portholeScene(source(published,['a','b','c'],{unpublished:['private-x']}));
 assert.deepEqual(s.rockets.map(r=>r.id),['a']);assert.equal(s.unscored,3);assert.equal(s.more,0);
 const none=portholeScene(source(published,['b']));assert.equal(none.rockets.length,0,'no placeholder rocket');assert.equal(none.unscored,1);
});
test('D640 a model with our score but no ★ is placed at its highest-ability effort, labelled with that effort only',()=>{
 const m={...model('n',0,0,'google',[{effort:'low',label:'Low',ability:40,cost:.1},{effort:'high',label:'High',ability:52,cost:.4},{effort:'max',label:'Max',ability:55,cost:null}]),recommended:''};
 assert.equal(sceneEffort(m).effort,'high');
 const r=portholeScene(source([m],['n'])).rockets[0];assert.equal(r.effort,'High');assert.equal(r.star,false);assert.equal(r.ability,52);
});
test('D386 chip numbers are the HUD row numbers; a model the HUD does not list has none',()=>{
 const published=[model('a',60,.3),model('b',58,.9),model('c',50,.1)];
 const s=portholeScene(source(published,['a','b','c'],{hud:['c','a']}));
 assert.deepEqual(s.rockets.map(r=>[r.id,r.rank]),[['a',2],['b',null],['c',1]]);
});
test('design 7.2 (owner 12-08): the Starship goes to the model that flies it on the website\'s default Model Map, never per scene',()=>{
 const published=[model('top',70,.5,'anthropic'),model('x1',66,.4,'xai'),model('x2',60,.2,'xai'),model('o',62,.3,'openai')];
 const v=vehicleTable(published);
 assert.equal(v.get('x1'),'heavy','xAI in the top 3 takes the Starship');assert.equal(v.get('x2'),'falcon9');
 const v2=vehicleTable([model('top',70,.5,'anthropic'),model('g',68,.5,'google'),model('o2',66,.5,'openai'),model('x1',50,.4,'xai'),model('x2',40,.2,'xai')]);
 assert.equal(v2.get('top'),'heavy');assert.equal(v2.get('x1'),'falconHeavy','xAI\'s best flies Falcon Heavy');
 // A subscription without the Starship model has no Starship: its strongest keeps its own rocket.
 const s=portholeScene(source(published,['o']));assert.equal(s.rockets[0].vehicle,shapeForModel('openai','o'));
 assert.ok(s.rockets.every(r=>r.vehicle!=='heavy'));
});
test('the altitude band is the Model Map component\'s (display scale 0.3)',()=>{
 for(const ab of [[50,62],[30],[44.2,44.9],[20,80],[]])assert.deepEqual(fieldBand(ab),componentBand(ab));
});
test('positions follow the Model Map\'s X (log cost), Y (ability band) and Z (time) for the same visible fleet',()=>{
 const p=fieldPlacer([{ability:50,cost:.1,time:10},{ability:62,cost:1,time:null}]);
 assert.deepEqual(p.band,{min:46,max:65});
 // launchField.js: lc0=log10(.1)-.22, lc1=log10(1)+.22; X = X0+.8+(log10(c)-lc0)/(lc1-lc0)*(X1-X0-1.6)
 assert.ok(Math.abs(p.x(.1)-(-9+.8+(.22/1.44)*16.4))<1e-9);assert.ok(Math.abs(p.x(1)-(-9+.8+(1.22/1.44)*16.4))<1e-9);
 assert.ok(Math.abs(p.y(50)-(4/19*15+4))<1e-9);assert.equal(p.y(0),1.4,'never below the pad');
 assert.equal(p.z(null),FIELD.ZU);assert.ok(Math.abs(p.z(10)-(1.2-(10/11.5)*(1.2+8.5-.6)))<1e-9);
});
test('rockets that would stand on one another move apart sideways, keeping their cost order',()=>{
 const s=portholeScene(source([model('a',60,.3),model('b',55,.3001),model('c',50,.30005)],['a','b','c']));
 const xs=[...s.rockets].sort((a,b)=>a.cost-b.cost).map(r=>r.x);
 for(let i=1;i<xs.length;i++)assert.ok(xs[i]-xs[i-1]>=1.3-1e-9);
});
test('orbit lines: at most two stops inside the band, planets where the stop has one',()=>{
 const s=portholeScene(source([model('a',72,.3),model('b',52,.1)],['a','b']));
 assert.deepEqual(s.orbits.map(o=>[o.at,o.body]),[[60,'mars'],[70,'jupiter']]);
});
test('sceneSource reaches the same models as the HUD for "All"',()=>{
 const d=sampleWithDetails();d.details.publishedModels=[model('gpt-a',60,.3),model('gpt-b',50,.2,'openai',[{effort:'high',label:'High',star:true,ability:null,cost:null}])];
 const src=sceneSource(d,'all',['gpt-a']);
 const s=portholeScene(src);
 assert.ok(s.rockets.length<=1);
 if(s.rockets.length)assert.equal(s.rockets[0].rank,1);
 assert.deepEqual(sceneSource(d,'no-such-member',[]).reached,[]);
});

// Chip layout fixtures: 3, 5 and 8 rockets in a 285 x 200 scene, noses at the rocket tops.
const rocket=(id,rank,x,top,h=32,name='Synthetic '+id)=>({id,rank,nose:{x,y:top},box:{l:x-2.5,t:top,r:x+2.5,b:top+h},full:60,tight:tightName(name)?44:null,compact:CHIP_H});
const bounds={l:0,t:0,r:285,b:200};
const sane=(plates,rockets,obstacles=[])=>{
 for(const a of plates)for(const b of plates)if(a!==b)assert.ok(Math.min(a.rect.r,b.rect.r)<=Math.max(a.rect.l,b.rect.l)||Math.min(a.rect.b,b.rect.b)<=Math.max(a.rect.t,b.rect.t),'chips never overlap: '+a.id+' '+b.id);
 for(const p of plates){assert.ok(p.rect.l>=0&&p.rect.r<=285&&p.rect.t>=0&&p.rect.b<=200,'inside the scene');
  for(const o of obstacles)assert.ok(Math.min(p.rect.r,o.r)<=Math.max(p.rect.l,o.l)||Math.min(p.rect.b,o.b)<=Math.max(p.rect.t,o.t),'clear of fixed obstacles');}
 assert.equal(plates.length,rockets.length,'every rocket gets a chip');
};
test('chips: 3 rockets sit right by their noses without leaders',()=>{
 const rs=[rocket('a',1,60,40),rocket('b',2,140,70),rocket('c',3,220,100)];
 const plates=layoutPlates(rs,bounds);sane(plates,rs);
 assert.ok(plates.every(p=>p.kind==='full'&&p.leader===null));
});
test('chips: the top five are always complete; a lower rank never sits above a higher one beside it',()=>{
 const rs=[1,2,3,4,5].map(i=>rocket('m'+i,i,90+i*22,30+i*14));
 const plates=layoutPlates(rs,bounds,[{l:240,t:50,r:262,b:72}]);sane(plates,rs,[{l:240,t:50,r:262,b:72}]);
 assert.ok(plates.every(p=>p.kind!=='compact'));
 assert.deepEqual(layoutPlates(rs,bounds,[{l:240,t:50,r:262,b:72}]),plates,'deterministic');
});
test('chips: a crowded subscription of 8 folds only ranks after the fifth to rank circles',()=>{
 const rs=Array.from({length:8},(_,i)=>rocket('m'+i,i+1,110+i*8,40+i*6,32,i%2?'Claude Synthetic '+i:'GPT '+i));
 const plates=layoutPlates(rs,bounds);sane(plates,rs);
 const byRank=new Map(plates.map(p=>[rs.find(r=>r.id===p.id).rank,p]));
 for(let k=1;k<=FULL_COUNT;k++)assert.notEqual(byRank.get(k).kind,'compact');
 assert.ok(plates.filter(p=>p.leader).every(p=>Math.hypot(p.leader[2]-p.leader[0],p.leader[3]-p.leader[1])>9));
});
test('tight names drop the leading maker word only',()=>{
 assert.equal(tightName('Claude Opus 5.5'),'Opus 5.5');assert.equal(tightName('DeepSeek V4'),'V4');assert.equal(tightName('GPT-6'),null);assert.equal(tightName('Astra 6'),null);
});

test('D644 the host gets public scene data only, and stale or foreign anchors are refused',async()=>{
 globalThis.document??={documentElement:{}};
 const {sceneMessage,parseAnchors,sceneRect,wantsFrames}=await import('../../../cockpit/.tmp/compiled/src/skins/rocket/porthole-wire.js');
 const s=portholeScene(source([model('a',60,.3,'anthropic')],['a'],{hud:['a']}));
 const m=sceneMessage(s,7,{l:300,t:24,r:585,b:225},false,{path:'runtime/porthole-stills/assets/background-night-890-short-2x.png',frame:{l:0,t:0,r:636,b:244},clip:{l:0,t:0,r:636,b:244},dim:.2});
 assert.deepEqual(Object.keys(m).sort(),['backplate','orbits','rect','reduceMotion','rocketPt','rockets','seq','type']);
 assert.deepEqual(Object.keys(m.rockets[0]).sort(),['head','id','period','vehicle','x','y','z']);
 assert.deepEqual(m.rect,{x:300,y:24,w:285,h:201});
 const ids=new Set(['a']);
 assert.equal(parseAnchors('{"seq":7,"rockets":[{"id":"a","nose":[1,2],"box":[0,2,3,30]},{"id":"x","nose":[1,2],"box":[0,0,1,1]}],"planets":[[1,1,2,2]]}',ids).rockets.length,1,'unknown ids are dropped');
 assert.equal(parseAnchors('{"seq":7,"rockets":[{"id":"a","nose":[1,null],"box":[0,2,3,30]}]}',ids).rockets.length,0);
 assert.equal(parseAnchors('nope',ids),null);
 assert.deepEqual(sceneRect({width:636,height:244}),{l:300,t:24,r:585,b:225});
});
test('D631 frames are asked for only while the cockpit is active, its porthole open and the page visible',async()=>{
 const {wantsFrames}=await import('../../../cockpit/.tmp/compiled/src/skins/rocket/porthole-wire.js');
 assert.equal(wantsFrames({active:'true',shell:'open',hidden:false}),true);
 for(const s of [{active:'false',shell:'open',hidden:false},{active:'true',shell:'closed',hidden:false},{active:'true',shell:'closing',hidden:false},{active:'true',shell:'open',hidden:true},{active:undefined,shell:undefined,hidden:false}])assert.equal(wantsFrames(s),false);
});
