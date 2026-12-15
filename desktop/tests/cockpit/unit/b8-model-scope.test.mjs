// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {publicationFaders,scopedFaders,moreFaderModels} from '../../../cockpit/.tmp/compiled/src/publication-faders.js';

// b8-owner-14/15 (build 7, 2026-11-30): with the Antigravity key selected the faders showed GLM, Sol 6.2 and Sol 6.1,
// other subscriptions' models, because a subscription with no single developer was "unmatchable" and kept every fader.
// A subscription's scope is its roster (the tool's own model list, else its published plan list) plus the models its
// own sessions ran; a subscription with neither roster nor developer shows only its own sessions' models.
const model=(id,developerId)=>({id,name:id,developerId,recommended:'medium',efforts:[{effort:'medium',star:true,ability:50,cost:1,time:null}]});
const now=Date.parse('2026-11-30T00:00:00Z');
const at=new Date(now-60_000).toISOString();
const subs=[
 {key:'codex',developer:'openai',colour:'#fff'},
 {key:'zcode',developer:'zhipuai',colour:'#fff',models:new Set(['glm','glm-5.3-flash'])},
 {key:'antigravity',developer:null,colour:'#fff',models:new Set(['gemini-4-hydrogen','gemini-3.8-flash','opus'])},
 {key:'cursor',developer:null,colour:'#fff'},
];
const published=[model('sol-6.2','openai'),model('sol-6.1','openai'),model('glm','zhipuai'),model('glm-5.3-flash','zhipuai'),model('gemini-4-hydrogen','google'),model('gemini-3.8-flash','google'),model('opus','anthropic'),model('grok-4.7','xai')];
const live=[
 {sessionRef:'0000000000000001',subscriptionRef:'codex',model:'sol-6.2',lastObservedAt:at},
 {sessionRef:'0000000000000002',subscriptionRef:'zcode',model:'glm-5.3-flash',lastObservedAt:at},
 {sessionRef:'0000000000000003',subscriptionRef:'codex',model:'sol-6.1',lastObservedAt:at},
];

test('b8-owner-15 a subscription scope shows exactly its roster and its own sessions, never another subscription\'s models',()=>{
 const more=moreFaderModels(published,live,[],subs);
 assert.ok(more.some(m=>m.id==='gemini-4-hydrogen'),'the Antigravity roster is offered');
 assert.ok(!more.some(m=>m.id==='grok-4.7'),'no subscription carries Grok');
 const {faders}=publicationFaders({contractVersion:1,models:[]},live,more,subs,{now,ownPlansOnly:true});
 const ids=account=>scopedFaders(faders,account).map(f=>f.id).sort();
 assert.deepEqual(ids('antigravity'),['gemini-3.8-flash','gemini-4-hydrogen','opus']);
 assert.deepEqual(ids('zcode'),['glm','glm-5.3-flash']);
 assert.deepEqual(ids('codex'),['sol-6.1','sol-6.2']);
 // Cursor names neither a roster nor a developer: nothing of another subscription's, only its own sessions.
 assert.deepEqual(ids('cursor'),[]);
 assert.equal(scopedFaders(faders,null).length,faders.length);
 // The fader's subscription links follow the roster too.
 assert.deepEqual(faders.find(f=>f.id==='opus').accounts,['antigravity']);
 assert.deepEqual(faders.find(f=>f.id==='glm').accounts,['zcode']);
});
