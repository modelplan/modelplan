// SPDX-License-Identifier: MIT
// b11-owner-12 / b11-owner-13: Codex read with only a used-up weekly window (no 5-hour window, a reserve reset card).
// The wire gives that window pool main (cli/internal/quota b11_owner_12_weekly_pool_test.go); the cockpit table must then
// file it as 每周 with 0%, never in 其他, and leave 5小时 blank. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {engineModel} from '../../../cockpit/study/rocket-r1/engine-model.js';

const NOW=Date.UTC(2026,11,9,22,34);
const weekly={kind:'week',remaining:0,resetIn:25*60,resetAt:null,resetText:null,elapsed:null,trend:null,runOutMin:null,durationMinutes:10080};
const codex={id:'codex',name:'Codex',short:'Codex',alias:'Codex',colour:'#888888',logo:'x.svg',state:'ok',support:'quota-only',todayTokens:null,windows:[weekly],extras:[],forecast:null,
 cards:[{count:1,expiresAt:NOW+16*86400000}]};

test('an exhausted weekly window with no 5h window stays in the 每周 row at 0%',()=>{
 const m=engineModel({accounts:[codex],alerts:[],now:NOW},{few:'c3',page:0,scope:null,tint:true,pctMode:'left',redAt:25,ack:null,lang:'zh-CN',now:NOW});
 const cells=m.cols[0].cells;
 assert.equal(cells.first,null,'no 5h window: the 5小时 cell is blank');
 assert.equal(cells.second.remaining,0);
 assert.equal(cells.second.value,0);
 assert.equal(cells.second.level,'grey','D667: a used-up window is grey, not red');
 assert.equal(cells.other,null,'nothing is filed under 其他');
});
